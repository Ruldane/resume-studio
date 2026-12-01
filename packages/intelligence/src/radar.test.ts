import { describe, expect, it } from 'vitest';
import type { MatchClaim } from './matching';
import { analyzeRadar, RADAR_METRIC_VERSION, type RadarJobInput, type RadarRequirementInput } from './radar';

const claim = (id: string, valueText: string, over: Partial<MatchClaim> = {}): MatchClaim => ({
  id,
  predicate: 'used_skill',
  valueText,
  entityLabel: 'Synthetic Corp — Engineer',
  assertionStatus: 'confirmed',
  verification: 'candidate_attested',
  entityKind: 'employment',
  ...over,
});

// Synthetic candidate: confirmed Python, Docker, PostgreSQL; an UNCONFIRMED Kubernetes claim must not count.
const CLAIMS = [
  claim('c-py', 'Built services in Python'),
  claim('c-docker', 'Containerized services with Docker'),
  claim('c-pg', 'Designed PostgreSQL schemas'),
  claim('c-k8s', 'Deployed workloads on Kubernetes', { assertionStatus: 'proposed' }),
];

const must = (name: string): RadarRequirementInput => ({
  phrase: name,
  canonical: name,
  priority: 'must',
  type: 'skill',
});
const nice = (name: string): RadarRequirementInput => ({ ...must(name), priority: 'preferred' });

let n = 0;
const job = (reqs: RadarRequirementInput[], over: Partial<RadarJobInput> = {}): RadarJobInput => {
  n += 1;
  return {
    id: `j${String(n).padStart(2, '0')}`,
    title: `Role ${n}`,
    company: `Fictional Co ${n}`,
    capturedAt: '2026-11-01T00:00:00.000Z',
    applied: false,
    requirements: reqs,
    ...over,
  };
};

describe('analyzeRadar — empty and degenerate sets', () => {
  it('handles an empty set without throwing and versions the metric', () => {
    const r = analyzeRadar([], CLAIMS);
    expect(r.metricVersion).toBe(RADAR_METRIC_VERSION);
    expect(r.totalJobs).toBe(0);
    expect(r.demand).toEqual([]);
    expect(r.strongMatches).toEqual([]);
    expect(r.unlock).toEqual({ singles: [], pairs: [] });
    expect(r.rising.status).toBe('insufficient');
  });

  it('flags a posting with no extractable requirements and keeps it out of demand and strong matches', () => {
    const r = analyzeRadar([job([]), job([{ ...must('Visa sponsorship'), type: 'logistics' }])], CLAIMS);
    expect(r.analysedJobs).toBe(0);
    expect(r.jobs.every((j) => j.noRequirements && !j.strong)).toBe(true);
    expect(r.jobs[0]!.display).toBe('No requirements could be extracted');
    expect(r.demand).toEqual([]);
  });
});

describe('analyzeRadar — term demand', () => {
  const jobs = [
    job([must('Python'), must('Kubernetes'), nice('Docker')]),
    job([must('Python'), nice('Kubernetes')]),
    job([must('Kubernetes'), must('Python'), must('Python')]),
    job([must('FastAPI')]),
  ];
  const r = analyzeRadar(jobs, CLAIMS);
  const term = (label: string) => r.demand.find((d) => d.label === label)!;

  it('counts each term once per posting with a must/nice split', () => {
    expect(term('Python')).toMatchObject({ jobCount: 3, mustCount: 3, niceCount: 0 });
    expect(term('Kubernetes')).toMatchObject({ jobCount: 3, mustCount: 2, niceCount: 1 });
    expect(term('Docker')).toMatchObject({ jobCount: 1, mustCount: 0, niceCount: 1 });
  });

  it('orders by number of postings then must-haves then label', () => {
    expect(r.demand.map((d) => d.label)).toEqual(['Python', 'Kubernetes', 'FastAPI', 'Docker']);
  });

  it('uses confirmed claims only for support: unconfirmed Kubernetes stays missing', () => {
    expect(term('Python').support).toBe('supported');
    expect(term('Python').evidenceClaimIds).toEqual(['c-py']);
    expect(term('Docker').support).toBe('supported');
    expect(term('Kubernetes').support).toBe('missing');
    expect(term('Kubernetes').evidenceClaimIds).toEqual([]);
  });

  it('marks a more specific confirmed concept as transferable, never supported', () => {
    const only = analyzeRadar([job([must('Python')])], [claim('c-fa', 'Shipped APIs with FastAPI only')]);
    expect(only.demand[0]!.support).toBe('transferable');
  });

  it('lets a must-have win when a posting states the same term as must and nice', () => {
    const r2 = analyzeRadar([job([nice('Docker'), must('Docker')])], CLAIMS);
    expect(r2.demand[0]).toMatchObject({ jobCount: 1, mustCount: 1, niceCount: 0 });
  });
});

