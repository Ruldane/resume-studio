import { createHash } from 'node:crypto';
import { normalizeCompany, titleSimilarity } from './evidence-merge';

/**
 * Deterministic contradiction checks across what was sent to employers (dates of a role, salary, notice period or
 * availability, years of experience, motivation for the same company). Pure functions over plain text: they compare
 * normalized numbers, dates and words and always return the exact quotes, so the user judges. Nothing here claims that
 * two statements are wrong, only that they differ.
 */

export type StatementKind = 'resume' | 'letter' | 'answer';

export interface RoleFact {
  organization: string;
  title: string;
  start: { year: number; month?: number } | null;
  /** null = present */
  end: { year: number; month?: number } | null;
}

export interface Statement {
  kind: StatementKind;
  applicationId: string;
  company: string;
  jobTitle: string;
  /** Short human label such as "Letter v2 · Fictional Ltd (Engineer)". */
  label: string;
  href: string;
  /** Letter or resume summary text, or the answer text. */
  text: string;
  /** Application question, for answers. */
  question?: string;
  roles?: RoleFact[];
}

export type AlertKind = 'role_dates' | 'salary' | 'availability' | 'experience_years' | 'motivation';

export interface AlertQuote {
  label: string;
  text: string;
  href: string;
  applicationId: string;
}

export interface LedgerAlert {
  id: string;
  kind: AlertKind;
  title: string;
  explanation: string;
  quotes: [AlertQuote, AlertQuote];
}

// ───────────── helpers ─────────────

const clip = (s: string, n = 300) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};

export function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

const SALARY_Q = /\b(salary|compensation|remuneration|pay expectation|expected pay|package|rate)\b/i;
const NOTICE_Q = /\b(notice|availab|start date|when (can|could|would) you (start|join)|earliest)\b/i;
const MOTIVATION_Q =
  /\b(why (do you|would you|are you|us|this|our)|what (attracts|draws|motivates|interests|excites)|motivation|why join|why apply|why .* (role|company|position))\b/i;

function quoteOf(s: Statement, text: string): AlertQuote {
  return { label: s.label, text: clip(text), href: s.href, applicationId: s.applicationId };
}

const idOf = (kind: string, ...parts: string[]) =>
  `${kind}-${createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 12)}`;

// ───────────── salary ─────────────

export interface SalaryFact {
  min: number;
  max: number;
  currency: string | null;
  quote: string;
}

const CUR: Record<string, string> = {
  '€': 'EUR',
  '£': 'GBP',
  $: 'USD',
  eur: 'EUR',
  gbp: 'GBP',
  usd: 'USD',
  chf: 'CHF',
};
const AMOUNT =
  /(€|£|\$|\b(?:EUR|GBP|USD|CHF)\b)?\s*(\d{1,3}(?:[ ,. ]\d{3})+|\d+(?:[.,]\d+)?)\s*(k\b|K\b)?\s*(€|£|\$|\b(?:EUR|GBP|USD|CHF)\b)?/g;

function toNumber(raw: string, k: boolean): number | null {
  let s = raw.replace(/[  ]/g, '');
  if (/^\d{1,3}([,.]\d{3})+$/.test(s)) s = s.replace(/[,.]/g, '');
  else s = s.replace(',', '.');
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return k ? n * 1000 : n;
}

export function extractSalary(sentence: string): SalaryFact[] {
  const monthly = /\b(per month|\/\s*month|monthly|a month)\b/i.test(sentence);
  if (/\b(per (day|hour)|\/\s*(day|hour)|daily|hourly)\b/i.test(sentence)) return [];
  const found: Array<{ n: number; cur: string | null; at: number; end: number }> = [];
  for (const m of sentence.matchAll(AMOUNT)) {
    const n = toNumber(m[2]!, Boolean(m[3]));
    if (n === null || n < 1000) continue;
    const symbol = (m[1] ?? m[4] ?? '').toLowerCase();
    found.push({
      n: monthly ? n * 12 : n,
      cur: CUR[symbol] ?? null,
      at: m.index ?? 0,
      end: (m.index ?? 0) + m[0].length,
    });
  }
  const out: SalaryFact[] = [];
  for (let i = 0; i < found.length; i++) {
    const a = found[i]!;
    const b = found[i + 1];
    const between = b ? sentence.slice(a.end, b.at) : '';
    if (b && /^\s*(-|–|—|to|and)\s*$/i.test(between)) {
      out.push({
        min: Math.min(a.n, b.n),
        max: Math.max(a.n, b.n),
        currency: a.cur ?? b.cur,
        quote: sentence,
      });
      i++;
    } else out.push({ min: a.n, max: a.n, currency: a.cur, quote: sentence });
  }
  return out;
}

