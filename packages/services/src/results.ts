/**
 * Results (career-ops style): how sent applications fared, read from the status history and the interview log. An answer is any move to
 * contacted (a recruiter got in touch), interviewing, offer or rejected after sending, so an interview that later ended in a rejection still counts as an
 * interview. Counts and rates only: nothing here predicts an outcome.
 */
import {
  applicationInterviews,
  applications,
  auditEvents,
  careerProfiles,
  type Db,
  jobs,
} from '@resume-studio/db';
import { and, eq, inArray, notInArray } from 'drizzle-orm';
import type { Actor } from './actor';
import { loadCandidate } from './candidates';

export interface ResultsApp {
  id: string;
  jobTitle: string;
  company: string;
  status: string;
  appliedAt: Date | null;
  profileTitle: string | null;
}

export interface ResultsEvent {
  applicationId: string;
  status: string;
  at: Date;
}

export type FollowUpStage = 'follow_up' | 'second_follow_up' | 'likely_closed';

export interface ResultsBucket {
  key: string;
  sent: number;
  responded: number;
  interviews: number;
}

export interface ResultsView {
  sent: number;
  responded: number;
  interviews: number;
  offers: number;
  rejections: number;
  /** Share of sent applications that got an answer (null when nothing was sent). */
  responseRate: number | null;
  interviewRate: number | null;
  offerRate: number | null;
  /** Median days from sending to the first answer, over answers with a recorded date. */
  medianDaysToResponse: number | null;
  byMonth: ResultsBucket[];
  byLens: ResultsBucket[];
  /** Applications still waiting, oldest first, once a week has passed. */
  followUps: Array<{
    id: string;
    jobTitle: string;
    company: string;
    daysWaiting: number;
    stage: FollowUpStage;
  }>;
}

const SENT = new Set(['applied', 'interviewing', 'offer', 'rejected']);
/** An answer: a recruiter got in touch, an interview, an offer or a rejection. */
const ANSWER = new Set(['contacted', 'interviewing', 'offer', 'rejected']);
const INTERVIEW = new Set(['interviewing', 'offer']);
const DAY_MS = 86_400_000;
const NO_LENS = 'No career lens';

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

function stageFor(days: number): FollowUpStage | null {
  if (days >= 30) return 'likely_closed';
  if (days >= 14) return 'second_follow_up';
  if (days >= 7) return 'follow_up';
  return null;
}

function bump(map: Map<string, ResultsBucket>, key: string, responded: boolean, interviewed: boolean) {
  const b = map.get(key) ?? { key, sent: 0, responded: 0, interviews: 0 };
  b.sent += 1;
  if (responded) b.responded += 1;
  if (interviewed) b.interviews += 1;
  map.set(key, b);
}

/**
 * Pure and deterministic, so it is tested without a database. `interviewed` holds the applications with an interview
 * logged in the interview log (not cancelled): they count as answered and interviewed whatever their status.
 */
