import {
  DEFAULT_PRIORITY_WEIGHT,
  type RequirementPriority,
  type RequirementType,
} from '@resume-studio/domain';
import { detectTerms, keywordKey } from './keywords';
import { lookupTerm, TAXONOMY_VERSION } from './taxonomy';

/**
 * Deterministic requirement extraction used when no AI provider is configured (§7.1, §7.3). It is a labeled
 * heuristic: every priority carries `priorityEvidence` (the wording found, or the heading it relied on) and every
 * requirement carries exact source offsets. Structured fields are only filled when explicitly present.
 */
export const REQUIREMENT_HEURISTIC_VERSION = 'req-heuristic-2026-11-30.1';

export type Span = { start: number; end: number };

export type SectionKind =
  | 'intro'
  | 'about'
  | 'role'
  | 'responsibilities'
  | 'requirements'
  | 'preferred'
  | 'benefits'
  | 'other';

export type JobSection = { kind: SectionKind; heading: string | null; start: number; end: number };

export type HeuristicRequirement = {
  localId: string;
  /** Exact source phrase: `jobText.slice(span.start, span.end) === phrase`. */
  phrase: string;
  canonical: string;
  termIds: string[];
  priority: RequirementPriority;
  /** The priority wording found in the line, or `heuristic: …` naming the rule used. */
  priorityEvidence: string;
  type: RequirementType;
  weight: 1 | 2 | 3;
  span: Span;
  /** Full requirement line (without bullet) the phrase came from, and its span. */
  context: string;
  contextSpan: Span;
  section: SectionKind;
  yearsRequired: number | null;
  /** Other places in the posting that state the same requirement (repetition is not a new requirement). */
  duplicateSpans: Span[];
};

export type FieldValue<T> = { value: T; span: Span } | null;

export type SalaryValue = {
  text: string;
  min: number | null;
  max: number | null;
  /** ISO code only when unambiguous (€ → EUR, £ → GBP, explicit codes). A bare "$" stays null. */
  currency: string | null;
  symbol: string | null;
  period: 'year' | 'month' | 'week' | 'day' | 'hour' | null;
};

export type WorkAuthorizationValue = {
  text: string;
  /** true = sponsorship stated as available, false = stated as unavailable, null = not stated. */
  sponsorship: boolean | null;
};

export type JobFields = {
  title: FieldValue<string>;
  employer: FieldValue<string>;
  location: FieldValue<string>;
  workMode: FieldValue<'remote' | 'hybrid' | 'onsite'>;
  seniority: FieldValue<string>;
  employmentType: FieldValue<string>;
  salary: FieldValue<SalaryValue>;
  workAuthorization: FieldValue<WorkAuthorizationValue>;
};

export type HeuristicExtraction = {
  method: 'heuristic';
  version: string;
  taxonomyVersion: string;
  sections: JobSection[];
  requirements: HeuristicRequirement[];
  fields: JobFields;
};

type Line = { text: string; start: number; end: number };

function splitLines(text: string): Line[] {
  const lines: Line[] = [];
  let pos = 0;
  for (const raw of text.split('\n')) {
    const content = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    lines.push({ text: content, start: pos, end: pos + content.length });
    pos += raw.length + 1;
  }
  return lines;
}

