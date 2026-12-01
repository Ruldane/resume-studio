import { createHash } from 'node:crypto';
import {
  applications,
  careerProfiles,
  type Db,
  type DbOrTx,
  evidenceClaims,
  jobSnapshots,
  jobs,
  radarSetJobs,
  radarSets,
  requirements,
} from '@resume-studio/db';
import { DomainError } from '@resume-studio/domain';
import {
  analyzeRadar,
  type MatchClaim,
  RADAR_DEFAULTS,
  RADAR_MAX_JOBS,
  RADAR_METRIC_VERSION,
  type RadarAnalysis,
  type RadarJobInput,
  REQUIREMENT_HEURISTIC_VERSION,
  TAXONOMY_VERSION,
} from '@resume-studio/intelligence';
import { and, asc, desc, eq, inArray, notInArray } from 'drizzle-orm';
import { z } from 'zod';
import { type Actor, candidateInScope, requireWriteOrScope } from './actor';
import { audit } from './audit';
import { loadCandidate } from './candidates';
import { entityKindFromKey, type JobService, normalizeJobText } from './jobs';

// ───────────────────────────── contracts ─────────────────────────────

export const RADAR_URL_CONCURRENCY = 3;
/** Postings pasted into one request are separated by a line holding only three or more dashes. */
const DELIMITER = /^[ \t]*-{3,}[ \t]*$/;
const MAX_ITEM_TEXT = 100_000;

export const RadarSetInput = z.object({
  candidateId: z.uuid(),
  profileId: z.uuid().nullable().optional(),
  name: z.string().trim().min(1).max(120),
});
export const RadarSetPatch = z.object({
  name: z.string().trim().min(1).max(120),
  revision: z.number().int().positive().optional(),
});
export const RadarImportInput = z.object({
  mode: z.enum(['paste', 'urls']),
  text: z
    .string()
    .min(1)
    .max(MAX_ITEM_TEXT * 4),
});
export const RadarOptionsInput = z.object({
  strongThreshold: z.number().min(0.5).max(1).optional(),
  minMustHaves: z.number().int().min(1).max(20).optional(),
});
export const RadarCreateApplicationInput = z.object({
  profileId: z.uuid().optional(),
});

export type RadarImportItem = {
  index: number;
  label: string;
  status: 'added' | 'duplicate' | 'error';
  jobId?: string;
  title?: string;
  message?: string;
};
export type RadarImportResult = {
  items: RadarImportItem[];
  added: number;
  duplicates: number;
  failed: number;
  setSize: number;
  max: number;
};

export type RadarSetRow = typeof radarSets.$inferSelect;

export type RadarSetJobView = {
  jobId: string;
  snapshotId: string;
  title: string;
  company: string;
  location: string | null;
  sourceUrl: string | null;
  capturedAt: Date;
  applicationId: string | null;
  /** First characters of the posting text, for the "view the job text" disclosure. */
  excerpt: string;
};

// ───────────────────────────── pure helpers ─────────────────────────────

/** Splits pasted text into postings on `---` lines. Empty chunks are dropped. */
export function splitPostings(text: string): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (DELIMITER.test(line)) {
      out.push(cur.join('\n'));
      cur = [];
    } else cur.push(line);
  }
  out.push(cur.join('\n'));
  return out.map((c) => c.trim()).filter(Boolean);
}

/** One URL per non-empty line; duplicate lines are dropped. */
export function splitUrls(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    if (!line || seen.has(line)) continue;
    seen.add(line);
    out.push(line);
  }
  return out;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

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

function firstLine(text: string, max = 80): string {
  const line = text.split('\n').find((l) => l.trim()) ?? '';
  return line.trim().length > max ? `${line.trim().slice(0, max - 1)}…` : line.trim();
}

function errorMessage(err: unknown): string {
  if (err instanceof DomainError) return err.message;
  return 'This posting could not be imported.';
}

export type RadarAnalysisView = RadarAnalysis & {
  set: { id: string; name: string; candidateId: string; profileId: string | null };
  inputHash: string;
  cached: boolean;
  confirmedClaims: number;
  taxonomyVersion: string;
  extractionVersion: string;
  /** Capture date range of the analysed postings. */
  capturedFrom: string | null;
  capturedTo: string | null;
};

// ───────────────────────────── service ─────────────────────────────

export interface RadarServiceDeps {
  db: Db;
  jobs: JobService;
}

