import { DomainError } from '@resume-studio/domain';
import { detectTerms } from '@resume-studio/intelligence';
import { readZipSafely } from '@resume-studio/security';

/**
 * Deterministic evidence extraction (M2). No model is involved: this module only recognises clear, line-level
 * facts (role/date lines, skill lists, education, certifications, languages, links) and always anchors every
 * proposed claim to an exact character span of the normalised snapshot text.
 *
 * Seam for M3: an AI extractor implements {@link Extractor} and returns the same {@link Extraction} shape with
 * `method: 'ai'`; the service stores whichever result it is given and still forces review (`proposed`).
 */
export const EXTRACTOR_NAME = 'heuristic';
export const EXTRACTOR_VERSION = '1.0.0';

export interface SpanDraft {
  start: number;
  end: number;
  lineStart: number;
  lineEnd: number;
  path?: string;
  commitSha?: string;
}

export interface ClaimDraft {
  entityKey: string;
  entityLabel: string;
  predicate: string;
  value: Record<string, unknown>;
  valueText: string;
  precision?: 'month' | 'year' | 'exact' | 'unknown';
  verification: 'document_supported' | 'repository_observed';
  confidenceHint: number;
  /** Index into {@link Extraction.spans}. */
  span: number;
}

export interface Extraction {
  method: 'heuristic' | 'ai';
  extractor: string;
  extractorVersion: string;
  spans: SpanDraft[];
  claims: ClaimDraft[];
}

export type Extractor = (text: string) => Extraction;

// ───────────────────────────────────────── text helpers ─────────────────────────────────────────

/** Removes control characters except LF, TAB and FF (form feed marks PDF page breaks). */
export function stripControlChars(input: string): string {
  let out = '';
  for (const ch of input) {
    const c = ch.codePointAt(0)!;
    if (c === 0x0a || c === 0x09 || c === 0x0c || (c >= 0x20 && c !== 0x7f)) out += ch;
  }
  return out;
}

/** Newlines to LF, strip control characters (keep LF, TAB, FF), NBSP to space, NFC. Offsets refer to this text. */
export function normalizeText(raw: string): string {
  return stripControlChars(raw.replace(/\r\n?/g, '\n').replace(/[\u00a0\u2007\u202f]/g, ' ')).normalize(
    'NFC',
  );
}

const LEGAL_SUFFIX = /\b(inc|ltd|llc|gmbh|corp|corporation|co|sa|ab|plc|bv|ag|sarl|limited)\.?$/i;

export function slugKey(input: string): string {
  let s = input.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
  s = s.replace(/[.,]+$/, '').trim();
  while (LEGAL_SUFFIX.test(s)) s = s.replace(LEGAL_SUFFIX, '').replace(/[\s.,]+$/, '');
  return (
    s
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'unknown'
  );
}

// ───────────────────────────────────────── dates ─────────────────────────────────────────

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};
const MONTH_RE =
  '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const DATE_RE = `(?:${MONTH_RE}\\.?\\s+\\d{4}|\\d{1,2}\\/\\d{4}|\\d{4}-\\d{2}|\\d{4})`;
const PRESENT_RE = '(?:Present|Current|Now|Today|Ongoing)';
const RANGE_RE = new RegExp(`(${DATE_RE})\\s*(?:-|–|—|−|to|until)\\s*(${DATE_RE}|${PRESENT_RE})`, 'i');

function toIso(token: string): string {
  const t = token.trim();
  let m = /^([A-Za-z]+)\.?\s+(\d{4})$/.exec(t);
  if (m) return `${m[2]}-${String(MONTHS[m[1]!.slice(0, 3).toLowerCase()]).padStart(2, '0')}`;
  m = /^(\d{1,2})\/(\d{4})$/.exec(t);
  if (m) return `${m[2]}-${m[1]!.padStart(2, '0')}`;
  return t;
}

export interface DateRange {
  start: string;
  end: string | null;
  current: boolean;
  /** Offsets of the matched range inside the searched string. */
  index: number;
  length: number;
}

