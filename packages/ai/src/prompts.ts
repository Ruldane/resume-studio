/**
 * Versioned prompt contracts (SPEC §21). Each operation has host-owned instructions, an output schema and the
 * data it may read. The system policy is added by the run engine and cannot be replaced by these contracts.
 * Contracts are English only and request observable rationale, never hidden reasoning.
 */
import { POLICY_VERSION } from '@resume-studio/domain';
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
  /** How a proposal-producing output maps to host-verified operations. Default `edits` (replaceText only). */
  proposalKind?: 'edits' | 'draft_ops';
  /** Host-provided run input this operation needs (the request text; application/document come from the run). */
  inputSchema: z.ZodType;
  /** Contract is evaluated against this policy; bumping the policy bumps every contract. */
  policyVersion: string;
  /** Synthetic examples used in prompts and regression tests. Never real candidate data. */
  examples: { valid: unknown; invalid: unknown };
}

const RequestInput = z.object({ request: z.string().trim().min(1).max(8_000) });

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

// ───────────────────────────── M4: resume intelligence contracts ─────────────────────────────

const Rationale = z.string().min(1).max(1000);
/** Claim ids are checked by the host against the candidate's confirmed claims; the model cannot widen the set. */
const ClaimRefs = z.array(z.string().min(1).max(80)).max(12);

export const CandidateQuestionsOutput = z.object({
  summary: z.string().min(1).max(500),
  questions: z
    .array(
      z.object({
        question: z.string().min(1).max(400),
        reason: z.string().min(1).max(400),
        requirementId: z.string().max(80).optional(),
      }),
    )
    .max(10),
});
export type CandidateQuestionsOutput = z.infer<typeof CandidateQuestionsOutput>;

export const ResumeStrategyOutput = z.object({
  positioning: z.string().min(1).max(800),
  emphasis: z
    .array(
      z.object({
        theme: z.string().min(1).max(200),
        claimIds: ClaimRefs,
        requirementIds: z.array(z.string().max(80)).max(12).default([]),
      }),
    )
    .max(12),
  sectionOrder: z.array(z.string().min(1).max(80)).max(12).default([]),
  /** Material the strategy would shorten or omit, each with a justification (the ledger asks for one). */
  omissions: z
    .array(
      z.object({
        claimId: z.string().max(80).optional(),
        what: z.string().min(1).max(300),
        reason: Rationale,
      }),
    )
    .max(20)
    .default([]),
  risks: z.array(z.string().min(1).max(300)).max(10).default([]),
});
export type ResumeStrategyOutput = z.infer<typeof ResumeStrategyOutput>;

const DraftEntry = z.object({
  kind: z.enum(['project', 'certification', 'publication', 'skill_group', 'custom']),
  title: z.string().min(1).max(200),
  organization: z.string().max(200).optional(),
  subtitle: z.string().max(300).optional(),
  description: z.array(z.string().min(1).max(1000)).max(4).default([]),
  bullets: z
    .array(z.object({ text: z.string().min(1).max(1000), claimIds: ClaimRefs }))
    .max(12)
    .default([]),
  items: z.array(z.string().min(1).max(120)).max(40).default([]),
});
export type DraftEntry = z.infer<typeof DraftEntry>;

/**
 * Model-facing draft operations. The host turns them into typed `ProposalOperation`s: it generates ids, computes
 * `oldHash`, fills claim refs for removals and rejects anything it cannot verify. They never edit a document.
 */
