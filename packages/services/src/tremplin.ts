/**
 * Link to the candidate's own Tremplin account (a local learning and career app that exposes an MCP server).
 *  - One link per candidate (one Tremplin account is one person). The bearer token is sealed like provider keys and is
 *    never returned; only a mask is.
 *  - The endpoint is checked before every call: public HTTPS, or an exact host:port the administrator allow-listed
 *    (ALLOW_LOCAL_PROVIDER_HOSTS / TREMPLIN_ALLOWED_HOSTS). Tremplin only answers local Host headers, so a Host
 *    override restricted to loopback names is supported (set by the client port, never by the model).
 *  - Everything Tremplin returns is untrusted data. Learning records become PROPOSED evidence claims only.
 *  - Writing to Tremplin (a job posting and a learning-gap proposal) only touches the user's own Tremplin; nothing is
 *    ever sent to an employer.
 */
import { type Db, tremplinLinks } from '@resume-studio/db';
import { DomainError } from '@resume-studio/domain';
import { maskSecret, redactSecrets, type SecretBox, secretBoxFromEnv } from '@resume-studio/security';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { type Actor, requireScope, requireWrite, requireWriteOrAnyScope, requireWriteOrScope } from './actor';
import type { ApplicationInsightService } from './application-insight';
import { audit } from './audit';
import { loadCandidate } from './candidates';
import type { EvidenceService } from './evidence';
import { readTremplinLearning } from './evidence-tremplin';
import type { JobService } from './jobs';
import { assertMcpEndpoint } from './mcp-connections';

export const TREMPLIN_DEFAULT_URL = 'http://host.docker.internal:8000/mcp';
export const TREMPLIN_DEFAULT_HOST_HEADER = '127.0.0.1:8000';
export const TREMPLIN_DEFAULT_APP_URL = 'http://127.0.0.1:5173';

/** The Tremplin tools this integration calls; `test` reports the ones the token cannot see. */
export const TREMPLIN_REQUIRED_TOOLS = [
  'skill_transfer_list_proofs',
  'postings_write_posting',
  'postings_relaunch_gap',
  'gap_get_gap',
  'gap_plan_missing_skills',
] as const;

