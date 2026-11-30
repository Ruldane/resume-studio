import { describe, expect, it } from 'vitest';
import {
  classifyQuestionHeuristic,
  computeRequirementAlignment,
  extractRequirementsHeuristic,
  type MatchClaim,
  METRIC_VERSION,
  matchRequirement,
  parseQuestionList,
  TAXONOMY_VERSION,
  validateAnswer,
} from './index';

// Synthetic scenario (§12.4 / A05 / A18). No real person or employer.
const JOB = `AI Engineer
Requirements
- Python
- Experience building RAG systems
- Kubernetes
`;

const claims: MatchClaim[] = [
  {
    id: 'c-python',
    predicate: 'used_skill',
    valueText: 'Python and FastAPI',
    entityLabel: 'Synthetic Corp — Backend Engineer',
    assertionStatus: 'confirmed',
    verification: 'candidate_attested',
    entityKind: 'employment',
  },
  {
    id: 'c-rag',
    predicate: 'worked_on_project',
    valueText: 'Personal retrieval-augmented generation assistant',
    entityLabel: 'DocChat (personal project)',
    assertionStatus: 'confirmed',
    verification: 'candidate_attested',
    entityKind: 'personal_project',
  },
  {
    id: 'c-docker',
    predicate: 'used_skill',
    valueText: 'Docker',
    entityLabel: 'Synthetic Corp — Backend Engineer',
    assertionStatus: 'confirmed',
    verification: 'candidate_attested',
    entityKind: 'employment',
  },
];

describe('public API — end-to-end synthetic scenario', () => {
  it('A05: extracts, matches and scores without claiming Kubernetes', () => {
    const { requirements } = extractRequirementsHeuristic(JOB);
    expect(requirements.map((r) => r.canonical)).toEqual([
      'Python',
      'Retrieval-augmented generation',
      'Kubernetes',
    ]);
    const results = requirements.map((r) => ({ r, m: matchRequirement(r, claims) }));
    const grade = (c: string) => results.find((x) => x.r.canonical === c)!.m.grade;
    expect(grade('Python')).toBe('direct');
    expect(['direct', 'partial']).toContain(grade('Retrieval-augmented generation'));
    expect(grade('Kubernetes')).not.toBe('direct');
    for (const { r } of results) expect(JOB.slice(r.span.start, r.span.end)).toBe(r.phrase);

    const alignment = computeRequirementAlignment(
      results.map(({ r, m }) => ({
        requirementId: r.localId,
        grade: m.grade,
        weight: r.weight,
        priority: r.priority,
        type: r.type,
      })),
    );
    expect(alignment.version).toBe(METRIC_VERSION);
    expect(alignment.denominator).toBeGreaterThan(0);
  });

  it('A18: pasted questions get correct types, enforced count and confirmation for sponsorship', () => {
    const qs = parseQuestionList(
      '1. Describe your production RAG experience (500 characters)\n2. Will you require sponsorship?\n3. Why do you want this role?',
    );
    const classified = qs.map((q) => classifyQuestionHeuristic(q.text));
    expect(classified.map((c) => c.type)).toEqual(['technical', 'work_authorization', 'motivation']);
    expect(classified[1]!.requiresConfirmation).toBe(true);
    const tooLong = validateAnswer(
      { type: 'technical', required: true, limits: classified[0]!.limits },
      'x'.repeat(501),
    );
    expect(tooLong.valid).toBe(false);
  });

  it('exposes versions', () => {
    expect(TAXONOMY_VERSION).toBeTruthy();
  });
});
