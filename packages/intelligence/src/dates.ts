import type { PartialDate } from '@resume-studio/domain';

/**
 * Deterministic date arithmetic over domain {@link PartialDate} values (§5.2, §12.2 numeric years rules).
 *
 * Interpretation rules (documented, conservative — a calculation must never overstate experience):
 * - Calculations use calendar-month granularity with half-open month indices (`year * 12 + month - 1`).
 * - Month precision: both the start month and the end month are counted (Jan–Dec 2020 = 12 months).
 * - Year-only precision: the start is read as December of the start year and the end as January of the
 *   end year (the shortest range consistent with the stated years). The result is flagged `uncertain`.
 * - Day precision ("half-month rule"): the start month counts only if the start day is on or before the
 *   15th; the end month counts only if the end day is on or after the 15th.
 * - Unknown precision cannot be calculated; the entry is excluded and the result flagged `uncertain`.
 * - An ongoing role (`end === null`) runs through the `asOf` month inclusive.
 */

export type YearMonth = { year: number; month: number };
export type MonthInterval = { start: number; end: number };

const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const monthIndex = (year: number, month: number) => year * 12 + (month - 1);
const formatIndex = (index: number) => `${MONTH_NAMES[index % 12]} ${Math.floor(index / 12)}`;

/**
 * Compares two partial dates at their common precision. Returns null if either is unknown.
 * A year-only date equals any month in that year (the order is genuinely ambiguous).
 */
export function comparePartialDates(a: PartialDate, b: PartialDate): -1 | 0 | 1 | null {
  if (a.precision === 'unknown' || b.precision === 'unknown') return null;
  const keys: ('year' | 'month' | 'day')[] = ['year', 'month', 'day'];
  for (const key of keys) {
    const av = a[key];
    const bv = b[key];
    if (av === undefined || bv === undefined) return 0;
    if (av !== bv) return av < bv ? -1 : 1;
  }
  return 0;
}

/** Formats a partial date without inventing precision. `null` means an ongoing ("Present") end date. */
export function formatPartialDate(date: PartialDate | null): string {
  if (date === null) return 'Present';
  switch (date.precision) {
    case 'unknown':
      return 'Date unknown';
    case 'year':
      return String(date.year);
    case 'month':
      return `${MONTH_NAMES[(date.month ?? 1) - 1]} ${date.year}`;
    case 'day':
      return `${MONTH_NAMES[(date.month ?? 1) - 1]} ${date.day}, ${date.year}`;
  }
}

type Bound = { index: number; uncertain: boolean } | null;

function startIndex(date: PartialDate): Bound {
  switch (date.precision) {
    case 'unknown':
      return null;
    case 'year':
      return { index: monthIndex(date.year!, 12), uncertain: true };
    case 'month':
      return { index: monthIndex(date.year!, date.month!), uncertain: false };
    case 'day': {
      const base = monthIndex(date.year!, date.month!);
      return { index: date.day! <= 15 ? base : base + 1, uncertain: false };
    }
  }
}

/** Returns the exclusive end index. */
function endIndex(date: PartialDate | null, asOf: YearMonth): Bound {
  if (date === null) return { index: monthIndex(asOf.year, asOf.month) + 1, uncertain: false };
  switch (date.precision) {
    case 'unknown':
      return null;
    case 'year':
      return { index: monthIndex(date.year!, 1) + 1, uncertain: true };
    case 'month':
      return { index: monthIndex(date.year!, date.month!) + 1, uncertain: false };
    case 'day': {
      const base = monthIndex(date.year!, date.month!);
      return { index: date.day! >= 15 ? base + 1 : base, uncertain: false };
    }
  }
}

/** Converts a date range to a half-open month interval, or null if a bound is unknown. */
export function toMonthInterval(
  start: PartialDate,
  end: PartialDate | null,
  asOf: YearMonth,
): { interval: MonthInterval; uncertain: boolean } | null {
  const s = startIndex(start);
  const e = endIndex(end, asOf);
  if (!s || !e) return null;
  return {
    interval: { start: s.index, end: Math.max(s.index, e.index) },
    uncertain: s.uncertain || e.uncertain,
  };
}

/** Conservative whole months between two partial dates (see module rules). */
export function monthsBetween(
  start: PartialDate,
  end: PartialDate | null,
  options: { asOf: YearMonth },
): { months: number | null; uncertain: boolean } {
  const result = toMonthInterval(start, end, options.asOf);
  if (!result) return { months: null, uncertain: true };
  return { months: result.interval.end - result.interval.start, uncertain: result.uncertain };
}

