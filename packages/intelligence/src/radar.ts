import type { RequirementPriority, RequirementType } from '@resume-studio/domain';
import { keywordKey, resolveRequirementTerm } from './keywords';
import { type MatchClaim, matchRequirement } from './matching';

/**
 * Market radar (deterministic, no model calls): maps what a set of postings asks for against a candidate's
 * CONFIRMED evidence. Counts, never probabilities: there is no chance-of-hire or pass-likelihood anywhere here.
 *
 * Definitions (all included in the response through RADAR_METRIC_VERSION so a change is visible):
 * - Term: a taxonomy term, or a free-text requirement keyed `custom:<normalised canonical>`. Logistics
 *   requirements are excluded; responsibility lines are kept only when they resolve to a taxonomy term.
 * - Must-have: priority `must`. Everything else (`preferred`, `other`) is nice-to-have. When a posting states
 *   the same term twice, the must-have wins; a term counts once per posting.
 * - Support: evidence-gated term match against confirmed claims only. `supported` = direct match;
 *   `transferable` = a more specific confirmed concept; everything else = `missing` (unknown is not "has it").
 *   Years-of-experience thresholds are NOT evaluated here (a keyword match cannot establish duration).
 * - Per-job coverage: must-haves supported / must-haves total ("x of y"). Transferable is counted separately.
 * - Strong match: at least `minMustHaves` must-haves and supported/total >= `strongThreshold`.
 * - Unlock: for one missing term, how many currently-not-strong postings would become strong if that term
 *   (and only it) were supported. Singles are ranked; pairs are computed only among the top 10 singles.
 * - Rising: only when the set spans >= 14 days and has >= 10 analysable postings. Postings are split by
 *   capture date into an older and a newer half; a term rises when its share of postings grew by >= 15
 *   points and it appears in >= 2 newer postings.
 */
export const RADAR_METRIC_VERSION = 'radar-2026-11-30.1';
export const RADAR_MAX_JOBS = 60;

export const RADAR_DEFAULTS = {
  strongThreshold: 0.8,
  minMustHaves: 3,
  risingMinSpanDays: 14,
  risingMinJobs: 10,
  risingMinDelta: 0.15,
  risingMinNewerCount: 2,
  unlockTopSingles: 10,
  unlockTopPairs: 3,
} as const;

export type RadarRequirementInput = {
  phrase: string;
  canonical: string;
  priority: RequirementPriority;
  type: RequirementType;
  termIds?: string[];
};

export type RadarJobInput = {
  id: string;
  title: string;
  company: string;
  /** ISO capture date (snapshot fetch time). */
  capturedAt: string;
  /** An application already exists for this job for the candidate. */
  applied: boolean;
  requirements: readonly RadarRequirementInput[];
};

export type RadarOptions = {
  strongThreshold?: number;
  minMustHaves?: number;
};

export type TermSupport = 'supported' | 'transferable' | 'missing';

export type TermDemand = {
  termKey: string;
  label: string;
  taxonomy: boolean;
  /** Postings requiring it at all (must or nice). */
  jobCount: number;
  mustCount: number;
  niceCount: number;
  support: TermSupport;
  evidenceClaimIds: string[];
};

export type JobCoverage = {
  jobId: string;
  title: string;
  company: string;
  capturedAt: string;
  applied: boolean;
  mustTotal: number;
  mustSupported: number;
  mustTransferable: number;
  niceTotal: number;
  niceSupported: number;
  /** Must-have labels with no direct support (transferable ones included, flagged in `transferableMust`). */
  missingMust: string[];
  transferableMust: string[];
  noRequirements: boolean;
  strong: boolean;
  /** Strong and no application exists yet. */
  notYetApplied: boolean;
  /** "3 of 4 must-haves supported" */
  display: string;
};

export type UnlockTerm = {
  termKey: string;
  label: string;
  support: TermSupport;
  /** Postings that would become strong matches if only this term were supported. */
  unlocks: number;
  /** Postings listing it as a must-have. */
  mustCount: number;
  jobIds: string[];
  /** "Supporting Kubernetes would bring 14 of 30 offers to the strong-match threshold." */
  statement: string;
};