describe('analyzeRadar — per-job coverage and strong matches', () => {
  it('reports "x of y must-haves supported" without percentages', () => {
    const r = analyzeRadar([job([must('Python'), must('Docker'), must('Kubernetes')])], CLAIMS);
    expect(r.jobs[0]!.display).toBe('2 of 3 must-haves supported');
    expect(r.jobs[0]!.missingMust).toEqual(['Kubernetes']);
    expect(r.jobs[0]!.display).not.toMatch(/%/);
  });

  it('is strong at exactly the 80% default with >= 3 must-haves, and not below', () => {
    const five = job([
      must('Python'),
      must('Docker'),
      must('PostgreSQL'),
      must('Python 3'),
      must('Kubernetes'),
    ]);
    // Python and "Python 3" are the same term, so this is 3 of 4 = 75%: not strong.
    expect(analyzeRadar([five], CLAIMS).jobs[0]!).toMatchObject({
      mustTotal: 4,
      mustSupported: 3,
      strong: false,
    });
    const fourOfFive = job([must('Python'), must('Docker'), must('PostgreSQL'), must('FastAPI'), must('Go')]);
    // FastAPI is not supported by the claims (Python is broader), Go is missing: 3 of 5.
    expect(analyzeRadar([fourOfFive], CLAIMS).jobs[0]!.strong).toBe(false);
    const exact = job([must('Python'), must('Docker'), must('PostgreSQL')]);
    expect(analyzeRadar([exact], CLAIMS).jobs[0]!.strong).toBe(true);
  });

  it('never calls a posting with fewer than 3 must-haves strong, and honours a custom threshold', () => {
    const two = job([must('Python'), must('Docker')]);
    expect(analyzeRadar([two], CLAIMS).jobs[0]!.strong).toBe(false);
    expect(analyzeRadar([two], CLAIMS, { minMustHaves: 2 }).jobs[0]!.strong).toBe(true);
    const partial = job([must('Python'), must('Docker'), must('Kubernetes')]);
    expect(analyzeRadar([partial], CLAIMS).jobs[0]!.strong).toBe(false);
    expect(analyzeRadar([partial], CLAIMS, { strongThreshold: 0.6 }).jobs[0]!.strong).toBe(true);
  });

  it('flags strong matches that have no application yet and ranks them first', () => {
    const applied = job([must('Python'), must('Docker'), must('PostgreSQL')], { applied: true, title: 'A' });
    const fresh = job([must('Python'), must('Docker'), must('PostgreSQL')], { applied: false, title: 'B' });
    const r = analyzeRadar([applied, fresh], CLAIMS);
    expect(r.strongMatches.map((j) => [j.title, j.notYetApplied])).toEqual([
      ['B', true],
      ['A', false],
    ]);
  });

  it('excludes logistics requirements and unmapped responsibility lines from must-haves', () => {
    const r = analyzeRadar(
      [
        job([
          must('Python'),
          { ...must('Right to work in the EU'), type: 'logistics' },
          { ...must('Mentor junior engineers'), type: 'responsibility' },
        ]),
      ],
      CLAIMS,
    );
    expect(r.jobs[0]!.mustTotal).toBe(1);
  });
});