export function parseDateRange(s: string): DateRange | null {
  const m = RANGE_RE.exec(s);
  if (!m) return null;
  const endTok = m[2]!;
  const current = new RegExp(`^${PRESENT_RE}$`, 'i').test(endTok);
  const start = toIso(m[1]!);
  const end = current ? null : toIso(endTok);
  if (!current && end) {
    const n = Math.min(start.length, end.length);
    if (end.slice(0, n) < start.slice(0, n)) return null; // reversed range is not a clear fact
  }
  return { start, end, current, index: m.index, length: m[0].length };
}

// ───────────────────────────────────────── lines & sections ─────────────────────────────────────────

interface Line {
  n: number; // 0-based
  text: string;
  start: number; // offset of first char of line
  /** Offset of the first / last non-space char. */
  ts: number;
  te: number;
}

function lineIndexAt(lines: Line[], offset: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lines[mid]!.start <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function splitLines(text: string): Line[] {
  const out: Line[] = [];
  let pos = 0;
  let n = 0;
  for (const raw of text.split('\n')) {
    const lead = raw.length - raw.trimStart().length;
    const trimmed = raw.trim();
    out.push({ n, text: raw, start: pos, ts: pos + lead, te: pos + lead + trimmed.length });
    pos += raw.length + 1;
    n++;
  }
  return out;
}

type Section =
  | 'summary'
  | 'experience'
  | 'education'
  | 'skills'
  | 'certifications'
  | 'projects'
  | 'languages'
  | 'links'
  | 'other'
  | 'unknown';

const HEADINGS: Array<[Section, RegExp]> = [
  [
    'experience',
    /^(?:(?:work|professional|relevant|employment|career)\s+)?(?:experience|history)$|^employment$|^career$/i,
  ],
  ['education', /^education(?:\s+(?:and|&)\s+training)?$|^academic background$|^training$/i],
  [
    'skills',
    /^(?:(?:technical|core|key)\s+)?skills?(?:\s+(?:and|&)\s+(?:tools|technologies))?$|^technologies$|^tech stack$|^competenc(?:y|ies)$/i,
  ],
  [
    'certifications',
    /^(?:licen[cs]es\s*(?:and|&)\s*)?certifications?(?:\s*(?:and|&)\s*licen[cs]es)?$|^licen[cs]es$|^courses$/i,
  ],
  ['projects', /^(?:selected\s+|personal\s+|side\s+)?projects?$|^open[- ]source$/i],
  ['languages', /^languages?$|^spoken languages$/i],
  ['summary', /^(?:professional\s+)?(?:summary|profile|about(?: me)?|objective)$/i],
  ['links', /^links?$|^contact$|^contact (?:details|information)$/i],
  [
    'other',
    /^(?:awards?(?: and honou?rs)?|publications?|volunteering|volunteer experience|interests|hobbies|references|patents?|honou?rs)$/i,
  ],
];

function headingOf(line: string): Section | null {
  const t = line
    .trim()
    .replace(/^#{1,6}\s*/, '')
    .replace(/^\*{1,2}|\*{1,2}$/g, '')
    .replace(/[:—–-]+$/, '')
    .trim();
  if (!t || t.length > 40) return null;
  for (const [sec, re] of HEADINGS) if (re.test(t)) return sec;
  return null;
}

const BULLET_RE = /^(\s*)[-*•▪◦·‣⁃>]\s+(?=\S)/;
const TITLE_RE =
  /\b(engineer|developer|manager|lead|director|analyst|designer|consultant|scientist|architect|intern|specialist|officer|head|founder|co-?founder|coordinator|administrator|owner|programmer|technician|researcher|associate|assistant|executive|president|vp|cto|ceo|cfo|coo|strategist|advis[eo]r|teacher|lecturer|professor|writer|editor|accountant|recruiter|representative|supervisor|principal|staff|trainee|apprentice|freelancer|contractor|sre|devops)\b/i;
const EMPLOYMENT_TYPE_SUFFIX =
  /\s*[·•|,-]\s*(?:full[- ]time|part[- ]time|self[- ]employed|freelance|contract|internship|apprenticeship|seasonal|permanent)\s*$/i;
const METRIC_RE =
  /\d+(?:[.,]\d+)?\s?(?:%|x\b|k\b|m\b|ms\b|million|billion|users|requests|customers|teams|engineers)|[$£€]\s?\d/i;

const trimPunct = (s: string) => s.replace(/^[\s|·•,;:()[\]–—-]+|[\s|·•,;:()[\]–—-]+$/g, '');

function splitPair(rem: string): [string, string] | null {
  const seps = [/\s+at\s+/i, /\s*\|\s*/, /\s+[·•]\s+/, /\s+[–—-]\s+/, /\s*,\s*/];
  for (const sep of seps) {
    const parts = rem.split(sep).map(trimPunct).filter(Boolean);
    if (parts.length >= 2) return [parts[0]!, parts[1]!];
  }
  return null;
}

function orderTitleOrg(
  a: string,
  b: string,
  strict: boolean,
): { title: string; org: string; conf: number } | null {
  const aT = TITLE_RE.test(a);
  const bT = TITLE_RE.test(b);
  if (aT && !bT) return { title: a, org: b, conf: 75 };
  if (bT && !aT) return { title: b, org: a, conf: 75 };
  if (strict) return null;
  return { title: a, org: b, conf: 50 };
}

// ───────────────────────────────────────── extraction ─────────────────────────────────────────

const URL_RE = /https?:\/\/[^\s<>"'|]+/g;
const BARE_URL_RE = /(?<![\w/.@:-])(?:www\.)?(?:github\.com|linkedin\.com\/in)\/[A-Za-z0-9_\-./%]+/g;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const MAX_ITEM = 40;

export function extractFromText(text: string): Extraction {
  const spans: SpanDraft[] = [];
  const claims: ClaimDraft[] = [];
  const lines = splitLines(text);
  const seen = new Set<string>();

  const addSpan = (start: number, end: number, lineStart: number, lineEnd: number): number => {
    const idx = spans.findIndex((s) => s.start === start && s.end === end);
    if (idx >= 0) return idx;
    spans.push({ start, end, lineStart: lineStart + 1, lineEnd: lineEnd + 1 });
    return spans.length - 1;
  };
  const addClaim = (c: Omit<ClaimDraft, 'verification'>) => {
    const key = `${c.entityKey}|${c.predicate}|${c.valueText.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    claims.push({ verification: 'document_supported', ...c });
  };

  let section: Section = 'unknown';
  let current = null as { key: string; label: string } | null;
  const consumed = -1; // last line index consumed by a multi-line rule
  let lastBullet = null as { claimIdx: number; line: number } | null;

  const roleClaims = (title: string, org: string, range: DateRange, span: number, conf: number) => {
    const key = `exp:${slugKey(org)}:${slugKey(title)}`;
    const label = `${title} at ${org}`;
    current = { key, label };
    addClaim({
      entityKey: key,
      entityLabel: label,
      predicate: 'held_title',
      value: { title, organization: org },
      valueText: `${title}, ${org}`,
      precision: 'exact',
      confidenceHint: conf,
      span,
    });
    const dateText = `${range.start} – ${range.current ? 'Present' : range.end}`;
    addClaim({
      entityKey: key,
      entityLabel: label,
      predicate: 'employed_at',
      value: { organization: org, title, start: range.start, end: range.end, current: range.current },
      valueText: `${org}, ${dateText}`,
      precision: range.start.length === 4 ? 'year' : 'month',
      confidenceHint: conf,
      span,
    });
    lastBullet = null;
  };

  const sectionAllowsRoles = () =>
    section === 'experience' || section === 'unknown' || section === 'projects';

  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i]!;
    if (i <= consumed) continue;
    const trimmed = ln.text.trim();
    if (!trimmed) {
      continue;
    }

    const h = headingOf(trimmed);
    if (h) {
      section = h;
      current = null;
      lastBullet = null;
      continue;
    }

    const bullet = BULLET_RE.exec(ln.text);
    // ── bullets under a role or project ──
    if (bullet) {
      if (current && (section === 'experience' || section === 'projects' || section === 'unknown')) {
        const start = ln.start + bullet[0].length;
        const body = ln.text.slice(bullet[0].length).trimEnd();
        const end = start + body.length;
        const span = addSpan(start, end, i, i);
        const predicate = METRIC_RE.test(body) ? 'achieved' : 'responsible_for';
        const before = claims.length;
        addClaim({
          entityKey: current.key,
          entityLabel: current.label,
          predicate,
          value: { text: body, entity: current.label },
          valueText: body,
          precision: 'unknown',
          confidenceHint: 60,
          span,
        });
        lastBullet = claims.length > before ? { claimIdx: claims.length - 1, line: i } : null;
        continue;
      }
      // skills / certifications / languages / education handle their bullets below
    } else if (
      lastBullet &&
      !parseDateRange(trimmed) &&
      /^[a-z(]/.test(trimmed) &&
      i === lastBullet.line + 1
    ) {
      // Wrapped bullet continuation (PDF/Word line breaks): extend the previous claim and span.
      const c = claims[lastBullet.claimIdx]!;
      const s = spans[c.span]!;
      s.end = ln.te;
      s.lineEnd = i + 1;
      c.valueText = text.slice(s.start, s.end).replace(/\s*\n\s*/g, ' ');
      c.value = { ...c.value, text: c.valueText };
      c.predicate = METRIC_RE.test(c.valueText) ? 'achieved' : 'responsible_for';
      lastBullet.line = i;
      continue;
    }

    const body = bullet ? ln.text.slice(bullet[0].length) : ln.text;
    const bodyStart = ln.start + (bullet ? bullet[0].length : 0);
    const bodyTrim = body.trim();
    const tStart = bodyStart + (body.length - body.trimStart().length);

    switch (section) {
      case 'skills': {
        lastBullet = null;
        let from = 0;
        const colon = bodyTrim.indexOf(':');
        if (colon > 0 && colon <= 30) from = body.indexOf(':') + 1;
        const re = /[^,;|•·\n]+/g;
        re.lastIndex = from;
        for (let m = re.exec(body); m; m = re.exec(body)) {
          const raw = m[0];
          const itemTrim = raw.trim().replace(/[.]+$/, '');
          if (!itemTrim || itemTrim.length > MAX_ITEM || itemTrim.split(/\s+/).length > 5) continue;
          const lead = raw.length - raw.trimStart().length;
          const start = bodyStart + m.index + lead;
          const end = start + itemTrim.length;
          const terms = detectTerms(itemTrim);
          const canonical =
            terms.length === 1 && terms[0]!.start === 0 && terms[0]!.end === itemTrim.length
              ? terms[0]!.canonical
              : itemTrim;
          addClaim({
            entityKey: `skill:${slugKey(canonical)}`,
            entityLabel: canonical,
            predicate: 'used_skill',
            value: { skill: canonical, listed: itemTrim },
            valueText: canonical,
            precision: 'unknown',
            confidenceHint: terms.length ? 70 : 45,
            span: addSpan(start, end, i, i),
          });
        }
        break;
      }
      case 'languages': {
        lastBullet = null;
        const re = /[^,;|•·\n]+(?:\([^)]*\))?[^,;|•·\n]*/g;
        for (let m = re.exec(body); m; m = re.exec(body)) {
          const raw = m[0];
          const itemTrim = raw.trim();
          if (!itemTrim || itemTrim.length > 60) continue;
          const lm = /^([A-Za-zÀ-ɏ][A-Za-zÀ-ɏ' -]{1,30}?)\s*(?:[(:–—-]\s*([^)]+)\)?)?$/.exec(itemTrim);
          if (!lm) continue;
          const language = lm[1]!.trim();
          const level = lm[2]?.trim();
          const lead = raw.length - raw.trimStart().length;
          const start = bodyStart + m.index + lead;
          addClaim({
            entityKey: `lang:${slugKey(language)}`,
            entityLabel: language,
            predicate: 'speaks_language',
            value: { language, ...(level && { proficiency: level }) },
            valueText: level ? `${language} (${level})` : language,
            precision: 'unknown',
            confidenceHint: 65,
            span: addSpan(start, start + itemTrim.length, i, i),
          });
        }
        break;
      }
      case 'certifications': {
        lastBullet = null;
        if (bodyTrim.length > 140) break;
        const year = /\b((?:19|20)\d{2})\b/.exec(bodyTrim)?.[1];
        const rem = trimPunct(bodyTrim.replace(/\b(?:19|20)\d{2}\b/g, ''));
        const pair = splitPair(rem);
        const name = pair ? pair[0] : rem;
        if (!name || name.length < 3) break;
        const issuer = pair?.[1];
        addClaim({
          entityKey: `cert:${slugKey(name)}`,
          entityLabel: name,
          predicate: 'holds_certification',
          value: { name, ...(issuer && { issuer }), ...(year && { year }) },
          valueText: [name, issuer, year].filter(Boolean).join(', '),
          precision: year ? 'year' : 'unknown',
          confidenceHint: 70,
          span: addSpan(tStart, tStart + bodyTrim.length, i, i),
        });
        break;
      }
      case 'education': {
        lastBullet = null;
        if (bodyTrim.length > 200) break;
        const years = [...bodyTrim.matchAll(/\b((?:19|20)\d{2})\b/g)].map((m) => m[1]!);
        const year = years.at(-1);
        const rem = trimPunct(bodyTrim.replace(RANGE_RE, '').replace(/\b(?:19|20)\d{2}\b/g, ''));
        const parts = rem
          .split(/\s*[|,·•]\s*|\s+[–—-]\s+|\s+at\s+/i)
          .map(trimPunct)
          .filter(Boolean);
        const degree = parts.find((p) => DEGREE_RE.test(p));
        if (!degree) break;
        const institution = parts.find((p) => p !== degree && INSTITUTION_RE.test(p));
        addClaim({
          entityKey: `edu:${slugKey(institution ?? 'unknown')}-${slugKey(degree)}`,
          entityLabel: institution ? `${degree}, ${institution}` : degree,
          predicate: 'earned_degree',
          value: { degree, ...(institution && { institution }), ...(year && { year }) },
          valueText: [degree, institution, year].filter(Boolean).join(', '),
          precision: year ? 'year' : 'unknown',
          confidenceHint: 70,
          span: addSpan(tStart, tStart + bodyTrim.length, i, i),
        });
        break;
      }
      case 'projects':
      case 'experience':
      case 'unknown': {
        if (bullet) break;
        if (trimmed.length > 200) break;
        const range = parseDateRange(trimmed);
        // date-first line: "Jan 2020 - Present · 3 yrs" → look back for "Title" / "Company" or "Title, Company"
        const after = range ? trimPunct(trimmed.slice(range.index + range.length)) : '';
        const dateOnly =
          !!range &&
          range.index === 0 &&
          (after === '' || /^\d+\s*(?:yrs?|mos?|years?|months?)\b/i.test(after));
        if (range && dateOnly && sectionAllowsRoles() && section !== 'projects') {
          const prevIdx: number[] = [];
          for (let j = i - 1; j >= 0 && prevIdx.length < 2; j--) {
            const t = lines[j]!.text.trim();
            if (!t) continue;
            if (headingOf(t) || BULLET_RE.test(lines[j]!.text) || parseDateRange(t)) break;
            prevIdx.push(j);
          }
          const l1 = prevIdx[0] !== undefined ? lines[prevIdx[0]!]! : null;
          if (!l1) break;
          const l1Text = trimPunct(l1.text.trim().replace(EMPLOYMENT_TYPE_SUFFIX, ''));
          const pair = splitPair(l1Text);
          let result: { title: string; org: string; conf: number } | null = null;
          let from = l1;
          if (pair) result = orderTitleOrg(pair[0], pair[1], section === 'unknown');
          else if (prevIdx[1] !== undefined) {
            const l2 = lines[prevIdx[1]!]!;
            result = orderTitleOrg(trimPunct(l2.text.trim()), l1Text, true);
            from = l2;
          }
          if (!result) break;
          const span = addSpan(from.ts, ln.ts + range.length, from.n, i);
          roleClaims(result.title, result.org, range, span, result.conf);
          break;
        }
        if (range && range.index >= 0 && section !== 'projects') {
          const rem = trimPunct(
            `${trimmed.slice(0, range.index)} ${trimmed.slice(range.index + range.length)}`.replace(
              /\s{2,}/g,
              ' ',
            ),
          );
          const pair = splitPair(rem);
          if (!pair) break;
          const result = orderTitleOrg(pair[0], pair[1], section === 'unknown');
          if (!result) break;
          const span = addSpan(ln.ts, ln.te, i, i);
          roleClaims(result.title, result.org, range, span, result.conf);
          break;
        }
        if (section === 'projects') {
          if (trimmed.length > 100) break;
          const pm = /^(.{2,60}?)(?:\s+[–—-]\s+|\s*\|\s*|:\s+)(.+)$/.exec(trimmed);
          const name = trimPunct(pm ? pm[1]! : trimmed.replace(RANGE_RE, ''));
          if (!name || name.length < 2) break;
          const description = pm ? trimPunct(pm[2]!.replace(RANGE_RE, '')) : '';
          const key = `project:${slugKey(name)}`;
          current = { key, label: name };
          lastBullet = null;
          addClaim({
            entityKey: key,
            entityLabel: name,
            predicate: 'worked_on_project',
            value: { name, ...(description && { description }) },
            valueText: description ? `${name} – ${description}` : name,
            precision: 'unknown',
            confidenceHint: 50,
            span: addSpan(ln.ts, ln.te, i, i),
          });
        }
        break;
      }
      default:
        break;
    }
  }

  // Links and contact details anywhere in the document.
  const addLink = (rawUrl: string, index: number) => {
    const url = rawUrl.replace(/[.,;:)\]]+$/, '');
    const full = /^https?:\/\//i.test(url) ? url : `https://${url.replace(/^www\./, '')}`;
    const host = (() => {
      try {
        return new URL(full).hostname.replace(/^www\./, '').toLowerCase();
      } catch {
        return '';
      }
    })();
    if (!host) return;
    const kind = host === 'github.com' ? 'github' : host.endsWith('linkedin.com') ? 'linkedin' : 'link';
    const lineIdx = lineIndexAt(lines, index);
    addClaim({
      entityKey: `link:${full.toLowerCase().replace(/\/$/, '')}`,
      entityLabel: host,
      predicate: 'contact_detail',
      value: { kind, url: full },
      valueText: full,
      precision: 'exact',
      confidenceHint: 70,
      span: addSpan(index, index + url.length, lineIdx, lineIdx),
    });
  };
  for (const m of text.matchAll(URL_RE)) addLink(m[0], m.index!);
  for (const m of text.matchAll(BARE_URL_RE)) addLink(m[0], m.index!);
  for (const m of text.matchAll(EMAIL_RE)) {
    const lineIdx = lineIndexAt(lines, m.index!);
    const email = m[0].toLowerCase();
    addClaim({
      entityKey: `contact:email:${email}`,
      entityLabel: 'Email',
      predicate: 'contact_detail',
      value: { kind: 'email', value: email },
      valueText: email,
      precision: 'exact',
      confidenceHint: 80,
      span: addSpan(m.index!, m.index! + m[0].length, lineIdx, lineIdx),
    });
  }

  return {
    method: 'heuristic',
    extractor: EXTRACTOR_NAME,
    extractorVersion: EXTRACTOR_VERSION,
    spans,
    claims,
  };
}

const DEGREE_RE =
  /(?<![A-Za-z])(?:B\.?\s?Sc\.?|M\.?\s?Sc\.?|B\.?\s?Eng\.?|M\.?\s?Eng\.?|B\.?A\.?|M\.?A\.?|B\.?S\.?|M\.?S\.?|MBA|Ph\.?D\.?|Bachelor|Master|Doctorate|Diploma|Licence|Associate)(?![A-Za-z])/i;
const INSTITUTION_RE = /(universit|college|school|institut|academy|polytechnic|hochschule|école|ecole)/i;

// ───────────────────────────────────────── upload sniffing ─────────────────────────────────────────

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const MAX_SNAPSHOT_CHARS = 2_000_000;
export type UploadType = 'pdf' | 'docx' | 'txt' | 'md';

const MIME: Record<UploadType, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
  md: 'text/markdown',
};

const startsWith = (b: Uint8Array, sig: number[]) => sig.every((v, i) => b[i] === v);

/** Validates extension AND magic bytes. Throws DomainError(unsupported_media_type / payload_too_large). */
export function detectUploadType(
  filename: string,
  bytes: Uint8Array,
): { type: UploadType; mimeType: string } {
  if (bytes.byteLength === 0) throw new DomainError('bad_request', 'The file is empty.');
  if (bytes.byteLength > MAX_UPLOAD_BYTES)
    throw new DomainError('payload_too_large', 'Files can be at most 10 MB.');
  const ext = /\.([A-Za-z0-9]+)$/.exec(filename.trim())?.[1]?.toLowerCase() ?? '';
  const isPdf = startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d]);
  const isZip = startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]);
  const bad = (msg: string) => new DomainError('unsupported_media_type', msg);
  const typeOf = (t: UploadType) => ({ type: t, mimeType: MIME[t] });

  if (ext === 'pdf') {
    if (!isPdf) throw bad('This file is not a valid PDF.');
    return typeOf('pdf');
  }
  if (ext === 'docx') {
    if (!isZip) throw bad('This file is not a valid DOCX document.');
    let files: { path: string }[];
    try {
      files = readZipSafely(bytes, { maxEntries: 2000 }).files;
    } catch {
      throw bad('This file is not a valid DOCX document.');
    }
    const names = files.map((f) => f.path.toLowerCase());
    if (!names.includes('word/document.xml')) throw bad('This file is not a valid DOCX document.');
    if (names.some((n) => n.endsWith('vbaproject.bin')))
      throw bad('Macro-enabled documents are not accepted.');
    return typeOf('docx');
  }
  if (ext === 'txt' || ext === 'md' || ext === 'markdown') {
    if (isPdf || isZip || startsWith(bytes, [0x4d, 0x5a]) || startsWith(bytes, [0x7f, 0x45, 0x4c, 0x46])) {
      throw bad('This file looks binary, not text.');
    }
    if (bytes.includes(0)) throw bad('This file looks binary, not text.');
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw bad('Text files must be UTF-8.');
    }
    return typeOf(ext === 'txt' ? 'txt' : 'md');
  }
  throw bad('Only PDF, DOCX, TXT and Markdown files can be imported.');
}