export type UnlockPair = {
  termKeys: [string, string];
  labels: [string, string];
  unlocks: number;
  statement: string;
};

export type RisingTerm = {
  termKey: string;
  label: string;
  olderCount: number;
  newerCount: number;
  olderShare: number;
  newerShare: number;
  delta: number;
  support: TermSupport;
};

export type RisingResult =
  | {
      status: 'ok';
      olderJobs: number;
      newerJobs: number;
      splitDate: string;
      terms: RisingTerm[];
    }
  | { status: 'insufficient'; reason: string; spanDays: number; analysedJobs: number };

export type RadarAnalysis = {
  metricVersion: typeof RADAR_METRIC_VERSION;
  options: { strongThreshold: number; minMustHaves: number };
  totalJobs: number;
  /** Postings with at least one analysable requirement. */
  analysedJobs: number;
  demand: TermDemand[];
  jobs: JobCoverage[];
  strongMatches: JobCoverage[];
  unlock: { singles: UnlockTerm[]; pairs: UnlockPair[] };
  rising: RisingResult;
};

const DAY_MS = 86_400_000;

type JobTerm = {
  key: string;
  label: string;
  taxonomy: boolean;
  must: boolean;
  sample: RadarRequirementInput;
};

function termsOfJob(job: RadarJobInput): JobTerm[] {
  const byKey = new Map<string, JobTerm>();
  for (const req of job.requirements) {
    if (req.type === 'logistics') continue;
    const { term } = resolveRequirementTerm(req);
    if (!term && req.type === 'responsibility') continue;
    const label = term?.canonical ?? req.canonical.trim().replace(/\s+/g, ' ');
    const key = term ? term.id : `custom:${keywordKey(req.canonical)}`;
    if (!key || key === 'custom:' || !label) continue;
    const must = req.priority === 'must';
    const prev = byKey.get(key);
    if (prev) prev.must = prev.must || must;
    else byKey.set(key, { key, label, taxonomy: term !== null, must, sample: req });
  }
  return [...byKey.values()];
}

const share = (n: number, d: number) => (d === 0 ? 0 : Math.round((n / d) * 1000) / 1000);
const byLabel = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label, 'en');