describe('analyzeRadar — unlock analysis', () => {
  const base = [must('Python'), must('Docker'), must('PostgreSQL')];
  // Seven postings: Kubernetes or Terraform alone leave 3 of 4 (75%) supported, so not strong.
  // Adding Kubernetes support makes 4 of 4 strong for three postings.
  const jobs = [
    job([...base, must('Kubernetes')]),
    job([...base, must('Kubernetes')]),
    job([...base, must('Kubernetes')]),
    job([...base, must('Terraform')]),
    job([...base, must('Terraform')]),
    job([...base, must('Terraform'), must('Kubernetes')]),
    job([...base]),
  ];
  const r = analyzeRadar(jobs, CLAIMS);

  it('ranks missing terms by postings that would cross the threshold and phrases the result', () => {
    expect(r.unlock.singles.map((s) => [s.label, s.unlocks])).toEqual([
      ['Kubernetes', 4],
      ['Terraform', 3],
    ]);
    expect(r.unlock.singles[0]!.statement).toBe(
      'Supporting Kubernetes would bring 4 of 7 offers to the strong-match threshold.',
    );
    expect(r.unlock.singles[0]!.jobIds).toEqual([jobs[0]!.id, jobs[1]!.id, jobs[2]!.id, jobs[5]!.id]);
  });

  it('finds a pair that unlocks postings neither term unlocks alone', () => {
    expect(r.unlock.pairs[0]).toMatchObject({ unlocks: 6, labels: ['Kubernetes', 'Terraform'] });
    expect(r.unlock.pairs[0]!.statement).toContain('both Kubernetes and Terraform');
  });

  it('breaks ties by number of must-have mentions and then label', () => {
    const t2 = analyzeRadar([job([...base, must('Terraform')]), job([...base, must('Kubernetes')])], CLAIMS);
    expect(t2.unlock.singles.map((s) => s.label)).toEqual(['Kubernetes', 'Terraform']);
  });

  it('does not count postings that are already strong or cannot become strong', () => {
    const none = analyzeRadar(
      [
        job([...base]),
        job([must('Kubernetes'), must('Terraform'), must('Go'), must('Rust'), must('Python')]),
      ],
      CLAIMS,
    );
    expect(none.unlock.singles).toEqual([]);
    expect(none.unlock.pairs).toEqual([]);
  });
});

describe('analyzeRadar — rising terms', () => {
  const at = (day: number) => `2026-10-${String(day).padStart(2, '0')}T00:00:00.000Z`;

  it('says there is not enough data for fewer than 10 postings', () => {
    const r = analyzeRadar(
      Array.from({ length: 9 }, (_, i) => job([must('Python')], { capturedAt: at(1 + i * 3) })),
      CLAIMS,
    );
    expect(r.rising).toMatchObject({ status: 'insufficient' });
    expect((r.rising as { reason: string }).reason).toMatch(/at least 10 postings/);
  });

  it('says there is not enough data when the set spans under 14 days', () => {
    const r = analyzeRadar(
      Array.from({ length: 12 }, (_, i) => job([must('Python')], { capturedAt: at(1 + (i % 10)) })),
      CLAIMS,
    );
    expect(r.rising.status).toBe('insufficient');
    expect((r.rising as { reason: string }).reason).toMatch(/at least 14 days/);
  });

  it('ranks terms whose share grew between the older and newer half', () => {
    const jobs = [
      ...Array.from({ length: 6 }, (_, i) => job([must('Python')], { capturedAt: at(1 + i) })),
      ...Array.from({ length: 6 }, (_, i) =>
        job(i < 4 ? [must('Python'), must('Kubernetes')] : [must('Python')], { capturedAt: at(18 + i) }),
      ),
    ];
    const r = analyzeRadar(jobs, CLAIMS);
    expect(r.rising.status).toBe('ok');
    if (r.rising.status !== 'ok') return;
    expect(r.rising.olderJobs).toBe(6);
    expect(r.rising.newerJobs).toBe(6);
    expect(r.rising.terms.map((t) => t.label)).toEqual(['Kubernetes']);
    expect(r.rising.terms[0]).toMatchObject({ olderCount: 0, newerCount: 4, support: 'missing' });
    expect(r.rising.terms[0]!.delta).toBeCloseTo(0.667, 2);
  });

  it('ignores postings without requirements when deciding whether there is enough data', () => {
    const jobs = [
      ...Array.from({ length: 9 }, (_, i) => job([must('Python')], { capturedAt: at(1 + i * 3) })),
      job([], { capturedAt: at(30) }),
    ];
    expect(analyzeRadar(jobs, CLAIMS).rising.status).toBe('insufficient');
  });
});
