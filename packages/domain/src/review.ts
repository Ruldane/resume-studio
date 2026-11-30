import { z } from 'zod';

/**
 * Shared M4 contract between the review services and the workbench UI (§11.4, §14).
 * No composite "score" and no ATS pass probability: findings, measured parse facts and conservative metrics only.
 */
export const ReviewDimension = z.enum([
  'parse', // rendered artifact text extraction / reading order (deterministic)
  'english', // deterministic language lint for the document locale
  'completeness', // required fields and sections present (deterministic)
  'factual', // every factual block traceable to confirmed claims of this candidate (deterministic)
  'keywords', // supported job terms present in the document (deterministic, application-scoped)
  'hr', // model review (optional run output)
  'technical', // model review (optional run output)
]);
export type ReviewDimension = z.infer<typeof ReviewDimension>;

export const ReviewSeverity = z.enum(['blocker', 'warning', 'info']);
export type ReviewSeverity = z.infer<typeof ReviewSeverity>;

export const ReviewFinding = z.object({
  id: z.string().min(1).max(120),
  dimension: ReviewDimension,
  severity: ReviewSeverity,
  code: z.string().min(1).max(80),
  message: z.string().min(1).max(1000),
  blockId: z.string().max(64).optional(),
  sectionId: z.string().max(64).optional(),
  entryId: z.string().max(64).optional(),
  claimIds: z.array(z.string()).max(50).optional(),
  /** Optional plain-language suggestion; never auto-applied. */
  suggestion: z.string().max(1000).optional(),
});
export type ReviewFinding = z.infer<typeof ReviewFinding>;

/** Conservative coverage of job terms the candidate can actually support (never terms without evidence). */
export const ReviewKeywordCoverage = z.object({
  supportedTerms: z.number().int().min(0),
  presentTerms: z.number().int().min(0),
  /** present / supported, or null when nothing is supported. Shown as a fraction, not a grade. */
  ratio: z.number().min(0).max(1).nullable(),
  missingSupported: z.array(z.string()).max(200),
  /** Job terms with no candidate evidence: listed so the user does not add them blindly. */
  unsupported: z.array(z.string()).max(200),
});
export type ReviewKeywordCoverage = z.infer<typeof ReviewKeywordCoverage>;

export const ReviewParseFacts = z.object({
  pages: z.number().int().min(0),
  recall: z.number().min(0).max(1),
  failures: z.array(z.string()).max(200),
  orderWarnings: z.array(z.string()).max(200),
});
export type ReviewParseFacts = z.infer<typeof ReviewParseFacts>;

export const ModelReview = z.object({
  dimension: z.enum(['hr', 'technical', 'completeness']),
  runId: z.string(),
  createdAt: z.string(),
  findings: z.array(ReviewFinding).max(100),
});
export type ModelReview = z.infer<typeof ModelReview>;

/** GET /api/v1/documents/:id/review[?applicationId=] */
export const DocumentReview = z.object({
  documentId: z.string(),
  revision: z.number().int().positive(),
  contentHash: z.string(),
  applicationId: z.string().nullable(),
  generatedAt: z.string(),
  findings: z.array(ReviewFinding),
  parse: ReviewParseFacts.nullable(),
  keywords: ReviewKeywordCoverage.nullable(),
  modelReviews: z.array(ModelReview),
  /** Honest limits, e.g. "No AI provider configured: HR and technical reviews not run." */
  notes: z.array(z.string()),
});
export type DocumentReview = z.infer<typeof DocumentReview>;

/** POST /api/v1/proposals/:id/preview  body: { accept: number[] } — dry run, nothing is written. */
export const ProposalPreviewInput = z.object({ accept: z.array(z.number().int().min(0)).max(100) });
export type ProposalPreviewInput = z.infer<typeof ProposalPreviewInput>;