export const DraftOperation = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('replaceText'),
    blockId: z.string().min(1).max(80),
    text: z.string().min(1).max(4000),
    rationale: Rationale,
    claimIds: ClaimRefs,
    requirementIds: z.array(z.string().max(80)).max(12).default([]),
  }),
  z.object({
    op: z.literal('insertBlock'),
    sectionId: z.string().min(1).max(80),
    entryId: z.string().min(1).max(80),
    field: z.enum(['description', 'bullets']),
    afterBlockId: z.string().max(80).nullable().default(null),
    text: z.string().min(1).max(4000),
    rationale: Rationale,
    claimIds: ClaimRefs,
    requirementIds: z.array(z.string().max(80)).max(12).default([]),
  }),
  z.object({
    op: z.literal('addEntry'),
    sectionId: z.string().min(1).max(80),
    afterEntryId: z.string().max(80).nullable().default(null),
    entry: DraftEntry,
    rationale: Rationale,
    claimIds: ClaimRefs,
    requirementIds: z.array(z.string().max(80)).max(12).default([]),
  }),
  z.object({ op: z.literal('removeBlock'), blockId: z.string().min(1).max(80), rationale: Rationale }),
  z.object({
    op: z.literal('moveSection'),
    sectionId: z.string().min(1).max(80),
    toIndex: z.number().int().min(0).max(40),
    rationale: Rationale,
  }),
]);
export type DraftOperation = z.infer<typeof DraftOperation>;

export const ResumeDraftOutput = z.object({
  summary: z.string().min(1).max(500),
  operations: z.array(DraftOperation).max(40),
});
export type ResumeDraftOutput = z.infer<typeof ResumeDraftOutput>;

/** Model reviews return findings only. The host assigns ids, clamps severity (no model blockers) and never scores. */
export const ReviewFindingsOutput = z.object({
  summary: z.string().min(1).max(800),
  findings: z
    .array(
      z.object({
        severity: z.enum(['blocker', 'warning', 'info']),
        code: z
          .string()
          .regex(/^[a-z0-9_]{1,60}$/)
          .default('review_note'),
        message: z.string().min(1).max(800),
        blockId: z.string().max(80).optional(),
        claimIds: ClaimRefs.optional(),
        suggestion: z.string().max(800).optional(),
      }),
    )
    .max(40),
});
export type ReviewFindingsOutput = z.infer<typeof ReviewFindingsOutput>;

const NO_INVENTION =
  'Never invent experience, achievements, metrics, titles, dates, credentials or motivation. Cite supporting claim ids exactly as listed in the claims block; never cite an id that is not listed.';

const DRAFT_RULES = [
  'Propose typed operations on the document; nothing you return changes it directly, the user accepts or rejects each operation.',
  '- replaceText: rewrite an existing block (blockId from the document block list) using only facts in its original text and in the cited claims.',
  '- insertBlock: add one bullet or paragraph to an existing entry (sectionId and entryId from the document structure). Use it to add substantiated detail from claims that the document does not yet show.',
  '- addEntry: add a project, certification, publication, skill group or custom entry that the cited claims support. Do not add employment or education entries.',
  '- removeBlock: only for a block that is redundant or clearly irrelevant, with a rationale; prefer keeping relevant detail.',
  '- moveSection: reorder sections by relevance to the role.',
  NO_INVENTION,
  'Every replaceText, insertBlock and addEntry operation needs at least one claimIds entry. Do not introduce numbers, dates or titles that are absent from the cited claims and the original text. Keep actual job titles and chronology.',
  'Preserve technical depth: keep specific tools, architecture, testing and outcomes that are supported. Do not shorten, truncate or remove relevant detail to fit a page count; a page target is a preference, not a limit.',
  'Use the exact wording of the job only where the claims genuinely support it. Write natural professional English without filler.',
  'Give every operation a short observable rationale; do not output hidden reasoning. An empty operation list is a valid answer.',
].join('\n');

const REVIEW_RULES = [
  'Return findings only; do not rewrite the document and do not output a score, grade or probability.',
  'Use severity "warning" or "info". Factual blocking decisions belong to the host; if you suspect an unsupported claim, describe it as a warning and name the block.',
  'Each finding needs a concrete message and, when useful, a suggestion the candidate can act on. Cite block ids exactly as listed. An empty list is a valid answer.',
  'Report an observable rationale in each message; do not output hidden reasoning.',
].join('\n');

const exampleOp = {
  op: 'insertBlock',
  sectionId: 'sec-example',
  entryId: 'ent-example',
  field: 'bullets',
  afterBlockId: null,
  text: 'Example bullet text taken from a cited claim.',
  rationale: 'Adds supported detail relevant to the role.',
  claimIds: ['claim-id-from-the-claims-block'],
  requirementIds: [],
};

