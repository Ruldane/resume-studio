/** Weak-point planner: synthetic fixtures only; fully deterministic. */
import { describe, expect, it } from 'vitest';
import {
  INTERVIEW_LENGTH,
  type PlannerClaim,
  type PlannerInput,
  type PlannerRequirement,
  parseClaimDate,
  planInterview,
} from './interview';

const role = (
  id: string,
  org: string,
  start: string,
  end: string | null,
  extra: Partial<PlannerClaim> = {},
): PlannerClaim => ({
  id,
  entityKey: `exp:${org.toLowerCase()}:engineer`,
  entityLabel: `${org} - Engineer`,
  predicate: 'employed_at',
  value: { organization: org, title: 'Engineer', start, end, current: end === null },
  valueText: `${org}, ${start}`,
  conflictWith: [],
  ...extra,
});

const req = (
  id: string,
  phrase: string,
  grade: string,
  o: Partial<PlannerRequirement> = {},
): PlannerRequirement => ({
  id,
  phrase,
  priority: 'must',
  type: 'skill',
  grade,
  evidenceClaimIds: [],
  ...o,
});

const base = (o: Partial<PlannerInput> = {}): PlannerInput => ({
  jobTitle: 'Backend Engineer',
  company: 'Example Co',
  requirements: [],
  claims: [],
  questions: [],
  asOf: { year: 2026, month: 11 },
  ...o,
});

describe('parseClaimDate', () => {
  it('parses year and month precision, never guesses', () => {
    expect(parseClaimDate('2019')).toEqual({ precision: 'year', year: 2019 });
    expect(parseClaimDate('2019-03')).toEqual({ precision: 'month', year: 2019, month: 3 });
    expect(parseClaimDate('March 2019')).toBeNull();
    expect(parseClaimDate('2019-13')).toBeNull();
    expect(parseClaimDate(null)).toBeNull();
  });
});

describe('planInterview: weak points', () => {
  it('probes missing, unknown and partial must-haves in severity order and ignores direct matches', () => {
    const plan = planInterview(
      base({
        requirements: [
          req('r-part', 'Terraform', 'partial'),
          req('r-miss', 'Kubernetes', 'missing'),
          req('r-ok', 'Python', 'direct'),
          req('r-unk', 'Observability tooling', 'unknown'),
        ],
        length: 12,
        focus: 'weak_points',
      }),
    );
    const keys = plan.targets.map((t) => t.key);
    expect(keys.indexOf('req:r-miss')).toBeGreaterThan(-1);
    expect(keys.indexOf('req:r-unk')).toBeGreaterThan(-1);
    expect(keys.indexOf('req:r-part')).toBeGreaterThan(keys.indexOf('req:r-miss'));
    expect(plan.targets.find((t) => t.key === 'req:r-miss')?.type).toBe('requirement_gap');
    expect(plan.targets.find((t) => t.key === 'req:r-part')?.type).toBe('requirement_partial');
    // A direct match becomes a technical depth question, never a weak point.
    expect(plan.targets.find((t) => t.key === 'req:r-ok')).toBeUndefined();
    expect(plan.targets.find((t) => t.key === 'tech:r-ok')?.type).toBe('technical');
  });

  it('probes transferable-only matches', () => {
    const plan = planInterview(
      base({ requirements: [req('r1', 'Kafka', 'transferable', { evidenceClaimIds: ['c1'] })], length: 4 }),
    );
    const t = plan.targets.find((x) => x.type === 'transferable');
    expect(t?.claimIds).toEqual(['c1']);
    expect(t?.requirementIds).toEqual(['r1']);
  });

  it('finds a date gap longer than three months and ignores shorter ones', () => {
    const plan = planInterview(
      base({
        claims: [
          role('a', 'Alpha', '2015-01', '2017-03'),
          role('b', 'Beta', '2017-10', '2020-01'),
          role('c', 'Gamma', '2020-03', null),
        ],
        length: 12,
      }),
    );
    const gaps = plan.targets.filter((t) => t.type === 'date_gap');
    expect(gaps).toHaveLength(1);
    expect(gaps[0]!.claimIds).toEqual(['a', 'b']);
    expect(gaps[0]!.label).toMatch(/Alpha/);
    expect(gaps[0]!.label).toMatch(/Beta/);
  });

  it('does not report a gap when year-only dates could be contiguous', () => {
    const plan = planInterview(
      base({ claims: [role('a', 'Alpha', '2015', '2017'), role('b', 'Beta', '2018', null)], length: 12 }),
    );
    expect(plan.targets.some((t) => t.type === 'date_gap')).toBe(false);
  });

  it('finds overlapping roles at different employers but not two titles at one employer', () => {
    const plan = planInterview(
      base({
        claims: [
          role('a', 'Alpha', '2018-01', '2020-12'),
          role('b', 'Beta', '2019-06', '2021-06'),
          role('c', 'Alpha', '2019-01', '2019-12', { entityKey: 'exp:alpha:lead' }),
        ],
        length: 12,
      }),
    );
    const overlaps = plan.targets.filter((t) => t.type === 'overlap');
    expect(overlaps.map((o) => o.claimIds.join('+'))).toContain('a+b');
    expect(overlaps.every((o) => !(o.claimIds.includes('a') && o.claimIds.includes('c')))).toBe(true);
  });

  it('turns conflicting claims into one target per pair', () => {
    const plan = planInterview(
      base({
        claims: [
          role('a', 'Alpha', '2018-01', '2020-12', { conflictWith: ['z'] }),
          role('z', 'Alpha', '2018-04', '2020-12', { conflictWith: ['a'] }),
        ],
        length: 12,
      }),
    );
    const conflicts = plan.targets.filter((t) => t.type === 'conflict');
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.claimIds.sort()).toEqual(['a', 'z']);
  });

  it('flags a must-have shown only through personal or academic work as scope ambiguity', () => {
    const personal: PlannerClaim = {
      id: 'p1',
      entityKey: 'project:quarry',
      entityLabel: 'Quarry (side project)',
      predicate: 'worked_on_project',
      value: {},
      valueText: 'Built a RAG demo',
      conflictWith: [],
    };
    const plan = planInterview(
      base({
        claims: [personal],
        requirements: [req('r1', 'Production RAG systems', 'partial', { evidenceClaimIds: ['p1'] })],
        length: 8,
      }),
    );
    const t = plan.targets.find((x) => x.type === 'scope_ambiguity');
    expect(t?.claimIds).toEqual(['p1']);
  });

  it('does not flag scope when employment evidence also exists', () => {
    const plan = planInterview(
      base({
        claims: [
          role('a', 'Alpha', '2018-01', null),
          {
            id: 'p1',
            entityKey: 'project:x',
            entityLabel: 'X',
            predicate: 'worked_on_project',
            value: {},
            valueText: 'x',
            conflictWith: [],
          },
        ],
        requirements: [req('r1', 'RAG', 'direct', { evidenceClaimIds: ['p1', 'a'] })],
        length: 8,
      }),
    );
    expect(plan.targets.some((t) => t.type === 'scope_ambiguity')).toBe(false);
  });

  it('includes non-sensitive employer questions and skips sensitive ones with a note', () => {
    const plan = planInterview(
      base({
        questions: [
          { id: 'q1', text: 'Describe your production RAG experience.', sensitive: false },
          { id: 'q2', text: 'Will you require visa sponsorship?', sensitive: false },
          { id: 'q3', text: 'What is your expected salary?', sensitive: false },
          { id: 'q4', text: 'Please state your gender.', sensitive: true },
        ],
        length: 12,
        focus: 'weak_points',
      }),
    );
    const asked = plan.targets.filter((t) => t.type === 'employer_question').map((t) => t.questionId);
    expect(asked).toEqual(['q1']);
    expect(plan.skipped.map((s) => s.id).sort()).toEqual(['q2', 'q3', 'q4']);
    expect(plan.skipped[0]!.note).toMatch(/answer this yourself/i);
    expect(plan.targets.some((t) => /salary|visa|gender/i.test(`${t.label} ${t.detail}`))).toBe(false);
  });

  it('never probes logistics or sensitive requirements', () => {
    const plan = planInterview(
      base({
        requirements: [
          req('r1', 'Must have the right to work in the EU', 'unknown', { type: 'logistics' }),
          req('r2', 'On-site 3 days a week', 'unknown', { type: 'logistics' }),
        ],
        length: 12,
      }),
    );
    expect(plan.targets.some((t) => t.requirementIds.length > 0)).toBe(false);
    expect(plan.skipped.map((s) => s.id).sort()).toEqual(['r1', 'r2']);
  });
});