export function createRadarService({ db, jobs: jobService }: RadarServiceDeps) {
  const cache = new Map<string, { hash: string; value: RadarAnalysisView }>();

  async function loadSet(tx: DbOrTx, actor: Actor, id: string): Promise<RadarSetRow> {
    if (!z.uuid().safeParse(id).success) throw new DomainError('not_found', 'Radar set not found.');
    const [row] = await tx
      .select()
      .from(radarSets)
      .where(and(eq(radarSets.id, id), eq(radarSets.workspaceId, actor.workspaceId)));
    if (!row || !candidateInScope(actor, row.candidateId))
      throw new DomainError('not_found', 'Radar set not found.');
    return row;
  }

  async function setJobRows(tx: DbOrTx, setId: string) {
    return tx
      .select({
        link: radarSetJobs,
        title: jobs.title,
        company: jobs.company,
        location: jobs.location,
        sourceUrl: jobSnapshots.sourceUrl,
        capturedAt: jobSnapshots.fetchedAt,
        textHash: jobSnapshots.textHash,
        text: jobSnapshots.normalizedText,
      })
      .from(radarSetJobs)
      .innerJoin(jobs, eq(jobs.id, radarSetJobs.jobId))
      .innerJoin(jobSnapshots, eq(jobSnapshots.id, radarSetJobs.jobSnapshotId))
      .where(eq(radarSetJobs.setId, setId))
      .orderBy(asc(jobSnapshots.fetchedAt), asc(radarSetJobs.id));
  }

  async function applicationsByJob(tx: DbOrTx, candidateId: string, jobIds: string[]) {
    if (!jobIds.length) return new Map<string, string>();
    const rows = await tx
      .select({ id: applications.id, jobId: applications.jobId })
      .from(applications)
      .where(and(eq(applications.candidateId, candidateId), inArray(applications.jobId, jobIds)))
      .orderBy(asc(applications.createdAt));
    const m = new Map<string, string>();
    for (const r of rows) if (!m.has(r.jobId)) m.set(r.jobId, r.id);
    return m;
  }

  /** Deletes jobs that no application and no radar set refers to any more (their text is candidate-private). */
  async function collectOrphans(tx: DbOrTx, actor: Actor, jobIds: string[]) {
    if (!jobIds.length) return;
    const used = new Set<string>([
      ...(
        await tx
          .select({ id: applications.jobId })
          .from(applications)
          .where(inArray(applications.jobId, jobIds))
      ).map((r) => r.id),
      ...(
        await tx
          .select({ id: radarSetJobs.jobId })
          .from(radarSetJobs)
          .where(inArray(radarSetJobs.jobId, jobIds))
      ).map((r) => r.id),
    ]);
    const orphans = jobIds.filter((id) => !used.has(id));
    if (orphans.length) {
      await tx.delete(jobs).where(and(inArray(jobs.id, orphans), eq(jobs.workspaceId, actor.workspaceId)));
    }
  }

  async function importOne(
    actor: Actor,
    set: RadarSetRow,
    index: number,
    kind: 'paste' | 'url',
    value: string,
    state: { hashes: Set<string>; jobIds: Set<string> },
  ): Promise<RadarImportItem> {
    const label = kind === 'url' ? value : firstLine(value);
    try {
      if (state.jobIds.size >= RADAR_MAX_JOBS) {
        return {
          index,
          label,
          status: 'error',
          message: `This set already holds ${RADAR_MAX_JOBS} postings.`,
        };
      }
      if (kind === 'paste') {
        if (value.length > MAX_ITEM_TEXT) {
          return {
            index,
            label,
            status: 'error',
            message: 'This posting is longer than 100,000 characters.',
          };
        }
        const hash = sha256(normalizeJobText(value));
        if (state.hashes.has(hash))
          return { index, label, status: 'duplicate', message: 'Already in this set.' };
        // Reserve the hash before awaiting so concurrent identical items cannot both import.
        state.hashes.add(hash);
      }
      const view =
        kind === 'paste'
          ? await jobService.createFromText(actor, { text: value })
          : await jobService.createFromUrl(actor, { url: value });
      if (state.jobIds.has(view.job.id)) {
        return {
          index,
          label,
          status: 'duplicate',
          jobId: view.job.id,
          title: view.job.title,
          message: 'Already in this set.',
        };
      }
      if (state.jobIds.size >= RADAR_MAX_JOBS) {
        await collectOrphans(db, actor, [view.job.id]);
        return {
          index,
          label,
          status: 'error',
          message: `This set already holds ${RADAR_MAX_JOBS} postings.`,
        };
      }
      state.jobIds.add(view.job.id);
      state.hashes.add(view.snapshot.textHash);
      await db.insert(radarSetJobs).values({
        workspaceId: actor.workspaceId,
        candidateId: set.candidateId,
        setId: set.id,
        jobId: view.job.id,
        jobSnapshotId: view.snapshot.id,
      });
      return {
        index,
        label: label || view.job.title,
        status: 'added',
        jobId: view.job.id,
        title: view.job.title,
      };
    } catch (err) {
      return { index, label, status: 'error', message: errorMessage(err) };
    }
  }

  return {
    async list(actor: Actor, opts: { candidateId: string }) {
      await loadCandidate(db, actor, opts.candidateId);
      const sets = await db
        .select()
        .from(radarSets)
        .where(and(eq(radarSets.candidateId, opts.candidateId), eq(radarSets.workspaceId, actor.workspaceId)))
        .orderBy(desc(radarSets.updatedAt), asc(radarSets.name));
      const counts = sets.length
        ? await db
            .select({ setId: radarSetJobs.setId, jobId: radarSetJobs.jobId })
            .from(radarSetJobs)
            .where(
              inArray(
                radarSetJobs.setId,
                sets.map((s) => s.id),
              ),
            )
        : [];
      return sets.map((s) => ({
        ...s,
        jobCount: counts.filter((c) => c.setId === s.id).length,
        max: RADAR_MAX_JOBS,
      }));
    },

    async create(actor: Actor, input: z.input<typeof RadarSetInput>) {
      requireWriteOrScope(actor, 'radar:write');
      const data = parse(RadarSetInput, input);
      await loadCandidate(db, actor, data.candidateId);
      if (data.profileId) {
        const [p] = await db
          .select({ id: careerProfiles.id })
          .from(careerProfiles)
          .where(
            and(eq(careerProfiles.id, data.profileId), eq(careerProfiles.candidateId, data.candidateId)),
          );
        if (!p) throw new DomainError('not_found', 'Career profile not found for this candidate.');
      }
      return db.transaction(async (tx) => {
        const [row] = await tx
          .insert(radarSets)
          .values({
            workspaceId: actor.workspaceId,
            candidateId: data.candidateId,
            profileId: data.profileId ?? null,
            name: data.name,
          })
          .returning();
        await audit(tx, actor, 'radar_set.create', { type: 'radar_set', id: row!.id });
        return row!;
      });
    },

    /** The set, its postings (oldest capture first) and whether an application already exists for each. */
    async get(actor: Actor, id: string) {
      const set = await loadSet(db, actor, id);
      const rows = await setJobRows(db, set.id);
      const apps = await applicationsByJob(
        db,
        set.candidateId,
        rows.map((r) => r.link.jobId),
      );
      const items: RadarSetJobView[] = rows.map((r) => ({
        jobId: r.link.jobId,
        snapshotId: r.link.jobSnapshotId,
        title: r.title,
        company: r.company,
        location: r.location,
        sourceUrl: r.sourceUrl,
        capturedAt: r.capturedAt,
        applicationId: apps.get(r.link.jobId) ?? null,
        excerpt: r.text.slice(0, 1200),
      }));
      return { set, jobs: items, max: RADAR_MAX_JOBS };
    },

    async rename(actor: Actor, id: string, input: z.input<typeof RadarSetPatch>) {
      requireWriteOrScope(actor, 'radar:write');
      const data = parse(RadarSetPatch, input);
      const cur = await loadSet(db, actor, id);
      const [row] = await db
        .update(radarSets)
        .set({ name: data.name, revision: cur.revision + 1, updatedAt: new Date() })
        .where(and(eq(radarSets.id, id), eq(radarSets.revision, data.revision ?? cur.revision)))
        .returning();
      if (!row)
        throw new DomainError('stale_revision', 'This radar set was changed elsewhere. Reload and retry.');
      await audit(db, actor, 'radar_set.rename', { type: 'radar_set', id });
      return row;
    },

    async delete(actor: Actor, id: string) {
      requireWriteOrScope(actor, 'radar:write');
      const set = await loadSet(db, actor, id);
      await db.transaction(async (tx) => {
        const jobIds = (
          await tx.select({ id: radarSetJobs.jobId }).from(radarSetJobs).where(eq(radarSetJobs.setId, set.id))
        ).map((r) => r.id);
        await tx.delete(radarSets).where(eq(radarSets.id, set.id));
        await collectOrphans(tx, actor, jobIds);
        await audit(tx, actor, 'radar_set.delete', { type: 'radar_set', id });
      });
      cache.delete(id);
    },

    async removeJob(actor: Actor, setId: string, jobId: string) {
      requireWriteOrScope(actor, 'radar:write');
      const set = await loadSet(db, actor, setId);
      await db.transaction(async (tx) => {
        const removed = await tx
          .delete(radarSetJobs)
          .where(and(eq(radarSetJobs.setId, set.id), eq(radarSetJobs.jobId, jobId)))
          .returning({ id: radarSetJobs.id });
        if (!removed.length) throw new DomainError('not_found', 'That posting is not in this radar set.');
        await collectOrphans(tx, actor, [jobId]);
        await tx.update(radarSets).set({ updatedAt: new Date() }).where(eq(radarSets.id, set.id));
        await audit(tx, actor, 'radar_set.remove_job', { type: 'radar_set', id: set.id });
      });
    },

    /**
     * Bulk import. Never fails as a whole: each posting or URL reports its own status. Postings added here are
     * radar jobs only; no application is created.
     */
    async bulkImport(
      actor: Actor,
      setId: string,
      input: z.input<typeof RadarImportInput>,
    ): Promise<RadarImportResult> {
      requireWriteOrScope(actor, 'radar:write');
      const data = parse(RadarImportInput, input);
      const set = await loadSet(db, actor, setId);
      const values = data.mode === 'paste' ? splitPostings(data.text) : splitUrls(data.text);
      if (!values.length) {
        throw new DomainError(
          'validation_failed',
          data.mode === 'paste'
            ? 'No postings found. Separate postings with a line containing only ---.'
            : 'No URLs found. Put one URL per line.',
        );
      }
      if (values.length > RADAR_MAX_JOBS) {
        throw new DomainError(
          'validation_failed',
          `A radar set holds at most ${RADAR_MAX_JOBS} postings; this request has ${values.length}.`,
        );
      }
      const existing = await setJobRows(db, set.id);
      const state = {
        hashes: new Set(existing.map((r) => r.textHash)),
        jobIds: new Set(existing.map((r) => r.link.jobId)),
      };
      const kind = data.mode === 'paste' ? 'paste' : 'url';
      const items: RadarImportItem[] = new Array(values.length);
      // Pastes are local and run one at a time; URLs fetch with a small concurrency cap.
      const width = kind === 'paste' ? 1 : RADAR_URL_CONCURRENCY;
      let next = 0;
      await Promise.all(
        Array.from({ length: Math.min(width, values.length) }, async () => {
          while (next < values.length) {
            const i = next++;
            items[i] = await importOne(actor, set, i + 1, kind, values[i]!, state);
          }
        }),
      );
      const added = items.filter((i) => i.status === 'added').length;
      await db.update(radarSets).set({ updatedAt: new Date() }).where(eq(radarSets.id, set.id));
      await audit(db, actor, 'radar_set.import', { type: 'radar_set', id: set.id }, 'ok', {
        mode: data.mode,
        added,
        total: items.length,
      });
      return {
        items,
        added,
        duplicates: items.filter((i) => i.status === 'duplicate').length,
        failed: items.filter((i) => i.status === 'error').length,
        setSize: state.jobIds.size,
        max: RADAR_MAX_JOBS,
      };
    },

    /** Deterministic analysis, computed on demand and cached by a hash of its inputs. No model calls. */
    async analyze(
      actor: Actor,
      setId: string,
      options: z.input<typeof RadarOptionsInput> = {},
    ): Promise<RadarAnalysisView> {
      const opts = parse(RadarOptionsInput, options);
      const set = await loadSet(db, actor, setId);
      const rows = await setJobRows(db, set.id);
      const snapshotIds = rows.map((r) => r.link.jobSnapshotId);
      const reqRows = snapshotIds.length
        ? await db
            .select()
            .from(requirements)
            .where(inArray(requirements.jobSnapshotId, snapshotIds))
            .orderBy(asc(requirements.position), asc(requirements.createdAt))
        : [];
      const [profile] = set.profileId
        ? await db
            .select()
            .from(careerProfiles)
            .where(and(eq(careerProfiles.id, set.profileId), eq(careerProfiles.candidateId, set.candidateId)))
        : [];
      const hidden = new Set(profile?.hiddenClaimIds ?? []);
      // Claims are read strictly by the set's own candidate id; only confirmed claims can support a term.
      const claimRows = (
        await db
          .select()
          .from(evidenceClaims)
          .where(
            and(
              eq(evidenceClaims.candidateId, set.candidateId),
              eq(evidenceClaims.workspaceId, set.workspaceId),
              eq(evidenceClaims.assertionStatus, 'confirmed'),
              notInArray(evidenceClaims.verification, ['inferred', 'unknown']),
            ),
          )
          .orderBy(asc(evidenceClaims.createdAt), asc(evidenceClaims.id))
      ).filter((c) => !hidden.has(c.id));
      const apps = await applicationsByJob(
        db,
        set.candidateId,
        rows.map((r) => r.link.jobId),
      );
      const strongThreshold = opts.strongThreshold ?? RADAR_DEFAULTS.strongThreshold;
      const minMustHaves = opts.minMustHaves ?? RADAR_DEFAULTS.minMustHaves;

      const bySnapshot = new Map<string, typeof reqRows>();
      for (const r of reqRows)
        bySnapshot.set(r.jobSnapshotId, [...(bySnapshot.get(r.jobSnapshotId) ?? []), r]);

      const hash = sha256(
        JSON.stringify([
          RADAR_METRIC_VERSION,
          TAXONOMY_VERSION,
          REQUIREMENT_HEURISTIC_VERSION,
          strongThreshold,
          minMustHaves,
          rows.map((r) => [
            r.link.jobId,
            r.link.jobSnapshotId,
            r.capturedAt.getTime(),
            apps.has(r.link.jobId),
          ]),
          reqRows.map((r) => [r.id, r.phrase, r.canonical, r.priority, r.type]),
          claimRows.map((c) => [c.id, c.revision]),
        ]),
      );
      const hit = cache.get(set.id);
      const meta = { id: set.id, name: set.name, candidateId: set.candidateId, profileId: set.profileId };
      if (hit && hit.hash === hash) return { ...hit.value, set: meta, cached: true };

      const radarJobs: RadarJobInput[] = rows.map((r) => ({
        id: r.link.jobId,
        title: r.title || 'Untitled role',
        company: r.company,
        capturedAt: r.capturedAt.toISOString(),
        applied: apps.has(r.link.jobId),
        requirements: (bySnapshot.get(r.link.jobSnapshotId) ?? []).map((q) => ({
          phrase: q.phrase,
          canonical: q.canonical,
          priority: q.priority as 'must' | 'preferred' | 'other',
          type: q.type as 'skill',
        })),
      }));
      const claims: MatchClaim[] = claimRows.map((c) => ({
        id: c.id,
        predicate: c.predicate,
        valueText: c.valueText,
        entityLabel: c.entityLabel,
        assertionStatus: c.assertionStatus as MatchClaim['assertionStatus'],
        verification: c.verification as MatchClaim['verification'],
        entityKind: entityKindFromKey(c.entityKey),
      }));
      const analysis = analyzeRadar(radarJobs, claims, { strongThreshold, minMustHaves });
      const times = rows.map((r) => r.capturedAt.getTime());
      const value: RadarAnalysisView = {
        ...analysis,
        set: meta,
        inputHash: hash,
        cached: false,
        confirmedClaims: claims.length,
        taxonomyVersion: TAXONOMY_VERSION,
        extractionVersion: REQUIREMENT_HEURISTIC_VERSION,
        capturedFrom: times.length ? new Date(Math.min(...times)).toISOString() : null,
        capturedTo: times.length ? new Date(Math.max(...times)).toISOString() : null,
      };
      cache.set(set.id, { hash, value });
      return value;
    },

    /** Explicit action: turns a radar job into an application for the set's candidate. Idempotent per job. */
    async createApplication(
      actor: Actor,
      setId: string,
      jobId: string,
      input: z.input<typeof RadarCreateApplicationInput> = {},
    ) {
      requireWriteOrScope(actor, 'radar:write');
      const data = parse(RadarCreateApplicationInput, input);
      const set = await loadSet(db, actor, setId);
      const [link] = await db
        .select()
        .from(radarSetJobs)
        .where(and(eq(radarSetJobs.setId, set.id), eq(radarSetJobs.jobId, jobId)));
      if (!link) throw new DomainError('not_found', 'That posting is not in this radar set.');
      const existing = (await applicationsByJob(db, set.candidateId, [jobId])).get(jobId);
      if (existing) {
        const application = await jobService.getApplication(actor, existing);
        return { application, created: false };
      }
      const application = await jobService.createApplication(actor, {
        candidateId: set.candidateId,
        jobId,
        profileId: data.profileId ?? set.profileId ?? undefined,
      });
      return { application, created: true };
    },
  };
}

export type RadarService = ReturnType<typeof createRadarService>;