export function computeResults(
  apps: readonly ResultsApp[],
  events: readonly ResultsEvent[],
  now: Date,
  interviewed: ReadonlySet<string> = new Set(),
): ResultsView {
  const byApp = new Map<string, ResultsEvent[]>();
  for (const e of events) byApp.set(e.applicationId, [...(byApp.get(e.applicationId) ?? []), e]);

  let sent = 0;
  let responded = 0;
  let interviews = 0;
  let offers = 0;
  let rejections = 0;
  const responseDays: number[] = [];
  const months = new Map<string, ResultsBucket>();
  const lenses = new Map<string, ResultsBucket>();
  const followUps: ResultsView['followUps'] = [];

  for (const a of apps) {
    const history = (byApp.get(a.id) ?? []).slice().sort((x, y) => x.at.getTime() - y.at.getTime());
    const sentAt = a.appliedAt ?? history.find((e) => e.status === 'applied')?.at ?? null;
    if (!sentAt && !SENT.has(a.status)) continue;
    sent += 1;
    const reached = new Set([a.status, ...history.map((e) => e.status)]);
    const logged = interviewed.has(a.id);
    const answered = logged || [...reached].some((s) => ANSWER.has(s));
    const hadInterview = logged || [...reached].some((s) => INTERVIEW.has(s));
    if (answered) responded += 1;
    if (hadInterview) interviews += 1;
    if (reached.has('offer')) offers += 1;
    if (a.status === 'rejected') rejections += 1;

    const first = history.find((e) => ANSWER.has(e.status) && (!sentAt || e.at >= sentAt));
    if (first && sentAt) responseDays.push((first.at.getTime() - sentAt.getTime()) / DAY_MS);

    if (sentAt) bump(months, sentAt.toISOString().slice(0, 7), answered, hadInterview);
    bump(lenses, a.profileTitle?.trim() || NO_LENS, answered, hadInterview);

    if (a.status === 'applied' && sentAt && !logged) {
      const days = Math.floor((now.getTime() - sentAt.getTime()) / DAY_MS);
      const stage = stageFor(days);
      if (stage)
        followUps.push({ id: a.id, jobTitle: a.jobTitle, company: a.company, daysWaiting: days, stage });
    }
  }

  const rate = (n: number) => (sent === 0 ? null : n / sent);
  return {
    sent,
    responded,
    interviews,
    offers,
    rejections,
    responseRate: rate(responded),
    interviewRate: rate(interviews),
    offerRate: rate(offers),
    medianDaysToResponse: median(responseDays),
    byMonth: [...months.values()].sort((x, y) => x.key.localeCompare(y.key)),
    byLens: [...lenses.values()].sort((x, y) => y.sent - x.sent || x.key.localeCompare(y.key)),
    followUps: followUps.sort((x, y) => y.daysWaiting - x.daysWaiting),
  };
}

export function createResultsService({ db }: { db: Db }) {
  return {
    async get(actor: Actor, candidateId: string, now: Date = new Date()): Promise<ResultsView> {
      await loadCandidate(db, actor, candidateId);
      const apps = await db
        .select({
          id: applications.id,
          jobTitle: jobs.title,
          company: jobs.company,
          status: applications.status,
          appliedAt: applications.appliedAt,
          profileTitle: careerProfiles.title,
        })
        .from(applications)
        .innerJoin(jobs, eq(jobs.id, applications.jobId))
        .leftJoin(careerProfiles, eq(careerProfiles.id, applications.primaryProfileId))
        .where(
          and(eq(applications.workspaceId, actor.workspaceId), eq(applications.candidateId, candidateId)),
        );
      const events =
        apps.length === 0
          ? []
          : await db
              .select({ targetId: auditEvents.targetId, meta: auditEvents.meta, at: auditEvents.at })
              .from(auditEvents)
              .where(
                and(
                  eq(auditEvents.workspaceId, actor.workspaceId),
                  eq(auditEvents.action, 'application.status'),
                  eq(auditEvents.result, 'ok'),
                  inArray(
                    auditEvents.targetId,
                    apps.map((a) => a.id),
                  ),
                ),
              );
      const logged =
        apps.length === 0
          ? []
          : await db
              .selectDistinct({ applicationId: applicationInterviews.applicationId })
              .from(applicationInterviews)
              .where(
                and(
                  eq(applicationInterviews.workspaceId, actor.workspaceId),
                  eq(applicationInterviews.candidateId, candidateId),
                  notInArray(applicationInterviews.status, ['cancelled', 'rescheduled', 'no_show']),
                ),
              );
      return computeResults(
        apps.map((a) => ({ ...a, jobTitle: a.jobTitle ?? '', company: a.company ?? '' })),
        events.map((e) => ({
          applicationId: e.targetId ?? '',
          status: String((e.meta as { status?: string }).status ?? ''),
          at: e.at,
        })),
        now,
        new Set(logged.map((l) => l.applicationId)),
      );
    },
  };
}

export type ResultsService = ReturnType<typeof createResultsService>;