describe('planInterview: mix and length', () => {
  const fixture = base({
    requirements: [
      req('r1', 'Kubernetes', 'missing'),
      req('r2', 'Go', 'direct'),
      req('r3', 'PostgreSQL', 'direct'),
    ],
    claims: [role('a', 'Alpha', '2015-01', '2017-03'), role('b', 'Beta', '2017-10', null)],
  });

  it('defaults to six questions, starts with an opener and mixes in technical and behavioural questions', () => {
    const plan = planInterview(fixture);
    expect(plan.length).toBe(INTERVIEW_LENGTH.default);
    expect(plan.targets).toHaveLength(6);
    expect(plan.targets[0]!.type).toBe('opener');
    const types = plan.targets.map((t) => t.type);
    expect(types.filter((t) => t === 'opener').length).toBeLessThanOrEqual(2);
    expect(types).toContain('requirement_gap');
    expect(types).toContain('date_gap');
    expect(types).toContain('technical');
    expect(new Set(plan.targets.map((t) => t.key)).size).toBe(6);
  });

  it('clamps the length to 3..12 and is deterministic', () => {
    const big = planInterview({ ...fixture, length: 99 });
    expect(big.targets.length).toBeLessThanOrEqual(12);
    expect(big.targets.length).toBeGreaterThanOrEqual(10);
    expect(big.length).toBe(big.targets.length);
    expect(planInterview({ ...fixture, length: 1 }).targets).toHaveLength(3);
    expect(planInterview({ ...fixture, length: 8 })).toEqual(planInterview({ ...fixture, length: 8 }));
  });

  it('focus changes the mix', () => {
    const tech = planInterview({ ...fixture, focus: 'technical', length: 6 }).targets.map((t) => t.type);
    const beh = planInterview({ ...fixture, focus: 'behavioural', length: 6 }).targets.map((t) => t.type);
    expect(tech.filter((t) => t === 'technical').length).toBeGreaterThanOrEqual(2);
    expect(beh.filter((t) => t === 'behavioural').length).toBeGreaterThanOrEqual(2);
  });

  it('works with no data at all (openers and behavioural questions only)', () => {
    const plan = planInterview(base({ length: 6 }));
    expect(plan.targets).toHaveLength(6);
    expect(plan.targets[0]!.type).toBe('opener');
  });
});
