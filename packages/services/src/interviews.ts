/**
 * Interview log (ADR-0015): the interviews of each application as the candidate records them, and what they show
 * across applications (what comes next, which types go well, the strengths and weak spots that come back). The
 * candidate's own account only: no model reads or scores it, and nothing is sent.
 */
import { applicationInterviews, applications, type Db, jobs } from '@resume-studio/db';
import {
  DomainError,
  INTERVIEW_DEFAULTS,
  type InterviewFields,
  InterviewFields as InterviewFieldsSchema,
  type InterviewKind,
  type InterviewOutcome,
  InterviewPatch,
} from '@resume-studio/domain';
import { and, asc, eq, type SQL, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type Actor, candidateInScope, requireWriteOrScope } from './actor';
import { audit } from './audit';
import { loadCandidate } from './candidates';
import type { JobService } from './jobs';

export interface InterviewView extends InterviewFields {
  id: string;
  applicationId: string;
  candidateId: string;
  jobTitle: string;
  company: string;
  createdAt: string;
  updatedAt: string;
}

export interface InterviewKindStats {
  kind: InterviewKind;
  count: number;
  done: number;
  passed: number;
  notPassed: number;
  averageSelfRating: number | null;
  averageDifficulty: number | null;
}

export interface InterviewInsights {
  total: number;
  done: number;
  upcoming: InterviewView[];
  /** Interviews whose time has passed but that are still "planned": add notes while they are fresh. */
  needsDebrief: InterviewView[];
  byKind: InterviewKindStats[];
  outcomes: Record<InterviewOutcome, number>;
  averageSelfRating: number | null;
  averageDifficulty: number | null;
  strengths: Array<{ text: string; count: number }>;
  improvements: Array<{ text: string; count: number }>;
  tags: Array<{ text: string; count: number }>;
  toPractise: Array<{ question: string; interviewId: string; company: string; scheduledAt: string | null }>;
}

/** Applications in these statuses move to "interviewing" when an interview is logged. */
const BEFORE_INTERVIEW = new Set(['saved', 'analyzing', 'drafting', 'ready', 'applied', 'contacted']);
const NOT_HELD = new Set(['cancelled', 'rescheduled', 'no_show']);
const TOP = 10;

function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const r = schema.safeParse(input);
  if (!r.success) {
    throw new DomainError(
      'validation_failed',
      'Some interview fields are not valid.',
      r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    );
  }
  return r.data;
}

/** Parses a patch and drops keys sent as undefined, so they never overwrite a value. */
function parsePatch(input: unknown): Partial<InterviewFields> {
  const parsed = parse(InterviewPatch, input) as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(parsed).filter(([, v]) => v !== undefined),
  ) as Partial<InterviewFields>;
}

const average = (values: Array<number | null>) => {
  const v = values.filter((x): x is number => x !== null);
  return v.length === 0 ? null : v.reduce((a, b) => a + b, 0) / v.length;
};

/** Counts phrases case- and space-insensitively, keeping the first spelling met. */
function recurring(lists: readonly (readonly string[])[]) {
  const seen = new Map<string, { text: string; count: number }>();
  for (const list of lists) {
    for (const key of new Set(list.map((s) => s.trim().toLowerCase().replace(/\s+/g, ' ')))) {
      if (!key) continue;
      const original = list.find((s) => s.trim().toLowerCase().replace(/\s+/g, ' ') === key)!.trim();
      const cur = seen.get(key) ?? { text: original, count: 0 };
      cur.count += 1;
      seen.set(key, cur);
    }
  }
  return [...seen.values()].sort((a, b) => b.count - a.count || a.text.localeCompare(b.text)).slice(0, TOP);
}

const time = (i: InterviewView) => (i.scheduledAt ? Date.parse(i.scheduledAt) : Number.NaN);

