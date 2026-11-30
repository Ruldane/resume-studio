import type { MatchGrade, RequirementPriority, RequirementType } from '@resume-studio/domain';
import { clusterIdFor, findTermOccurrences, resolveRequirementTerm } from './keywords';

/**
 * Transparent diagnostics (§14.1). Every metric exposes its raw numerator/denominator, a version and a
 * plain-English explanation. These are internal diagnostics, not predictions: there is deliberately no
 * pass-likelihood, interview-chance or universal employer score anywhere in this module.
 */
export const METRIC_VERSION = 'metrics-2026-11-30.1';

/** Credit per assessable grade. unknown/conflicting are not assessable and are excluded from the denominator. */
export const GRADE_CREDIT = { direct: 1, transferable: 0.65, partial: 0.35, missing: 0 } as const;

export type Metric = {
  metric: string;
  version: string;
  numerator: number;
  denominator: number;
  /** null when the denominator is 0 (shown as "N/A"). */
  value: number | null;
  display: string;
  explanation: string;
};

const round = (n: number) => Math.round(n * 1000) / 1000;
const fmt = (n: number) => String(round(n));
const pct = (value: number | null) => (value === null ? 'N/A' : `${Math.round(value * 100)}%`);
const ratio = (n: number, d: number) => (d === 0 ? null : n / d);

export type AlignmentItem = {
  requirementId: string;
  grade: MatchGrade;
  weight: 1 | 2 | 3;
  priority: RequirementPriority;
  type?: RequirementType;
};

export type RequirementAlignment = Metric & {
  metric: 'requirement_alignment';
  conservativeLowerBound: { numerator: number; denominator: number; value: number | null; display: string };
  unknown: { count: number; weight: number };
  conflicting: { count: number; weight: number };
  assessed: { count: number; total: number };
  /** Logistics/eligibility requirements are shown separately and never scored as competency fit. */
  excludedLogistics: string[];
  missingMustHaves: string[];
};

export function computeRequirementAlignment(items: readonly AlignmentItem[]): RequirementAlignment {
  let numerator = 0;
  let denominator = 0;
  const unknown = { count: 0, weight: 0 };
  const conflicting = { count: 0, weight: 0 };
  const excludedLogistics: string[] = [];
  const missingMustHaves: string[] = [];
  let assessedCount = 0;
  let total = 0;

  for (const item of items) {
    if (item.type === 'logistics') {
      excludedLogistics.push(item.requirementId);
      continue;
    }
    total++;
    if (item.grade === 'unknown') {
      unknown.count++;
      unknown.weight += item.weight;
      continue;
    }
    if (item.grade === 'conflicting') {
      conflicting.count++;
      conflicting.weight += item.weight;
      continue;
    }
    assessedCount++;
    numerator += item.weight * GRADE_CREDIT[item.grade];
    denominator += item.weight;
    if (item.grade === 'missing' && item.priority === 'must') missingMustHaves.push(item.requirementId);
  }
  numerator = round(numerator);
  const value = ratio(numerator, denominator);
  const lbDenominator = denominator + unknown.weight + conflicting.weight;
  const lbValue = ratio(numerator, lbDenominator);
  const lowerBound = { numerator, denominator: lbDenominator, value: lbValue, display: pct(lbValue) };

  const explanation =
    value === null
      ? `No assessable competency requirements (${unknown.count} unknown, ${conflicting.count} conflicting), so alignment is N/A.`
      : `Weighted credit ${fmt(numerator)} / assessable weight ${denominator} (direct=1, transferable=0.65, partial=0.35, missing=0). ` +
        `${assessedCount} of ${total} competency requirements assessed; ${unknown.count} unknown (weight ${unknown.weight}) and ` +
        `${conflicting.count} conflicting (weight ${conflicting.weight}) excluded. Conservative lower bound counting them as 0: ` +
        `${fmt(numerator)} / ${lbDenominator}. ${missingMustHaves.length} must-have requirement(s) confirmed missing.`;

  return {
    metric: 'requirement_alignment',
    version: METRIC_VERSION,
    numerator,
    denominator,
    value,
    display: pct(value),
    explanation,
    conservativeLowerBound: lowerBound,
    unknown,
    conflicting,
    assessed: { count: assessedCount, total },
    excludedLogistics,
    missingMustHaves,
  };
}

export type CoverageRequirement = {
  requirementId: string;
  canonical: string;
  /** Job wording; the reference for exact vs alias representation. */
  phrase: string;
  weight: 1 | 2 | 3;
  grade: MatchGrade;
};

export type KeywordCoverage = Metric & {
  metric: 'supported_keyword_coverage';
  exact: { count: number; weight: number };
  alias: { count: number; weight: number };
  /** Canonical names of eligible clusters not found in the document. */
  notRepresented: string[];
  /** Requirements not eligible because the candidate match is not direct. */
  excluded: { unknown: number; missing: number; other: number };
};

