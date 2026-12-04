import { createHash } from 'node:crypto';
import {
  applications,
  careerProfiles,
  companyResearch,
  type Db,
  type DbOrTx,
  documents,
  evidenceClaims,
  jobSnapshots,
  jobs,
  matches,
  radarSetJobs,
  requirements,
} from '@resume-studio/db';
import {
  AnyDocument,
  ApplicationStatus,
  DEFAULT_PRIORITY_WEIGHT,
  DomainError,
  isClaimUsableAsAssertion,
  type MatchGrade,
  RequirementPriority,
  RequirementType,
} from '@resume-studio/domain';
import {
  type AlignmentItem,
  type CoverageRequirement,
  canonicalize,
  computeKeywordCoverage,
  computeRequirementAlignment,
  type EntityKind,
  extractRequirementsHeuristic,
  type HeuristicExtraction,
  type KeywordCoverage,
  type MatchClaim,
  type MatchResult,
  matchRequirement,
  type RequirementAlignment,
  type SuggestedAction,
} from '@resume-studio/intelligence';
import { renderPlainText } from '@resume-studio/renderer';
import {
  assertSafeUrl,
  htmlToReadableText,
  SafeFetchError,
  type SafeFetchOptions,
  safeFetch,
  UnsafeUrlError,
} from '@resume-studio/security';
import { and, asc, desc, eq, inArray, isNull, notInArray } from 'drizzle-orm';
import { z } from 'zod';
import { type Actor, candidateInScope, requireWriteOrAnyScope, requireWriteOrScope } from './actor';
import { audit } from './audit';
import { loadCandidate } from './candidates';
import { loadTwinIndex } from './evidence-merge';

// ───────────────────────────── contracts ─────────────────────────────

export const MAX_JOB_TEXT_CHARS = 100_000;

/** Creating a job also happens when a radar set imports postings, so both MCP scopes may reach it. */
const JOB_CREATE_SCOPES = ['applications:write', 'radar:write'] as const;

const JobTextInput = z.object({
  text: z
    .string()
    .min(1)
    .max(MAX_JOB_TEXT_CHARS * 2),
  title: z.string().trim().max(240).optional(),
  company: z.string().trim().max(240).optional(),
  location: z.string().trim().max(240).optional(),
});
const JobUrlInput = z.object({ url: z.string().trim().min(1).max(2048) });

export const RequirementPatch = z
  .object({
    phrase: z.string().trim().min(1).max(500),
    canonical: z.string().trim().min(1).max(200),
    priority: RequirementPriority,
    type: RequirementType,
    overrideReason: z.string().trim().max(500).nullable(),
  })
  .partial();

export const RequirementInput = z.object({
  phrase: z.string().trim().min(1).max(500),
  canonical: z.string().trim().min(1).max(200).optional(),
  priority: RequirementPriority.default('must'),
  type: RequirementType.default('skill'),
});

export const CompanyNoteInput = z.object({
  note: z.string().trim().min(1).max(4000),
  url: z.string().trim().max(2048).optional(),
});

export const CreateApplicationInput = z.object({
  candidateId: z.uuid(),
  /** Career profile (lens). Defaults to the candidate's default profile. */
  profileId: z.uuid().optional(),
  /** Exactly one job source: an existing job, pasted text or a URL. */
  jobId: z.uuid().optional(),
  text: z
    .string()
    .max(MAX_JOB_TEXT_CHARS * 2)
    .optional(),
  url: z.string().trim().max(2048).optional(),
  title: z.string().trim().max(240).optional(),
  company: z.string().trim().max(240).optional(),
  location: z.string().trim().max(240).optional(),
  notes: z.string().max(4000).default(''),
});

export const ApplicationStatusInput = z.object({
  status: ApplicationStatus,
  revision: z.number().int().positive(),
});

export type JobRow = typeof jobs.$inferSelect;
export type JobSnapshotRow = typeof jobSnapshots.$inferSelect;
export type RequirementRow = typeof requirements.$inferSelect;
export type ApplicationRow = typeof applications.$inferSelect;
export type CompanyResearchRow = typeof companyResearch.$inferSelect;

export interface FetchedPage {
  finalUrl: string;
  status: number;
  contentType: string;
  /** Decoded response body (HTML or plain text). Treated as untrusted. */
  body: string;
}

export interface JobServiceDeps {
  /** Replace the network fetch (tests). Defaults to the SSRF-safe fetch. */
  fetchPage?: (url: string) => Promise<FetchedPage>;
  /** Options for the default safe fetch (resolver, limits). */
  fetchOptions?: SafeFetchOptions;
}

export interface JobView {
  job: JobRow;
  snapshot: JobSnapshotRow;
  requirements: RequirementRow[];
  companyResearch: CompanyResearchRow[];
  snapshots: { id: string; fetchedAt: Date; textHash: string; inputKind: string }[];
}

/** Per-requirement metadata that has no column of its own; stored inside `job_snapshots.extracted`. */
interface RequirementMeta {
  start: number;
  end: number;
  yearsRequired: number | null;
  termIds: string[];
}

export type StoredSuggestedAction = {
  action: SuggestedAction | null;
  question?: string;
  placement: string | null;
};

export interface MatchItem {
  id: string;
  grade: MatchGrade;
  keywordState: string;
  rationale: string;
  reviewStatus: string;
  suggestedAction: StoredSuggestedAction;
  evidence: {
    claimId: string;
    why: string;
    /**
     * The claim itself, always from the application's own candidate. Source-span lookup for the claim is a hook for
     * the evidence service (claim_supports → source_spans); it is deliberately not duplicated here.
     */
    claim: {
      id: string;
      entityLabel: string;
      predicate: string;
      valueText: string;
      assertionStatus: string;
      verification: string;
    } | null;
  }[];
}

