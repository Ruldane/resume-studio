import { z } from 'zod';
import { Id } from './common';

export const AssertionStatus = z.enum(['proposed', 'confirmed', 'disputed', 'rejected', 'superseded']);
export type AssertionStatus = z.infer<typeof AssertionStatus>;

export const Verification = z.enum([
  'candidate_attested',
  'document_supported',
  'repository_observed',
  'independently_supported',
  'inferred',
  'unknown',
]);
export type Verification = z.infer<typeof Verification>;

export const SupportRelation = z.enum(['supports', 'contradicts', 'context']);
export type SupportRelation = z.infer<typeof SupportRelation>;

export const EvidenceRef = z.object({
  claimId: Id,
  spanIds: z.array(Id).default([]),
  relation: z.enum(['supports', 'context']),
});
export type EvidenceRef = z.infer<typeof EvidenceRef>;

export const ClaimPredicate = z.enum([
  'held_title',
  'employed_at',
  'worked_on_project',
  'used_skill',
  'achieved',
  'responsible_for',
  'earned_degree',
  'holds_certification',
  'speaks_language',
  'published',
  'contact_detail',
  'preference',
  'other',
]);
export type ClaimPredicate = z.infer<typeof ClaimPredicate>;

export const SourceKind = z.enum([
  'resume_pdf',
  'resume_docx',
  'resume_json',
  'text_note',
  'linkedin_export',
  'linkedin_paste',
  'github_repository',
  'portfolio_page',
  'certificate',
  'interview_answer',
  'spoken_interview',
  /** A course page, certificate, talk, article or other document added on the profile ("Documents & context"). */
  'context_document',
  /** The candidate's own Tremplin learning record (quizzes, study sessions, programmes). */
  'tremplin_learning',
  'manual_entry',
]);
export type SourceKind = z.infer<typeof SourceKind>;

export const SourceStatus = z.enum([
  'uploaded',
  'validated',
  'extracting',
  'proposed',
  'review',
  'committed',
  'failed',
  'quarantined',
]);
export type SourceStatus = z.infer<typeof SourceStatus>;

/**
 * Whether a claim may be used as a final resume assertion (§5.2).
 * Disputed, inferred and unknown claims cannot be final assertions.
 */
export function isClaimUsableAsAssertion(claim: {
  assertionStatus: AssertionStatus;
  verification: Verification;
}) {
  if (claim.assertionStatus !== 'confirmed') return false;
  return claim.verification !== 'inferred' && claim.verification !== 'unknown';
}
