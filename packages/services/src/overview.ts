import {
  answerVersions,
  applications,
  type Db,
  documents,
  evidenceClaims,
  interviewSessions,
  jobs,
  proposals,
} from '@resume-studio/db';
import {
  type ApplicationStatus,
  formatMonthYear,
  type ProfileDocument,
  type ProfileLink,
} from '@resume-studio/domain';
import { and, desc, eq } from 'drizzle-orm';
import type { Actor } from './actor';
import { loadCandidate } from './candidates';
import type { ProfileService } from './profile';
import type { RadarService } from './radar';

/**
 * Read-only activity overview for one candidate (the Desk). Everything is derived from existing data: counts come from
 * application statuses, rates are plain "x of y" statements and nothing here predicts an outcome.
 */

export type PipelineGroupKey =
  | 'not_applied'
  | 'applied'
  | 'contacted'
  | 'interviewing'
  | 'offer'
  | 'rejected'
  | 'closed';

export const PIPELINE_GROUPS: ReadonlyArray<{
  key: PipelineGroupKey;
  label: string;
  statuses: readonly ApplicationStatus[];
}> = [
  { key: 'not_applied', label: 'Not applied yet', statuses: ['saved', 'analyzing', 'drafting', 'ready'] },
  { key: 'applied', label: 'Applied', statuses: ['applied'] },
  { key: 'contacted', label: 'Recruiter contact', statuses: ['contacted'] },
  { key: 'interviewing', label: 'Interviewing', statuses: ['interviewing'] },
  { key: 'offer', label: 'Offers', statuses: ['offer'] },
  { key: 'rejected', label: 'Rejected', statuses: ['rejected'] },
  { key: 'closed', label: 'Withdrawn or archived', statuses: ['withdrawn', 'archived'] },
];

const NOT_APPLIED = new Set<string>(PIPELINE_GROUPS[0]!.statuses);
const ALWAYS_APPLIED = new Set<string>(['applied', 'interviewing', 'offer', 'rejected']);

export interface OverviewProfileCard {
  hasProfile: boolean;
  displayName: string;
  headline: string | null;
  location: string | null;
  currentRoles: Array<{ title: string; company: string; since: string }>;
  topSkills: string[];
  links: Array<{ kind: ProfileLink['kind']; label: string; url: string }>;
  /** Deterministic "what to add next" hints, most useful first. */
  hints: string[];
}

export interface OverviewApplicationRef {
  id: string;
  jobTitle: string;
  company: string;
  status: string;
}

