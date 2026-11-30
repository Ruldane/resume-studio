/**
 * Deterministic workflow steps (SPEC §10.1, §21). These operations have no model call: requirement extraction is
 * read from the stored job analysis, evidence matching uses the intelligence package, and the factual and policy
 * gates re-verify the proposals a run created. Nothing here can be widened or skipped by model output.
 */
import { applyOperations, checkDocument, findBlock, hasBlockingFindings } from '@resume-studio/documents';
import {
  type AnyDocument,
  type MatchGrade,
  ProposalOperation,
  type WorkflowNode,
} from '@resume-studio/domain';
import { type MatchClaim, matchRequirement } from '@resume-studio/intelligence';
import { z } from 'zod';
import { type ClaimLite, type JobLite, numbersIn } from './run-tools';

/** Steps the engine executes itself. A `model` step with one of these names is still rejected (no prompt contract). */
export function isDeterministicNode(node: Pick<WorkflowNode, 'kind' | 'operation'>): boolean {
  return node.kind === 'deterministic' || (node.kind === 'review' && node.operation === 'fact_review');
}

export const DETERMINISTIC_OPERATIONS = [
  'freeze_context',
  'extract_job_requirements',
  'match_evidence',
  'fact_review',
  'policy_check',
  'ats_audit',
] as const;

export function extractRequirementsOutput(job: JobLite) {
  const count = (p: string) => job.requirements.filter((r) => r.priority === p).length;
  return {
    source: 'stored_job_analysis' as const,
    title: job.title,
    company: job.company,
    counts: { total: job.requirements.length, must: count('must'), preferred: count('preferred') },
    requirements: job.requirements.map((r) => ({
      id: r.id,
      phrase: r.phrase,
      priority: r.priority,
      weight: r.weight,
    })),
  };
}

const toMatchClaim = (c: ClaimLite): MatchClaim => ({
  id: c.id,
  predicate: c.predicate,
  valueText: c.valueText,
  entityLabel: c.entityLabel,
  assertionStatus: 'confirmed',
  verification: 'candidate_attested',
});

export function matchEvidenceOutput(job: JobLite, claims: readonly ClaimLite[]) {
  const matchClaims = claims.map(toMatchClaim);
  const matches = job.requirements.map((r) => {
    const m = matchRequirement({ phrase: r.phrase, canonical: r.canonical ?? r.phrase }, matchClaims);
    return {
      requirementId: r.id,
      phrase: r.phrase,
      priority: r.priority,
      grade: m.grade,
      claimIds: m.evidence.map((e) => e.claimId),
      suggestedAction: m.suggestedAction,
      rationale: m.rationale,
    };
  });
  const grades: Record<MatchGrade, number> = {
    direct: 0,
    transferable: 0,
    partial: 0,
    missing: 0,
    unknown: 0,
    conflicting: 0,
  };
  for (const m of matches) grades[m.grade]++;
  return {
    source: 'deterministic_matcher' as const,
    grades,
    // Not "missing": absence is only ever confirmed by the candidate. These simply have no evidence yet.
    mustHavesWithoutEvidence: matches
      .filter((m) => m.priority === 'must' && (m.grade === 'unknown' || m.grade === 'missing'))
      .map((m) => m.phrase),
    matches,
  };
}

export interface StoredProposal {
  id: string;
  operations: unknown;
}

export interface FactViolation {
  proposalId: string;
  index: number;
  reason: 'no_supporting_claim' | 'unknown_claim' | 'unsupported_number' | 'invalid_operation';
}

/**
 * Mandatory factual gate: every operation that adds or rewrites text must cite confirmed claims of this candidate
 * and may only contain numbers found in those claims (or, for rewrites, in the original text). Returns violations;
 * the engine fails the step (and asks for review) when any exist.
 */
export function factReview(input: {
  doc: AnyDocument;
  claims: readonly ClaimLite[];
  proposals: readonly StoredProposal[];
}) {
  const byId = new Map(input.claims.map((c) => [c.id, c]));
  const violations: FactViolation[] = [];
  let checked = 0;
  for (const p of input.proposals) {
    const parsed = z.array(ProposalOperation).safeParse(p.operations);
    if (!parsed.success) {
      violations.push({ proposalId: p.id, index: 0, reason: 'invalid_operation' });
      continue;
    }
    for (const [index, op] of parsed.data.entries()) {
      let texts: string[];
      let original = '';
      let cited: readonly string[];
      if (op.op === 'replaceText') {
        texts = [op.text];
        original = findBlock(input.doc, op.blockId)?.block.text ?? '';
        cited = op.claimIds;
      } else if (op.op === 'insertBlock') {
        texts = [op.block.text];
        cited = op.claimIds;
      } else if (op.op === 'addEntry') {
        const e = op.entry;
        texts = [
          e.title,
          e.organization ?? '',
          e.subtitle ?? '',
          ...e.description.map((b) => b.text),
          ...e.bullets.map((b) => b.text),
          ...e.items,
        ];
        cited = op.claimIds;
      } else continue;
      checked++;
      const fail = (reason: FactViolation['reason']) => violations.push({ proposalId: p.id, index, reason });
      if (cited.length === 0) {
        fail('no_supporting_claim');
        continue;
      }
      if (cited.some((id) => !byId.has(id))) {
        fail('unknown_claim');
        continue;
      }
      const known = new Set([
        ...numbersIn(original),
        ...cited.flatMap((id) => [...numbersIn(byId.get(id)?.valueText ?? '')]),
      ]);
      if (texts.some((t) => [...numbersIn(t)].some((n) => !known.has(n)))) fail('unsupported_number');
    }
  }
  return { checked, violations };
}

/** Applies stored proposal operations in order to an in-memory copy; nothing is persisted. */
export function previewProposals(doc: AnyDocument, proposals: readonly StoredProposal[]) {
  let current = doc;
  const conflicts: Array<{ proposalId: string; index: number; reason: string }> = [];
  for (const p of proposals) {
    const ops = z.array(ProposalOperation).safeParse(p.operations);
    if (!ops.success) continue;
    const r = applyOperations(current, ops.data);
    current = r.doc;
    for (const x of r.rejected) conflicts.push({ proposalId: p.id, index: x.index, reason: x.reason });
  }
  return { doc: current, conflicts };
}

/** Mandatory policy gate: the draft with every pending run proposal applied must have no blocking checks. */
export function policyCheck(input: {
  doc: AnyDocument;
  proposals: readonly StoredProposal[];
  policyVersion: string;
}) {
  const { doc, conflicts } = previewProposals(input.doc, input.proposals);
  const findings = checkDocument(doc);
  return {
    policyVersion: input.policyVersion,
    pendingProposals: input.proposals.length,
    conflicts,
    blockers: findings.filter((f) => f.severity === 'blocker'),
    warnings: findings.filter((f) => f.severity === 'warning').length,
    blocked: hasBlockingFindings(findings),
  };
}