/** Merges overlapping or adjacent half-open intervals; empty intervals are dropped. */
export function mergeIntervals(intervals: readonly MonthInterval[]): MonthInterval[] {
  const sorted = intervals.filter((i) => i.end > i.start).sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: MonthInterval[] = [];
  for (const interval of sorted) {
    const last = merged.at(-1);
    if (last && interval.start <= last.end) last.end = Math.max(last.end, interval.end);
    else merged.push({ ...interval });
  }
  return merged;
}

export type ExperienceKind =
  | 'employment'
  | 'internship'
  | 'freelance'
  | 'personal_project'
  | 'academic'
  | 'volunteer'
  | 'education'
  | 'other';

/** Kinds counted as professional experience. Personal, academic, volunteer and education entries are not. */
export const PROFESSIONAL_KINDS: readonly ExperienceKind[] = ['employment', 'internship', 'freelance'];

export type ExperienceEntry = {
  id: string;
  label: string;
  kind: ExperienceKind;
  start: PartialDate;
  /** null = ongoing */
  end: PartialDate | null;
  /** Only candidate-confirmed dates may be used for numeric answers (§12.2). */
  confirmed: boolean;
};

export type YearsOfExperienceResult = {
  years: number;
  months: number;
  totalMonths: number;
  /** Human-readable calculation steps, suitable for showing to the candidate. */
  calculation: string[];
  uncertain: boolean;
  includedEntryIds: string[];
  excludedEntryIds: string[];
};

/**
 * Years of experience from confirmed dates. Overlapping roles are merged (never double counted);
 * `professional` excludes personal projects, academic, volunteer and education entries; `all` includes every
 * kind except education.
 */
export function yearsOfExperience(
  entries: readonly ExperienceEntry[],
  options: { kind: 'professional' | 'all'; asOf: YearMonth },
): YearsOfExperienceResult {
  const calculation: string[] = [];
  const included: string[] = [];
  const excluded: string[] = [];
  const intervals: MonthInterval[] = [];
  let uncertain = false;
  let rawSum = 0;

  calculation.push(
    options.kind === 'professional'
      ? `Counting professional experience (${PROFESSIONAL_KINDS.join(', ')}) as of ${formatIndex(monthIndex(options.asOf.year, options.asOf.month))}.`
      : `Counting all experience except education as of ${formatIndex(monthIndex(options.asOf.year, options.asOf.month))}.`,
  );

  for (const e of entries) {
    const range = `${formatPartialDate(e.start)} – ${formatPartialDate(e.end)}`;
    const eligibleKind =
      options.kind === 'professional' ? PROFESSIONAL_KINDS.includes(e.kind) : e.kind !== 'education';
    if (!eligibleKind) {
      excluded.push(e.id);
      calculation.push(
        `Excluded "${e.label}" (${range}): ${e.kind.replace('_', ' ')} is not counted for this total.`,
      );
      continue;
    }
    if (!e.confirmed) {
      excluded.push(e.id);
      uncertain = true;
      calculation.push(`Excluded "${e.label}" (${range}): dates are not confirmed by the candidate.`);
      continue;
    }
    const result = toMonthInterval(e.start, e.end, options.asOf);
    if (!result) {
      excluded.push(e.id);
      uncertain = true;
      calculation.push(
        `Excluded "${e.label}" (${range}): a date is unknown, so the duration cannot be calculated.`,
      );
      continue;
    }
    included.push(e.id);
    intervals.push(result.interval);
    const months = result.interval.end - result.interval.start;
    rawSum += months;
    if (result.uncertain) {
      uncertain = true;
      calculation.push(
        `Included "${e.label}" (${range}): ${months} months using the conservative reading of year-only dates.`,
      );
    } else {
      calculation.push(`Included "${e.label}" (${range}): ${months} months.`);
    }
  }

  const merged = mergeIntervals(intervals);
  const totalMonths = merged.reduce((sum, i) => sum + (i.end - i.start), 0);
  if (included.length === 0) {
    calculation.push('No eligible entries with confirmed dates; total is 0 months.');
  } else {
    const overlap = rawSum - totalMonths;
    if (overlap > 0) {
      calculation.push(`Removed ${overlap} overlapping months so concurrent roles are not double counted.`);
    }
    const spans = merged.map((i) => `${formatIndex(i.start)} – ${formatIndex(i.end - 1)}`).join('; ');
    calculation.push(`Merged periods: ${spans} = ${totalMonths} months.`);
  }
  const years = Math.floor(totalMonths / 12);
  const months = totalMonths % 12;
  calculation.push(
    `Total: ${years} years ${months} months${uncertain ? ' (some dates are imprecise or excluded)' : ''}.`,
  );

  return {
    years,
    months,
    totalMonths,
    calculation,
    uncertain,
    includedEntryIds: included,
    excludedEntryIds: excluded,
  };
}
