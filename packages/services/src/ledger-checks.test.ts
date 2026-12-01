import { describe, expect, it } from 'vitest';
import {
  detectContradictions,
  extractAvailability,
  extractSalary,
  extractYears,
  type Statement,
  wordOverlap,
} from './ledger-checks';

// Synthetic data only: fictional employers and texts.
const st = (over: Partial<Statement> & Pick<Statement, 'kind' | 'applicationId' | 'text'>): Statement => ({
  company: 'Fictional Alpha Ltd',
  jobTitle: 'Engineer',
  label: `${over.kind} ${over.applicationId}`,
  href: `/applications/${over.applicationId}`,
  ...over,
});

const ids = (alerts: { quotes: Array<{ applicationId: string }> }[]) =>
  alerts.map((x) =>
    x.quotes
      .map((q) => q.applicationId)
      .sort()
      .join('-'),
  );

describe('extractors', () => {
  it('reads salary amounts, k suffix, ranges and monthly figures', () => {
    expect(extractSalary('I expect about €85,000 per year.')[0]).toMatchObject({
      min: 85000,
      max: 85000,
      currency: 'EUR',
    });
    expect(extractSalary('Expectation: 70k-80k GBP')[0]).toMatchObject({ min: 70000, max: 80000 });
    expect(extractSalary('£6,000 per month')[0]).toMatchObject({ min: 72000 });
    expect(extractSalary('My day rate is 450 per day')).toEqual([]);
    expect(extractSalary('I have 5 years of experience')).toEqual([]);
  });

  it('reads notice periods and dates', () => {
    expect(extractAvailability('My notice period is two months.')).toEqual([{ kind: 'notice', days: 60 }]);
    expect(extractAvailability('I am available immediately')).toEqual([{ kind: 'notice', days: 0 }]);
    expect(extractAvailability('Available from 15 March 2027')).toEqual([
      { kind: 'date', iso: '2027-03-15' },
    ]);
    expect(extractAvailability('Available from March 2027')).toEqual([{ kind: 'date', iso: '2027-03-01' }]);
    expect(extractAvailability('Available from 2027-04-01')).toEqual([{ kind: 'date', iso: '2027-04-01' }]);
    expect(extractAvailability('The Market 2027 report')).toEqual([]);
  });

  it('reads stated years of experience', () => {
    expect(extractYears('I bring 8 years of experience in backend work.')).toEqual([8]);
    expect(extractYears('With over 10+ years of professional experience')).toEqual([10]);
    expect(extractYears('I have used Python for 3 years')).toEqual([]);
  });

  it('measures word overlap', () => {
    expect(
      wordOverlap('I love the open source mission and the team', 'I love the open source mission and team'),
    ).toBeGreaterThan(0.7);
    expect(
      wordOverlap('Reliable payments infrastructure at scale', 'Because the office is near my home town'),
    ).toBeLessThan(0.2);
  });
});

