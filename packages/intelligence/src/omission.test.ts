import { describe, expect, it } from 'vitest';
import { buildOmissionLedger, detectSpecificityLoss } from './omission';

describe('detectSpecificityLoss', () => {
  it('detects loss of technical terms when a bullet is genericized', () => {
    const r = detectSpecificityLoss(
      'Built a RAG assistant with vector retrieval and FastAPI, cutting support tickets by 30%',
      'Built AI solutions',
    );
    expect(r.specificityLost).toBe(true);
    expect(r.lostTerms.map((t) => t.termId).sort()).toEqual(['fastapi', 'rag', 'vector_search']);
    expect(r.lostNumbers).toEqual(['30%']);
    expect(r.genericPhrases).toContain('AI solutions');
    expect(r.suggestion).toMatch(/restore/i);
  });

  it('treats alias rewording as retained specificity', () => {
    const r = detectSpecificityLoss(
      'Deployed on k8s with Postgres',
      'Deployed on Kubernetes with PostgreSQL',
    );
    expect(r.specificityLost).toBe(false);
    expect(r.lostTerms).toEqual([]);
    expect(r.retainedTerms.map((t) => t.termId)).toEqual(['kubernetes', 'postgresql']);
  });

  it('reports added terms without flagging loss', () => {
    const r = detectSpecificityLoss('Built APIs in Python', 'Built FastAPI APIs in Python');
    expect(r.addedTerms.map((t) => t.termId)).toEqual(['fastapi']);
    expect(r.specificityLost).toBe(false);
  });
});

describe('buildOmissionLedger', () => {
  const baseTexts = {
    c1: 'Built a RAG assistant with vector retrieval and FastAPI',
    c2: 'Led migration of 12 services to Kubernetes',
    c3: 'Wrote internal wiki pages',
    c4: 'Mentored two junior engineers',
    c5: 'Maintained Python ETL jobs',
  };
  const ledger = buildOmissionLedger({
    baseClaims: [
      { claimId: 'c1', sectionId: 'experience' },
      { claimId: 'c2', sectionId: 'experience' },
      { claimId: 'c3', sectionId: 'experience' },
      { claimId: 'c4', sectionId: 'experience' },
      { claimId: 'c5', sectionId: 'experience' },
    ],
    draftClaims: [
      { claimId: 'c1', sectionId: 'experience' },
      { claimId: 'c4', sectionId: 'leadership' },
      { claimId: 'c5', sectionId: 'experience' },
      { claimId: 'c6', sectionId: 'projects' },
    ],
    criticalClaimIds: ['c1', 'c2'],
    justifications: { c3: 'Not relevant to the AI Engineer role' },
    baseTexts,
    draftTexts: {
      c1: 'Built AI solutions',
      c4: 'Mentored two junior engineers',
      c5: 'Maintained ETL jobs written in Python',
      c6: 'Published a vector search benchmark',
    },
  });
  const status = (id: string) => ledger.entries.find((e) => e.claimId === id)?.status;

  it('assigns a status to every base and draft claim', () => {
    expect(status('c1')).toBe('condensed_lost_detail');
    expect(status('c2')).toBe('omitted_needs_review');
    expect(status('c3')).toBe('omitted_justified');
    expect(status('c4')).toBe('moved');
    expect(status('c5')).toBe('rephrased');
    expect(status('c6')).toBe('added');
  });

  it('records lost terms for condensed entries', () => {
    const c1 = ledger.entries.find((e) => e.claimId === 'c1')!;
    expect(c1.lostTerms).toEqual(expect.arrayContaining(['FastAPI']));
  });

  it('blocks when critical support is removed without alternate coverage', () => {
    expect(ledger.blockers).toEqual([
      { claimId: 'c2', code: 'critical_support_removed', message: expect.stringMatching(/critical/i) },
    ]);
  });

  it('warns (not blocks) when a critical claim lost detail', () => {
    expect(ledger.warnings.some((w) => w.claimId === 'c1' && w.code === 'specificity_lost')).toBe(true);
  });

  it('counts every status', () => {
    expect(ledger.counts).toEqual({
      retained: 0,
      rephrased: 1,
      moved: 1,
      added: 1,
      omitted_justified: 1,
      omitted_needs_review: 1,
      condensed_lost_detail: 1,
    });
  });

  it('does not block when another claim still covers the critical requirement', () => {
    const covered = buildOmissionLedger({
      baseClaims: [{ claimId: 'a' }, { claimId: 'b' }],
      draftClaims: [{ claimId: 'b' }],
      criticalClaimIds: ['a'],
      justifications: {},
      baseTexts: { a: 'Kubernetes on-call', b: 'Kubernetes cluster upgrades' },
      draftTexts: { b: 'Kubernetes cluster upgrades' },
      requirementSupport: { 'req-k8s': ['a', 'b'] },
    });
    expect(covered.blockers).toEqual([]);
    expect(covered.entries.find((e) => e.claimId === 'b')!.status).toBe('retained');
  });

  it('still blocks a justified omission of a critical claim (justification cannot waive critical support)', () => {
    const r = buildOmissionLedger({
      baseClaims: [{ claimId: 'a' }],
      draftClaims: [],
      criticalClaimIds: ['a'],
      justifications: { a: 'shorter' },
      baseTexts: { a: 'Python' },
      draftTexts: {},
    });
    expect(r.entries[0]!.status).toBe('omitted_justified');
    expect(r.blockers).toHaveLength(1);
  });
});
