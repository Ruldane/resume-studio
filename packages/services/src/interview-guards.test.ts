/** Interview host guards: pure functions, synthetic claims only. */
import type { InterviewEvaluateOutput } from '@resume-studio/ai';
import { describe, expect, it } from 'vitest';
import {
  aggregateDebrief,
  fallbackPractice,
  type GuardClaim,
  guardEvaluation,
  type StoredEvaluation,
  statusOf,
} from './interview-guards';

const claims = new Map<string, GuardClaim>([
  ['c1', { id: 'c1', entityLabel: 'Harbourline Freight', valueText: 'Built the routing service in Go' }],
  ['c2', { id: 'c2', entityLabel: 'Quarry', valueText: 'Cut query latency by 40% on the search index' }],
]);

const out = (o: Partial<InterviewEvaluateOutput>): InterviewEvaluateOutput => ({
  supported: [],
  unsupported: [],
  missing: [],
  starRewrite: null,
  tips: [],
  ...o,
});

const star = (o: Partial<NonNullable<InterviewEvaluateOutput['starRewrite']>> = {}) => ({
  situation: 'At Harbourline Freight the routing service needed a rewrite.',
  task: 'I was responsible for it.',
  action: 'I built the routing service in Go.',
  result: 'It went into production.',
  claimIds: ['c1'],
  ...o,
});

describe('guardEvaluation: supported statements', () => {
  it('keeps statements backed by confirmed claims', () => {
    const e = guardEvaluation(
      out({ supported: [{ statement: 'I built the routing service in Go.', claimIds: ['c1'] }] }),
      'I built the routing service in Go.',
      claims,
    );
    expect(e.supported).toHaveLength(1);
    expect(e.unsupported).toHaveLength(0);
  });

  it('demotes a statement that cites only unknown or foreign claim ids and counts the rejection', () => {
    const e = guardEvaluation(
      out({ supported: [{ statement: 'I ran Kubernetes.', claimIds: ['foreign-id'] }] }),
      'I ran Kubernetes.',
      claims,
    );
    expect(e.supported).toHaveLength(0);
    expect(e.unsupported[0]).toMatchObject({ statement: 'I ran Kubernetes.', issue: 'not_in_evidence' });
    expect(e.guards).toEqual({ rejectedClaimIds: 1, demoted: 1 });
  });

  it('drops unknown ids but keeps the statement when another cited id is valid', () => {
    const e = guardEvaluation(
      out({ supported: [{ statement: 'I built the routing service in Go.', claimIds: ['c1', 'nope'] }] }),
      'x',
      claims,
    );
    expect(e.supported[0]!.claimIds).toEqual(['c1']);
    expect(e.guards.rejectedClaimIds).toBe(1);
    expect(e.guards.demoted).toBe(0);
  });

  it('demotes a supported statement whose number is not in the cited claim (exaggeration)', () => {
    const e = guardEvaluation(
      out({ supported: [{ statement: 'I cut latency by 70%.', claimIds: ['c2'] }] }),
      'I cut latency by 70%.',
      claims,
    );
    expect(e.supported).toHaveLength(0);
    expect(e.unsupported[0]!.issue).toBe('exaggerated');
    expect(e.unsupported[0]!.note).toMatch(/70/);
  });

  it('keeps unsupported statements exactly as the model flagged them', () => {
    const e = guardEvaluation(
      out({
        unsupported: [{ statement: 'I managed 30 people.', issue: 'exaggerated', note: 'No fact says so.' }],
      }),
      'I managed 30 people.',
      claims,
    );
    expect(e.unsupported).toEqual([
      { statement: 'I managed 30 people.', issue: 'exaggerated', note: 'No fact says so.' },
    ]);
  });
});

