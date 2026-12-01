/**
 * Host rules for a proof-of-work plan the model proposes (pure). The plan is a to-do list, never a claim:
 *  - `buildsOnClaimIds` keeps only this candidate's confirmed claims;
 *  - the repository tree is sanitised (relative paths only, no traversal, no secret-looking files, bounded);
 *  - links are stripped and secrets redacted from every text field;
 *  - the effort is recomputed from the steps, so a plan cannot hide that it is bigger than a weekend.
 */
import type { ProofProjectPlanOutput } from '@resume-studio/ai';
import { redactSecrets } from '@resume-studio/security';

export const WEEKEND_HOURS = 20;

export interface GuardedPlan {
  title: string;
  goal: string;
  scope: { included: string[]; excluded: string[] };
  steps: Array<{ title: string; detail: string; hours: number }>;
  estimatedHours: number;
  repoName: string;
  repoTree: string[];
  readmeOutline: Array<{ heading: string; points: string[] }>;
  doneCriteria: string[];
  demonstrates: string;
  buildsOn: Array<{ id: string; label: string }>;
  /** Host notes in plain English (UI copy). */
  notes: string[];
  guards: { rejectedClaimIds: number; droppedPaths: number; strippedLinks: number };
}

const SECRET_PATH = /(^|\/)(\.env(\..*)?|id_rsa.*|.*\.pem|.*\.key|credentials(\..*)?|secrets?(\..*)?)$/i;

export function sanitizeTree(paths: readonly string[]): { tree: string[]; dropped: number } {
  const out: string[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  for (const raw of paths) {
    const p = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+/g, '/').replace(/^\//, '');
    const bad =
      !p ||
      /^\s*(\/|\\|[a-zA-Z]:)/.test(raw) ||
      p.includes('..') ||
      SECRET_PATH.test(p.replace(/\/$/, '')) ||
      // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
      /[\0-\x1f]/.test(p);
    if (bad || seen.has(p)) {
      if (bad) dropped++;
      continue;
    }
    seen.add(p);
    out.push(p);
  }
  return { tree: out.slice(0, 60), dropped };
}

const stripLinks = (s: string, counter: { n: number }) =>
  redactSecrets(
    s.replace(/\b(?:https?:\/\/|www\.)\S+/gi, () => {
      counter.n++;
      return '';
    }),
  )
    .replace(/\s{2,}/g, ' ')
    .trim();

export function guardProofPlan(
  out: ProofProjectPlanOutput,
  confirmed: ReadonlyMap<string, { id: string; entityLabel: string }>,
): GuardedPlan {
  const links = { n: 0 };
  const t = (s: string) => stripLinks(s, links);
  const notes: string[] = [];
  const known = [...new Set(out.buildsOnClaimIds.filter((id) => confirmed.has(id)))];
  const rejectedClaimIds =
    out.buildsOnClaimIds.length - out.buildsOnClaimIds.filter((id) => confirmed.has(id)).length;
  const { tree, dropped } = sanitizeTree(out.repoTree);
  if (dropped > 0)
    notes.push(
      `${dropped} unsafe or invalid path${dropped === 1 ? ' was' : 's were'} removed from the repository tree.`,
    );
  const steps = out.steps.map((s) => ({
    title: t(s.title),
    detail: t(s.detail),
    hours: Math.round(s.hours * 4) / 4,
  }));
  const total = Math.round(steps.reduce((a, s) => a + s.hours, 0) * 2) / 2;
  if (Math.abs(total - out.estimatedHours) > Math.max(2, out.estimatedHours * 0.3))
    notes.push(`The steps add up to about ${total} hours; that is the estimate shown.`);
  if (total > WEEKEND_HOURS)
    notes.push(`This is more than a weekend (about ${total} hours). Cut scope before starting.`);
  if (links.n > 0)
    notes.push('Links in the plan were removed; add real ones yourself when the repository exists.');
  return {
    title: t(out.title),
    goal: t(out.goal),
    scope: { included: out.scope.included.map(t), excluded: out.scope.excluded.map(t) },
    steps,
    estimatedHours: Math.max(2, total),
    repoName: out.repoName,
    repoTree: tree,
    readmeOutline: out.readmeOutline.map((o) => ({ heading: t(o.heading), points: o.points.map(t) })),
    doneCriteria: out.doneCriteria.map(t),
    demonstrates: t(out.demonstrates),
    buildsOn: known.map((id) => ({ id, label: confirmed.get(id)!.entityLabel })),
    notes,
    guards: { rejectedClaimIds, droppedPaths: dropped, strippedLinks: links.n },
  };
}
