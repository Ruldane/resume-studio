/** Client-safe presentation labels for match grades, actions and verification. No server imports. */
export type Grade = 'direct' | 'transferable' | 'partial' | 'unknown' | 'missing' | 'conflicting';
export type Priority = 'must' | 'preferred' | 'other';

export const GRADE_LABEL: Record<Grade, string> = {
  direct: 'Direct',
  transferable: 'Transferable',
  partial: 'Partial',
  unknown: 'Unknown',
  missing: 'Missing',
  conflicting: 'Conflicting',
};

export const GRADE_STAMP: Record<Grade, string> = {
  direct: 'stamp-success',
  transferable: 'stamp-accent',
  partial: 'stamp-warning',
  unknown: 'stamp-muted',
  missing: 'stamp-danger',
  conflicting: 'stamp-copper',
};

export const GRADE_MEANING: Record<Grade, string> = {
  direct: 'Confirmed evidence names this requirement.',
  transferable: 'Confirmed evidence of a more specific or related skill; frame it honestly.',
  partial: 'Some evidence, but it does not establish everything the posting asks for.',
  unknown: 'Nothing usable yet. This is not the same as missing.',
  missing: 'The candidate confirmed they do not have this.',
  conflicting: 'Sources disagree; resolve before using.',
};

export const ACTION_LABEL: Record<string, string> = {
  include: 'Use this evidence',
  include_with_framing: 'Use with honest framing',
  ask_candidate: 'Ask the candidate',
  resolve_conflict: 'Resolve the conflict first',
  acknowledge_gap: 'Acknowledge the gap',
};

export const PRIORITY_LABEL: Record<Priority, string> = {
  must: 'Must have',
  preferred: 'Preferred',
  other: 'Other',
};

export const VERIFICATION_LABEL: Record<string, string> = {
  candidate_attested: 'Candidate-attested',
  document_supported: 'Document-supported',
  repository_observed: 'Repository-observed',
  independently_supported: 'Independently supported',
  inferred: 'Inferred',
  unknown: 'Unverified',
};

export const STATUSES = [
  'saved',
  'analyzing',
  'drafting',
  'ready',
  'applied',
  'contacted',
  'interviewing',
  'offer',
  'rejected',
  'withdrawn',
  'archived',
] as const;

export interface ReqView {
  id: string;
  phrase: string;
  canonical: string;
  priority: Priority;
  type: string;
  weight: number;
  priorityEvidence: string;
  spanStart: number | null;
  spanEnd: number | null;
  overrideReason: string | null;
}

export interface EvidenceView {
  claimId: string;
  why: string;
  claim: {
    id: string;
    entityLabel: string;
    predicate: string;
    valueText: string;
    assertionStatus: string;
    verification: string;
  } | null;
}

export interface MatchView {
  grade: Grade;
  keywordState: string;
  rationale: string;
  reviewStatus: string;
  action: string | null;
  question: string | null;
  placement: string | null;
  evidence: EvidenceView[];
}

/** Display names where the status key alone reads poorly. */
export const STATUS_LABEL: Partial<Record<(typeof STATUSES)[number], string>> = {
  contacted: 'Recruiter contacted',
};
export const statusLabel = (s: string) =>
  STATUS_LABEL[s as (typeof STATUSES)[number]] ?? `${s[0]?.toUpperCase() ?? ''}${s.slice(1)}`;