describe('guardEvaluation: STAR rewrite', () => {
  it('keeps a grounded rewrite and cites only valid ids', () => {
    const e = guardEvaluation(
      out({ starRewrite: star({ claimIds: ['c1', 'ghost'] }) }),
      'I built it.',
      claims,
    );
    expect(e.starRewrite?.claimIds).toEqual(['c1']);
    expect(e.rewriteDropped).toBeNull();
  });

  it('drops a rewrite that cites no valid claim', () => {
    const e = guardEvaluation(out({ starRewrite: star({ claimIds: ['ghost'] }) }), 'I built it.', claims);
    expect(e.starRewrite).toBeNull();
    expect(e.rewriteDropped).toBe('no_citation');
    expect(e.notes.join(' ')).toMatch(/withheld/);
  });

  it('drops a rewrite with an invented number', () => {
    const e = guardEvaluation(
      out({ starRewrite: star({ result: 'It cut costs by 55% across the company.' }) }),
      'I built it.',
      claims,
    );
    expect(e.starRewrite).toBeNull();
    expect(e.rewriteDropped).toBe('ungrounded');
    expect(e.notes.join(' ')).toMatch(/55/);
  });

  it('drops a rewrite with an invented employer or title', () => {
    const e = guardEvaluation(
      out({
        starRewrite: star({ situation: 'At Globex Corporation the routing service needed a rewrite.' }),
      }),
      'I built it.',
      claims,
    );
    expect(e.starRewrite).toBeNull();
    expect(e.rewriteDropped).toBe('ungrounded');
  });

  it('allows the target role and company from the posting in the rewrite', () => {
    const e = guardEvaluation(
      out({
        starRewrite: star({
          task: 'I wanted to bring that to the Senior Platform Engineer role at Globex Corporation.',
        }),
      }),
      'I built it.',
      claims,
      ['Senior Platform Engineer', 'Globex Corporation'],
    );
    expect(e.rewriteDropped).toBeNull();
    expect(e.starRewrite).not.toBeNull();
  });

  it('allows a number that only the candidate answer contains when it was not flagged', () => {
    const e = guardEvaluation(
      out({ starRewrite: star({ result: 'It handled 12 regions.' }) }),
      'I built the routing for 12 regions.',
      claims,
    );
    expect(e.rewriteDropped).toBeNull();
    expect(e.starRewrite).not.toBeNull();
  });

  it('drops a rewrite that reuses a number the evaluation flagged as unsupported', () => {
    const e = guardEvaluation(
      out({
        unsupported: [{ statement: 'I served 5 million users.', issue: 'not_in_evidence', note: 'No fact.' }],
        starRewrite: star({ result: 'It served 5 million users.' }),
      }),
      'I built the routing and served 5 million users.',
      claims,
    );
    expect(e.starRewrite).toBeNull();
    expect(e.rewriteDropped).toBe('uses_flagged_content');
    expect(e.unsupported).toHaveLength(1);
  });

  it('keeps a French rewrite that translates cited facts without adding details', () => {
    const e = guardEvaluation(
      out({
        starRewrite: star({
          situation: 'Chez Harbourline Freight, le service de routage devait être réécrit.',
          task: "J'étais responsable de ce service.",
          action: "J'ai construit le service de routage en Go.",
          result: 'Il a été mis en production.',
        }),
      }),
      "J'ai construit le service de routage.",
      claims,
    );
    expect(e.rewriteDropped).toBeNull();
    expect(e.starRewrite?.action).toMatch(/Go/);
  });
});

describe('statusOf and aggregateDebrief', () => {
  const ev = (
    s: number,
    u: number,
    m: StoredEvaluation['missing'],
    issue: 'not_in_evidence' | 'contradicts_evidence' = 'not_in_evidence',
  ): StoredEvaluation => ({
    supported: Array.from({ length: s }, (_, i) => ({ statement: `s${i}`, claimIds: ['c1'] })),
    unsupported: Array.from({ length: u }, (_, i) => ({ statement: `u${i}`, issue, note: 'n' })),
    missing: m,
    starRewrite: null,
    rewriteDropped: null,
    notes: [],
    tips: [],
    guards: { rejectedClaimIds: 0, demoted: 0 },
  });

  it('computes strong, partial and weak from counts only', () => {
    expect(statusOf(ev(2, 0, ['result']))).toBe('strong');
    expect(statusOf(ev(1, 1, ['result']))).toBe('partial');
    expect(statusOf(ev(0, 0, ['situation', 'task']))).toBe('partial');
    expect(statusOf(ev(3, 2, []))).toBe('weak');
    expect(statusOf(ev(0, 0, ['situation', 'task', 'result']))).toBe('weak');
    expect(statusOf(ev(3, 1, [], 'contradicts_evidence'))).toBe('weak');
  });

  it('orders questions worst first, counts statuses and finds recurring STAR gaps', () => {
    const agg = aggregateDebrief([
      { position: 1, targetType: 'opener', targetLabel: 'Intro', evaluation: ev(2, 0, []) },
      {
        position: 2,
        targetType: 'requirement_gap',
        targetLabel: 'Kubernetes',
        evaluation: ev(0, 2, ['result', 'action']),
      },
      { position: 3, targetType: 'date_gap', targetLabel: 'Gap', evaluation: ev(1, 1, ['result']) },
      { position: 4, targetType: 'behavioural', targetLabel: 'Failure', evaluation: null },
    ]);
    expect(agg.questions.map((q) => [q.position, q.status])).toEqual([
      [2, 'weak'],
      [3, 'partial'],
      [1, 'strong'],
    ]);
    expect(agg.counts).toEqual({ strong: 1, partial: 1, weak: 1, unanswered: 1 });
    expect(agg.recurring.missingParts).toEqual([{ part: 'result', count: 2 }]);
    expect(agg.recurring.unsupportedStatements).toBe(3);
    const practice = fallbackPractice(agg);
    expect(practice.map((p) => p.position)).toEqual([2, 3]);
  });
});
