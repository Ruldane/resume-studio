import { POLICY_VERSION } from '@resume-studio/domain';
import { describe, expect, it } from 'vitest';
import { DraftOperation, getOperationContract, OPERATION_CONTRACTS, ResumeDraftOutput } from './prompts';

const NEW_OPERATIONS = [
  'candidate_questions',
  'resume_strategy',
  'resume_draft',
  'hr_review',
  'technical_review',
  'completeness_review',
  'repair_proposal',
] as const;

describe('M4 prompt contracts', () => {
  it.each(NEW_OPERATIONS)('%s is a versioned structured contract with schemas and examples', (op) => {
    const c = getOperationContract(op);
    expect(c).toBeDefined();
    expect(c?.operation).toBe(op);
    expect(c?.outputMode).toBe('structured');
    expect(c?.policyVersion).toBe(POLICY_VERSION);
    expect(c?.version).toMatch(/^\d+$/);
    expect(c?.instructions.length).toBeGreaterThan(80);
    // English only, observable rationale only.
    expect(c?.instructions).toMatch(/rationale|reason|note/i);
    expect(c?.instructions).not.toMatch(/chain[- ]of[- ]thought/i);
    expect(c?.inputSchema.safeParse({ request: 'Tailor the resume.' }).success).toBe(true);
    expect(c?.inputSchema.safeParse({}).success).toBe(false);
    expect(c?.examples).toBeDefined();
    expect(c?.outputSchema.safeParse(c?.examples?.valid).success).toBe(true);
    expect(c?.outputSchema.safeParse(c?.examples?.invalid).success).toBe(false);
  });

  it('every registered contract carries a policy version and examples', () => {
    for (const c of Object.values(OPERATION_CONTRACTS)) {
      expect(c.policyVersion, c.operation).toBe(POLICY_VERSION);
      expect(c.outputSchema.safeParse(c.examples?.valid).success, c.operation).toBe(true);
      expect(c.outputSchema.safeParse(c.examples?.invalid).success, c.operation).toBe(false);
    }
  });

  it('resume_draft and repair_proposal only ever become proposals on a document', () => {
    for (const op of ['resume_draft', 'repair_proposal']) {
      const c = getOperationContract(op)!;
      expect(c.producesProposal).toBe(true);
      expect(c.proposalKind).toBe('draft_ops');
      expect(c.needsDocument).toBe(true);
      expect(c.reads).toEqual(expect.arrayContaining(['claims', 'document']));
    }
  });

  it('review contracts read the document and never produce proposals', () => {
    for (const op of ['hr_review', 'technical_review', 'completeness_review']) {
      const c = getOperationContract(op)!;
      expect(c.producesProposal).toBe(false);
      expect(c.needsDocument).toBe(true);
      expect(c.reads).toContain('document');
    }
  });

  it('the draft instructions forbid invention and one-page truncation', () => {
    const text = getOperationContract('resume_draft')!.instructions;
    expect(text).toMatch(/Never invent/i);
    expect(text).toMatch(/do not (shorten|truncate|remove)[^.]*page/i);
    expect(text).toMatch(/claimIds/);
  });

  it('draft operations are limited to the typed, host-verifiable set', () => {
    const base = { rationale: 'Supported by the cited claim.', claimIds: ['c1'] };
    const ok = [
      { op: 'replaceText', blockId: 'b1', text: 'New text', ...base },
      {
        op: 'insertBlock',
        sectionId: 's',
        entryId: 'e',
        field: 'bullets',
        afterBlockId: null,
        text: 'x',
        ...base,
      },
      { op: 'addEntry', sectionId: 's', afterEntryId: null, entry: { kind: 'project', title: 'P' }, ...base },
      { op: 'removeBlock', blockId: 'b1', rationale: 'Duplicated by another bullet.' },
      { op: 'moveSection', sectionId: 's', toIndex: 0, rationale: 'Most relevant first.' },
    ];
    for (const o of ok) expect(DraftOperation.safeParse(o).success, JSON.stringify(o)).toBe(true);
    for (const bad of [
      { op: 'setStyle', patch: {}, rationale: 'x' },
      { op: 'replaceText', blockId: 'b1', text: 'x' },
      {
        op: 'addEntry',
        sectionId: 's',
        afterEntryId: null,
        entry: { kind: 'experience', title: 'Staff' },
        ...base,
      },
    ])
      expect(DraftOperation.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    expect(ResumeDraftOutput.safeParse({ summary: 's', operations: [] }).success).toBe(true);
  });
});

const M5_OPERATIONS = [
  'letter_strategy',
  'letter_draft',
  'answer_draft',
  'question_classify',
  'consistency_review',
] as const;

describe('M5 copilot prompt contracts', () => {
  it.each(M5_OPERATIONS)('%s is a versioned structured contract with valid and invalid examples', (op) => {
    const c = getOperationContract(op);
    expect(c?.operation).toBe(op);
    expect(c?.outputMode).toBe('structured');
    expect(c?.policyVersion).toBe(POLICY_VERSION);
    expect(c?.producesProposal).toBe(false);
    expect(c?.instructions).not.toMatch(/chain[- ]of[- ]thought/i);
    expect(c?.outputSchema.safeParse(c?.examples.valid).success).toBe(true);
    expect(c?.outputSchema.safeParse(c?.examples.invalid).success).toBe(false);
  });

  it('letter and answer contracts forbid invented names, motivation and sensitive facts', () => {
    const letter = getOperationContract('letter_draft')!.instructions;
    expect(letter).toMatch(/Never invent a recruiter/);
    expect(letter).toMatch(/motivation only if the user supplied/);
    const answer = getOperationContract('answer_draft')!.instructions;
    expect(answer).toMatch(/Never answer questions about work authorization, sponsorship, salary/);
    expect(answer).toMatch(/missingFacts/);
  });

  it('draft output cannot be empty and bounds paragraph and answer size', () => {
    const c = getOperationContract('letter_draft')!;
    expect(
      c.outputSchema.safeParse({ summary: 's', paragraphs: [], usedCandidateMotivation: false }).success,
    ).toBe(false);
    expect(
      getOperationContract('answer_draft')!.outputSchema.safeParse({
        value: 'x'.repeat(7000),
        rationale: 'r',
      }).success,
    ).toBe(false);
  });
});
