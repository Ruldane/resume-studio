/**
 * Versioned prompt contracts (SPEC §21). Each operation has host-owned instructions, an output schema and the
 * data it may read. The system policy is added by the run engine and cannot be replaced by these contracts.
 * Contracts are English only and request observable rationale, never hidden reasoning.
 */
import { z } from 'zod';

export type ReadSource = 'claims' | 'job' | 'document';

export interface OperationContract<O = unknown> {
  operation: string;
  version: string;
  title: string;
  instructions: string;
  /** `text` uses plain generation; `structured` validates the schema with one bounded repair. */
  outputMode: 'text' | 'structured';
  outputSchema: z.ZodType<O>;
  /** Host-brokered reads that feed the prompt (planned step functions, not model tool calling). */
  reads: readonly ReadSource[];
  /** Needs `documentId` in the run input. */
  needsDocument: boolean;
  /** Needs an application (job) in the run. */
  needsApplication: boolean;
  /** Output becomes a document proposal (never a direct edit). */
  producesProposal: boolean;
}

export const FreeTextOutput = z.object({ text: z.string().max(20_000) });

export const FitReviewOutput = z.object({
  summary: z.string().min(1).max(1500),
  strengths: z
    .array(z.object({ point: z.string().min(1).max(300), claimIds: z.array(z.uuid()).max(12) }))
    .max(15),
  gaps: z.array(z.object({ requirement: z.string().min(1).max(300), note: z.string().max(400) })).max(15),
  questions: z.array(z.string().min(1).max(300)).max(10),
});
export type FitReviewOutput = z.infer<typeof FitReviewOutput>;

export const ProposeEditsOutput = z.object({
  summary: z.string().min(1).max(500),
  edits: z
    .array(
      z.object({
        blockId: z.string().min(1).max(80),
        text: z.string().min(1).max(4000),
        rationale: z.string().min(1).max(1000),
        claimIds: z.array(z.uuid()).max(12),
      }),
    )
    .max(20),
});
export type ProposeEditsOutput = z.infer<typeof ProposeEditsOutput>;

export const OPERATION_CONTRACTS: Record<string, OperationContract> = {
  free_text: {
    operation: 'free_text',
    version: '1',
    title: 'Free-form answer',
    instructions:
      'Answer the user task in clear professional English. Use only the supplied candidate data. If something is not supported by the data, say so instead of guessing.',
    outputMode: 'text',
    outputSchema: FreeTextOutput,
    reads: ['claims'],
    needsDocument: false,
    needsApplication: false,
    producesProposal: false,
  },
  fit_review: {
    operation: 'fit_review',
    version: '1',
    title: 'Evidence-based fit review',
    instructions: [
      'Review how the candidate evidence supports the job requirements.',
      'For each strength, cite the supporting claim ids exactly as listed in the claims block. Never cite an id that is not listed.',
      'List gaps honestly without discouraging language, and ask targeted questions only where a missing fact could change the application.',
      'Do not invent achievements, titles, dates, metrics or credentials.',
    ].join('\n'),
    outputMode: 'structured',
    outputSchema: FitReviewOutput,
    reads: ['claims', 'job'],
    needsDocument: false,
    needsApplication: true,
    producesProposal: false,
  },
  propose_edits: {
    operation: 'propose_edits',
    version: '1',
    title: 'Propose document edits',
    instructions: [
      'Propose targeted text replacements for blocks of the document. Each edit names an existing block id from the document block list.',
      'Every edit must cite at least one supporting claim id from the claims block. Do not add facts, numbers, titles or employers that are not in the cited claims or in the original block text.',
      'Keep accurate chronology and actual titles. Prefer specific, evidence-based wording over vague brevity. Explain each change in the rationale; do not output hidden reasoning.',
      'Propose only the edits you can fully support. An empty edit list is a valid answer.',
    ].join('\n'),
    outputMode: 'structured',
    outputSchema: ProposeEditsOutput,
    reads: ['claims', 'job', 'document'],
    needsDocument: true,
    needsApplication: false,
    producesProposal: true,
  },
};

export function getOperationContract(operation: string): OperationContract | undefined {
  return OPERATION_CONTRACTS[operation];
}