export function analyzeRadar(
  jobs: readonly RadarJobInput[],
  claims: readonly MatchClaim[],
  options: RadarOptions = {},
): RadarAnalysis {
  const strongThreshold = options.strongThreshold ?? RADAR_DEFAULTS.strongThreshold;
  const minMustHaves = options.minMustHaves ?? RADAR_DEFAULTS.minMustHaves;
  // Only confirmed claims can support a term; the matcher then applies its own evidence gating.
  const confirmed = claims.filter((c) => c.assertionStatus === 'confirmed');

  const jobTerms = new Map(jobs.map((j) => [j.id, termsOfJob(j)]));

  // 1. Term support (computed once per unique term, independent of any single posting's wording).
  const support = new Map<string, { support: TermSupport; evidence: string[] }>();
  for (const terms of jobTerms.values()) {
    for (const t of terms) {
      if (support.has(t.key)) continue;
      const m = matchRequirement(
        { phrase: t.label, canonical: t.label, termIds: t.taxonomy ? [t.key] : undefined },
        confirmed,
      );
      support.set(t.key, {
        support: m.grade === 'direct' ? 'supported' : m.grade === 'transferable' ? 'transferable' : 'missing',
        evidence: m.grade === 'direct' || m.grade === 'transferable' ? m.evidence.map((e) => e.claimId) : [],
      });
    }
  }
  const supportOf = (key: string): TermSupport => support.get(key)?.support ?? 'missing';

  // 2. Demand.
  const demandMap = new Map<string, TermDemand>();
  for (const terms of jobTerms.values()) {
    for (const t of terms) {
      const d = demandMap.get(t.key) ?? {
        termKey: t.key,
        label: t.label,
        taxonomy: t.taxonomy,
        jobCount: 0,
        mustCount: 0,
        niceCount: 0,
        support: supportOf(t.key),
        evidenceClaimIds: (support.get(t.key)?.evidence ?? []).slice(0, 3),
      };
      d.jobCount += 1;
      if (t.must) d.mustCount += 1;
      else d.niceCount += 1;
      demandMap.set(t.key, d);
    }
  }
  const demand = [...demandMap.values()].sort(
    (a, b) => b.jobCount - a.jobCount || b.mustCount - a.mustCount || byLabel(a, b),
  );

  // 3. Per-job coverage.
  const coverage: JobCoverage[] = jobs.map((job) => {
    const terms = jobTerms.get(job.id) ?? [];
    const must = terms.filter((t) => t.must);
    const nice = terms.filter((t) => !t.must);
    const mustSupported = must.filter((t) => supportOf(t.key) === 'supported').length;
    const transferableMust = must.filter((t) => supportOf(t.key) === 'transferable');
    const strong =
      must.length >= minMustHaves && must.length > 0 && mustSupported / must.length >= strongThreshold;
    return {
      jobId: job.id,
      title: job.title,
      company: job.company,
      capturedAt: job.capturedAt,
      applied: job.applied,
      mustTotal: must.length,
      mustSupported,
      mustTransferable: transferableMust.length,
      niceTotal: nice.length,
      niceSupported: nice.filter((t) => supportOf(t.key) === 'supported').length,
      missingMust: must.filter((t) => supportOf(t.key) !== 'supported').map((t) => t.label),
      transferableMust: transferableMust.map((t) => t.label),
      noRequirements: terms.length === 0,
      strong,
      notYetApplied: strong && !job.applied,
      display:
        must.length === 0
          ? terms.length === 0
            ? 'No requirements could be extracted'
            : 'No must-haves identified'
          : `${mustSupported} of ${must.length} must-have${must.length === 1 ? '' : 's'} supported`,
    };
  });
  const strongMatches = coverage
    .filter((c) => c.strong)
    .sort(
      (a, b) =>
        Number(b.notYetApplied) - Number(a.notYetApplied) ||
        b.mustSupported - a.mustSupported ||
        a.title.localeCompare(b.title, 'en') ||
        a.jobId.localeCompare(b.jobId),
    );

  // 4. Unlock analysis.
  const becomesStrong = (job: JobCoverage, extra: number) =>
    job.mustTotal >= minMustHaves && (job.mustSupported + extra) / job.mustTotal >= strongThreshold;
  const mustMissingKeys = new Map<string, Set<string>>();
  for (const job of jobs) {
    const set = new Set<string>();
    for (const t of jobTerms.get(job.id) ?? [])
      if (t.must && supportOf(t.key) !== 'supported') set.add(t.key);
    mustMissingKeys.set(job.id, set);
  }
  const total = jobs.length;
  const candidates = [...demandMap.values()].filter((d) => d.mustCount > 0 && d.support !== 'supported');
  const singles: UnlockTerm[] = candidates
    .map((d) => {
      const jobIds = coverage
        .filter((c) => !c.strong && mustMissingKeys.get(c.jobId)?.has(d.termKey) && becomesStrong(c, 1))
        .map((c) => c.jobId);
      return {
        termKey: d.termKey,
        label: d.label,
        support: d.support,
        unlocks: jobIds.length,
        mustCount: d.mustCount,
        jobIds,
        statement: `Supporting ${d.label} would bring ${jobIds.length} of ${total} offers to the strong-match threshold.`,
      };
    })
    .filter((u) => u.unlocks > 0)
    .sort((a, b) => b.unlocks - a.unlocks || b.mustCount - a.mustCount || byLabel(a, b));

  const top = singles.slice(0, RADAR_DEFAULTS.unlockTopSingles);
  const pairs: UnlockPair[] = [];
  for (let i = 0; i < top.length; i++) {
    for (let j = i + 1; j < top.length; j++) {
      const a = top[i]!;
      const b = top[j]!;
      const n = coverage.filter((c) => {
        if (c.strong) return false;
        const miss = mustMissingKeys.get(c.jobId)!;
        const gain = Number(miss.has(a.termKey)) + Number(miss.has(b.termKey));
        return gain > 0 && becomesStrong(c, gain);
      }).length;
      // A pair is only interesting when it unlocks more than the better of its parts alone.
      if (n > Math.max(a.unlocks, b.unlocks)) {
        pairs.push({
          termKeys: [a.termKey, b.termKey],
          labels: [a.label, b.label],
          unlocks: n,
          statement: `Supporting both ${a.label} and ${b.label} would bring ${n} of ${total} offers to the strong-match threshold.`,
        });
      }
    }
  }
  pairs.sort((a, b) => b.unlocks - a.unlocks || a.labels.join('+').localeCompare(b.labels.join('+'), 'en'));

  // 5. Rising terms.
  const rising = computeRising(jobs, jobTerms, supportOf);

  return {
    metricVersion: RADAR_METRIC_VERSION,
    options: { strongThreshold, minMustHaves },
    totalJobs: total,
    analysedJobs: coverage.filter((c) => !c.noRequirements).length,
    demand,
    jobs: coverage,
    strongMatches,
    unlock: { singles, pairs: pairs.slice(0, RADAR_DEFAULTS.unlockTopPairs) },
    rising,
  };
}