const M4_CONTRACTS: Record<string, OperationContract> = {
  candidate_questions: {
    operation: 'candidate_questions',
    version: '1',
    title: 'Targeted candidate questions',
    instructions: [
      'Ask the candidate only the questions whose answers could change the application: a missing metric, an unclear scope, an ambiguous date or a must-have requirement with no evidence.',
      'Do not ask for facts that the claims block already states. Do not suggest answers or imply the candidate should claim something. Never estimate a metric.',
      'Each question needs a short reason (an observable note about what is missing). An empty list is a valid answer.',
    ].join('\n'),
    outputMode: 'structured',
    outputSchema: CandidateQuestionsOutput,
    reads: ['claims', 'job'],
    needsDocument: false,
    needsApplication: true,
    producesProposal: false,
    inputSchema: RequestInput,
    policyVersion: POLICY_VERSION,
    examples: {
      valid: {
        summary: 'One metric is missing.',
        questions: [
          { question: 'How many carriers did the service handle?', reason: 'The claim states no scale.' },
        ],
      },
      invalid: { summary: 'x', questions: [{ question: '' }] },
    },
  },
  resume_strategy: {
    operation: 'resume_strategy',
    version: '1',
    title: 'Resume positioning strategy',
    instructions: [
      'Choose the positioning and emphasis for the tailored resume from the candidate claims and the job requirements, including the step outputs listed after them.',
      'Positioning must stay truthful: no inflated seniority, no skills the claims do not support. Prefer the strongest truthful angle, not the most keyword-heavy one.',
      'List themes to emphasise with the claim ids that support each. Name anything you would shorten or leave out and justify it; relevant detail should be kept, and a page target is a preference, not a limit.',
      NO_INVENTION,
      'Give observable rationale only; do not output hidden reasoning.',
    ].join('\n'),
    outputMode: 'structured',
    outputSchema: ResumeStrategyOutput,
    reads: ['claims', 'job', 'document'],
    needsDocument: true,
    needsApplication: false,
    producesProposal: false,
    inputSchema: RequestInput,
    policyVersion: POLICY_VERSION,
    examples: {
      valid: {
        positioning: 'Backend engineer with production event-driven services, moving towards applied AI.',
        emphasis: [
          {
            theme: 'Event-driven services',
            claimIds: ['claim-id-from-the-claims-block'],
            requirementIds: [],
          },
        ],
        sectionOrder: [],
        omissions: [],
        risks: [],
      },
      invalid: { positioning: '', emphasis: 'none' },
    },
  },
  resume_draft: {
    operation: 'resume_draft',
    version: '1',
    title: 'Draft the tailored resume',
    instructions: [
      'Draft the tailored resume as typed operations on the document, following the strategy in the earlier step outputs and the mode in the task.',
      DRAFT_RULES,
      `Illustrative shape only; never copy ids or content from it: ${JSON.stringify({ summary: 'Added one supported detail.', operations: [exampleOp] })}`,
    ].join('\n'),
    outputMode: 'structured',
    outputSchema: ResumeDraftOutput,
    reads: ['claims', 'job', 'document'],
    needsDocument: true,
    needsApplication: false,
    producesProposal: true,
    proposalKind: 'draft_ops',
    inputSchema: RequestInput,
    policyVersion: POLICY_VERSION,
    examples: {
      valid: { summary: 'Added one supported detail.', operations: [exampleOp] },
      invalid: { summary: 'x', operations: [{ op: 'setStyle', rationale: 'nope' }] },
    },
  },
  hr_review: {
    operation: 'hr_review',
    version: '1',
    title: 'Recruiter readability review',
    instructions: [
      'Review the document as an experienced HR and recruitment specialist would: clarity of positioning, readable structure, chronology, relevance to the role and anything a recruiter would question.',
      'Judge the document, not the person. Do not reward keyword stuffing and do not suggest adding unsupported skills.',
      REVIEW_RULES,
    ].join('\n'),
    outputMode: 'structured',
    outputSchema: ReviewFindingsOutput,
    reads: ['claims', 'job', 'document'],
    needsDocument: true,
    needsApplication: false,
    producesProposal: false,
    inputSchema: RequestInput,
    policyVersion: POLICY_VERSION,
    examples: {
      valid: {
        summary: 'Clear structure with one vague bullet.',
        findings: [
          { severity: 'warning', code: 'vague_bullet', message: 'This bullet does not say what was built.' },
        ],
      },
      invalid: { summary: '', findings: [{ severity: 'critical', message: 'x' }] },
    },
  },
  technical_review: {
    operation: 'technical_review',
    version: '1',
    title: 'Technical credibility review',
    instructions: [
      'Review the document as a technical recruiter or hiring engineer would: are the technologies, scope and responsibilities specific and plausible, and is any technical depth lost to vague wording.',
      'Flag wording that blurs personal projects, academic work and production experience, and tool exposure presented as mastery.',
      REVIEW_RULES,
    ].join('\n'),
    outputMode: 'structured',
    outputSchema: ReviewFindingsOutput,
    reads: ['claims', 'job', 'document'],
    needsDocument: true,
    needsApplication: false,
    producesProposal: false,
    inputSchema: RequestInput,
    policyVersion: POLICY_VERSION,
    examples: {
      valid: {
        summary: 'Technical depth is mostly specific.',
        findings: [
          { severity: 'info', code: 'specific', message: 'The tracking service names its stack and scale.' },
        ],
      },
      invalid: { summary: 'x', findings: 'many' },
    },
  },
  completeness_review: {
    operation: 'completeness_review',
    version: '1',
    title: 'Completeness review',
    instructions: [
      'Check whether the document is complete for the target role: required contact details, expected sections, entries without dates or descriptions, and supported claims from the claims block that the document does not show but the job asks for.',
      'Do not ask for facts the claims do not contain; recommend asking the candidate instead.',
      REVIEW_RULES,
    ].join('\n'),
    outputMode: 'structured',
    outputSchema: ReviewFindingsOutput,
    reads: ['claims', 'job', 'document'],
    needsDocument: true,
    needsApplication: false,
    producesProposal: false,
    inputSchema: RequestInput,
    policyVersion: POLICY_VERSION,
    examples: {
      valid: { summary: 'Nothing material is missing.', findings: [] },
      invalid: { findings: [] },
    },
  },
  repair_proposal: {
    operation: 'repair_proposal',
    version: '1',
    title: 'Repair a rejected proposal',
    instructions: [
      'An earlier draft had operations the host rejected or the user declined; the step outputs list the reasons. Propose replacement operations that fix each reason with evidence-based changes, and only those.',
      DRAFT_RULES,
    ].join('\n'),
    outputMode: 'structured',
    outputSchema: ResumeDraftOutput,
    reads: ['claims', 'job', 'document'],
    needsDocument: true,
    needsApplication: false,
    producesProposal: true,
    proposalKind: 'draft_ops',
    inputSchema: RequestInput,
    policyVersion: POLICY_VERSION,
    examples: {
      valid: { summary: 'Re-cited the supporting claim.', operations: [exampleOp] },
      invalid: { operations: [] },
    },
  },
};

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
    inputSchema: RequestInput,
    policyVersion: POLICY_VERSION,
    examples: { valid: { text: 'The evidence shows backend work in Go.' }, invalid: { text: 42 } },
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
    inputSchema: RequestInput,
    policyVersion: POLICY_VERSION,
    examples: {
      valid: { summary: 'Strong backend match.', strengths: [], gaps: [], questions: [] },
      invalid: { summary: '' },
    },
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
    inputSchema: RequestInput,
    policyVersion: POLICY_VERSION,
    examples: {
      valid: { summary: 'No supported edits.', edits: [] },
      invalid: { summary: 'x', edits: [{}] },
    },
  },
  ...M4_CONTRACTS,
};

export function getOperationContract(operation: string): OperationContract | undefined {
  return OPERATION_CONTRACTS[operation];
}