export interface MatchesView {
  /** False until `matchApplication` has run at least once. */
  ran: boolean;
  /** True when claims or requirements changed so that a re-run would produce different results. */
  stale: boolean;
  items: { requirement: RequirementRow; match: MatchItem | null }[];
  alignment: RequirementAlignment;
  coverage: KeywordCoverage | null;
  coverageSource: { documentId: string; title: string; kind: 'application' | 'master' } | null;
}

export interface CandidateContext {
  application: ApplicationRow;
  profile: typeof careerProfiles.$inferSelect | null;
  claims: {
    id: string;
    entityKey: string;
    entityLabel: string;
    predicate: string;
    valueText: string;
    assertionStatus: string;
    verification: string;
    matchedRequirementIds: string[];
    score: number;
  }[];
}

// ───────────────────────────── helpers ─────────────────────────────

function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const r = schema.safeParse(input);
  if (!r.success) {
    throw new DomainError(
      'validation_failed',
      'Some fields are not valid.',
      r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    );
  }
  return r.data;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Normalizes untrusted job text. Requirement spans are offsets into the result. */
export function normalizeJobText(raw: string): string {
  return (
    raw
      .normalize('NFC')
      .replace(/\r\n?/g, '\n')
      // biome-ignore lint/suspicious/noControlCharactersInRegex: strips control characters from untrusted text
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .replace(/[ \t]+$/gm, '')
      .replace(/\n{4,}/g, '\n\n\n')
      .trim()
  );
}

function canonicalizeUrl(finalUrl: string): string {
  const u = new URL(finalUrl);
  u.hash = '';
  for (const key of [...u.searchParams.keys()]) {
    if (/^(utm_|gclid$|fbclid$|ref$|source$|trk)/i.test(key)) u.searchParams.delete(key);
  }
  let s = u.toString();
  if (u.pathname !== '/' && s.endsWith('/') && !u.search) s = s.slice(0, -1);
  return s;
}