function salaryDiffers(a: SalaryFact, b: SalaryFact): boolean {
  if (a.currency && b.currency && a.currency !== b.currency) return false; // not comparable
  if (a.min <= b.max && b.min <= a.max) return false; // ranges overlap
  const gap = a.max < b.min ? b.min - a.max : a.min - b.max;
  return gap / Math.max(a.max, b.max) > 0.05;
}

// ───────────── availability / notice ─────────────

export type Availability = { kind: 'notice'; days: number } | { kind: 'date'; iso: string };

const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  twelve: 12,
};
const MONTH_NAMES = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];
const monthIndex = (raw: string) => {
  const w = raw.toLowerCase().replace(/\.$/, '');
  return (
    MONTH_NAMES.findIndex((m) => m === w || m.slice(0, 3) === w || (w === 'sept' && m === 'september')) + 1
  );
};

export function extractAvailability(sentence: string): Availability[] {
  const s = sentence.toLowerCase();
  const out: Availability[] = [];
  if (/\b(immediately|right away|asap|no notice|available now)\b/.test(s))
    out.push({ kind: 'notice', days: 0 });
  for (const m of s.matchAll(
    /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|twelve)[- ]+(day|week|month)s?\b/g,
  )) {
    const n = /^\d/.test(m[1]!) ? Number(m[1]) : NUMBER_WORDS[m[1]!]!;
    const unit = m[2] === 'day' ? 1 : m[2] === 'week' ? 7 : 30;
    out.push({ kind: 'notice', days: n * unit });
  }
  let rest = sentence;
  const iso = /\b(\d{4})-(\d{2})(?:-(\d{2}))?\b/.exec(s);
  if (iso) {
    out.push({ kind: 'date', iso: `${iso[1]}-${iso[2]}-${iso[3] ?? '01'}` });
    rest = rest.replace(iso[0], ' ');
  }
  // "1 March 2027" first, then "March 1, 2027" / "March 2027" on what is left, so one date is read once.
  rest = rest.replace(
    /\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([A-Za-z]{3,9})\.?,?\s+(\d{4})\b/g,
    (all, d, mo, y) => {
      const i = monthIndex(mo);
      if (!i) return all;
      out.push({ kind: 'date', iso: `${y}-${String(i).padStart(2, '0')}-${String(d).padStart(2, '0')}` });
      return ' ';
    },
  );
  rest.replace(/\b([A-Za-z]{3,9})\.?\s+(?:(\d{1,2})(?:st|nd|rd|th)?,?\s+)?(\d{4})\b/g, (all, mo, d, y) => {
    const i = monthIndex(mo);
    if (i)
      out.push({
        kind: 'date',
        iso: `${y}-${String(i).padStart(2, '0')}-${String(d ?? 1).padStart(2, '0')}`,
      });
    return all;
  });
  // Drop duplicates produced by overlapping patterns.
  return out.filter((a, i) => out.findIndex((b) => JSON.stringify(b) === JSON.stringify(a)) === i);
}

const dayNumber = (iso: string) => Math.floor(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);

function availabilityDiffers(a: Availability, b: Availability): boolean {
  if (a.kind === 'notice' && b.kind === 'notice') return Math.abs(a.days - b.days) > 7;
  if (a.kind === 'date' && b.kind === 'date') return Math.abs(dayNumber(a.iso) - dayNumber(b.iso)) > 14;
  return false; // a date and a duration are not comparable without a reference day
}

// ───────────── years of experience ─────────────