/** Pure and deterministic, so it is tested without a database. */
export function computeInterviewInsights(items: readonly InterviewView[], now: Date): InterviewInsights {
  const t = now.getTime();
  const planned = items.filter((i) => i.status === 'planned' && !Number.isNaN(time(i)));
  const held = items.filter((i) => !NOT_HELD.has(i.status));

  const kinds = new Map<InterviewKind, InterviewView[]>();
  for (const i of items) kinds.set(i.kind, [...(kinds.get(i.kind) ?? []), i]);
  const byKind = [...kinds.entries()]
    .map(([kind, list]) => {
      const kept = list.filter((i) => !NOT_HELD.has(i.status));
      return {
        kind,
        count: list.length,
        done: list.filter((i) => i.status === 'done').length,
        passed: list.filter((i) => i.outcome === 'passed').length,
        notPassed: list.filter((i) => i.outcome === 'not_passed').length,
        averageSelfRating: average(kept.map((i) => i.selfRating)),
        averageDifficulty: average(kept.map((i) => i.difficulty)),
      };
    })
    .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));

  const outcomes: Record<InterviewOutcome, number> = {
    pending: 0,
    passed: 0,
    not_passed: 0,
    unknown: 0,
    withdrew: 0,
  };
  for (const i of items) outcomes[i.outcome] += 1;

  const newestFirst = [...items].sort((a, b) => (time(b) || 0) - (time(a) || 0));
  return {
    total: items.length,
    done: items.filter((i) => i.status === 'done').length,
    upcoming: planned.filter((i) => time(i) >= t).sort((a, b) => time(a) - time(b)),
    needsDebrief: planned.filter((i) => time(i) < t).sort((a, b) => time(b) - time(a)),
    byKind,
    outcomes,
    averageSelfRating: average(held.map((i) => i.selfRating)),
    averageDifficulty: average(held.map((i) => i.difficulty)),
    strengths: recurring(items.map((i) => i.strengths)),
    improvements: recurring(items.map((i) => i.improvements)),
    tags: recurring(items.map((i) => i.tags)),
    toPractise: newestFirst
      .flatMap((i) =>
        i.questions
          .filter((q) => q.went === 'poorly')
          .map((q) => ({
            question: q.question,
            interviewId: i.id,
            company: i.company,
            scheduledAt: i.scheduledAt,
          })),
      )
      .slice(0, 20),
  };
}

type Row = typeof applicationInterviews.$inferSelect & { jobTitle: string | null; company: string | null };