// ───────────────────────────────────────── GitHub URL ─────────────────────────────────────────

export interface GithubRef {
  owner: string;
  repo: string;
  ref: string | undefined;
}

const GH_NAME = /^[A-Za-z0-9_.-]{1,100}$/;

export function parseGithubUrl(input: string): GithubRef {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    throw new DomainError('validation_failed', 'Enter a valid GitHub repository URL.');
  }
  if (
    u.protocol !== 'https:' ||
    u.hostname.toLowerCase() !== 'github.com' ||
    u.username ||
    u.password ||
    u.port
  ) {
    throw new DomainError('validation_failed', 'Only https://github.com/owner/repo URLs are supported.');
  }
  const seg = u.pathname.split('/').filter(Boolean);
  const owner = seg[0];
  const repo = seg[1]?.replace(/\.git$/i, '');
  if (
    !owner ||
    !repo ||
    owner === '.' ||
    owner === '..' ||
    repo === '.' ||
    repo === '..' ||
    !GH_NAME.test(owner) ||
    !GH_NAME.test(repo)
  ) {
    throw new DomainError(
      'validation_failed',
      'Enter a repository URL such as https://github.com/owner/repo.',
    );
  }
  const ref =
    seg[2] === 'tree' && seg[3] && /^[A-Za-z0-9_./-]{1,200}$/.test(seg[3]) && !seg[3].includes('..')
      ? seg[3]
      : undefined;
  return { owner, repo, ref };
}