const HEADING_PATTERNS: [SectionKind, RegExp][] = [
  [
    'preferred',
    /^(nice[- ]to[- ]haves?|preferred( qualifications| skills| experience)?|bonus( points)?|pluses|desirable( skills)?|good to have|extra credit|(it'?s )?a plus( if you have)?|bonus if you have)$/i,
  ],
  [
    'requirements',
    /^(requirements|qualifications|(minimum|basic|required) qualifications|required (skills|experience)|must[- ]haves?|what you('?ll| will)? need|what we('?re| are) looking for|who you are|you have|about you|skills|skills (and|&) experience|requirements (and|&) qualifications|your profile|what you bring|essential( skills)?)$/i,
  ],
  [
    'responsibilities',
    /^((key )?responsibilities|what you('?ll| will) (do|be doing)|your role|duties|in this role(,)? you will|day[- ]to[- ]day|your impact|the work)$/i,
  ],
  [
    'role',
    /^(about the (role|job|position|opportunity)|the role|role overview|the opportunity|position summary|job summary)$/i,
  ],
  [
    'benefits',
    /^(benefits|perks|what we offer|we offer|our offer|compensation( (and|&) benefits)?|why join( us)?|how to apply)$/i,
  ],
  [
    'about',
    /^([Aa]bout( us| the (company|team))?|[Aa]bout [A-Z][\w&.,' -]*|[Ww]ho we are|[Oo]ur company|[Cc]ompany overview)$/,
  ],
];

const BULLET = /^(\s*)([-*•●▪◦‣·–—]|\d{1,2}[.)]|[a-z][.)])\s+/;
const LABEL_LINE =
  /^\s*(job title|title|position|role|company|employer|organi[sz]ation|location|job location|salary|compensation|pay( range)?|employment type|job type|contract|seniority|level|department|team|start date|deadline|apply by)\s*:\s*\S/i;

function headingText(line: string): string {
  return line
    .trim()
    .replace(/^#+\s*/, '')
    .replace(/^[*_]+|[*_]+$/g, '')
    .replace(/:\s*$/, '')
    .replace(/^[*_]+|[*_]+$/g, '')
    .trim();
}

function classifyHeading(line: string): { kind: SectionKind; heading: string } | null {
  if (BULLET.test(line) || LABEL_LINE.test(line)) return null;
  const h = headingText(line);
  if (!h || h.length > 60) return null;
  for (const [kind, re] of HEADING_PATTERNS) {
    if (re.test(h)) {
      if (kind === 'about' && /^about (the role|the job|the position|you)$/i.test(h)) continue;
      return { kind, heading: h };
    }
  }
  const trimmed = line.trim();
  if (trimmed.endsWith(':') && h.length <= 50 && !/[.!?]/.test(h)) return { kind: 'other', heading: h };
  if (h.length <= 40 && /[A-Z]/.test(h) && h === h.toUpperCase() && /^[A-Z &/-]+$/.test(h)) {
    return { kind: 'other', heading: h };
  }
  return null;
}

const MUST_WORDING =
  /\b(must[- ]haves?|must|required|requirement|mandatory|essential|minimum|you have|you will have|you bring|need to have)\b/i;
const PREFERRED_WORDING =
  /\b(nice[- ]to[- ]have|a plus|preferred|preferably|bonus|plus|ideally|desirable|advantageous|an advantage|good to have|optional)\b/i;

function wordingPriority(content: string): { priority: RequirementPriority; evidence: string } | null {
  const must = MUST_WORDING.exec(content);
  const pref = PREFERRED_WORDING.exec(content);
  if (must && (!pref || must.index <= pref.index))
    return { priority: 'must', evidence: must[0].toLowerCase() };
  if (pref) return { priority: 'preferred', evidence: pref[0].toLowerCase() };
  return null;
}

const LOGISTICS =
  /\b(visas?|sponsorship|sponsor|authori[sz]ed to work|work authori[sz]ation|right to work|eligible to work|work permit|relocat\w*|on-?site|in[- ]office|remote|hybrid|travel|time ?zones?|shifts?|security clearance|clearance|driver'?s licen[cs]e|background check|weekends?|located in|based in|commut\w*)\b/i;
const CREDENTIAL =
  /\b(degree|bachelor'?s?|master'?s?|ph\.?\s?d|doctorate|diploma|certifi(ed|cation|cate)s?|licen[cs]ed?|accredit\w*|BSc|MSc)\b/i;
const YEARS = /(\d{1,2})\s*\+?\s*(?:(?:-|–|to)\s*\d{1,2}\s*)?(?:years?|yrs?)\b/i;

function classifyType(content: string, section: SectionKind, termIds: string[]): RequirementType {
  if (section === 'responsibilities') return 'responsibility';
  if (LOGISTICS.test(content)) return 'logistics';
  if (CREDENTIAL.test(content) || termIds.some((id) => lookupTerm(id)?.category === 'credential'))
    return 'credential';
  if (YEARS.test(content)) return 'experience';
  if (termIds.length > 0) return 'skill';
  if (/\bexperience\b/i.test(content)) return 'experience';
  return 'skill';
}

const PRIORITY_RANK: Record<RequirementPriority, number> = { must: 3, preferred: 2, other: 1 };

function contentSpan(line: Line): Span | null {
  const bullet = BULLET.exec(line.text);
  let s = bullet ? bullet[0].length : 0;
  let e = line.text.length;
  while (s < e && /\s/.test(line.text[s]!)) s++;
  while (e > s && /[\s;,.]/.test(line.text[e - 1]!)) e--;
  if (e <= s) return null;
  if (e - s > 500) e = s + 500;
  return { start: line.start + s, end: line.start + e };
}

function priorityFor(content: string, section: SectionKind, heading: string | null) {
  const wording = wordingPriority(content);
  if (wording) return wording;
  if (section === 'requirements')
    return { priority: 'must' as const, evidence: `heuristic: section heading "${heading}"` };
  if (section === 'preferred')
    return { priority: 'preferred' as const, evidence: `heuristic: section heading "${heading}"` };
  if (section === 'responsibilities')
    return { priority: 'other' as const, evidence: `heuristic: section heading "${heading}"` };
  return { priority: 'other' as const, evidence: 'heuristic: no priority wording or heading' };
}

export function extractRequirementsHeuristic(jobText: string): HeuristicExtraction {
  const lines = splitLines(jobText);
  const sections: JobSection[] = [];
  const sectionOfLine: { kind: SectionKind; heading: string | null; sectionIndex: number }[] = [];
  let current: JobSection | null = null;

  for (const line of lines) {
    const heading = classifyHeading(line.text);
    if (heading) {
      current = { kind: heading.kind, heading: heading.heading, start: line.start, end: line.end };
      sections.push(current);
      sectionOfLine.push({ kind: heading.kind, heading: null, sectionIndex: -1 });
      continue;
    }
    if (!current && line.text.trim()) {
      current = { kind: 'intro', heading: null, start: line.start, end: line.end };
      sections.push(current);
    }
    if (current) current.end = line.end;
    sectionOfLine.push({
      kind: current?.kind ?? 'intro',
      heading: current?.heading ?? null,
      sectionIndex: current ? sections.indexOf(current) : -1,
    });
  }

  const bulletSections = new Set<number>();
  lines.forEach((line, i) => {
    const info = sectionOfLine[i]!;
    if (info.sectionIndex >= 0 && BULLET.test(line.text)) bulletSections.add(info.sectionIndex);
  });

  type Draft = Omit<HeuristicRequirement, 'localId'>;
  const drafts = new Map<string, Draft>();

  const add = (key: string, draft: Draft) => {
    const existing = drafts.get(key);
    if (!existing) {
      drafts.set(key, draft);
      return;
    }
    if (PRIORITY_RANK[draft.priority] > PRIORITY_RANK[existing.priority]) {
      drafts.set(key, { ...draft, duplicateSpans: [existing.span, ...existing.duplicateSpans] });
    } else {
      existing.duplicateSpans.push(draft.span);
    }
  };

  lines.forEach((line, i) => {
    const info = sectionOfLine[i]!;
    if (info.sectionIndex < 0) return;
    const { kind, heading } = info;
    if (kind === 'about' || kind === 'benefits') return;
    if (!line.text.trim() || LABEL_LINE.test(line.text)) return;
    const isBullet = BULLET.test(line.text);
    const cSpan = contentSpan(line);
    if (!cSpan) return;
    const content = jobText.slice(cSpan.start, cSpan.end);
    const terms = detectTerms(content);
    const listSection = kind === 'requirements' || kind === 'preferred' || kind === 'responsibilities';
    if (listSection) {
      if (!isBullet && bulletSections.has(info.sectionIndex)) return;
      if (!isBullet && content.length > 300) return;
    } else if (!isBullet && !(wordingPriority(content) && terms.length > 0)) {
      return;
    }

    const termIds = [...new Set(terms.map((t) => t.termId))];
    const type = classifyType(content, kind, termIds);
    const { priority, evidence } = priorityFor(content, kind, heading);
    const yearsMatch = YEARS.exec(content);
    const base = {
      priority,
      priorityEvidence: evidence,
      type,
      weight: DEFAULT_PRIORITY_WEIGHT[priority],
      context: content,
      contextSpan: cSpan,
      section: kind,
      yearsRequired: type === 'experience' && yearsMatch ? Number(yearsMatch[1]) : null,
      duplicateSpans: [] as Span[],
    };

    if (type === 'skill' && termIds.length >= 2) {
      const seen = new Set<string>();
      for (const t of terms) {
        if (seen.has(t.termId)) continue;
        seen.add(t.termId);
        const span = { start: cSpan.start + t.start, end: cSpan.start + t.end };
        add(`skill:${t.termId}`, {
          ...base,
          phrase: jobText.slice(span.start, span.end),
          canonical: t.canonical,
          termIds: [t.termId],
          span,
          duplicateSpans: [],
        });
      }
      return;
    }

    const first = termIds[0];
    const canonical =
      type === 'responsibility' || !first
        ? content.slice(0, 200)
        : (lookupTerm(first)?.canonical ?? content.slice(0, 200));
    const key =
      type === 'responsibility' ||
      !first ||
      (termIds.length > 1 && type !== 'experience' && type !== 'credential')
        ? `${type}:custom:${keywordKey(content)}`
        : `${type}:${first}`;
    add(key, { ...base, phrase: content, canonical, termIds, span: cSpan });
  });

  const requirements = [...drafts.values()].map((d, i) => ({ localId: `req-${i + 1}`, ...d }));
  return {
    method: 'heuristic',
    version: REQUIREMENT_HEURISTIC_VERSION,
    taxonomyVersion: TAXONOMY_VERSION,
    sections,
    requirements,
    fields: extractJobFields(jobText, lines, sections),
  };
}

// ---------------------------------------------------------------------------------------------------------
// Structured fields — explicit statements only; missing values stay null.

const ROLE_NOUN =
  /\b(engineer|developer|scientist|manager|designer|analyst|architect|consultant|specialist|recruiter|director|lead|administrator|coordinator|officer|intern|researcher|writer|marketer|partner|associate|technician|head of|vp|representative|executive|accountant|generalist|programmer|strategist)\b/i;
const SENIORITY =
  /\b(intern|junior|jr\.?|entry[- ]level|mid[- ]level|senior|sr\.?|staff|principal|lead|head)\b/i;

function labelled(lines: Line[], re: RegExp): FieldValue<string> {
  for (const line of lines) {
    const m = re.exec(line.text);
    if (!m) continue;
    const value = m[m.length - 1]!.trim();
    if (!value) continue;
    const offset = line.text.indexOf(value, m.index + m[0].length - m[m.length - 1]!.length);
    return { value, span: { start: line.start + offset, end: line.start + offset + value.length } };
  }
  return null;
}

function normalizeSeniority(word: string): string {
  const w = word.toLowerCase().replace(/\.$/, '');
  if (w === 'sr') return 'senior';
  if (w === 'jr') return 'junior';
  return w.replace(' ', '-');
}

function parseAmount(raw: string, k: string | undefined): number | null {
  let s = raw.replace(/,/g, '');
  if (/\.\d{3}$/.test(s)) s = s.replace(/\./g, '');
  const n = Number.parseFloat(s);
  if (!Number.isFinite(n)) return null;
  return k ? n * 1000 : n;
}

const CURRENCY = '([$€£]|USD|EUR|GBP|CAD|AUD|CHF)';
const SALARY_RE = new RegExp(
  `${CURRENCY}\\s?(\\d[\\d,.]*\\d|\\d)\\s?([kK])?(?:\\s*(?:-|–|—|to)\\s*${CURRENCY}?\\s?(\\d[\\d,.]*\\d|\\d)\\s?([kK])?)?(?:\\s*(USD|EUR|GBP|CAD|AUD|CHF))?(?:\\s*(?:per|\\/|a|an)\\s*(year|yr|annum|hour|hr|month|mo|week|day))?`,
);

function currencyCode(symbol: string | undefined, explicit: string | undefined): string | null {
  if (explicit) return explicit;
  if (symbol === '€') return 'EUR';
  if (symbol === '£') return 'GBP';
  if (symbol && /^[A-Z]{3}$/.test(symbol)) return symbol;
  return null;
}

const PERIOD: Record<string, SalaryValue['period']> = {
  year: 'year',
  yr: 'year',
  annum: 'year',
  hour: 'hour',
  hr: 'hour',
  month: 'month',
  mo: 'month',
  week: 'week',
  day: 'day',
};

function extractSalary(text: string): FieldValue<SalaryValue> {
  const m = SALARY_RE.exec(text);
  if (!m) return null;
  const [full, sym, a, ak, , b, bk, code, period] = m;
  const min = parseAmount(a!, ak ?? (b ? bk : undefined));
  const max = b ? parseAmount(b, bk) : null;
  return {
    value: {
      text: full.trim(),
      min,
      max: max ?? min,
      currency: currencyCode(sym, code),
      symbol: sym && !/^[A-Z]{3}$/.test(sym) ? sym : null,
      period: period ? (PERIOD[period.toLowerCase()] ?? null) : null,
    },
    span: { start: m.index, end: m.index + full.trimEnd().length },
  };
}

const AUTH_RE =
  /\b(sponsor\w*|visas?|work authori[sz]ation|authori[sz]ed to work|right to work|work permit|eligible to work)\b/i;
const SPONSOR_NO =
  /\b((unable|not able|cannot|can't|can not|do not|don't|does not|doesn't|won't|will not|are not able)\s+(to\s+)?(sponsor|provide (visa )?sponsorship|offer (visa )?sponsorship)|no (visa )?sponsorship|without (visa )?sponsorship|not (offer|provide)( visa)? sponsorship|(visa )?sponsorship (is )?(not (available|offered|provided)|unavailable))\b/i;
const SPONSOR_YES =
  /\b((will|can|able to|happy to)\s+sponsor|(visa )?sponsorship (is )?(available|provided|offered)|visa support (is )?(available|provided))\b/i;

function extractWorkAuthorization(lines: Line[]): FieldValue<WorkAuthorizationValue> {
  for (const line of lines) {
    if (!AUTH_RE.test(line.text)) continue;
    const span = contentSpan(line);
    if (!span) continue;
    const text = line.text.slice(span.start - line.start, span.end - line.start);
    const sponsorship = SPONSOR_NO.test(text) ? false : SPONSOR_YES.test(text) ? true : null;
    return { value: { text, sponsorship }, span };
  }
  return null;
}

function extractWorkMode(text: string): FieldValue<'remote' | 'hybrid' | 'onsite'> {
  const patterns: ['remote' | 'hybrid' | 'onsite', RegExp][] = [
    ['hybrid', /\bhybrid\b/i],
    ['remote', /(?<!\bnot\s|\bno\s|\bnon[- ])\b(fully remote|remote)\b/i],
    ['onsite', /\b(on-?site|in[- ]office|office-based)\b/i],
  ];
  for (const [value, re] of patterns) {
    const m = re.exec(text);
    if (m) return { value, span: { start: m.index, end: m.index + m[0].length } };
  }
  return null;
}

function extractJobFields(text: string, lines: Line[], sections: JobSection[]): JobFields {
  let title = labelled(lines, /^\s*(job title|title|position|role)\s*:\s*(.+)$/i);
  let employer = labelled(lines, /^\s*(company|employer|organi[sz]ation)\s*:\s*(.+)$/i);

  // The title is usually the first line, but postings often open with a banner or site name: look at the first
  // three non-empty lines and stop at the first section heading.
  const head: Line[] = [];
  for (const l of lines) {
    if (!l.text.trim()) continue;
    const heading = classifyHeading(l.text);
    if ((heading && heading.kind !== 'other') || head.length >= 3) break;
    if (!heading) head.push(l);
  }
  const firstLine = head.find((l) => {
    const t = l.text.trim();
    return (
      !LABEL_LINE.test(l.text) &&
      !BULLET.test(l.text) &&
      t.length <= 100 &&
      ROLE_NOUN.test(t) &&
      !/[.!?]$/.test(t)
    );
  });
  if (firstLine) {
    const trimmed = firstLine.text.trim();
    const lead = firstLine.text.indexOf(trimmed);
    const at = /^(.+?)\s+(?:at|@)\s+(.+)$/.exec(trimmed);
    const titleText = (at ? at[1]! : trimmed).trim();
    if (!title && ROLE_NOUN.test(titleText)) {
      const s = firstLine.start + lead;
      title = { value: titleText, span: { start: s, end: s + titleText.length } };
    }
    if (at && !employer) {
      const emp = at[2]!.trim();
      const s = firstLine.start + lead + trimmed.lastIndexOf(emp);
      employer = { value: emp, span: { start: s, end: s + emp.length } };
    }
  }
  if (!employer) {
    const about = sections.find(
      (s) =>
        s.kind === 'about' &&
        s.heading &&
        /^[Aa]bout [A-Z]/.test(s.heading) &&
        !/^about (us|the )/i.test(s.heading),
    );
    if (about?.heading) {
      const name = about.heading.slice(6).trim();
      const s = text.indexOf(name, about.start);
      if (s >= 0) employer = { value: name, span: { start: s, end: s + name.length } };
    }
  }

  let seniority: FieldValue<string> = labelled(lines, /^\s*(seniority|level)\s*:\s*(.+)$/i);
  if (!seniority && title) {
    const m = SENIORITY.exec(title.value);
    if (m) {
      const s = title.span.start + m.index;
      seniority = { value: normalizeSeniority(m[0]), span: { start: s, end: s + m[0].length } };
    }
  }

  let employmentType = labelled(lines, /^\s*(employment type|job type|contract type|contract)\s*:\s*(.+)$/i);
  if (!employmentType) {
    const m = /\b(full[- ]time|part[- ]time|fixed[- ]term contract|internship)\b/i.exec(text);
    if (m)
      employmentType = { value: m[0].toLowerCase(), span: { start: m.index, end: m.index + m[0].length } };
  }

  return {
    title,
    employer,
    location: labelled(lines, /^\s*(job location|location)\s*:\s*(.+)$/i),
    workMode: extractWorkMode(text),
    seniority,
    employmentType,
    salary: extractSalary(text),
    workAuthorization: extractWorkAuthorization(lines),
  };
}