function toView(r: Row): InterviewView {
  const details = (r.details ?? {}) as Partial<InterviewFields>;
  return {
    ...INTERVIEW_DEFAULTS,
    ...details,
    kind: r.kind as InterviewKind,
    format: r.format as InterviewFields['format'],
    status: r.status as InterviewFields['status'],
    outcome: r.outcome as InterviewOutcome,
    round: r.round,
    scheduledAt: r.scheduledAt ? r.scheduledAt.toISOString() : null,
    durationMinutes: r.durationMinutes,
    selfRating: r.selfRating,
    difficulty: r.difficulty,
    id: r.id,
    applicationId: r.applicationId,
    candidateId: r.candidateId,
    jobTitle: r.jobTitle ?? '',
    company: r.company ?? '',
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

/** Splits the fields into the sortable columns and the `details` document. */
function toColumns(f: InterviewFields) {
  const {
    kind,
    format,
    status,
    outcome,
    round,
    scheduledAt,
    durationMinutes,
    selfRating,
    difficulty,
    ...details
  } = f;
  return {
    kind,
    format,
    status,
    outcome,
    round,
    scheduledAt: scheduledAt ? new Date(scheduledAt) : null,
    durationMinutes,
    selfRating,
    difficulty,
    details,
  };
}

const IdInput = z.uuid();

export function createInterviewsService({ db, jobs: jobService }: { db: Db; jobs: JobService }) {
  async function select(where: SQL | undefined) {
    const rows = await db
      .select({
        row: applicationInterviews,
        jobTitle: jobs.title,
        company: jobs.company,
      })
      .from(applicationInterviews)
      .innerJoin(applications, eq(applications.id, applicationInterviews.applicationId))
      .innerJoin(jobs, eq(jobs.id, applications.jobId))
      .where(where)
      .orderBy(
        sql`${applicationInterviews.scheduledAt} asc nulls last`,
        asc(applicationInterviews.createdAt),
      );
    return rows.map((r) => toView({ ...r.row, jobTitle: r.jobTitle, company: r.company }));
  }

  async function load(actor: Actor, id: string): Promise<InterviewView> {
    if (!IdInput.safeParse(id).success) throw new DomainError('not_found', 'Interview not found.');
    const [found] = await select(
      and(eq(applicationInterviews.id, id), eq(applicationInterviews.workspaceId, actor.workspaceId)),
    );
    if (!found || !candidateInScope(actor, found.candidateId))
      throw new DomainError('not_found', 'Interview not found.');
    return found;
  }

  return {
    /** Interviews of one application, by date (undated last). */
    async list(actor: Actor, applicationId: string) {
      const app = await jobService.getApplication(actor, applicationId);
      return select(
        and(
          eq(applicationInterviews.workspaceId, actor.workspaceId),
          eq(applicationInterviews.applicationId, app.id),
        ),
      );
    },

    /** Every interview of one candidate across applications, by date. */
    async listForCandidate(actor: Actor, candidateId: string) {
      await loadCandidate(db, actor, candidateId);
      return select(
        and(
          eq(applicationInterviews.workspaceId, actor.workspaceId),
          eq(applicationInterviews.candidateId, candidateId),
        ),
      );
    },

    get: load,

    /**
     * Logs an interview. Unless `moveStatus` is false, an application not yet at the interview stage moves to
     * "interviewing", so Results counts it.
     */
    async create(
      actor: Actor,
      applicationId: string,
      input: z.input<typeof InterviewPatch>,
      opts: { moveStatus?: boolean } = {},
    ) {
      requireWriteOrScope(actor, 'applications:write');
      const fields: InterviewFields = { ...INTERVIEW_DEFAULTS, ...parsePatch(input) };
      const app = await jobService.getApplication(actor, applicationId);
      const [row] = await db
        .insert(applicationInterviews)
        .values({
          workspaceId: actor.workspaceId,
          candidateId: app.candidateId,
          applicationId: app.id,
          ...toColumns(fields),
        })
        .returning({ id: applicationInterviews.id });
      await audit(db, actor, 'application.interview', { type: 'application', id: app.id }, 'ok', {
        op: 'create',
        kind: fields.kind,
      });
      let applicationStatus = app.status;
      if (opts.moveStatus !== false && BEFORE_INTERVIEW.has(app.status) && !NOT_HELD.has(fields.status)) {
        await jobService.setApplicationStatus(actor, app.id, {
          status: 'interviewing',
          revision: app.revision,
        });
        applicationStatus = 'interviewing';
      }
      return { interview: await load(actor, row!.id), applicationStatus };
    },

    /** Changes only the fields named; `null` clears a date, round or rating. */
    async update(actor: Actor, id: string, patch: z.input<typeof InterviewPatch>) {
      requireWriteOrScope(actor, 'applications:write');
      const changes = parsePatch(patch);
      const cur = await load(actor, id);
      const {
        id: _i,
        applicationId: _a,
        candidateId: _c,
        jobTitle: _j,
        company: _co,
        createdAt: _cr,
        updatedAt: _u,
        ...fields
      } = cur;
      const next = parse(InterviewFieldsSchema, { ...fields, ...changes });
      await db
        .update(applicationInterviews)
        .set({ ...toColumns(next), updatedAt: new Date() })
        .where(
          and(eq(applicationInterviews.id, id), eq(applicationInterviews.workspaceId, actor.workspaceId)),
        );
      await audit(db, actor, 'application.interview', { type: 'application', id: cur.applicationId }, 'ok', {
        op: 'update',
        fields: Object.keys(changes).length,
      });
      return load(actor, id);
    },

    async remove(actor: Actor, id: string) {
      requireWriteOrScope(actor, 'applications:write');
      const cur = await load(actor, id);
      await db
        .delete(applicationInterviews)
        .where(
          and(eq(applicationInterviews.id, id), eq(applicationInterviews.workspaceId, actor.workspaceId)),
        );
      await audit(db, actor, 'application.interview', { type: 'application', id: cur.applicationId }, 'ok', {
        op: 'delete',
      });
      return { deleted: true as const, id };
    },

    /** What the log shows for one candidate: next interviews, debriefs due, types, recurring strengths and gaps. */
    async insights(actor: Actor, candidateId: string, now: Date = new Date()) {
      await loadCandidate(db, actor, candidateId);
      const items = await select(
        and(
          eq(applicationInterviews.workspaceId, actor.workspaceId),
          eq(applicationInterviews.candidateId, candidateId),
        ),
      );
      return computeInterviewInsights(items, now);
    },
  };
}

export type InterviewsService = ReturnType<typeof createInterviewsService>;