/**
 * Supported keyword coverage = Σ weight of confirmed-direct clusters represented in the document /
 * Σ weight of confirmed-direct clusters. Alias clusters are deduplicated (max weight per cluster). Whether the
 * wording reads naturally is not judged here (needs review).
 */
export function computeKeywordCoverage(input: {
  documentText: string;
  requirements: readonly CoverageRequirement[];
}): KeywordCoverage {
  const excluded = { unknown: 0, missing: 0, other: 0 };
  const clusters = new Map<string, { canonical: string; weight: number; reqs: CoverageRequirement[] }>();
  for (const r of input.requirements) {
    if (r.grade !== 'direct') {
      if (r.grade === 'unknown') excluded.unknown++;
      else if (r.grade === 'missing') excluded.missing++;
      else excluded.other++;
      continue;
    }
    const id = clusterIdFor(r.canonical);
    const cluster = clusters.get(id) ?? { canonical: r.canonical, weight: 0, reqs: [] };
    cluster.weight = Math.max(cluster.weight, r.weight);
    cluster.reqs.push(r);
    clusters.set(id, cluster);
  }

  const exact = { count: 0, weight: 0 };
  const alias = { count: 0, weight: 0 };
  const notRepresented: string[] = [];
  let numerator = 0;
  let denominator = 0;
  for (const cluster of clusters.values()) {
    denominator += cluster.weight;
    let state: 'exact' | 'alias' | null = null;
    for (const r of cluster.reqs) {
      const { surface } = resolveRequirementTerm(r);
      const hits = findTermOccurrences(input.documentText, surface);
      if (hits.some((h) => h.state === 'exact')) {
        state = 'exact';
        break;
      }
      if (hits.length) state = 'alias';
    }
    if (state === null) {
      notRepresented.push(cluster.canonical);
      continue;
    }
    numerator += cluster.weight;
    const bucket = state === 'exact' ? exact : alias;
    bucket.count++;
    bucket.weight += cluster.weight;
  }

  const value = ratio(numerator, denominator);
  const explanation =
    value === null
      ? 'No requirements have confirmed direct evidence, so supported keyword coverage is N/A.'
      : `${numerator} of ${denominator} weight of confirmed-direct keyword clusters appear in the document ` +
        `(${exact.count} with the job's exact wording, ${alias.count} via an accepted alias). ` +
        `Not represented: ${notRepresented.length ? notRepresented.join(', ') : 'none'}. ` +
        `Excluded non-direct requirements: ${excluded.unknown} unknown, ${excluded.missing} missing, ${excluded.other} other. ` +
        'Wording match is distinct from competency match.';

  return {
    metric: 'supported_keyword_coverage',
    version: METRIC_VERSION,
    numerator,
    denominator,
    value,
    display: pct(value),
    explanation,
    exact,
    alias,
    notRepresented,
    excluded,
  };
}

export type ContentRetention = Metric & {
  metric: 'content_retention';
  justifiedOmissions: string[];
  unjustifiedOmissions: string[];
  critical: { claimId: string; retained: boolean }[];
  newSupportedFacts: number;
};

/** Content retention = retained distinct relevant base claims / relevant base claims. Word count is not quality. */
export function computeContentRetention(input: {
  relevantBaseClaimIds: readonly string[];
  retainedClaimIds: readonly string[];
  justifiedOmissionIds?: readonly string[];
  criticalClaimIds?: readonly string[];
  newSupportedClaimIds?: readonly string[];
}): ContentRetention {
  const relevant = [...new Set(input.relevantBaseClaimIds)];
  const retained = new Set(input.retainedClaimIds);
  const justified = new Set(input.justifiedOmissionIds ?? []);
  const numerator = relevant.filter((id) => retained.has(id)).length;
  const denominator = relevant.length;
  const omitted = relevant.filter((id) => !retained.has(id));
  const justifiedOmissions = omitted.filter((id) => justified.has(id));
  const unjustifiedOmissions = omitted.filter((id) => !justified.has(id));
  const critical = (input.criticalClaimIds ?? []).map((claimId) => ({
    claimId,
    retained: retained.has(claimId),
  }));
  const newSupportedFacts = new Set(input.newSupportedClaimIds ?? []).size;
  const value = ratio(numerator, denominator);
  const explanation =
    value === null
      ? 'No relevant base claims, so content retention is N/A.'
      : `${numerator} of ${denominator} relevant base claims retained; ${justifiedOmissions.length} omitted with justification, ` +
        `${unjustifiedOmissions.length} omitted without justification; ` +
        `${critical.filter((c) => !c.retained).length} of ${critical.length} critical claims missing; ` +
        `${newSupportedFacts} new supported facts counted separately.`;
  return {
    metric: 'content_retention',
    version: METRIC_VERSION,
    numerator,
    denominator,
    value,
    display: pct(value),
    explanation,
    justifiedOmissions,
    unjustifiedOmissions,
    critical,
    newSupportedFacts,
  };
}