function computeRising(
  jobs: readonly RadarJobInput[],
  jobTerms: Map<string, JobTerm[]>,
  supportOf: (key: string) => TermSupport,
): RisingResult {
  const dated = jobs
    .filter((j) => (jobTerms.get(j.id) ?? []).length > 0)
    .map((j) => ({ job: j, time: Date.parse(j.capturedAt) }))
    .filter((j) => Number.isFinite(j.time))
    .sort((a, b) => a.time - b.time || a.job.id.localeCompare(b.job.id));
  const spanDays = dated.length ? (dated[dated.length - 1]!.time - dated[0]!.time) / DAY_MS : 0;
  const roundedSpan = Math.round(spanDays * 10) / 10;
  if (dated.length < RADAR_DEFAULTS.risingMinJobs) {
    return {
      status: 'insufficient',
      reason: `Not enough data: rising terms need at least ${RADAR_DEFAULTS.risingMinJobs} postings with requirements (this set has ${dated.length}).`,
      spanDays: roundedSpan,
      analysedJobs: dated.length,
    };
  }
  if (spanDays < RADAR_DEFAULTS.risingMinSpanDays) {
    return {
      status: 'insufficient',
      reason: `Not enough data: rising terms need postings captured over at least ${RADAR_DEFAULTS.risingMinSpanDays} days (this set spans ${Math.floor(spanDays)}).`,
      spanDays: roundedSpan,
      analysedJobs: dated.length,
    };
  }
  const half = Math.floor(dated.length / 2);
  const older = dated.slice(0, half);
  const newer = dated.slice(half);
  const count = (group: typeof dated) => {
    const m = new Map<string, { label: string; n: number }>();
    for (const { job } of group)
      for (const t of jobTerms.get(job.id) ?? []) {
        const e = m.get(t.key) ?? { label: t.label, n: 0 };
        e.n += 1;
        m.set(t.key, e);
      }
    return m;
  };
  const o = count(older);
  const n = count(newer);
  const terms: RisingTerm[] = [];
  for (const [key, { label, n: newerCount }] of n) {
    const olderCount = o.get(key)?.n ?? 0;
    const olderShare = share(olderCount, older.length);
    const newerShare = share(newerCount, newer.length);
    const delta = Math.round((newerShare - olderShare) * 1000) / 1000;
    if (newerCount >= RADAR_DEFAULTS.risingMinNewerCount && delta >= RADAR_DEFAULTS.risingMinDelta) {
      terms.push({
        termKey: key,
        label,
        olderCount,
        newerCount,
        olderShare,
        newerShare,
        delta,
        support: supportOf(key),
      });
    }
  }
  terms.sort((a, b) => b.delta - a.delta || b.newerCount - a.newerCount || byLabel(a, b));
  return {
    status: 'ok',
    olderJobs: older.length,
    newerJobs: newer.length,
    splitDate: new Date(newer[0]!.time).toISOString(),
    terms,
  };
}
