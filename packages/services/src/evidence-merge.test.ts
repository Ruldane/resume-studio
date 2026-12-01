import { describe, expect, it } from 'vitest';
import { buildTwinIndex, type MergeClaim, normalizeCompany } from './evidence-merge';

// Synthetic data only: fictional employers.
let n = 0;
const claim = (over: Partial<MergeClaim> & Pick<MergeClaim, 'entityKey' | 'predicate' | 'valueText'>) => {
  n++;
  return {
    id: `c${n}`,
    value: {},
    assertionStatus: 'confirmed',
    createdAt: new Date(Date.UTC(2026, 0, n)),
    ...over,
  } satisfies MergeClaim;
};

const profileRole = (key: string, org: string, title: string, start: string, end: string | null) => [
  claim({
    entityKey: key,
    predicate: 'held_title',
    valueText: `${title}, ${org}`,
    value: { origin: 'profile', title, organization: org },
  }),
  claim({
    entityKey: key,
    predicate: 'employed_at',
    valueText: `${org}, ${start}`,
    value: { origin: 'profile', organization: org, title, start, end, current: end === null },
  }),
];
const importedRole = (
  key: string,
  org: string,
  title: string,
  start: string,
  end: string | null,
  status = 'proposed',
) => [
  claim({
    entityKey: key,
    predicate: 'held_title',
    valueText: `${title}, ${org}`,
    value: { title, organization: org },
    assertionStatus: status,
  }),
  claim({
    entityKey: key,
    predicate: 'employed_at',
    valueText: `${org}, ${start}`,
    value: { organization: org, title, start, end, current: end === null },
    assertionStatus: status,
  }),
];

describe('normalizeCompany', () => {
  it('ignores case, punctuation and legal suffixes', () => {
    expect(normalizeCompany('The Harbourline Systems, Ltd.')).toBe('harbourline systems');
    expect(normalizeCompany('HARBOURLINE SYSTEMS')).toBe('harbourline systems');
    expect(normalizeCompany('Ltd')).toBe('ltd');
  });
});

describe('buildTwinIndex', () => {
  it('folds an imported role into the Profile role and keeps the Profile claims as primary', () => {
    const p = profileRole(
      'exp:p-1',
      'Harbourline Systems Ltd',
      'Senior Backend Engineer',
      '2020-01',
      '2023-03',
    );
    const i = importedRole(
      'exp:harbourline-systems:senior-backend-engineer',
      'Harbourline Systems',
      'Sr. Backend Engineer',
      '2020-01',
      '2023-03',
    );
    const idx = buildTwinIndex([...i, ...p]);
    expect(idx.roleMerge.get('exp:harbourline-systems:senior-backend-engineer')).toBe('exp:p-1');
    // Same title (sr = senior) and same dates: both imported claims are twins of the profile claims.
    expect(idx.primaryOf.get(i[0]!.id)).toBe(p[0]!.id);
    expect(idx.primaryOf.get(i[1]!.id)).toBe(p[1]!.id);
    expect(idx.twinsOf.get(p[1]!.id)).toEqual([i[1]!.id]);
  });

  it('merges bullets and skills by normalized text, never within one entity', () => {
    const p = profileRole('exp:p-1', 'Fictional Ltd', 'Engineer', '2019', null);
    const pb = claim({
      entityKey: 'exp:p-1',
      predicate: 'responsible_for',
      valueText: 'Built the deployment tool.',
      value: { origin: 'profile' },
    });
    const ps = claim({
      entityKey: 'exp:p-1',
      predicate: 'used_skill',
      valueText: 'Python',
      value: { origin: 'profile', skill: 'Python' },
    });
    const i = importedRole('exp:fictional:engineer', 'Fictional', 'Engineer', '2019-04', null);
    const ib = claim({
      entityKey: 'exp:fictional:engineer',
      predicate: 'achieved',
      valueText: 'built the deployment tool',
    });
    const other = claim({
      entityKey: 'exp:fictional:engineer',
      predicate: 'achieved',
      valueText: 'Cut cloud spend by a third',
    });
    const isk = claim({ entityKey: 'exp:fictional:engineer', predicate: 'used_skill', valueText: 'python' });
    const idx = buildTwinIndex([...p, pb, ps, ...i, ib, other, isk]);
    expect(idx.primaryOf.get(ib.id)).toBe(pb.id);
    expect(idx.primaryOf.get(isk.id)).toBe(ps.id);
    expect(idx.primaryOf.has(other.id)).toBe(false); // genuinely new information stays visible
  });

  it('does not fuse two consecutive Profile roles at the same company', () => {
    const a = profileRole('exp:p-a', 'Fictional Ltd', 'Engineer', '2018-01', '2021-06');
    const b = profileRole('exp:p-b', 'Fictional Ltd', 'Senior Engineer', '2021-06', null);
    const i = importedRole('exp:f:senior', 'Fictional', 'Senior Engineer', '2021-06', null);
    const idx = buildTwinIndex([...a, ...b, ...i]);
    expect(idx.roleMerge.get('exp:f:senior')).toBe('exp:p-b');
    expect([...idx.roleMerge.values()]).not.toContain('exp:p-a');
  });

  it('does not merge different companies, disjoint dates or unrelated titles', () => {
    const p = profileRole('exp:p-1', 'Fictional Ltd', 'Engineer', '2018-01', '2019-12');
    const otherCompany = importedRole('exp:x', 'Another Co', 'Engineer', '2018-01', '2019-12');
    const later = importedRole('exp:y', 'Fictional', 'Engineer', '2021-01', '2022-01');
    const unrelated = importedRole('exp:z', 'Fictional', 'Chef', '2018-06', '2019-01');
    const idx = buildTwinIndex([...p, ...otherCompany, ...later, ...unrelated]);
    expect(idx.roleMerge.size).toBe(0);
    expect(idx.primaryOf.size).toBe(0);
  });

  it('keeps different dates as separate claims (a discrepancy to see, not a duplicate)', () => {
    const p = profileRole('exp:p-1', 'Fictional Ltd', 'Engineer', '2019-01', '2022-01');
    const i = importedRole('exp:f:e', 'Fictional', 'Engineer', '2019-06', '2022-01');
    const idx = buildTwinIndex([...p, ...i]);
    expect(idx.roleMerge.get('exp:f:e')).toBe('exp:p-1');
    expect(idx.primaryOf.get(i[0]!.id)).toBe(p[0]!.id); // same title
    expect(idx.primaryOf.has(i[1]!.id)).toBe(false); // different start month
  });

  it('ignores rejected claims and prefers a confirmed claim as primary', () => {
    const p = profileRole('exp:p-1', 'Fictional Ltd', 'Engineer', '2019-01', null);
    const rejected = importedRole('exp:f:e', 'Fictional', 'Engineer', '2019-01', null, 'rejected');
    expect(buildTwinIndex([...p, ...rejected]).primaryOf.size).toBe(0);
    // A proposed Profile-less role: confirmed import beats proposed one.
    const proposedProfile = p.map((c) => ({ ...c, assertionStatus: 'proposed' }));
    const confirmedImport = importedRole('exp:f:e2', 'Fictional', 'Engineer', '2019-01', null, 'confirmed');
    const idx = buildTwinIndex([...proposedProfile, ...confirmedImport]);
    expect(idx.primaryOf.get(proposedProfile[0]!.id)).toBe(confirmedImport[0]!.id);
  });
});