export interface OverviewView {
  candidateId: string;
  profile: OverviewProfileCard;
  pipeline: {
    total: number;
    groups: Array<{ key: PipelineGroupKey; label: string; count: number }>;
    /** Applications that were sent: applied, interviewing, offer, rejected, and contacted/withdrawn/archived ones with a sent date. */
    appliedTotal: number;
    companiesApplied: number;
    /** Plain statements from counts only. Empty when nothing was sent yet. */
    rates: string[];
    /** One sentence on how the statements are derived. */
    basis: string;
  };
  /** Opportunities that are not applied to yet: open applications, then strong radar matches without an application. */
  notApplied: {
    applications: OverviewApplicationRef[];
    radar: null | {
      setId: string;
      setName: string;
      matches: Array<{ jobId: string; title: string; company: string; display: string }>;
    };
  };
  attention: Array<{ key: 'proposals' | 'facts' | 'answers'; label: string; count: number; href: string }>;
  activity: Array<{
    at: Date;
    kind: 'application' | 'applied' | 'document' | 'proposal' | 'interview';
    label: string;
    href: string;
  }>;
  companies: Array<{
    company: string;
    latestStatus: string;
    applicationCount: number;
    lastActivity: Date;
    applications: OverviewApplicationRef[];
  }>;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const companyKey = (c: string) => c.trim().toLowerCase().replace(/\s+/g, ' ');

/** Pure and deterministic: what the profile card suggests adding. */
export function profileHints(profile: ProfileDocument, headline: string | null): string[] {
  const hints: string[] = [];
  if (!headline?.trim()) hints.push('Add a headline');
  if (!profile.header.about) hints.push('Add an About');
  if (!profile.header.location) hints.push('Add a location');
  if (profile.experience.length === 0) hints.push('Add your experience');
  else if (profile.experience.every((e) => e.bullets.length === 0)) {
    hints.push('Add bullets to your roles');
  }
  if (profile.skills.length < 5) hints.push('Add at least 5 skills');
  if (!profile.links.some((l) => l.kind === 'github')) hints.push('Add a GitHub link');
  if (!profile.links.some((l) => l.kind === 'linkedin')) hints.push('Add a LinkedIn link');
  if (profile.education.length === 0) hints.push('Add your education');
  return hints;
}

export function ratesFor(counts: { appliedTotal: number; interviewing: number; offer: number }): string[] {
  const { appliedTotal, interviewing, offer } = counts;
  if (appliedTotal === 0) return [];
  const stage = interviewing + offer;
  return [
    `Interview rate: ${stage} of ${appliedTotal} applied ${stage === 1 ? 'is' : 'are'} interviewing or ${stage === 1 ? 'has' : 'have'} an offer`,
    `Offers: ${offer} of ${appliedTotal} applied`,
  ];
}

export interface OverviewServiceDeps {
  db: Db;
  profile: ProfileService;
  radar: RadarService;
}

export function createOverviewService({ db, profile: profiles, radar }: OverviewServiceDeps) {
  async function profileCard(
    actor: Actor,
    candidateId: string,
    fallbackLocation: string | undefined,
  ): Promise<OverviewProfileCard> {
    const view = await profiles.get(actor, candidateId);
    const doc = view.profile;
    const current = doc.experience.filter((e) => e.current);
    return {
      hasProfile: view.revision > 0,
      displayName: view.displayName,
      headline: view.headline,
      location: doc.header.location ?? fallbackLocation ?? null,
      currentRoles: current.map((e) => ({
        title: e.title,
        company: e.company,
        since: formatMonthYear(e.start),
      })),
      topSkills: doc.skills.slice(0, 8).map((s) => s.name),
      links: doc.links.map((l) => ({ kind: l.kind, label: l.label, url: l.url })),
      hints: profileHints(doc, view.headline),
    };
  }

  return {
    async get(actor: Actor, candidateId: string): Promise<OverviewView> {
      const candidate = await loadCandidate(db, actor, candidateId);
      const ws = actor.workspaceId;
      const contact = (candidate.contact ?? {}) as { location?: string };

      const [card, apps, docRows, proposalRows, claimRows, answerRows, interviewRows] = await Promise.all([
        profileCard(actor, candidateId, contact.location),
        db
          .select({
            id: applications.id,
            status: applications.status,
            appliedAt: applications.appliedAt,
            createdAt: applications.createdAt,
            updatedAt: applications.updatedAt,
            jobTitle: jobs.title,
            company: jobs.company,
          })
          .from(applications)
          .innerJoin(jobs, eq(jobs.id, applications.jobId))
          .where(and(eq(applications.candidateId, candidateId), eq(applications.workspaceId, ws)))
          .orderBy(desc(applications.updatedAt)),
        db
          .select({
            id: documents.id,
            title: documents.title,
            kind: documents.kind,
            updatedAt: documents.updatedAt,
          })
          .from(documents)
          .where(and(eq(documents.candidateId, candidateId), eq(documents.workspaceId, ws)))
          .orderBy(desc(documents.updatedAt))
          .limit(10),
        db
          .select({
            documentId: proposals.documentId,
            status: proposals.status,
            summary: proposals.summary,
            createdAt: proposals.createdAt,
            resolvedAt: proposals.resolvedAt,
          })
          .from(proposals)
          .where(and(eq(proposals.candidateId, candidateId), eq(proposals.workspaceId, ws))),
        db
          .select({ id: evidenceClaims.id })
          .from(evidenceClaims)
          .where(
            and(
              eq(evidenceClaims.candidateId, candidateId),
              eq(evidenceClaims.workspaceId, ws),
              eq(evidenceClaims.assertionStatus, 'proposed'),
            ),
          ),
        // Latest revision per question decides whether an answer still waits for a confirmation.
        db
          .select({
            questionId: answerVersions.questionId,
            revision: answerVersions.revision,
            status: answerVersions.status,
          })
          .from(answerVersions)
          .where(and(eq(answerVersions.candidateId, candidateId), eq(answerVersions.workspaceId, ws))),
        db
          .select({
            id: interviewSessions.id,
            applicationId: interviewSessions.applicationId,
            status: interviewSessions.status,
            createdAt: interviewSessions.createdAt,
            endedAt: interviewSessions.endedAt,
          })
          .from(interviewSessions)
          .where(and(eq(interviewSessions.candidateId, candidateId), eq(interviewSessions.workspaceId, ws)))
          .orderBy(desc(interviewSessions.createdAt))
          .limit(10),
      ]);

      // ───────── pipeline ─────────
      const byStatus = new Map<string, number>();
      for (const a of apps) byStatus.set(a.status, (byStatus.get(a.status) ?? 0) + 1);
      const groups = PIPELINE_GROUPS.map((g) => ({
        key: g.key,
        label: g.label,
        count: g.statuses.reduce((n, s) => n + (byStatus.get(s) ?? 0), 0),
      }));
      const sent = apps.filter(
        (a) =>
          ALWAYS_APPLIED.has(a.status) ||
          // A recruiter can get in touch before the candidate applied: only a dated application counts as sent.
          ((a.status === 'contacted' || a.status === 'withdrawn' || a.status === 'archived') && a.appliedAt),
      );
      const companiesApplied = new Set(sent.map((a) => companyKey(a.company)).filter(Boolean)).size;
      const interviewing = byStatus.get('interviewing') ?? 0;
      const offer = byStatus.get('offer') ?? 0;
      const ref = (a: (typeof apps)[number]): OverviewApplicationRef => ({
        id: a.id,
        jobTitle: a.jobTitle || 'Untitled role',
        company: a.company,
        status: a.status,
      });

      // ───────── offers not applied to yet ─────────
      const openApps = apps.filter((a) => NOT_APPLIED.has(a.status)).map(ref);
      let radarBlock: OverviewView['notApplied']['radar'] = null;
      try {
        const [latest] = await radar.list(actor, { candidateId });
        if (latest && latest.jobCount > 0) {
          const analysis = await radar.analyze(actor, latest.id);
          const known = new Set(openApps.map((a) => `${companyKey(a.company)}|${a.jobTitle.toLowerCase()}`));
          const matches = analysis.strongMatches
            .filter((m) => m.notYetApplied && !known.has(`${companyKey(m.company)}|${m.title.toLowerCase()}`))
            .slice(0, 5)
            .map((m) => ({ jobId: m.jobId, title: m.title, company: m.company, display: m.display }));
          radarBlock = { setId: latest.id, setName: latest.name, matches };
        }
      } catch {
        radarBlock = null; // The radar is optional context; never break the overview.
      }

      // ───────── attention ─────────
      const pendingProposals = proposalRows.filter((p) => p.status === 'pending').length;
      const latestAnswer = new Map<string, { revision: number; status: string }>();
      for (const v of answerRows) {
        const prev = latestAnswer.get(v.questionId);
        if (!prev || v.revision > prev.revision) latestAnswer.set(v.questionId, v);
      }
      const awaiting = [...latestAnswer.values()].filter((v) => v.status === 'needs_confirmation').length;
      const attention: OverviewView['attention'] = [];
      if (pendingProposals > 0) {
        attention.push({
          key: 'proposals',
          label: `${plural(pendingProposals, 'document proposal')} to review`,
          count: pendingProposals,
          href: '/documents',
        });
      }
      if (claimRows.length > 0) {
        attention.push({
          key: 'facts',
          label: `${plural(claimRows.length, 'proposed fact')} waiting for your review`,
          count: claimRows.length,
          href: `/candidates/${candidateId}/evidence`,
        });
      }
      if (awaiting > 0) {
        attention.push({
          key: 'answers',
          label: `${plural(awaiting, 'answer')} awaiting your confirmation`,
          count: awaiting,
          href: '/applications',
        });
      }

      // ───────── recent activity (derived from timestamps; no new tables) ─────────
      const activity: OverviewView['activity'] = [];
      for (const a of apps.slice(0, 10)) {
        const what = `${a.jobTitle || 'Untitled role'}${a.company ? ` at ${a.company}` : ''}`;
        activity.push({
          at: a.updatedAt,
          kind: 'application',
          label: `${what}: ${a.status}`,
          href: `/applications/${a.id}`,
        });
        if (a.appliedAt && a.appliedAt.getTime() !== a.updatedAt.getTime()) {
          activity.push({
            at: a.appliedAt,
            kind: 'applied',
            label: `Marked applied: ${what}`,
            href: `/applications/${a.id}`,
          });
        }
      }
      for (const d of docRows) {
        activity.push({
          at: d.updatedAt,
          kind: 'document',
          label: `${d.kind === 'resume' ? 'Resume' : 'Letter'} updated: ${d.title}`,
          href: `/documents/${d.id}`,
        });
      }
      for (const p of proposalRows) {
        if (p.resolvedAt) {
          activity.push({
            at: p.resolvedAt,
            kind: 'proposal',
            label: `Proposal ${p.status}: ${p.summary}`,
            href: `/documents/${p.documentId}`,
          });
        }
      }
      for (const s of interviewRows) {
        activity.push({
          at: s.endedAt ?? s.createdAt,
          kind: 'interview',
          label:
            s.status === 'completed'
              ? 'Practice interview completed'
              : s.status === 'abandoned'
                ? 'Practice interview stopped'
                : 'Practice interview started',
          href: `/applications/${s.applicationId}`,
        });
      }
      activity.sort((x, y) => y.at.getTime() - x.at.getTime());

      // ───────── per company ─────────
      const byCompany = new Map<string, typeof apps>();
      for (const a of apps) {
        const key = companyKey(a.company) || '(no company)';
        byCompany.set(key, [...(byCompany.get(key) ?? []), a]);
      }
      const companies = [...byCompany.values()]
        .map((list) => {
          const latest = list[0]!; // apps are ordered newest first
          return {
            company: latest.company || 'Unknown company',
            latestStatus: latest.status,
            applicationCount: list.length,
            lastActivity: latest.updatedAt,
            applications: list.map(ref),
          };
        })
        .sort((a, b) => b.lastActivity.getTime() - a.lastActivity.getTime());

      return {
        candidateId,
        profile: card,
        pipeline: {
          total: apps.length,
          groups,
          appliedTotal: sent.length,
          companiesApplied,
          rates: ratesFor({ appliedTotal: sent.length, interviewing, offer }),
          basis:
            'Counted from current application statuses. An application that was rejected after an interview is counted as rejected.',
        },
        notApplied: { applications: openApps, radar: radarBlock },
        attention,
        activity: activity.slice(0, 10),
        companies,
      };
    },
  };
}

export type OverviewService = ReturnType<typeof createOverviewService>;
