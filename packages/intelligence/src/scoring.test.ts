import { describe, expect, it } from 'vitest';
import {
  computeContentRetention,
  computeKeywordCoverage,
  computeRequirementAlignment,
  GRADE_CREDIT,
  METRIC_VERSION,
} from './scoring';

describe('computeRequirementAlignment', () => {
  const items = [
    { requirementId: 'r1', grade: 'direct' as const, weight: 3 as const, priority: 'must' as const },
    { requirementId: 'r2', grade: 'partial' as const, weight: 3 as const, priority: 'must' as const },
    { requirementId: 'r3', grade: 'missing' as const, weight: 3 as const, priority: 'must' as const },
    {
      requirementId: 'r4',
      grade: 'transferable' as const,
      weight: 2 as const,
      priority: 'preferred' as const,
    },
    { requirementId: 'r5', grade: 'unknown' as const, weight: 2 as const, priority: 'preferred' as const },
    { requirementId: 'r6', grade: 'conflicting' as const, weight: 1 as const, priority: 'other' as const },
    {
      requirementId: 'r7',
      grade: 'unknown' as const,
      weight: 3 as const,
      priority: 'must' as const,
      type: 'logistics' as const,
    },
  ];
  const m = computeRequirementAlignment(items);

  it('uses the documented grade credits', () => {
    expect(GRADE_CREDIT).toEqual({ direct: 1, transferable: 0.65, partial: 0.35, missing: 0 });
  });

  it('weights grades and excludes unknown/conflicting from the denominator', () => {
    // numerator: 3*1 + 3*0.35 + 3*0 + 2*0.65 = 5.35 ; denominator: 3+3+3+2 = 11
    expect(m.numerator).toBeCloseTo(5.35);
    expect(m.denominator).toBe(11);
    expect(m.value).toBeCloseTo(5.35 / 11);
    expect(m.unknown).toEqual({ count: 1, weight: 2 });
    expect(m.conflicting).toEqual({ count: 1, weight: 1 });
  });

  it('reports a conservative lower bound counting unknown/conflicting as zero', () => {
    expect(m.conservativeLowerBound.denominator).toBe(14);
    expect(m.conservativeLowerBound.value).toBeCloseTo(5.35 / 14);
  });

  it('separates logistics and lists missing must-haves', () => {
    expect(m.excludedLogistics).toEqual(['r7']);
    expect(m.missingMustHaves).toEqual(['r3']);
    expect(m.assessed).toEqual({ count: 4, total: 6 });
  });

  it('carries version, display and an explanation', () => {
    expect(m.version).toBe(METRIC_VERSION);
    expect(m.display).toBe('49%');
    expect(m.explanation).toMatch(/5\.35/);
    expect(m.explanation).toMatch(/11/);
  });

  it('returns N/A when nothing is assessable', () => {
    const none = computeRequirementAlignment([
      { requirementId: 'x', grade: 'unknown', weight: 3, priority: 'must' },
    ]);
    expect(none.value).toBeNull();
    expect(none.display).toBe('N/A');
    expect(none.conservativeLowerBound.value).toBe(0);
  });
});

describe('computeKeywordCoverage', () => {
  const doc = 'Built retrieval-augmented generation services in Python. Deployed with Docker.';
  const m = computeKeywordCoverage({
    documentText: doc,
    requirements: [
      { requirementId: 'a', canonical: 'Python', phrase: 'Python', weight: 3, grade: 'direct' },
      {
        requirementId: 'b',
        canonical: 'Retrieval-augmented generation',
        phrase: 'RAG',
        weight: 3,
        grade: 'direct',
      },
      {
        requirementId: 'b2',
        canonical: 'Retrieval-augmented generation',
        phrase: 'RAG pipelines',
        weight: 2,
        grade: 'direct',
      },
      { requirementId: 'c', canonical: 'FastAPI', phrase: 'FastAPI', weight: 2, grade: 'direct' },
      { requirementId: 'd', canonical: 'Kubernetes', phrase: 'Kubernetes', weight: 3, grade: 'unknown' },
      { requirementId: 'e', canonical: 'Rust', phrase: 'Rust', weight: 1, grade: 'missing' },
    ],
  });

  it('counts only confirmed direct clusters, deduplicated by alias cluster', () => {
    expect(m.denominator).toBe(8); // python 3 + rag 3 (max of cluster) + fastapi 2
    expect(m.numerator).toBe(6);
    expect(m.value).toBeCloseTo(0.75);
  });

  it('reports exact and alias representation separately', () => {
    expect(m.exact).toEqual({ count: 1, weight: 3 });
    expect(m.alias).toEqual({ count: 1, weight: 3 });
    expect(m.notRepresented).toEqual(['FastAPI']);
  });

  it('lists excluded non-direct requirements separately', () => {
    expect(m.excluded).toEqual({ unknown: 1, missing: 1, other: 0 });
  });

  it('returns N/A with no eligible clusters', () => {
    const empty = computeKeywordCoverage({ documentText: 'x', requirements: [] });
    expect(empty.display).toBe('N/A');
    expect(empty.value).toBeNull();
  });
});

describe('computeContentRetention', () => {
  it('computes retained relevant claims over relevant base claims with omissions split', () => {
    const m = computeContentRetention({
      relevantBaseClaimIds: ['a', 'b', 'c', 'd'],
      retainedClaimIds: ['a', 'b', 'x'],
      justifiedOmissionIds: ['c'],
      criticalClaimIds: ['a', 'd'],
      newSupportedClaimIds: ['x'],
    });
    expect(m.numerator).toBe(2);
    expect(m.denominator).toBe(4);
    expect(m.value).toBe(0.5);
    expect(m.justifiedOmissions).toEqual(['c']);
    expect(m.unjustifiedOmissions).toEqual(['d']);
    expect(m.critical).toEqual([
      { claimId: 'a', retained: true },
      { claimId: 'd', retained: false },
    ]);
    expect(m.newSupportedFacts).toBe(1);
    expect(m.explanation).toMatch(/2 of 4/);
  });
  it('returns N/A when there are no relevant base claims', () => {
    expect(computeContentRetention({ relevantBaseClaimIds: [], retainedClaimIds: [] }).display).toBe('N/A');
  });
});

describe('no predictive language', () => {
  it('never mentions ATS pass probability in metric output', () => {
    const outputs = [
      computeRequirementAlignment([{ requirementId: 'r', grade: 'direct', weight: 3, priority: 'must' }]),
      computeKeywordCoverage({ documentText: 'Python', requirements: [] }),
      computeContentRetention({ relevantBaseClaimIds: ['a'], retainedClaimIds: ['a'] }),
    ];
    for (const o of outputs)
      expect(JSON.stringify(o)).not.toMatch(/probabilit|pass rate|ats score|guarantee/i);
  });
});
