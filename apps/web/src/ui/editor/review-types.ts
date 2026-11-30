import type { DocumentFinding } from '@resume-studio/documents';
import type { AnyDocument, ProposalOperation } from '@resume-studio/domain';

/**
 * Client-side view types for the M4 review surfaces. The ledger type mirrors `OmissionLedger` from
 * `@resume-studio/intelligence` (packages/intelligence/src/omission.ts); it is restated here so the web app
 * does not depend on that package just for a wire shape.
 */

export type LedgerStatus =
  | 'retained'
  | 'rephrased'
  | 'moved'
  | 'added'
  | 'omitted_justified'
  | 'omitted_needs_review'
  | 'condensed_lost_detail';

export const LEDGER_STATUSES: LedgerStatus[] = [
  'retained',
  'rephrased',
  'moved',
  'added',
  'omitted_justified',
  'omitted_needs_review',
  'condensed_lost_detail',
];

export const LEDGER_LABEL: Record<LedgerStatus, string> = {
  retained: 'Retained',
  rephrased: 'Rephrased',
  moved: 'Moved',
  added: 'Added',
  omitted_justified: 'Omitted, justified',
  omitted_needs_review: 'Omitted, needs review',
  condensed_lost_detail: 'Condensed, detail lost',
};

export interface LedgerEntryView {
  claimId: string;
  status: LedgerStatus;
  critical: boolean;
  fromSection: string | null;
  toSection: string | null;
  justification: string | null;
  lostTerms: string[];
  lostNumbers: string[];
  note: string;
}

export interface LedgerIssueView {
  claimId: string;
  code: string;
  message: string;
}

export interface LedgerView {
  entries: LedgerEntryView[];
  counts: Record<LedgerStatus, number>;
  blockers: LedgerIssueView[];
  warnings: LedgerIssueView[];
}

export interface LedgerResponse {
  baseDocumentId: string | null;
  ledger: LedgerView | null;
}

export type ProposalStatus = 'pending' | 'partially_applied' | 'applied' | 'rejected' | 'stale';

export interface ProposalRow {
  id: string;
  documentId: string;
  baseRevision: number;
  origin: string;
  summary: string;
  status: ProposalStatus;
  operations: ProposalOperation[];
  resolution: { accepted: number[]; rejected: number[] } | null;
  runId: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface ProposalPreview {
  content: AnyDocument;
  findings: DocumentFinding[];
  ledger: LedgerView | null;
  conflicts: { index: number; reason: string }[];
}
