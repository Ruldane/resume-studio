import { describe, expect, it } from 'vitest';
import {
  comparePartialDates,
  type ExperienceEntry,
  formatPartialDate,
  mergeIntervals,
  monthsBetween,
  yearsOfExperience,
} from './dates';

const m = (year: number, month: number) => ({ precision: 'month' as const, year, month });
const y = (year: number) => ({ precision: 'year' as const, year });
const d = (year: number, month: number, day: number) => ({ precision: 'day' as const, year, month, day });
const unknown = { precision: 'unknown' as const };
const asOf = { year: 2026, month: 11 };

function entry(partial: Partial<ExperienceEntry> & Pick<ExperienceEntry, 'id' | 'start'>): ExperienceEntry {
  return { label: partial.id, kind: 'employment', end: null, confirmed: true, ...partial };
}

describe('comparePartialDates', () => {
  it('orders by year then month', () => {
    expect(comparePartialDates(m(2020, 3), m(2021, 1))).toBe(-1);
    expect(comparePartialDates(m(2021, 5), m(2021, 2))).toBe(1);
    expect(comparePartialDates(m(2021, 5), m(2021, 5))).toBe(0);
  });
  it('returns null when either side has unknown precision', () => {
    expect(comparePartialDates(unknown, m(2021, 5))).toBeNull();
  });
  it('treats a year-only date as equal to a month in the same year (ambiguous)', () => {
    expect(comparePartialDates(y(2021), m(2021, 5))).toBe(0);
  });
});

describe('formatPartialDate', () => {
  it('formats each precision without inventing detail', () => {
    expect(formatPartialDate(m(2021, 3))).toBe('Mar 2021');
    expect(formatPartialDate(y(2019))).toBe('2019');
    expect(formatPartialDate(d(2022, 1, 9))).toBe('Jan 9, 2022');
    expect(formatPartialDate(unknown)).toBe('Date unknown');
    expect(formatPartialDate(null)).toBe('Present');
  });
});

describe('monthsBetween', () => {
  it('counts month-precision ranges inclusively', () => {
    expect(monthsBetween(m(2020, 1), m(2020, 12), { asOf })).toEqual({ months: 12, uncertain: false });
  });
  it('uses asOf for an ongoing role', () => {
    expect(monthsBetween(m(2026, 1), null, { asOf }).months).toBe(11);
  });
  it('interprets year-only dates conservatively (start December, end January)', () => {
    // 2019 – 2021 could mean 13 to 36 months; conservative = Dec 2019 .. Jan 2021 inclusive = 14
    expect(monthsBetween(y(2019), y(2021), { asOf })).toEqual({ months: 14, uncertain: true });
  });
  it('returns zero (uncertain) for a same-year year-only range', () => {
    expect(monthsBetween(y(2020), y(2020), { asOf })).toEqual({ months: 0, uncertain: true });
  });
  it('applies the half-month rule to day precision', () => {
    // Mar 20 start does not count March; Jun 10 end does not count June -> Apr, May
    expect(monthsBetween(d(2020, 3, 20), d(2020, 6, 10), { asOf }).months).toBe(2);
    expect(monthsBetween(d(2020, 3, 1), d(2020, 6, 30), { asOf }).months).toBe(4);
  });
  it('returns null months when a bound is unknown', () => {
    expect(monthsBetween(unknown, m(2020, 1), { asOf })).toEqual({ months: null, uncertain: true });
  });
});

describe('mergeIntervals', () => {
  it('merges overlapping and adjacent half-open intervals', () => {
    expect(
      mergeIntervals([
        { start: 10, end: 20 },
        { start: 0, end: 5 },
        { start: 15, end: 30 },
        { start: 30, end: 31 },
      ]),
    ).toEqual([
      { start: 0, end: 5 },
      { start: 10, end: 31 },
    ]);
  });
  it('drops empty intervals', () => {
    expect(mergeIntervals([{ start: 4, end: 4 }])).toEqual([]);
  });
});

describe('yearsOfExperience', () => {
  it('never double counts overlapping roles', () => {
    const result = yearsOfExperience(
      [
        entry({ id: 'a', start: m(2018, 1), end: m(2020, 12) }),
        entry({ id: 'b', start: m(2020, 1), end: m(2021, 12) }), // overlaps 12 months
      ],
      { kind: 'professional', asOf },
    );
    expect(result.years).toBe(4);
    expect(result.months).toBe(0);
    expect(result.totalMonths).toBe(48);
    expect(result.uncertain).toBe(false);
    expect(result.calculation.join('\n')).toMatch(/overlap/i);
  });

  it('excludes personal projects from professional experience but includes them in all', () => {
    const entries = [
      entry({ id: 'job', start: m(2020, 1), end: m(2020, 12) }),
      entry({ id: 'proj', kind: 'personal_project', start: m(2022, 1), end: m(2022, 6) }),
    ];
    const pro = yearsOfExperience(entries, { kind: 'professional', asOf });
    expect(pro.totalMonths).toBe(12);
    expect(pro.excludedEntryIds).toContain('proj');
    const all = yearsOfExperience(entries, { kind: 'all', asOf });
    expect(all.totalMonths).toBe(18);
  });

  it('excludes unconfirmed entries and entries with unknown dates, flagging uncertainty', () => {
    const result = yearsOfExperience(
      [
        entry({ id: 'ok', start: m(2020, 1), end: m(2020, 12) }),
        entry({ id: 'unconfirmed', start: m(2015, 1), end: m(2019, 12), confirmed: false }),
        entry({ id: 'nodate', start: unknown, end: m(2014, 1) }),
      ],
      { kind: 'professional', asOf },
    );
    expect(result.totalMonths).toBe(12);
    expect(result.excludedEntryIds).toEqual(['unconfirmed', 'nodate']);
    expect(result.uncertain).toBe(true);
    expect(result.calculation.some((s) => s.includes('not confirmed'))).toBe(true);
  });

  it('marks year-precision dates as uncertain', () => {
    const result = yearsOfExperience([entry({ id: 'a', start: y(2019), end: y(2021) })], {
      kind: 'professional',
      asOf,
    });
    expect(result.uncertain).toBe(true);
    expect(result.totalMonths).toBe(14);
  });

  it('returns zero with a calculation for no eligible entries', () => {
    const result = yearsOfExperience([], { kind: 'professional', asOf });
    expect(result).toMatchObject({ years: 0, months: 0, totalMonths: 0 });
    expect(result.calculation.length).toBeGreaterThan(0);
  });
});