describe('detectContradictions', () => {
  const role = (
    org: string,
    title: string,
    sy: number,
    sm: number | undefined,
    ey: number | null,
    em?: number,
  ) => ({
    organization: org,
    title,
    start: { year: sy, month: sm },
    end: ey ? { year: ey, month: em } : null,
  });

  it('flags different dates for the same role with both quotes and links', () => {
    const a = st({
      kind: 'resume',
      applicationId: 'a1',
      text: '',
      roles: [role('Harbourline Systems Ltd', 'Senior Engineer', 2020, 1, 2023, 3)],
    });
    const b = st({
      kind: 'resume',
      applicationId: 'a2',
      text: '',
      roles: [role('Harbourline Systems', 'Senior Backend Engineer', 2019, 6, 2023, 3)],
    });
    const same = st({
      kind: 'resume',
      applicationId: 'a3',
      text: '',
      roles: [role('Harbourline Systems', 'Senior Engineer', 2020, 1, 2023, 3)],
    });
    const dates = detectContradictions([a, b, same]).filter((x) => x.kind === 'role_dates');
    expect(ids(dates).sort()).toEqual(['a1-a2', 'a2-a3']);
    expect(dates[0]!.quotes[0].text).toMatch(/2020|2019/);
    expect(dates[0]!.quotes[0].href).toMatch(/^\/applications\/a\d$/);
  });

  it('flags non-overlapping salary expectations and ignores overlapping ones and other currencies', () => {
    const q = 'What are your salary expectations?';
    const a = st({ kind: 'answer', applicationId: 'a1', question: q, text: 'I expect 80,000 EUR per year.' });
    const b = st({ kind: 'answer', applicationId: 'a2', question: q, text: 'Around 100k EUR.' });
    const c = st({ kind: 'answer', applicationId: 'a3', question: q, text: '78k-85k EUR' });
    const d = st({ kind: 'answer', applicationId: 'a4', question: q, text: '120,000 USD' });
    const pairs = ids(detectContradictions([a, b, c, d]).filter((x) => x.kind === 'salary'));
    expect(pairs).toContain('a1-a2');
    expect(pairs).toContain('a2-a3');
    expect(pairs).not.toContain('a1-a3'); // 80k lies inside 78-85k
    expect(pairs.some((p) => p.includes('a4'))).toBe(false); // different currency: not comparable
  });

  it('flags notice period and start date differences', () => {
    const a = st({
      kind: 'answer',
      applicationId: 'a1',
      question: 'What is your notice period?',
      text: 'One month.',
    });
    const b = st({
      kind: 'answer',
      applicationId: 'a2',
      question: 'When can you start?',
      text: 'Three months notice.',
    });
    const c = st({ kind: 'letter', applicationId: 'a3', text: 'I can start in 4 weeks.' });
    const alerts = detectContradictions([a, b, c]).filter((x) => x.kind === 'availability');
    expect(ids(alerts).sort()).toEqual(['a1-a2', 'a2-a3']); // a and c are within a week of each other
  });

  it('flags years of experience that differ by at least two', () => {
    const a = st({
      kind: 'letter',
      applicationId: 'a1',
      text: 'I bring 6 years of experience in data platforms.',
    });
    const b = st({
      kind: 'letter',
      applicationId: 'a2',
      text: 'With 10 years of professional experience I can lead.',
    });
    const c = st({ kind: 'letter', applicationId: 'a3', text: 'I have 7 years of experience.' });
    const alerts = detectContradictions([a, b, c]).filter((x) => x.kind === 'experience_years');
    expect(ids(alerts).sort()).toEqual(['a1-a2', 'a2-a3']);
  });

  it('flags different motivation for the same employer only', () => {
    const q = 'Why do you want to join us?';
    const a = st({
      kind: 'answer',
      applicationId: 'a1',
      question: q,
      text: 'I want to join because of your reliable payments infrastructure and the engineering culture.',
    });
    const b = st({
      kind: 'answer',
      applicationId: 'a2',
      question: q,
      text: 'The commute is short and the office is close to the family home I just bought.',
    });
    const other = st({
      kind: 'answer',
      applicationId: 'a3',
      company: 'Fictional Beta Ltd',
      question: q,
      text: 'The commute is short and the office is close to the family home I just bought.',
    });
    const alerts = detectContradictions([a, b, other]).filter((x) => x.kind === 'motivation');
    expect(ids(alerts)).toEqual(['a1-a2']);
    const same = detectContradictions([a, { ...a, applicationId: 'a9' }]).filter(
      (x) => x.kind === 'motivation',
    );
    expect(same).toHaveLength(0);
  });

  it('is deterministic: same input, same alert ids', () => {
    const a = st({ kind: 'letter', applicationId: 'a1', text: 'I bring 6 years of experience.' });
    const b = st({ kind: 'letter', applicationId: 'a2', text: 'I bring 10 years of experience.' });
    expect(detectContradictions([a, b])[0]!.id).toBe(detectContradictions([b, a])[0]!.id);
  });
});
