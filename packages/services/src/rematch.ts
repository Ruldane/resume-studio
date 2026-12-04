/**
 * Re-runs requirement matching for the candidate's open applications after new evidence was confirmed, and reports
 * what changed ("2 applications now cover Kubernetes"). Matching is deterministic host work (no model). Nothing is
 * edited: a tailored resume only gets a "new evidence available" hint, and the user starts the normal tailoring run.
 */
import type { Actor } from './actor';
import type { DocumentService } from './documents';
import type { JobService } from './jobs';

/** Applications that can still use new evidence. Closed ones (rejected, withdrawn, archived) are left alone. */
export const OPEN_APPLICATION_STATUSES = new Set([
  'saved',
  'analyzing',
  'drafting',
  'ready',
  'applied',
  'contacted',
  'interviewing',
  'offer',
]);

const RANK: Record<string, number> = {
  conflicting: 0,
  missing: 0,
  unknown: 1,
  partial: 2,
  transferable: 3,
  direct: 4,
};
const COVERED = new Set(['direct', 'transferable']);

export interface RequirementChange {
  requirementId: string;
  canonical: string;
  phrase: string;
  from: string;
  to: string;
}

export interface ApplicationImpact {
  applicationId: string;
  jobTitle: string;
  company: string;
  status: string;
  improved: RequirementChange[];
  /** The application has its own tailored resume: offer "New evidence available - propose an update". */
  hasTailoredResume: boolean;
}

export interface RematchImpact {
  at: string;
  /** Open applications that were matched again. */
  checked: number;
  /** Only applications where at least one requirement is better covered. */
  applications: ApplicationImpact[];
  /** Plain-English lines for the screen and the MCP result. */
  summary: string[];
}

export interface RematchDeps {
  jobs: Pick<JobService, 'listApplications' | 'getMatches' | 'matchApplication'>;
  documents: Pick<DocumentService, 'list'>;
  now?: () => Date;
}

/** The deterministic re-match only needs the application write scope that the confirming action implies. */
const withMatchScope = (a: Actor): Actor =>
  a.kind === 'mcp_token' ? { ...a, scopes: [...new Set([...a.scopes, 'applications:write'])] } : a;

export function summarizeImpact(applications: readonly ApplicationImpact[], checked: number): string[] {
  const byRequirement = new Map<string, Set<string>>();
  let otherImproved = 0;
  for (const app of applications) {
    for (const c of app.improved) {
      if (COVERED.has(c.to) && !COVERED.has(c.from)) {
        const set = byRequirement.get(c.canonical) ?? new Set<string>();
        set.add(app.applicationId);
        byRequirement.set(c.canonical, set);
      } else otherImproved++;
    }
  }
  const lines = [...byRequirement.entries()]
    .sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0]))
    .map(
      ([canonical, apps]) =>
        `${apps.size} application${apps.size === 1 ? '' : 's'} now ${apps.size === 1 ? 'covers' : 'cover'} ${canonical}`,
    );
  if (otherImproved > 0)
    lines.push(`${otherImproved} more requirement${otherImproved === 1 ? ' is' : 's are'} better supported`);
  if (lines.length === 0)
    lines.push(
      checked === 0
        ? 'There is no open application to match yet.'
        : `Matching was re-run for ${checked} open application${checked === 1 ? '' : 's'}; no requirement changed grade.`,
    );
  return lines;
}

export function createRematcher(deps: RematchDeps) {
  const now = deps.now ?? (() => new Date());
  return async function rematchOpenApplications(actor: Actor, candidateId: string): Promise<RematchImpact> {
    const matcher = withMatchScope(actor);
    const apps = (await deps.jobs.listApplications(actor, { candidateId })).filter((a) =>
      OPEN_APPLICATION_STATUSES.has(a.status),
    );
    const impacted: ApplicationImpact[] = [];
    for (const app of apps) {
      const before = await deps.jobs.getMatches(actor, app.id);
      const beforeGrade = new Map(before.items.map((i) => [i.requirement.id, i.match?.grade ?? null]));
      await deps.jobs.matchApplication(matcher, app.id);
      const after = await deps.jobs.getMatches(actor, app.id);
      const improved: RequirementChange[] = [];
      for (const { requirement, match } of after.items) {
        const from = beforeGrade.get(requirement.id);
        const to = match?.grade;
        // A requirement that had no stored grade yet has no "before": it is reported by the next matching view.
        if (!from || !to) continue;
        if ((RANK[to] ?? 0) > (RANK[from] ?? 0))
          improved.push({
            requirementId: requirement.id,
            canonical: requirement.canonical,
            phrase: requirement.phrase,
            from,
            to,
          });
      }
      if (improved.length === 0) continue;
      const docs = await deps.documents.list(actor, { applicationId: app.id });
      impacted.push({
        applicationId: app.id,
        jobTitle: app.jobTitle,
        company: app.company,
        status: app.status,
        improved,
        hasTailoredResume: docs.some((d) => d.kind === 'resume'),
      });
    }
    return {
      at: now().toISOString(),
      checked: apps.length,
      applications: impacted,
      summary: summarizeImpact(impacted, apps.length),
    };
  };
}

export type Rematcher = ReturnType<typeof createRematcher>;