const YEARS_RE =
  /\b(?:over|more than|nearly|almost|around|about)?\s*(\d{1,2})\s*\+?\s*(?:years?|yrs?)[’']?\s*(?:of\s+)?(?:(?:professional|relevant|total|combined|hands-on|industry|working|commercial)\s+)*experience\b|\bexperience\s+of\s+(?:over\s+|more than\s+)?(\d{1,2})\+?\s*(?:years?|yrs?)\b/gi;

export function extractYears(sentence: string): number[] {
  const out: number[] = [];
  for (const m of sentence.matchAll(YEARS_RE)) {
    const n = Number(m[1] ?? m[2]);
    if (n > 0 && n < 60) out.push(n);
  }
  return out;
}

// ───────────── motivation ─────────────

const STOP = new Set(
  'about above after also been being both could does each from have having into just like more most much other over such than that their them then there these they this those very want were what when where which while will with would your you our the and for are but not can all any has had its out per who why how'.split(
    ' ',
  ),
);
const contentWords = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 4 && !STOP.has(w)),
  );

export function wordOverlap(a: string, b: string): number {
  const wa = contentWords(a);
  const wb = contentWords(b);
  if (!wa.size || !wb.size) return 1; // too little text to judge
  const inter = [...wa].filter((w) => wb.has(w)).length;
  return inter / (wa.size + wb.size - inter);
}

// ───────────── role dates ─────────────

const fmtDate = (d: RoleFact['start']) =>
  !d
    ? 'unknown'
    : `${d.month ? `${MONTH_NAMES[d.month - 1]!.slice(0, 3).replace(/^./, (c) => c.toUpperCase())} ` : ''}${d.year}`;
const roleText = (r: RoleFact) =>
  `${r.title}, ${r.organization}: ${fmtDate(r.start)} – ${r.end ? fmtDate(r.end) : 'Present'}`;

function datesDiffer(a: RoleFact['start'], b: RoleFact['start']): boolean {
  if (!a || !b) return false;
  if (a.year !== b.year) return true;
  return a.month !== undefined && b.month !== undefined && a.month !== b.month;
}

function rolesDiffer(a: RoleFact, b: RoleFact): boolean {
  if (datesDiffer(a.start, b.start)) return true;
  if (!a.end && !b.end) return false;
  if (!a.end || !b.end) return true; // one says current, the other has an end date
  return datesDiffer(a.end, b.end);
}

// ───────────── the checks ─────────────