const cleanTitle = (s: string) => s.replace(/^#+\s*/, '').trim();

const YEARS = /(\d{1,2})\s*\+?\s*(?:years?|yrs?)\b/i;

export function entityKindFromKey(key: string): EntityKind | undefined {
  const prefix = key.split(':')[0]?.toLowerCase() ?? '';
  switch (prefix) {
    case 'exp':
    case 'employment':
    case 'job':
      return 'employment';
    case 'intern':
    case 'internship':
      return 'internship';
    case 'freelance':
    case 'contract':
      return 'freelance';
    case 'project':
    case 'proj':
    case 'personal':
      return 'personal_project';
    case 'academic':
    case 'research':
      return 'academic';
    case 'edu':
    case 'education':
      return 'education';
    case 'vol':
    case 'volunteer':
      return 'volunteer';
    case 'repo':
    case 'repository':
      return 'repository';
    case 'cert':
    case 'certification':
      return 'certification';
    default:
      return undefined;
  }
}

function parseStoredAction(raw: string): StoredSuggestedAction {
  try {
    const v = JSON.parse(raw) as StoredSuggestedAction;
    if (v && typeof v === 'object' && 'action' in v) return { ...v, placement: v.placement ?? null };
  } catch {
    /* legacy plain-string value */
  }
  return { action: (raw || null) as SuggestedAction | null, placement: null };
}

function describeFetchError(err: unknown): DomainError {
  if (err instanceof DomainError) return err;
  if (err instanceof UnsafeUrlError) return new DomainError('validation_failed', err.message);
  if (err instanceof SafeFetchError)
    return new DomainError('unavailable', err.message, undefined, err.code === 'timeout');
  return new DomainError('unavailable', 'The job page could not be fetched.', undefined, true);
}

// ───────────────────────────── service ─────────────────────────────

export function createJobService(db: Db, deps: JobServiceDeps = {}) {
  const fetchPage =
    deps.fetchPage ??
    (async (url: string): Promise<FetchedPage> => {
      const res = await safeFetch(url, { ...deps.fetchOptions });
      return { finalUrl: res.finalUrl, status: res.status, contentType: res.contentType, body: res.text() };
    });

  // ── loading / authorization ──

  async function loadJob(tx: DbOrTx, actor: Actor, jobId: string): Promise<JobRow> {
    if (!z.uuid().safeParse(jobId).success) throw new DomainError('not_found', 'Job not found.');
    const [row] = await tx
      .select()
      .from(jobs)
      .where(and(eq(jobs.id, jobId), eq(jobs.workspaceId, actor.workspaceId)));
    if (!row) throw new DomainError('not_found', 'Job not found.');
    return row;
  }

  /**
   * A job posting belongs to the workspace, but a token limited to some candidates may only reach a job that is linked
   * to one of those candidates (an application or a radar set) or that is not linked to any candidate yet.
   */
  async function visibleJobIds(tx: DbOrTx, actor: Actor, jobIds: string[]): Promise<Set<string>> {
    if (actor.candidateScope === null || jobIds.length === 0) return new Set(jobIds);
    const [apps, radar] = await Promise.all([
      tx
        .select({ jobId: applications.jobId, candidateId: applications.candidateId })
        .from(applications)
        .where(inArray(applications.jobId, jobIds)),
      tx
        .select({ jobId: radarSetJobs.jobId, candidateId: radarSetJobs.candidateId })
        .from(radarSetJobs)
        .where(inArray(radarSetJobs.jobId, jobIds)),
    ]);
    const links = [...apps, ...radar];
    return new Set(
      jobIds.filter((id) => {
        const mine = links.filter((l) => l.jobId === id);
        return mine.length === 0 || mine.some((l) => candidateInScope(actor, l.candidateId));
      }),
    );
  }

  async function assertJobVisible(tx: DbOrTx, actor: Actor, jobId: string) {
    if (!(await visibleJobIds(tx, actor, [jobId])).has(jobId))
      throw new DomainError('not_found', 'Job not found.');
  }

  async function loadRequirement(tx: DbOrTx, actor: Actor, id: string) {
    if (!z.uuid().safeParse(id).success) throw new DomainError('not_found', 'Requirement not found.');
    const [row] = await tx
      .select({ req: requirements, snap: jobSnapshots })
      .from(requirements)
      .innerJoin(jobSnapshots, eq(jobSnapshots.id, requirements.jobSnapshotId))
      .where(and(eq(requirements.id, id), eq(requirements.workspaceId, actor.workspaceId)));
    if (!row) throw new DomainError('not_found', 'Requirement not found.');
    await assertJobVisible(tx, actor, row.snap.jobId).catch(() => {
      throw new DomainError('not_found', 'Requirement not found.');
    });
    return row;
  }

  async function loadApplication(tx: DbOrTx, actor: Actor, id: string): Promise<ApplicationRow> {
    if (!z.uuid().safeParse(id).success) throw new DomainError('not_found', 'Application not found.');
    const [row] = await tx
      .select()
      .from(applications)
      .where(and(eq(applications.id, id), eq(applications.workspaceId, actor.workspaceId)));
    if (!row || !candidateInScope(actor, row.candidateId))
      throw new DomainError('not_found', 'Application not found.');
    return row;
  }

  // ── job creation ──

  /** Inserts an immutable snapshot, its extracted requirements and page-derived company research. */
  async function insertSnapshot(
    tx: DbOrTx,
    actor: Actor,
    jobId: string,
    snap: {
      inputKind: 'url' | 'paste';
      sourceUrl: string | null;
      pageTitle: string | null;
      rawText: string;
      normalizedText: string;
      textHash: string;
    },
    extraction: HeuristicExtraction,
  ) {
    const meta: RequirementMeta[] = extraction.requirements.map((r) => ({
      start: r.span.start,
      end: r.span.end,
      yearsRequired: r.yearsRequired,
      termIds: r.termIds,
    }));
    const [snapshot] = await tx
      .insert(jobSnapshots)
      .values({
        workspaceId: actor.workspaceId,
        jobId,
        inputKind: snap.inputKind,
        sourceUrl: snap.sourceUrl,
        pageTitle: snap.pageTitle,
        retrievalStatus: 'ok',
        rawText: snap.rawText,
        normalizedText: snap.normalizedText,
        textHash: snap.textHash,
        extracted: {
          method: extraction.method,
          version: extraction.version,
          taxonomyVersion: extraction.taxonomyVersion,
          fields: extraction.fields,
          sections: extraction.sections,
          requirementMeta: meta,
        },
      })
      .returning();
    if (extraction.requirements.length) {
      await tx.insert(requirements).values(
        extraction.requirements.map((r, position) => ({
          workspaceId: actor.workspaceId,
          jobSnapshotId: snapshot!.id,
          phrase: r.phrase,
          canonical: r.canonical,
          priority: r.priority,
          type: r.type,
          weight: r.weight,
          priorityEvidence: r.priorityEvidence,
          spanStart: r.span.start,
          spanEnd: r.span.end,
          position,
        })),
      );
    }
    // Company research from the job page itself: the employer's own "about" text. No crawling beyond this page.
    // AI enrichment of company context is an M3 seam; it must read these rows and add `inference` rows, never rewrite them.
    const about = extraction.sections.find((s) => s.kind === 'about');
    if (about) {
      const body = snap.normalizedText.slice(about.start, about.end);
      const lines = body.split('\n');
      const excerpt = (about.heading ? lines.slice(1) : lines).join('\n').trim().slice(0, 2000);
      if (excerpt) {
        await tx.insert(companyResearch).values({
          workspaceId: actor.workspaceId,
          jobId,
          url: snap.sourceUrl ?? `snapshot:${snapshot!.id}`,
          pageTitle: snap.pageTitle,
          excerpt,
          sourceType: 'employer_stated',
          fetchedAt: snapshot!.fetchedAt,
        });
      }
    }
    return snapshot!;
  }

  async function view(tx: DbOrTx, actor: Actor, jobId: string, snapshotId?: string): Promise<JobView> {
    const job = await loadJob(tx, actor, jobId);
    const snapId = snapshotId ?? job.currentSnapshotId;
    if (!snapId) throw new DomainError('not_found', 'Job has no snapshot.');
    const [snapshot] = await tx
      .select()
      .from(jobSnapshots)
      .where(and(eq(jobSnapshots.id, snapId), eq(jobSnapshots.jobId, job.id)));
    if (!snapshot) throw new DomainError('not_found', 'Job snapshot not found.');
    const [reqs, research, snaps] = await Promise.all([
      tx
        .select()
        .from(requirements)
        .where(eq(requirements.jobSnapshotId, snapshot.id))
        .orderBy(asc(requirements.position), asc(requirements.createdAt)),
      tx
        .select()
        .from(companyResearch)
        .where(eq(companyResearch.jobId, job.id))
        .orderBy(asc(companyResearch.createdAt)),
      tx
        .select({
          id: jobSnapshots.id,
          fetchedAt: jobSnapshots.fetchedAt,
          textHash: jobSnapshots.textHash,
          inputKind: jobSnapshots.inputKind,
        })
        .from(jobSnapshots)
        .where(eq(jobSnapshots.jobId, job.id))
        .orderBy(desc(jobSnapshots.createdAt)),
    ]);
    return { job, snapshot, requirements: reqs, companyResearch: research, snapshots: snaps };
  }

  async function createFromText(actor: Actor, input: z.input<typeof JobTextInput>) {
    requireWriteOrAnyScope(actor, JOB_CREATE_SCOPES);
    const data = parse(JobTextInput, input);
    const normalized = normalizeJobText(data.text);
    if (!normalized) throw new DomainError('validation_failed', 'Paste the job posting text.');
    if (normalized.length > MAX_JOB_TEXT_CHARS) {
      throw new DomainError(
        'payload_too_large',
        `The job text is longer than ${MAX_JOB_TEXT_CHARS.toLocaleString('en-GB')} characters.`,
      );
    }
    return persistNewJob(actor, {
      inputKind: 'paste',
      sourceUrl: null,
      canonicalUrl: null,
      pageTitle: null,
      rawText: data.text,
      normalized,
      overrides: data,
    });
  }

  async function persistNewJob(
    actor: Actor,
    p: {
      inputKind: 'url' | 'paste';
      sourceUrl: string | null;
      canonicalUrl: string | null;
      pageTitle: string | null;
      rawText: string;
      normalized: string;
      overrides: { title?: string; company?: string; location?: string };
    },
  ): Promise<JobView> {
    const textHash = sha256(p.normalized);
    const extraction = extractRequirementsHeuristic(p.normalized);
    const f = extraction.fields;
    const title = p.overrides.title || cleanTitle(f.title?.value ?? '') || p.pageTitle || '';
    const company = p.overrides.company || f.employer?.value || '';
    const location = p.overrides.location || f.location?.value || null;
    const jobId = await db.transaction(async (tx) => {
      // Same URL already imported: reuse the job; identical content reuses the snapshot, changed content adds a new one.
      let job: JobRow | undefined;
      if (p.canonicalUrl) {
        [job] = await tx
          .select()
          .from(jobs)
          .where(and(eq(jobs.workspaceId, actor.workspaceId), eq(jobs.canonicalUrl, p.canonicalUrl)))
          .limit(1);
      }
      if (job) {
        const [existing] = await tx
          .select({ id: jobSnapshots.id })
          .from(jobSnapshots)
          .where(and(eq(jobSnapshots.jobId, job.id), eq(jobSnapshots.textHash, textHash)))
          .orderBy(desc(jobSnapshots.createdAt))
          .limit(1);
        if (existing) {
          if (job.currentSnapshotId !== existing.id) {
            await tx
              .update(jobs)
              .set({ currentSnapshotId: existing.id, updatedAt: new Date() })
              .where(eq(jobs.id, job.id));
          }
          return job.id;
        }
      } else {
        [job] = await tx
          .insert(jobs)
          .values({ workspaceId: actor.workspaceId, canonicalUrl: p.canonicalUrl, title, company, location })
          .returning();
      }
      const snapshot = await insertSnapshot(
        tx,
        actor,
        job!.id,
        {
          inputKind: p.inputKind,
          sourceUrl: p.sourceUrl,
          pageTitle: p.pageTitle,
          rawText: p.rawText,
          normalizedText: p.normalized,
          textHash,
        },
        extraction,
      );
      await tx
        .update(jobs)
        .set({
          currentSnapshotId: snapshot.id,
          title: title || job!.title,
          company: company || job!.company,
          location: location ?? job!.location,
          updatedAt: new Date(),
        })
        .where(eq(jobs.id, job!.id));
      await audit(tx, actor, 'job.import', { type: 'job', id: job!.id }, 'ok', { inputKind: p.inputKind });
      return job!.id;
    });
    return view(db, actor, jobId);
  }

  async function createFromUrl(actor: Actor, input: z.input<typeof JobUrlInput>) {
    requireWriteOrAnyScope(actor, JOB_CREATE_SCOPES);
    const { url } = parse(JobUrlInput, input);
    let page: FetchedPage;
    try {
      const safe = assertSafeUrl(url);
      page = await fetchPage(safe.href);
    } catch (err) {
      throw describeFetchError(err);
    }
    if (page.status < 200 || page.status >= 300) {
      throw new DomainError(
        'unavailable',
        `The job page returned HTTP ${page.status}. Paste the text instead.`,
      );
    }
    // Job pages are untrusted: keep only readable text. Nothing from the page is executed or stored as markup.
    const isHtml = /html/i.test(page.contentType);
    const readable = isHtml ? htmlToReadableText(page.body) : { title: undefined, text: page.body };
    const normalized = normalizeJobText(readable.text).slice(0, MAX_JOB_TEXT_CHARS);
    if (!normalized) {
      throw new DomainError(
        'unavailable',
        'No readable job text was found on that page. Paste the text instead.',
      );
    }
    let canonicalUrl: string;
    try {
      canonicalUrl = canonicalizeUrl(page.finalUrl);
    } catch {
      throw new DomainError('unavailable', 'The job page returned an invalid address.');
    }
    return persistNewJob(actor, {
      inputKind: 'url',
      sourceUrl: canonicalUrl,
      canonicalUrl,
      pageTitle: readable.title?.slice(0, 240) ?? null,
      rawText: normalized,
      normalized,
      overrides: {},
    });
  }

  // ── requirement editing ──

  async function invalidateMatches(tx: DbOrTx, requirementId: string) {
    await tx.delete(matches).where(eq(matches.requirementId, requirementId));
  }

  // ── matching core ──

  interface Computed {
    app: ApplicationRow;
    reqs: RequirementRow[];
    claimsById: Map<string, typeof evidenceClaims.$inferSelect>;
    rows: { requirement: RequirementRow; result: MatchResult; hash: string }[];
    profile: typeof careerProfiles.$inferSelect | null;
  }

  async function compute(
    tx: DbOrTx,
    actor: Actor,
    appId: string,
    confirmedAbsent: ReadonlySet<string> = new Set(),
  ): Promise<Computed> {
    const app = await loadApplication(tx, actor, appId);
    const [job] = await tx.select().from(jobs).where(eq(jobs.id, app.jobId));
    const snapshotId = app.jobSnapshotId ?? job?.currentSnapshotId;
    if (!snapshotId) throw new DomainError('not_found', 'Job snapshot not found.');
    const [snapshot] = await tx.select().from(jobSnapshots).where(eq(jobSnapshots.id, snapshotId));
    const reqs = await tx
      .select()
      .from(requirements)
      .where(eq(requirements.jobSnapshotId, snapshotId))
      .orderBy(asc(requirements.position), asc(requirements.createdAt));
    const [profile] = app.primaryProfileId
      ? await tx
          .select()
          .from(careerProfiles)
          .where(
            and(eq(careerProfiles.id, app.primaryProfileId), eq(careerProfiles.candidateId, app.candidateId)),
          )
      : [];
    const hidden = new Set(profile?.hiddenClaimIds ?? []);
    // A03: claims are read strictly by the application's own candidate id.
    const claimRows = await tx
      .select()
      .from(evidenceClaims)
      .where(
        and(
          eq(evidenceClaims.candidateId, app.candidateId),
          eq(evidenceClaims.workspaceId, app.workspaceId),
          notInArray(evidenceClaims.assertionStatus, ['rejected', 'superseded']),
        ),
      )
      .orderBy(asc(evidenceClaims.createdAt), asc(evidenceClaims.id));
    // The same role/fact can exist twice (Profile entry + imported resume): grade against one merged entry.
    const twins = await loadTwinIndex(tx, app.candidateId, app.workspaceId);
    const usableRows = claimRows.filter((c) => {
      if (hidden.has(c.id)) return false;
      const primary = twins.primaryOf.get(c.id);
      return !primary || hidden.has(primary);
    });
    const matchClaims: MatchClaim[] = usableRows.map((c) => ({
      id: c.id,
      predicate: c.predicate,
      valueText: c.valueText,
      entityLabel: c.entityLabel,
      assertionStatus: c.assertionStatus as MatchClaim['assertionStatus'],
      verification: c.verification as MatchClaim['verification'],
      entityKind: entityKindFromKey(c.entityKey),
    }));
    const meta = (
      (snapshot?.extracted as { requirementMeta?: RequirementMeta[] } | undefined)?.requirementMeta ?? []
    ).reduce((m, r) => m.set(`${r.start}:${r.end}`, r), new Map<string, RequirementMeta>());
    const rows = reqs.map((requirement) => {
      const m =
        requirement.spanStart !== null
          ? meta.get(`${requirement.spanStart}:${requirement.spanEnd}`)
          : undefined;
      const yearsRequired = m ? m.yearsRequired : Number(YEARS.exec(requirement.phrase)?.[1] ?? 0) || null;
      const absent = confirmedAbsent.has(requirement.id);
      const input = {
        phrase: requirement.phrase,
        canonical: requirement.canonical,
        type: requirement.type as RequirementType,
        termIds: m?.termIds,
        yearsRequired,
      };
      const result = matchRequirement(input, matchClaims, { confirmedAbsent: absent });
      const hash = sha256(JSON.stringify([input, absent, result]));
      return { requirement, result, hash };
    });
    return {
      app,
      reqs,
      claimsById: new Map(usableRows.map((c) => [c.id, c])),
      rows,
      profile: profile ?? null,
    };
  }

  const encodeAction = (r: MatchResult): string =>
    JSON.stringify({
      action: r.suggestedAction,
      ...(r.suggestedQuestion && { question: r.suggestedQuestion }),
      placement: r.placement,
    });

  async function coverageDocument(tx: DbOrTx, app: ApplicationRow) {
    const [appDoc] = await tx
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.candidateId, app.candidateId),
          eq(documents.applicationId, app.id),
          eq(documents.kind, 'resume'),
        ),
      )
      .orderBy(desc(documents.updatedAt))
      .limit(1);
    const [master] = appDoc
      ? []
      : await tx
          .select()
          .from(documents)
          .where(
            and(
              eq(documents.candidateId, app.candidateId),
              eq(documents.kind, 'resume'),
              isNull(documents.applicationId),
            ),
          )
          .orderBy(desc(documents.isMaster), desc(documents.updatedAt))
          .limit(1);
    const row = appDoc ?? master;
    if (!row) return null;
    const parsed = AnyDocument.safeParse(row.draft);
    if (!parsed.success || parsed.data.kind !== 'resume') return null;
    return {
      id: row.id,
      title: row.title,
      text: renderPlainText(parsed.data),
      kind: (appDoc ? 'application' : 'master') as 'application' | 'master',
    };
  }

  // ── public API ──

  const service = {
    createFromText,
    createFromUrl,

    async list(actor: Actor) {
      const rows = await db
        .select()
        .from(jobs)
        .where(eq(jobs.workspaceId, actor.workspaceId))
        .orderBy(desc(jobs.updatedAt));
      const visible = await visibleJobIds(
        db,
        actor,
        rows.map((r) => r.id),
      );
      return rows.filter((r) => visible.has(r.id));
    },

    /** A job with its current (or a chosen) immutable snapshot, requirements and company research. */
    get: async (actor: Actor, jobId: string, opts: { snapshotId?: string } = {}) => {
      if (z.uuid().safeParse(jobId).success) await assertJobVisible(db, actor, jobId);
      return view(db, actor, jobId, opts.snapshotId);
    },

    async updateRequirement(actor: Actor, requirementId: string, input: z.input<typeof RequirementPatch>) {
      requireWriteOrScope(actor, 'applications:write');
      const patch = parse(RequirementPatch, input);
      const { req } = await loadRequirement(db, actor, requirementId);
      const set: Partial<typeof requirements.$inferInsert> = {};
      let semanticChange = false;
      if (patch.phrase !== undefined && patch.phrase !== req.phrase) {
        set.phrase = patch.phrase;
        // An edited phrase is no longer an exact span of the posting.
        set.spanStart = null;
        set.spanEnd = null;
        if (patch.canonical === undefined) set.canonical = canonicalize(patch.phrase).canonical.slice(0, 200);
        semanticChange = true;
      }
      if (patch.canonical !== undefined && patch.canonical !== req.canonical) {
        set.canonical = patch.canonical;
        semanticChange = true;
      }
      if (patch.type !== undefined && patch.type !== req.type) {
        set.type = patch.type;
        semanticChange = true;
      }
      if (patch.priority !== undefined && patch.priority !== req.priority) {
        set.priority = patch.priority;
        set.weight = DEFAULT_PRIORITY_WEIGHT[patch.priority];
        set.priorityEvidence = 'user override';
      }
      if (patch.overrideReason !== undefined) set.overrideReason = patch.overrideReason;
      if (Object.keys(set).length === 0) return req;
      return db.transaction(async (tx) => {
        const [row] = await tx.update(requirements).set(set).where(eq(requirements.id, req.id)).returning();
        if (semanticChange) await invalidateMatches(tx, req.id);
        await audit(tx, actor, 'requirement.update', { type: 'requirement', id: req.id });
        return row!;
      });
    },

    async addRequirement(actor: Actor, jobId: string, input: z.input<typeof RequirementInput>) {
      requireWriteOrScope(actor, 'applications:write');
      const data = parse(RequirementInput, input);
      if (z.uuid().safeParse(jobId).success) await assertJobVisible(db, actor, jobId);
      const v = await view(db, actor, jobId);
      const idx = v.snapshot.normalizedText.indexOf(data.phrase);
      const position = v.requirements.reduce((m, r) => Math.max(m, r.position), -1) + 1;
      return db.transaction(async (tx) => {
        const [row] = await tx
          .insert(requirements)
          .values({
            workspaceId: actor.workspaceId,
            jobSnapshotId: v.snapshot.id,
            phrase: data.phrase,
            canonical: data.canonical ?? canonicalize(data.phrase).canonical.slice(0, 200),
            priority: data.priority,
            type: data.type,
            weight: DEFAULT_PRIORITY_WEIGHT[data.priority],
            priorityEvidence: 'user added',
            spanStart: idx >= 0 ? idx : null,
            spanEnd: idx >= 0 ? idx + data.phrase.length : null,
            position,
          })
          .returning();
        await audit(tx, actor, 'requirement.add', { type: 'requirement', id: row!.id });
        return row!;
      });
    },

    async deleteRequirement(actor: Actor, requirementId: string) {
      requireWriteOrScope(actor, 'applications:write');
      const { req } = await loadRequirement(db, actor, requirementId);
      await db.transaction(async (tx) => {
        await tx.delete(requirements).where(eq(requirements.id, req.id));
        await audit(tx, actor, 'requirement.delete', { type: 'requirement', id: req.id });
      });
    },

    /**
     * A note the user pasted about the company. Stored as `external_report` with a `note:` pseudo-URL (or the URL they
     * give, which is stored but never fetched).
     */
    async addCompanyNote(actor: Actor, jobId: string, input: z.input<typeof CompanyNoteInput>) {
      requireWriteOrScope(actor, 'applications:write');
      const data = parse(CompanyNoteInput, input);
      if (z.uuid().safeParse(jobId).success) await assertJobVisible(db, actor, jobId);
      const job = await loadJob(db, actor, jobId);
      let url = `note:${job.id}`;
      if (data.url) {
        try {
          url = assertSafeUrl(data.url).href;
        } catch (err) {
          throw describeFetchError(err);
        }
      }
      const [row] = await db
        .insert(companyResearch)
        .values({
          workspaceId: actor.workspaceId,
          jobId: job.id,
          url,
          pageTitle: 'User-pasted note',
          excerpt: data.note,
          sourceType: 'external_report',
          fetchedAt: new Date(),
        })
        .returning();
      await audit(db, actor, 'company_research.note', { type: 'job', id: job.id });
      return row!;
    },

    // ── applications ──

    async createApplication(actor: Actor, input: z.input<typeof CreateApplicationInput>) {
      requireWriteOrAnyScope(actor, JOB_CREATE_SCOPES);
      const data = parse(CreateApplicationInput, input);
      await loadCandidate(db, actor, data.candidateId);
      const sources = [data.jobId, data.text?.trim() || undefined, data.url].filter(
        (v) => v !== undefined,
      ).length;
      if (sources !== 1) {
        throw new DomainError(
          'validation_failed',
          'Provide exactly one of: an existing job, pasted job text, or a job URL.',
        );
      }

      let profileId: string | null = null;
      const profiles = await db
        .select()
        .from(careerProfiles)
        .where(and(eq(careerProfiles.candidateId, data.candidateId), eq(careerProfiles.archived, false)))
        .orderBy(desc(careerProfiles.isDefault), asc(careerProfiles.title));
      if (data.profileId) {
        const p = profiles.find((x) => x.id === data.profileId);
        if (!p) throw new DomainError('not_found', 'Career profile not found for this candidate.');
        profileId = p.id;
      } else {
        profileId = profiles[0]?.id ?? null;
      }

      let jobView: JobView;
      if (data.jobId) {
        await assertJobVisible(db, actor, data.jobId);
        jobView = await view(db, actor, data.jobId);
      } else if (data.url) jobView = await createFromUrl(actor, { url: data.url });
      else
        jobView = await createFromText(actor, {
          text: data.text!,
          title: data.title,
          company: data.company,
          location: data.location,
        });

      return db.transaction(async (tx) => {
        const [row] = await tx
          .insert(applications)
          .values({
            workspaceId: actor.workspaceId,
            candidateId: data.candidateId,
            jobId: jobView.job.id,
            jobSnapshotId: jobView.snapshot.id,
            primaryProfileId: profileId,
            status: 'saved',
            notes: data.notes,
          })
          .returning();
        await audit(tx, actor, 'application.create', { type: 'application', id: row!.id });
        return row!;
      });
    },

    async listApplications(actor: Actor, opts: { candidateId?: string } = {}) {
      if (opts.candidateId) await loadCandidate(db, actor, opts.candidateId);
      const rows = await db
        .select({
          id: applications.id,
          candidateId: applications.candidateId,
          jobId: applications.jobId,
          status: applications.status,
          primaryProfileId: applications.primaryProfileId,
          profileTitle: careerProfiles.title,
          jobTitle: jobs.title,
          company: jobs.company,
          location: jobs.location,
          createdAt: applications.createdAt,
          updatedAt: applications.updatedAt,
        })
        .from(applications)
        .innerJoin(jobs, eq(jobs.id, applications.jobId))
        .leftJoin(careerProfiles, eq(careerProfiles.id, applications.primaryProfileId))
        .where(
          and(
            eq(applications.workspaceId, actor.workspaceId),
            ...(opts.candidateId ? [eq(applications.candidateId, opts.candidateId)] : []),
          ),
        )
        .orderBy(desc(applications.updatedAt));
      return rows.filter((r) => candidateInScope(actor, r.candidateId));
    },

    getApplication: (actor: Actor, id: string) => loadApplication(db, actor, id),

    async setApplicationStatus(actor: Actor, id: string, input: z.input<typeof ApplicationStatusInput>) {
      requireWriteOrAnyScope(actor, ['applications:write', 'approve']);
      const data = parse(ApplicationStatusInput, input);
      const cur = await loadApplication(db, actor, id);
      const [row] = await db
        .update(applications)
        .set({
          status: data.status,
          ...(data.status === 'applied' && !cur.appliedAt && { appliedAt: new Date() }),
          revision: cur.revision + 1,
          updatedAt: new Date(),
        })
        .where(and(eq(applications.id, id), eq(applications.revision, data.revision)))
        .returning();
      if (!row)
        throw new DomainError('stale_revision', 'This application was changed elsewhere. Reload and retry.');
      await audit(db, actor, 'application.status', { type: 'application', id }, 'ok', {
        status: data.status,
      });
      return row;
    },

    /** Sets when the candidate sent the application, without touching its status (it may be further along). */
    async setAppliedAt(actor: Actor, id: string, appliedAt: Date) {
      requireWriteOrAnyScope(actor, ['applications:write', 'approve']);
      const cur = await loadApplication(db, actor, id);
      const [row] = await db
        .update(applications)
        .set({ appliedAt, revision: cur.revision + 1, updatedAt: new Date() })
        .where(and(eq(applications.id, id), eq(applications.revision, cur.revision)))
        .returning();
      if (!row)
        throw new DomainError('stale_revision', 'This application was changed elsewhere. Reload and retry.');
      await audit(db, actor, 'application.applied_at', { type: 'application', id }, 'ok');
      return row;
    },

    // ── matching ──

    /**
     * Grades every requirement of the application's job snapshot against that candidate's claims only, and persists
     * the result. Idempotent: unchanged rows keep their id and review status; changed rows are updated in place.
     * `confirmedAbsentRequirementIds` is the ONLY way a requirement becomes `missing` (the candidate confirmed it).
     */
    async matchApplication(
      actor: Actor,
      id: string,
      opts: { confirmedAbsentRequirementIds?: string[]; unconfirmAbsentRequirementIds?: string[] } = {},
    ) {
      requireWriteOrScope(actor, 'applications:write');
      const app = await loadApplication(db, actor, id);
      const existing = await db.select().from(matches).where(eq(matches.applicationId, app.id));
      // A stored `missing` is a candidate-confirmed absence and survives re-runs unless explicitly withdrawn.
      const absent = new Set([
        ...existing.filter((m) => m.grade === 'missing').map((m) => m.requirementId),
        ...(opts.confirmedAbsentRequirementIds ?? []),
      ]);
      for (const r of opts.unconfirmAbsentRequirementIds ?? []) absent.delete(r);
      const c = await compute(db, actor, id, absent);
      const byReq = new Map(existing.map((m) => [m.requirementId, m]));
      let created = 0;
      let updated = 0;
      let unchanged = 0;
      await db.transaction(async (tx) => {
        for (const { requirement, result, hash } of c.rows) {
          const cur = byReq.get(requirement.id);
          const values = {
            grade: result.grade,
            keywordState: result.keywordState,
            evidence: result.evidence,
            rationale: result.rationale,
            suggestedAction: encodeAction(result),
            contextHash: hash,
          };
          if (!cur) {
            await tx.insert(matches).values({
              workspaceId: c.app.workspaceId,
              candidateId: c.app.candidateId,
              applicationId: c.app.id,
              requirementId: requirement.id,
              ...values,
            });
            created++;
          } else if (cur.contextHash !== hash) {
            await tx
              .update(matches)
              .set({ ...values, reviewStatus: 'proposed' })
              .where(eq(matches.id, cur.id));
            updated++;
          } else {
            unchanged++;
          }
        }
        const live = new Set(c.rows.map((r) => r.requirement.id));
        const orphans = existing.filter((m) => !live.has(m.requirementId)).map((m) => m.id);
        if (orphans.length) await tx.delete(matches).where(inArray(matches.id, orphans));
        await audit(tx, actor, 'application.match', { type: 'application', id: c.app.id }, 'ok', {
          created,
          updated,
          unchanged,
        });
      });
      return { matched: c.rows.length, created, updated, unchanged };
    },

    /** Stored matches plus alignment and keyword-coverage diagnostics. Never a probability or an ATS score. */
    async getMatches(actor: Actor, id: string): Promise<MatchesView> {
      // Absent-confirmations are not persisted separately, so staleness is judged against stored grades of `missing`.
      const stored = await (async () => {
        const app = await loadApplication(db, actor, id);
        return db.select().from(matches).where(eq(matches.applicationId, app.id));
      })();
      const absent = new Set(stored.filter((m) => m.grade === 'missing').map((m) => m.requirementId));
      const c = await compute(db, actor, id, absent);
      const byReq = new Map(stored.map((m) => [m.requirementId, m]));
      const ran = stored.length > 0;
      const stale =
        ran &&
        (c.rows.some((r) => byReq.get(r.requirement.id)?.contextHash !== r.hash) ||
          stored.some((m) => !c.rows.some((r) => r.requirement.id === m.requirementId)));

      // Evidence ids come from stored rows; claims are re-read through the application's own candidate only.
      const evidenceIds = [
        ...new Set(
          stored.flatMap((m) => ((m.evidence ?? []) as { claimId: string }[]).map((e) => e.claimId)),
        ),
      ];
      const claimRows = evidenceIds.length
        ? await db
            .select()
            .from(evidenceClaims)
            .where(
              and(eq(evidenceClaims.candidateId, c.app.candidateId), inArray(evidenceClaims.id, evidenceIds)),
            )
        : [];
      const claimById = new Map(claimRows.map((r) => [r.id, r]));

      const items = c.reqs.map((requirement) => {
        const m = byReq.get(requirement.id);
        if (!m) return { requirement, match: null };
        const match: MatchItem = {
          id: m.id,
          grade: m.grade as MatchGrade,
          keywordState: m.keywordState,
          rationale: m.rationale,
          reviewStatus: m.reviewStatus,
          suggestedAction: parseStoredAction(m.suggestedAction),
          evidence: ((m.evidence ?? []) as { claimId: string; why: string }[]).map((e) => {
            const cl = claimById.get(e.claimId);
            return {
              claimId: e.claimId,
              why: e.why,
              claim: cl
                ? {
                    id: cl.id,
                    entityLabel: cl.entityLabel,
                    predicate: cl.predicate,
                    valueText: cl.valueText,
                    assertionStatus: cl.assertionStatus,
                    verification: cl.verification,
                  }
                : null,
            };
          }),
        };
        return { requirement, match };
      });

      const alignmentItems: AlignmentItem[] = items.map(({ requirement, match }) => ({
        requirementId: requirement.id,
        grade: match?.grade ?? 'unknown',
        weight: requirement.weight as 1 | 2 | 3,
        priority: requirement.priority as AlignmentItem['priority'],
        type: requirement.type as RequirementType,
      }));
      const alignment = computeRequirementAlignment(alignmentItems);

      const doc = ran ? await coverageDocument(db, c.app) : null;
      const coverage = doc
        ? computeKeywordCoverage({
            documentText: doc.text,
            requirements: items
              .filter(({ requirement }) => requirement.type !== 'logistics')
              .map(
                ({ requirement, match }): CoverageRequirement => ({
                  requirementId: requirement.id,
                  canonical: requirement.canonical,
                  phrase: requirement.phrase,
                  weight: requirement.weight as 1 | 2 | 3,
                  grade: match?.grade ?? 'unknown',
                }),
              ),
          })
        : null;
      return {
        ran,
        stale,
        items,
        alignment,
        coverage,
        coverageSource: doc ? { documentId: doc.id, title: doc.title, kind: doc.kind } : null,
      };
    },

    /**
     * The claims and profile relevant to an application: confirmed, usable claims of this candidate (minus claims the
     * profile hides), ranked by the weight of the requirements they evidence. Feeds later AI steps; model output never
     * widens this set.
     */
    async candidateContext(
      actor: Actor,
      id: string,
      opts: { limit?: number } = {},
    ): Promise<CandidateContext> {
      const c = await compute(db, actor, id);
      const scoreByClaim = new Map<string, { score: number; reqs: string[] }>();
      for (const { requirement, result } of c.rows) {
        if (result.grade !== 'direct' && result.grade !== 'transferable' && result.grade !== 'partial')
          continue;
        const credit = result.grade === 'direct' ? 1 : result.grade === 'transferable' ? 0.65 : 0.35;
        for (const e of result.evidence) {
          const cur = scoreByClaim.get(e.claimId) ?? { score: 0, reqs: [] };
          cur.score += requirement.weight * credit;
          cur.reqs.push(requirement.id);
          scoreByClaim.set(e.claimId, cur);
        }
      }
      const claims = [...c.claimsById.values()]
        .filter((cl) =>
          isClaimUsableAsAssertion({
            assertionStatus: cl.assertionStatus as never,
            verification: cl.verification as never,
          }),
        )
        .map((cl) => {
          const s = scoreByClaim.get(cl.id);
          return {
            id: cl.id,
            entityKey: cl.entityKey,
            entityLabel: cl.entityLabel,
            predicate: cl.predicate,
            valueText: cl.valueText,
            assertionStatus: cl.assertionStatus,
            verification: cl.verification,
            matchedRequirementIds: s?.reqs ?? [],
            score: Math.round((s?.score ?? 0) * 1000) / 1000,
          };
        })
        .sort(
          (a, b) => b.score - a.score || a.entityKey.localeCompare(b.entityKey) || a.id.localeCompare(b.id),
        )
        .slice(0, opts.limit ?? 200);
      return { application: c.app, profile: c.profile, claims };
    },
  };
  return service;
}

export type JobService = ReturnType<typeof createJobService>;