/** Only loopback names are accepted as a Host override: it exists for a local app that refuses other Host values. */
export const TREMPLIN_HOST_HEADER_RE = /^(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/i;

const SYNC_TIMEOUT_MS = 150_000;
const MIN_POSTING_CHARS = 300;
const MIN_POSTING_WORDS = 50;
const MAX_POSTING_CHARS = 60_000;
const MAX_GAP_SKILLS = 10;

// ───────────────────────────── client port ─────────────────────────────

export interface TremplinTarget {
  url: string;
  /** Explicit Host header for the request (loopback names only). */
  hostHeader?: string;
  token: string;
}

/** Tremplin answered `{ok:false,error}` for a tool call. The text is untrusted data, already stripped and capped. */
export class TremplinToolError extends Error {
  override name = 'TremplinToolError';
  constructor(
    readonly tool: string,
    readonly code: string | null,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Transport to Tremplin, implemented with node:http(s) in `@resume-studio/mcp` (Node's fetch drops a custom Host
 * header) and faked in tests. `callTool` returns the unwrapped `data`; transport problems throw DomainError and tool
 * level failures throw TremplinToolError.
 */
export interface TremplinClientPort {
  listTools(
    target: TremplinTarget,
    signal?: AbortSignal,
  ): Promise<{ serverName?: string; tools: Array<{ name: string }> }>;
  callTool(
    target: TremplinTarget,
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown>;
}

export interface TremplinDeps {
  db: Db;
  evidence: EvidenceService;
  jobs: JobService;
  insight: ApplicationInsightService;
  client?: TremplinClientPort;
  secretBox?: () => SecretBox;
  /** `host:port` allowlist override (defaults to ALLOW_LOCAL_PROVIDER_HOSTS plus TREMPLIN_ALLOWED_HOSTS). */
  allowedHosts?: string;
  now?: () => Date;
}

/** ALLOW_LOCAL_PROVIDER_HOSTS and TREMPLIN_ALLOWED_HOSTS combined (both are comma lists of host:port). */
export function tremplinAllowedHosts(env: Record<string, string | undefined> = process.env): string {
  return [env.ALLOW_LOCAL_PROVIDER_HOSTS, env.TREMPLIN_ALLOWED_HOSTS].filter(Boolean).join(',');
}

/** Endpoint policy: public HTTPS, or an exact host:port on the allowlist. */
export function assertTremplinEndpoint(input: string, allowlist?: string): URL {
  try {
    return assertMcpEndpoint(input, allowlist);
  } catch (e) {
    if (e instanceof DomainError && e.code === 'validation_failed') {
      throw new DomainError(
        'validation_failed',
        'This Tremplin address is not allowed. Use a public https address, or ask an administrator to add its host:port to TREMPLIN_ALLOWED_HOSTS.',
      );
    }
    throw e;
  }
}

// ───────────────────────────── pure helpers ─────────────────────────────

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();

const FR_WORDS = new Set(
  'le la les des du de un une et est pour avec vous nous sur dans que qui au aux par ce cette ses vos notre votre être'.split(
    ' ',
  ),
);
const EN_WORDS = new Set(
  'the and for with you our are will to of in on that this your be is as at an or we'.split(' '),
);

/** Two-letter language of a posting for Tremplin: "fr" only when French function words clearly dominate. */
export function guessPostingLanguage(text: string): 'fr' | 'en' {
  let fr = 0;
  let en = 0;
  for (const w of text.toLowerCase().match(/[a-zàâçéèêëîïôûùüÿœ]+/g) ?? []) {
    if (FR_WORDS.has(w)) fr++;
    if (EN_WORDS.has(w)) en++;
  }
  return fr > en * 1.5 && fr >= 10 ? 'fr' : 'en';
}

/** Tremplin's own refusal codes for a gap plan: none of them means "analysis not finished". */
const GAP_PLAN_REFUSALS = new Set([
  'gap_skill_unknown',
  'no_program',
  'program_not_found',
  'program_not_validated',
  'replan_open',
  'posting_not_found',
  'feature_not_allowed',
  'write_not_allowed',
  'invalid_arguments',
]);

function isGapNotReady(e: TremplinToolError): boolean {
  if (e.code && GAP_PLAN_REFUSALS.has(e.code)) return false;
  return /gap_pending|not.?ready|pending|analys[a-z]* (?:is )?(?:still )?running|attente|en cours/i.test(
    `${e.code ?? ''} ${e.message}`,
  );
}

function postingIdOf(data: unknown): string | null {
  const d = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const nested = (d.posting && typeof d.posting === 'object' ? d.posting : {}) as Record<string, unknown>;
  for (const v of [d.id, d.posting_id, nested.id, nested.posting_id]) {
    if (typeof v === 'string' && /^[\w-]{1,80}$/.test(v)) return v;
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return null;
}

/** Tremplin's skill matching key: no case, no accents, punctuation as spaces. */
function skillKey(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+#]+/gu, ' ')
    .trim();
}

/** `gap_get_gap`: its status and the skills Tremplin can plan ("to add" first, then "out of scope"; required first). */
function readGap(data: unknown): { status: 'pending' | 'ready' | 'failed'; plannable: string[] } {
  const d = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const status = d.status === 'ready' || d.status === 'failed' ? d.status : 'pending';
  const rows = (Array.isArray(d.rows) ? d.rows : [])
    .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
    .filter((r) => (r.action === 'to_add' || r.action === 'out_of_scope') && typeof r.skill === 'string')
    .map((r) => ({
      skill: collapse(r.skill as string).slice(0, 120),
      rank: (r.action === 'to_add' ? 0 : 2) + (r.required === true ? 0 : 1),
    }))
    .filter((r) => r.skill.length >= 1)
    .sort((a, b) => a.rank - b.rank);
  const seen = new Set<string>();
  const plannable = rows
    .map((r) => r.skill)
    .filter((s) => {
      const k = skillKey(s);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  return { status, plannable };
}

const safeText = (s: string, max = 300) => redactSecrets(collapse(s)).slice(0, max);

// ───────────────────────────── views and inputs ─────────────────────────────

export interface TremplinLinkView {
  url: string;
  hostHeader: string | null;
  appUrl: string;
  tokenMask: string | null;
  lastSyncAt: Date | null;
  lastSync: Record<string, unknown> | null;
  lastError: string | null;
  configured: true;
}

export const TremplinLinkInput = z.object({
  url: z.string().trim().min(1).max(500).optional(),
  /** Empty string or null removes the override. */
  hostHeader: z.string().trim().max(80).nullish(),
  appUrl: z.string().trim().min(1).max(500).optional(),
  /** Write-only. Omit to keep the stored token. */
  token: z.string().trim().min(8).max(500).optional(),
});

export interface TremplinSyncResult {
  sourceId: string | null;
  created: number;
  linked: number;
  skippedRejected: number;
  items: { quiz: number; study: number; program: number; skippedCv: number };
}

export interface TremplinPlanResult {
  tremplinPostingId: string;
  status: 'proposed' | 'gap_pending';
  message: string;
  skillsSent: string[];
  openUrl: string;
}

type Row = typeof tremplinLinks.$inferSelect;

export const tremplinAad = (id: string) => `tremplin-link:${id}`;

// ───────────────────────────── service ─────────────────────────────

export function createTremplinService(deps: TremplinDeps) {
  const { db, evidence, jobs, insight } = deps;
  const now = deps.now ?? (() => new Date());
  let box: SecretBox | undefined;
  const getBox = () => {
    box ??= deps.secretBox ? deps.secretBox() : secretBoxFromEnv();
    return box;
  };
  const allowed = () => deps.allowedHosts ?? tremplinAllowedHosts();
  const client = (): TremplinClientPort => {
    if (!deps.client) {
      throw new DomainError('unavailable', 'The Tremplin connection is not available in this deployment.');
    }
    return deps.client;
  };

  function toView(r: Row): TremplinLinkView {
    return {
      url: r.url,
      hostHeader: r.hostHeader ?? null,
      appUrl: r.appUrl,
      tokenMask: r.secretCiphertext ? r.tokenMask : null,
      lastSyncAt: r.lastSyncAt,
      lastSync: (r.lastSync as Record<string, unknown> | null) ?? null,
      lastError: r.lastError,
      configured: true,
    };
  }

  /** Reading is for users of any role and for tokens that may read candidates. */
  function requireRead(actor: Actor) {
    if (actor.kind === 'mcp_token') requireScope(actor, 'candidates:read');
  }
  /** The token and address are managed in the app only (never over MCP). */
  function requireManage(actor: Actor) {
    if (actor.kind === 'mcp_token') {
      throw new DomainError('forbidden', 'The Tremplin connection can only be changed in the app.');
    }
    requireWrite(actor);
  }

  async function findLink(actor: Actor, candidateId: string): Promise<Row | null> {
    await loadCandidate(db, actor, candidateId);
    const [row] = await db
      .select()
      .from(tremplinLinks)
      .where(
        and(eq(tremplinLinks.candidateId, candidateId), eq(tremplinLinks.workspaceId, actor.workspaceId)),
      );
    return row ?? null;
  }

  async function requireLink(actor: Actor, candidateId: string): Promise<Row> {
    const row = await findLink(actor, candidateId);
    if (!row?.secretCiphertext) {
      throw new DomainError(
        'validation_failed',
        'Connect Tremplin for this candidate first (address and access token).',
      );
    }
    return row;
  }

  function targetOf(row: Row): TremplinTarget {
    // Re-validated on every use: configuration may predate a policy change.
    assertTremplinEndpoint(row.url, allowed());
    if (!row.secretCiphertext) throw new DomainError('validation_failed', 'No Tremplin token is stored.');
    let token: string;
    try {
      token = getBox().decrypt(row.secretCiphertext, tremplinAad(row.id));
    } catch {
      throw new DomainError('unavailable', 'The stored Tremplin token cannot be decrypted. Enter it again.');
    }
    const host = row.hostHeader?.trim();
    if (host && !TREMPLIN_HOST_HEADER_RE.test(host)) {
      throw new DomainError('validation_failed', 'The stored Host override is not a loopback address.');
    }
    return { url: row.url, ...(host && { hostHeader: host }), token };
  }

  function validateHost(h: string | null | undefined): string | null {
    const v = h?.trim();
    if (!v) return null;
    if (!TREMPLIN_HOST_HEADER_RE.test(v)) {
      throw new DomainError(
        'validation_failed',
        'The Host override must be a loopback name such as 127.0.0.1:8000 or localhost:8000.',
      );
    }
    return v.toLowerCase();
  }

  function validateAppUrl(input: string): string {
    let u: URL;
    try {
      u = new URL(input);
    } catch {
      throw new DomainError('validation_failed', 'The Tremplin app address is not a valid URL.');
    }
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password) {
      throw new DomainError('validation_failed', 'The Tremplin app address must be a plain http(s) URL.');
    }
    return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
  }

  async function note(row: Row, patch: Partial<typeof tremplinLinks.$inferInsert>) {
    await db
      .update(tremplinLinks)
      .set({ ...patch, updatedAt: now() })
      .where(eq(tremplinLinks.id, row.id));
  }

  /** Runs a Tremplin call; a failure is remembered on the link (without secrets) and rethrown. */
  async function guarded<T>(row: Row, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      const message =
        e instanceof DomainError || e instanceof TremplinToolError
          ? e.message
          : 'Tremplin could not be reached.';
      await note(row, { lastError: safeText(message) }).catch(() => undefined);
      throw e;
    }
  }

  return {
    async getLink(actor: Actor, candidateId: string): Promise<{ link: TremplinLinkView | null }> {
      requireRead(actor);
      const row = await findLink(actor, candidateId);
      return { link: row ? toView(row) : null };
    },

    async saveLink(
      actor: Actor,
      candidateId: string,
      input: z.input<typeof TremplinLinkInput>,
    ): Promise<{ link: TremplinLinkView }> {
      requireManage(actor);
      const data = TremplinLinkInput.parse(input);
      const cur = await findLink(actor, candidateId);
      const url = data.url ?? cur?.url ?? TREMPLIN_DEFAULT_URL;
      const href = assertTremplinEndpoint(url, allowed()).href;
      const hostHeader =
        data.hostHeader !== undefined
          ? validateHost(data.hostHeader)
          : cur
            ? cur.hostHeader
            : TREMPLIN_DEFAULT_HOST_HEADER;
      const appUrl = validateAppUrl(data.appUrl ?? cur?.appUrl ?? TREMPLIN_DEFAULT_APP_URL);
      if (!cur && !data.token) {
        throw new DomainError('validation_failed', 'A Tremplin access token is required.');
      }
      const id = cur?.id ?? crypto.randomUUID();
      const sealed = data.token ? getBox().encrypt(data.token, tremplinAad(id)) : undefined;
      const secretPatch = sealed
        ? { secretCiphertext: sealed, secretKeyId: getBox().activeKeyId, tokenMask: maskSecret(data.token) }
        : {};
      let saved: Row | undefined;
      if (cur) {
        [saved] = await db
          .update(tremplinLinks)
          .set({ url: href, hostHeader, appUrl, ...secretPatch, lastError: null, updatedAt: now() })
          .where(eq(tremplinLinks.id, cur.id))
          .returning();
      } else {
        [saved] = await db
          .insert(tremplinLinks)
          .values({
            id,
            workspaceId: actor.workspaceId,
            candidateId,
            url: href,
            hostHeader,
            appUrl,
            ...secretPatch,
          })
          .returning();
      }
      await audit(
        db,
        actor,
        cur ? 'tremplin.link.update' : 'tremplin.link.create',
        { type: 'candidate', id: candidateId },
        'ok',
        {
          host: new URL(href).host,
          tokenChanged: !!sealed,
        },
      );
      return { link: toView(saved!) };
    },

    async deleteLink(actor: Actor, candidateId: string): Promise<{ ok: true }> {
      requireManage(actor);
      const cur = await findLink(actor, candidateId);
      if (cur) {
        await db.delete(tremplinLinks).where(eq(tremplinLinks.id, cur.id));
        await audit(db, actor, 'tremplin.link.delete', { type: 'candidate', id: candidateId });
      }
      return { ok: true };
    },

    /** Lists the tools this token can see. Never throws for a connection problem: the answer carries the reason. */
    async test(actor: Actor, candidateId: string) {
      requireManage(actor);
      const row = await requireLink(actor, candidateId);
      try {
        const res = await client().listTools(targetOf(row), AbortSignal.timeout(45_000));
        const names = new Set(res.tools.map((t) => t.name));
        const missingTools = TREMPLIN_REQUIRED_TOOLS.filter((t) => !names.has(t));
        await note(row, { lastError: null });
        await audit(db, actor, 'tremplin.test', { type: 'candidate', id: candidateId }, 'ok', {
          toolCount: res.tools.length,
          missing: missingTools.length,
        });
        return {
          ok: true as const,
          serverName: res.serverName ? safeText(res.serverName, 80) : null,
          toolCount: res.tools.length,
          missingTools: [...missingTools],
        };
      } catch (e) {
        if (!(e instanceof DomainError) && !(e instanceof TremplinToolError)) throw e;
        const error = safeText(e.message);
        await note(row, { lastError: error });
        await audit(db, actor, 'tremplin.test', { type: 'candidate', id: candidateId }, 'error', {});
        return {
          ok: false as const,
          serverName: null,
          toolCount: 0,
          missingTools: [] as string[],
          error,
        };
      }
    },

    /** Reads the learning record and stores it as an evidence source with PROPOSED claims. Idempotent. */
    async sync(actor: Actor, candidateId: string): Promise<TremplinSyncResult> {
      requireWriteOrAnyScope(actor, ['profile:write', 'evidence:write']);
      const row = await requireLink(actor, candidateId);
      const data = await guarded(row, () =>
        client().callTool(
          targetOf(row),
          'skill_transfer_list_proofs',
          {},
          AbortSignal.timeout(SYNC_TIMEOUT_MS),
        ),
      ).catch((e: unknown) => {
        if (e instanceof TremplinToolError) {
          throw new DomainError(
            'provider_error',
            `Tremplin could not list the learning record: ${e.message}`,
          );
        }
        throw e;
      });
      if (!Array.isArray(data)) {
        const message = 'Tremplin returned an unexpected learning record.';
        await note(row, { lastError: message });
        throw new DomainError('provider_error', message);
      }
      const read = readTremplinLearning(data, { now: now() });
      const items = {
        quiz: read.items.quiz,
        study: read.items.study,
        program: read.items.program,
        skippedCv: read.items.skippedCv,
      };
      let result: TremplinSyncResult = { sourceId: null, created: 0, linked: 0, skippedRejected: 0, items };
      if (!read.empty) {
        const imported = await evidence.importLearningRecord(actor, candidateId, {
          url: `tremplin://${row.id}/learning`,
          title: 'Tremplin learning record',
          text: read.text,
          extraction: read.extraction,
          provenance: { rows: data.length, items: read.items },
        });
        result = {
          sourceId: imported.source.id,
          created: imported.counts.claims,
          linked: imported.counts.linked,
          skippedRejected: imported.counts.skippedRejected,
          items,
        };
      }
      await note(row, {
        lastSyncAt: now(),
        lastSync: { ...result, at: now().toISOString() },
        lastError: null,
      });
      await audit(db, actor, 'tremplin.sync', { type: 'candidate', id: candidateId }, 'ok', {
        created: result.created,
        linked: result.linked,
        ...items,
      });
      return result;
    },

    /**
     * Writes the posting into the user's own Tremplin and asks it to plan how to learn the skills this application
     * lacks. Tremplin validates the proposal; the user confirms it there. Nothing leaves for an employer.
     */
    async planGap(actor: Actor, applicationId: string): Promise<TremplinPlanResult> {
      requireWriteOrScope(actor, 'applications:write');
      const app = await jobs.getApplication(actor, applicationId);
      const row = await requireLink(actor, app.candidateId);
      const card = await insight.offerCard(actor, applicationId);
      if (!card.matrix.ran) {
        throw new DomainError(
          'validation_failed',
          'Run requirement matching for this application first, so its skill gaps are known.',
        );
      }
      const gapOrder = { missing: 0, partial: 1, transferable: 2 } as const;
      const seen = new Set<string>();
      const gaps = card.matrix.rows
        .filter((r) => r.type === 'skill' && r.status in gapOrder)
        .sort(
          (a, b) =>
            Number(a.priority === 'nice') - Number(b.priority === 'nice') ||
            gapOrder[a.status as keyof typeof gapOrder] - gapOrder[b.status as keyof typeof gapOrder],
        )
        .map((r) => collapse(r.canonical || r.phrase).slice(0, 80))
        .filter((n) => {
          const k = n.toLowerCase();
          if (n.length < 2 || seen.has(k)) return false;
          seen.add(k);
          return true;
        })
        .slice(0, MAX_GAP_SKILLS);
      if (gaps.length === 0) {
        throw new DomainError(
          'validation_failed',
          'No missing skills were found for this application, so there is nothing to plan.',
        );
      }

      const target = targetOf(row);
      const known = (row.postings ?? {}) as Record<string, string>;
      let postingId: string | undefined = known[applicationId];
      const call = (name: string, args: Record<string, unknown>) =>
        client().callTool(target, name, args, AbortSignal.timeout(SYNC_TIMEOUT_MS));

      if (!postingId) {
        const job = await jobs.get(actor, app.jobId, { snapshotId: app.jobSnapshotId ?? undefined });
        const text = job.snapshot.normalizedText.slice(0, MAX_POSTING_CHARS);
        const words = text.split(/\s+/).filter(Boolean).length;
        if (text.trim().length < MIN_POSTING_CHARS || words < MIN_POSTING_WORDS) {
          throw new DomainError(
            'validation_failed',
            `The posting text is too short for Tremplin (it needs at least ${MIN_POSTING_CHARS} characters and ${MIN_POSTING_WORDS} words). Paste the full posting into the application first.`,
          );
        }
        const rows = card.matrix.rows;
        const skillNeeds = rows
          .filter((r) => r.type === 'skill')
          .map((r) => ({
            name: collapse(r.canonical || r.phrase).slice(0, 80),
            required: r.priority === 'must',
          }))
          .filter((s) => s.name.length >= 2);
        const url =
          job.snapshot.sourceUrl && /^https?:\/\//i.test(job.snapshot.sourceUrl)
            ? job.snapshot.sourceUrl
            : null;
        const args: Record<string, unknown> = {
          title: collapse(job.job.title).length >= 2 ? collapse(job.job.title).slice(0, 200) : 'Job posting',
          company: job.job.company ? collapse(job.job.company).slice(0, 200) : null,
          text,
          language: guessPostingLanguage(text),
          ...(card.facts.location && { location: collapse(card.facts.location).slice(0, 120) }),
          ...(card.facts.workMode && { remote: collapse(card.facts.workMode).slice(0, 60) }),
          ...(url && url.length <= 2048 && { url }),
          // Tremplin refuses a mandatory requirement that names no skill from `skills`, so only skill rows
          // keep their "must" flag; experience, degree or language lines are sent as non-mandatory text.
          requirements: rows
            .filter((r) => collapse(r.phrase).length >= 3)
            .slice(0, 40)
            .map((r) => {
              const skill = r.type === 'skill' ? collapse(r.canonical || r.phrase).slice(0, 80) : '';
              return {
                text: collapse(r.phrase).slice(0, 300),
                required: r.priority === 'must' && skill.length >= 2,
                ...(skill.length >= 2 && { skills: [skill] }),
              };
            }),
          skills: skillNeeds
            .filter(
              (s, i) => skillNeeds.findIndex((o) => o.name.toLowerCase() === s.name.toLowerCase()) === i,
            )
            .slice(0, 40)
            .map((s) => ({ ...s, learnable: true })),
        };
        const written = await guarded(row, () => call('postings_write_posting', args)).catch((e: unknown) => {
          if (e instanceof TremplinToolError) {
            throw new DomainError('provider_error', `Tremplin did not accept the posting: ${e.message}`);
          }
          throw e;
        });
        postingId = postingIdOf(written) ?? undefined;
        if (!postingId) {
          throw new DomainError('provider_error', 'Tremplin stored the posting but returned no posting id.');
        }
        // Remembered before the next calls so a retry reuses this posting instead of writing it twice.
        await note(row, { postings: { ...known, [applicationId]: postingId } });
        // The analysis runs on Tremplin's side; a failure to start it is not fatal (the plan call reports readiness).
        await guarded(row, () => call('postings_relaunch_gap', { posting_id: postingId })).catch(
          (e: unknown) => {
            if (!(e instanceof TremplinToolError)) throw e;
          },
        );
      }

      const openUrl = `${row.appUrl.replace(/\/+$/, '')}/career/postings/${encodeURIComponent(postingId)}`;
      let result: TremplinPlanResult;
      // Tremplin only plans skills its own gap analysis lists as "to add" or "out of scope", under its names.
      const gap = readGap(
        await guarded(row, () => call('gap_get_gap', { posting_id: postingId })).catch((e: unknown) => {
          if (e instanceof TremplinToolError) {
            throw new DomainError(
              'provider_error',
              `Tremplin could not read the posting's gap: ${e.message}`,
            );
          }
          throw e;
        }),
      );
      if (gap.status === 'failed') {
        throw new DomainError(
          'provider_error',
          "Tremplin's analysis of this posting failed. Open the posting in Tremplin and relaunch its analysis.",
        );
      }
      if (gap.status === 'pending') {
        return {
          tremplinPostingId: postingId,
          status: 'gap_pending',
          message: 'Tremplin is still analysing this posting. Try again in a minute.',
          skillsSent: [],
          openUrl,
        };
      }
      const wanted = new Set(gaps.map(skillKey));
      const matching = gap.plannable.filter((s) => wanted.has(skillKey(s)));
      const toSend = (matching.length > 0 ? matching : gap.plannable).slice(0, MAX_GAP_SKILLS);
      if (toSend.length === 0) {
        throw new DomainError(
          'validation_failed',
          "Tremplin's analysis of this posting has no skill left to add: each one is already covered or in your programme.",
        );
      }
      try {
        await call('gap_plan_missing_skills', { posting_id: postingId, skills: toSend });
        result = {
          tremplinPostingId: postingId,
          status: 'proposed',
          message:
            matching.length > 0
              ? 'Tremplin created a pending proposal. Open it in Tremplin to review and validate it; nothing changes until you do.'
              : "None of these gaps carries the same name in Tremplin's own analysis, so the skills Tremplin lists as missing were sent instead. Review the proposal in Tremplin; nothing changes until you validate it.",
          skillsSent: toSend,
          openUrl,
        };
      } catch (e) {
        if (!(e instanceof TremplinToolError)) throw e;
        if (e.code === 'replan_open') {
          throw new DomainError(
            'conflict',
            'Tremplin already has a replanning of this programme waiting for your answer. Accept or decline it in Tremplin, then plan these gaps again.',
          );
        }
        if (!isGapNotReady(e)) {
          throw new DomainError('provider_error', `Tremplin could not plan the gap: ${e.message}`);
        }
        result = {
          tremplinPostingId: postingId,
          status: 'gap_pending',
          message: `Tremplin is still analysing this posting (${e.message}). Try again in a minute.`,
          skillsSent: gaps,
          openUrl,
        };
      }
      await audit(db, actor, 'tremplin.plan_gap', { type: 'application', id: applicationId }, 'ok', {
        status: result.status,
        skills: gaps.length,
        reusedPosting: !!known[applicationId],
      });
      return result;
    },
  };
}

export type TremplinService = ReturnType<typeof createTremplinService>;