export function detectContradictions(statements: readonly Statement[]): LedgerAlert[] {
  const alerts: LedgerAlert[] = [];
  const pair = (
    kind: AlertKind,
    title: string,
    explanation: string,
    a: [Statement, string],
    b: [Statement, string],
  ) => {
    const key = [a[0].applicationId, a[1], b[0].applicationId, b[1]].sort().join('|');
    alerts.push({
      id: idOf(kind, key),
      kind,
      title,
      explanation,
      quotes: [quoteOf(a[0], a[1]), quoteOf(b[0], b[1])],
    });
  };
  const seenPairs = new Set<string>();
  const once = (k: string) => {
    if (seenPairs.has(k)) return false;
    seenPairs.add(k);
    return true;
  };

  // 1. Dates of the same role in different resumes.
  const roles = statements.flatMap((s) => (s.roles ?? []).map((r) => ({ s, r })));
  for (let i = 0; i < roles.length; i++) {
    for (let j = i + 1; j < roles.length; j++) {
      const a = roles[i]!;
      const b = roles[j]!;
      if (a.s.applicationId === b.s.applicationId) continue;
      if (normalizeCompany(a.r.organization) !== normalizeCompany(b.r.organization)) continue;
      if (titleSimilarity(a.r.title, b.r.title) < 0.5) continue;
      if (!rolesDiffer(a.r, b.r)) continue;
      if (!once(`role|${roleText(a.r)}|${roleText(b.r)}|${a.s.applicationId}|${b.s.applicationId}`)) continue;
      pair(
        'role_dates',
        `Different dates for the same role at ${a.r.organization}`,
        'Two resumes list this role with different start or end dates.',
        [a.s, roleText(a.r)],
        [b.s, roleText(b.r)],
      );
    }
  }

  // Sentence-level facts from letters, answers and resume summaries.
  type Located<T> = { s: Statement; fact: T; quote: string };
  const salaries: Located<SalaryFact>[] = [];
  const avail: Located<Availability>[] = [];
  const years: Located<number>[] = [];
  for (const s of statements) {
    const salaryQ = s.kind === 'answer' && SALARY_Q.test(s.question ?? '');
    const noticeQ = s.kind === 'answer' && NOTICE_Q.test(s.question ?? '');
    for (const piece of sentences(s.text)) {
      const salaryHere = salaryQ || /\b(salary|compensation|remuneration|package|pay)\b/i.test(piece);
      if (salaryHere) for (const f of extractSalary(piece)) salaries.push({ s, fact: f, quote: piece });
      const availHere =
        noticeQ ||
        /\b(notice period|available (from|to start|immediately|as of)|can start|start date)\b/i.test(piece);
      if (availHere) for (const f of extractAvailability(piece)) avail.push({ s, fact: f, quote: piece });
      for (const n of extractYears(piece)) years.push({ s, fact: n, quote: piece });
    }
  }
  const dedupe = <T>(list: Located<T>[]) =>
    list.filter(
      (x, i) =>
        list.findIndex(
          (y) => y.s === x.s && y.quote === x.quote && JSON.stringify(y.fact) === JSON.stringify(x.fact),
        ) === i,
    );

  const sal = dedupe(salaries);
  for (let i = 0; i < sal.length; i++)
    for (let j = i + 1; j < sal.length; j++) {
      const a = sal[i]!;
      const b = sal[j]!;
      if (a.s.applicationId === b.s.applicationId || !salaryDiffers(a.fact, b.fact)) continue;
      if (!once(`sal|${a.quote}|${b.quote}`)) continue;
      pair(
        'salary',
        'Different salary expectations',
        'The amounts do not overlap. Employers can ask different things, but check the numbers are intended.',
        [a.s, a.quote],
        [b.s, b.quote],
      );
    }

  const av = dedupe(avail);
  for (let i = 0; i < av.length; i++)
    for (let j = i + 1; j < av.length; j++) {
      const a = av[i]!;
      const b = av[j]!;
      if (a.s.applicationId === b.s.applicationId || !availabilityDiffers(a.fact, b.fact)) continue;
      if (!once(`av|${a.quote}|${b.quote}`)) continue;
      pair(
        'availability',
        'Different notice period or availability',
        'The notice periods or start dates differ by more than a week or two.',
        [a.s, a.quote],
        [b.s, b.quote],
      );
    }

  const yr = dedupe(years);
  for (let i = 0; i < yr.length; i++)
    for (let j = i + 1; j < yr.length; j++) {
      const a = yr[i]!;
      const b = yr[j]!;
      if (a.s.applicationId === b.s.applicationId || Math.abs(a.fact - b.fact) < 2) continue;
      if (!once(`yr|${a.quote}|${b.quote}`)) continue;
      pair(
        'experience_years',
        'Different years of experience',
        `One text says ${a.fact} years and another ${b.fact}. Keep the figure consistent unless the scope differs.`,
        [a.s, a.quote],
        [b.s, b.quote],
      );
    }

  // 5. Different reasons for wanting the same employer (answers to motivation questions only).
  const why = statements.filter(
    (s) => s.kind === 'answer' && MOTIVATION_Q.test(s.question ?? '') && s.text.split(/\s+/).length >= 8,
  );
  for (let i = 0; i < why.length; i++)
    for (let j = i + 1; j < why.length; j++) {
      const a = why[i]!;
      const b = why[j]!;
      if (a.applicationId === b.applicationId) continue;
      if (normalizeCompany(a.company) !== normalizeCompany(b.company)) continue;
      if (wordOverlap(a.text, b.text) >= 0.2) continue;
      pair(
        'motivation',
        `Different reasons for wanting ${a.company}`,
        'Two answers to a motivation question for the same employer share almost no wording.',
        [a, a.text],
        [b, b.text],
      );
    }

  return alerts;
}
