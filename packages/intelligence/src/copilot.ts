/**
 * Deterministic application-copilot checks (SPEC §12, A17-A19). Pure functions, no I/O and no model calls:
 *  - sensitivity: which questions a model may never draft,
 *  - grounding: names, organisations and numbers in employer-facing text must come from supplied sources,
 *  - consistency: dates, titles, employers, years of experience, project scope and authorization statements across
 *    the resume, the letter and the answers.
 * The model can propose text; these rules, not the model, decide what is blocked.
 */
import { classifyQuestionHeuristic, type QuestionClassification } from './answers';

export interface CopilotFinding {
  code: string;
  severity: 'blocker' | 'warning' | 'info';
  message: string;
  /** Which artifact the finding is about, e.g. "Cover letter" or "Answer 2". */
  subject?: string;
  /** The offending text, for display. Never contains internal ids. */
  excerpt?: string;
}

// ───────────────────────────── question sensitivity ─────────────────────────────

const SENSITIVE_EXTRA =
  /\b(criminal|convict\w*|felony|misdemeanou?r|arrest\w*|background check|health|medical|medication|drug test\w*|disabilit\w*|chronic|illness|mental)\b/i;

export type ApplicationQuestionClass = QuestionClassification & {
  /** The model may draft this question's answer. Sensitive/material personal facts are never model-drafted. */
  modelDraftable: boolean;
};

const DRAFTABLE_TYPES: readonly string[] = [
  'motivation',
  'fit',
  'technical',
  'behavioral',
  'short_text',
  'long_text',
  'custom',
];

/** Heuristic classification plus the host's stricter sensitivity rules (criminal record, health, ...). */
export function classifyApplicationQuestion(text: string): ApplicationQuestionClass {
  const base = classifyQuestionHeuristic(text);
  let { sensitivity, requiresConfirmation } = base;
  if (SENSITIVE_EXTRA.test(text)) {
    sensitivity = 'sensitive';
    requiresConfirmation = true;
  }
  const modelDraftable =
    DRAFTABLE_TYPES.includes(base.type) && sensitivity === 'normal' && !requiresConfirmation;
  return { ...base, sensitivity, requiresConfirmation, modelDraftable };
}

// ───────────────────────────── grounding ─────────────────────────────

/** Digits-only canonical form, so "40,000", "40000" and "40.000" compare equal. */
function canonNumber(raw: string) {
  const pct = raw.endsWith('%') ? '%' : '';
  return raw.replace(/[^\d]/g, '') + pct;
}

export function extractNumbers(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/\d[\d,.]*\d%?|\d%?/g)) {
    const n = canonNumber(m[0]);
    if (n) out.add(n);
  }
  return [...out];
}

const NAME_STOP = new Set(
  [
    'I',
    "I'm",
    "I've",
    "I'd",
    "I'll",
    'Dear',
    'Hiring',
    'Team',
    'Manager',
    'Sincerely',
    'Regards',
    'Kind',
    'Best',
    'Thank',
    'Thanks',
    'Yours',
    'English',
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
    'Sunday',
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
    'Mr',
    'Ms',
    'Mrs',
    'Dr',
    'Resume',
    'CV',
    'Situation',
    'Task',
    'Action',
    'Result',
    'Yes',
    'No',
    'Hello',
    'Hi',
    'Welcome',
  ].map((w) => w.toLowerCase()),
);

/** Lower-case alphanumerics with single spaces: dash, quote and case differences never break a match. */
export function normalizeForMatch(s: string) {
  return s
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Proper-noun phrases that are not merely a capitalised first word of a sentence. */
export function extractProperNames(text: string): string[] {
  const out = new Set<string>();
  const sentences = sentencesOf(text);
  for (const sentence of sentences) {
    const re = /[A-Z][A-Za-z0-9&'’-]*(?:\s+(?:(?:of|&|for|de|von)\s+)?[A-Z][A-Za-z0-9&'’-]*)*/g;
    for (let m = re.exec(sentence); m; m = re.exec(sentence)) {
      const atStart = /^[\s"'(“‘\-*•\d.)]*$/.test(sentence.slice(0, m.index));
      // Stop words ("I", "Dear", months, ...) split a run; they are never part of a name.
      const runs: string[][] = [[]];
      for (const w of m[0].replace(/['’]s$/, '').split(/\s+/)) {
        if (NAME_STOP.has(w.toLowerCase().replace(/[.,]$/, ''))) runs.push([]);
        else runs[runs.length - 1]!.push(w);
      }
      runs.forEach((words, i) => {
        // The first word of a sentence is ordinary prose when it is plain title case ("At", "Today").
        if (i === 0 && atStart && words.length > 0 && /^[A-Z][a-z]+$/.test(words[0]!)) words = words.slice(1);
        while (words.length && /^(?:of|&|for|de|von)$/i.test(words[0]!)) words = words.slice(1);
        if (words.length === 0) return;
        const phrase = words.join(' ');
        const single = words.length === 1;
        if (single && phrase.length < 3) return;
        if (single && atStart && i === 0 && !/[A-Z0-9].*[A-Z0-9]|[a-z][A-Z]/.test(phrase.slice(1))) return;
        out.add(phrase);
      });
    }
  }
  return [...out];
}

export interface GroundingSources {
  claims: readonly string[];
  /** Job posting text (title, company and posting). */
  job: string;
  research?: readonly string[];
  /** Text the user typed or confirmed: their motivation, user-confirmed facts, their own answer text. */
  userTexts?: readonly string[];
  /** The candidate's resume text: facts there are the candidate's own. */
  resume?: string;
  /** Extra tokens that are always allowed (candidate name, company, role title). */
  allow?: readonly string[];
}

export function buildGroundingIndex(src: GroundingSources) {
  const corpus = [
    ...src.claims,
    src.job,
    ...(src.research ?? []),
    ...(src.userTexts ?? []),
    src.resume ?? '',
    ...(src.allow ?? []),
  ].join('\n');
  return { text: ` ${normalizeForMatch(corpus)} `, numbers: new Set(extractNumbers(corpus)) };
}

const MOTIVATION_PHRASES =
  /\b(passionate about|lifelong|always (?:wanted|dreamed|admired)|long (?:admired|followed)|have (?:long )?admired|dream (?:job|role|company)|excited to join|thrilled|honou?red|deeply (?:inspired|drawn)|your mission resonates|resonates with me)\b/i;

const GENERIC_SALUTATION =
  /^(?:dear\s+)?(?:hiring\s+(?:team|manager|committee)|recruitment\s+team|recruiting\s+team|talent\s+(?:acquisition\s+)?team|team|sir\s+or\s+madam|whom\s+it\s+may\s+concern|[a-z\s]+\s+team)\W*$/i;

/**
 * Findings for employer-facing text. `kind: 'letter'` also checks the salutation and unconfirmed motivation.
 * Numbers and multi-word names that appear in none of the supplied sources are blockers (they would be invented
 * facts); single unknown capitalised words are warnings.
 */
export function groundingFindings(
  text: string,
  src: GroundingSources,
  opts: { subject: string; kind: 'letter' | 'answer'; salutation?: string; hasConfirmedMotivation?: boolean },
): CopilotFinding[] {
  const findings: CopilotFinding[] = [];
  const idx = buildGroundingIndex(src);
  const subject = opts.subject;

  for (const n of extractNumbers(text)) {
    if (!idx.numbers.has(n) && !idx.numbers.has(n.replace('%', ''))) {
      findings.push({
        code: 'ungrounded_number',
        severity: 'blocker',
        subject,
        excerpt: n,
        message: `The number "${n}" does not appear in your confirmed evidence, the job posting, the company research or text you provided. Remove it or confirm it as your own fact.`,
      });
    }
  }
  for (const name of extractProperNames(text)) {
    const key = normalizeForMatch(name);
    if (!key || idx.text.includes(` ${key} `) || idx.text.includes(` ${key}`)) continue;
    const multi = name.split(/\s+/).length > 1;
    findings.push({
      code: 'ungrounded_name',
      severity: multi ? 'blocker' : 'warning',
      subject,
      excerpt: name,
      message: `"${name}" is not in your confirmed evidence, the job posting, the company research or text you provided. Verify it or confirm it as your own fact.`,
    });
  }
  if (opts.kind === 'letter') {
    const sal = (opts.salutation ?? '').trim();
    if (sal && !GENERIC_SALUTATION.test(sal)) {
      const names = sal
        .replace(/^dear\s+/i, '')
        .replace(/^(?:mr|ms|mrs|miss|dr|prof)\.?\s+/i, '')
        .split(/[\s,]+/)
        .filter((w) => /[A-Za-z]/.test(w));
      const unknown = names.filter((n) => !idx.text.includes(` ${normalizeForMatch(n)} `));
      if (unknown.length > 0 || names.length === 0) {
        findings.push({
          code: 'unconfirmed_recipient',
          severity: 'blocker',
          subject,
          excerpt: sal,
          message:
            'The salutation names a person that is not in the job posting, the company research or your confirmed facts. Use "Dear Hiring Team," or add the recipient name as a confirmed fact.',
        });
      }
    }
    if (!opts.hasConfirmedMotivation && MOTIVATION_PHRASES.test(text)) {
      findings.push({
        code: 'unconfirmed_motivation',
        severity: 'blocker',
        subject,
        excerpt: MOTIVATION_PHRASES.exec(text)?.[0] ?? '',
        message:
          'The letter states enthusiasm or a personal reason for this company that you have not confirmed. Add your own motivation or remove the sentence.',
      });
    }
  }
  return findings;
}

// ───────────────────────────── consistency ─────────────────────────────

export interface ResumeRoleFact {
  organization: string;
  title: string;
  startYear: number | null;
  /** null = present */
  endYear: number | null;
}

export interface ResumeProjectFact {
  /** Short name before any dash, e.g. "Quarry". */
  name: string;
  /** The project is described as personal / not deployed in the resume. */
  nonProduction: boolean;
}

export interface ResumeFacts {
  roles: ResumeRoleFact[];
  projects: ResumeProjectFact[];
  /** All resume text, lower-cased matching is done here. */
  text: string;
}

export interface TextStatement {
  subject: string;
  text: string;
}

export interface AnswerStatement {
  subject: string;
  questionText: string;
  type: string;
  value: unknown;
}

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
  eleven: 11,
  twelve: 12,
  fifteen: 15,
  twenty: 20,
};

function sentencesOf(text: string) {
  return text.split(/(?<=[.!?])\s+|\n+/).filter((s) => s.trim());
}

const stripOrg = (s: string) =>
  s
    .replace(/\s*\(fictional\)\s*/gi, '')
    .replace(/\b(inc|ltd|llc|gmbh|plc|corp)\.?$/i, '')
    .trim();

const YEARS_EXPERIENCE =
  /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty)\+?\s*(?:years?|yrs?)\s+(?:of\s+)?(?:(?:professional|total|industry|commercial|hands-on|relevant|engineering|software|backend|\w+)\s+){0,2}experience/gi;

const TITLE_AFTER_AS =
  /\b(?:as|worked as|promoted to|role of|title of|position of)\s+(?:an?\s+|the\s+)?((?:[A-Z][A-Za-z-]+\s?){1,4})/g;

/** Cross-document contradictions with deterministic rules. Every finding names the artifact and quotes the text. */
export function consistencyFindings(input: {
  resume: ResumeFacts;
  statements: readonly TextStatement[];
  answers?: readonly AnswerStatement[];
  asOfYear: number;
}): CopilotFinding[] {
  const out: CopilotFinding[] = [];
  const { resume, asOfYear } = input;
  const all: TextStatement[] = [
    ...input.statements,
    ...(input.answers ?? [])
      .filter((a) => typeof a.value === 'string')
      .map((a) => ({ subject: a.subject, text: a.value as string })),
  ];
  const starts = resume.roles.map((r) => r.startYear).filter((y): y is number => y !== null);
  const earliest = starts.length ? Math.min(...starts) : null;
  const resumeTextNorm = ` ${normalizeForMatch(resume.text)} `;

  for (const st of all) {
    // experience overstated
    if (earliest !== null) {
      for (const m of st.text.matchAll(YEARS_EXPERIENCE)) {
        const raw = m[1]!.toLowerCase();
        const n = Number.isNaN(Number(raw)) ? (NUMBER_WORDS[raw] ?? 0) : Number(raw);
        const span = asOfYear - earliest;
        if (n > span + 1) {
          out.push({
            code: 'experience_overstated',
            severity: 'blocker',
            subject: st.subject,
            excerpt: m[0],
            message: `The text claims ${n} years of experience but the resume's dated history covers about ${span} years (since ${earliest}).`,
          });
        }
      }
    }
    for (const sentence of sentencesOf(st.text)) {
      const lower = sentence.toLowerCase();
      for (const role of resume.roles) {
        const org = stripOrg(role.organization);
        if (!org || !lower.includes(org.toLowerCase())) continue;
        const rolesHere = resume.roles.filter(
          (r) => stripOrg(r.organization).toLowerCase() === org.toLowerCase(),
        );
        // title mismatch
        for (const tm of sentence.matchAll(TITLE_AFTER_AS)) {
          const phrase = tm[1]!.trim();
          const key = normalizeForMatch(phrase);
          if (!key || key.split(' ').length < 2) continue;
          const matchesRole = rolesHere.some((r) => {
            const t = normalizeForMatch(r.title);
            return t.includes(key) || key.includes(t);
          });
          if (!matchesRole && !resumeTextNorm.includes(` ${key} `)) {
            out.push({
              code: 'title_mismatch',
              severity: 'blocker',
              subject: st.subject,
              excerpt: phrase,
              message: `The text says "${phrase}" at ${org}, but the resume lists ${rolesHere.map((r) => `"${r.title}"`).join(' / ')}.`,
            });
            break;
          }
        }
        // date mismatch
        for (const ym of sentence.matchAll(/\b(19[7-9]\d|20\d{2})\b/g)) {
          const year = Number(ym[1]);
          const ok = rolesHere.some(
            (r) =>
              (r.startYear === null || year >= r.startYear) &&
              (r.endYear === null || year <= r.endYear) &&
              year <= asOfYear,
          );
          if (!ok) {
            out.push({
              code: 'date_mismatch',
              severity: 'blocker',
              subject: st.subject,
              excerpt: ym[0],
              message: `The text places ${year} at ${org}, outside the dates on the resume (${rolesHere
                .map((r) => `${r.startYear ?? '?'}-${r.endYear ?? 'present'}`)
                .join(', ')}).`,
            });
          }
        }
        break;
      }
      // project scope
      for (const p of resume.projects) {
        if (!p.nonProduction || !p.name || !lower.includes(p.name.toLowerCase())) continue;
        const claimsProduction = /\b(production|in production|live users|customers|deployed to prod)\b/i.test(
          sentence,
        );
        const negated =
          /\b(not|never|no|isn'?t|wasn'?t|without)\b[^.]{0,50}\bproduction\b|\bpersonal\b|\bnot deployed\b/i.test(
            sentence,
          );
        if (claimsProduction && !negated) {
          out.push({
            code: 'scope_conflict',
            severity: 'blocker',
            subject: st.subject,
            excerpt: sentence.trim().slice(0, 200),
            message: `The text presents "${p.name}" as production work, but the resume describes it as a personal / non-production project.`,
          });
        }
      }
    }
  }

  // authorization / sponsorship polarity
  const NEED_SPONSOR = /\b(?:will|do|would|shall)\s+you\b[^?]*\b(?:require|need)\b[^?]*\bsponsor/i;
  const AUTHORIZED =
    /\b(?:authori[sz]ed|eligible|legally entitled|right)\s+to\s+work|\bwork authori[sz]ation\b/i;
  for (const a of input.answers ?? []) {
    if (a.type !== 'work_authorization') continue;
    const yes = answerPolarity(a.value);
    if (yes === null) continue;
    const requiresSponsorship = NEED_SPONSOR.test(a.questionText) ? yes : null;
    const authorized = !/sponsor/i.test(a.questionText) && AUTHORIZED.test(a.questionText) ? yes : null;
    for (const st of all) {
      if (st.subject === a.subject) continue;
      for (const sentence of sentencesOf(st.text)) {
        const noSponsor =
          /\b(?:do not|don'?t|will not|won'?t|not)\s+(?:currently\s+|now\s+|ever\s+)?(?:require|need)\s+(?:visa\s+|work\s+)?sponsorship|\bno\s+(?:visa\s+)?sponsorship\s+(?:is\s+)?(?:required|needed)/i.test(
            sentence,
          );
        const needSponsor =
          !noSponsor && /\b(?:require|need)s?\s+(?:visa\s+|work\s+)?sponsorship/i.test(sentence);
        if (requiresSponsorship === true && noSponsor)
          out.push(authConflict(st.subject, a.subject, sentence, 'needs sponsorship', 'does not need it'));
        if (requiresSponsorship === false && needSponsor)
          out.push(authConflict(st.subject, a.subject, sentence, 'does not need sponsorship', 'needs it'));
        const notAuthorized =
          /\b(?:not|isn'?t|aren'?t)\s+(?:currently\s+)?(?:authori[sz]ed|eligible)\s+to\s+work/i.test(
            sentence,
          );
        const isAuthorized =
          !notAuthorized &&
          /\b(?:am|is)\s+(?:currently\s+|fully\s+)?(?:authori[sz]ed|eligible)\s+to\s+work/i.test(sentence);
        if (authorized === true && notAuthorized)
          out.push(authConflict(st.subject, a.subject, sentence, 'is authorized to work', 'is not'));
        if (authorized === false && isAuthorized)
          out.push(authConflict(st.subject, a.subject, sentence, 'is not authorized to work', 'is'));
      }
    }
  }
  return dedupe(out);
}

function authConflict(
  subject: string,
  answerSubject: string,
  sentence: string,
  a: string,
  b: string,
): CopilotFinding {
  return {
    code: 'authorization_conflict',
    severity: 'blocker',
    subject,
    excerpt: sentence.trim().slice(0, 200),
    message: `${answerSubject} says the candidate ${a}, but this text says the candidate ${b}. Resolve the contradiction before building the packet.`,
  };
}

/** true = yes, false = no, null = not a clear yes/no. */
export function answerPolarity(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    if (/^\s*yes\b/i.test(value)) return true;
    if (/^\s*no\b/i.test(value)) return false;
  }
  return null;
}

function dedupe(findings: CopilotFinding[]) {
  const seen = new Set<string>();
  return findings.filter((f) => {
    const k = `${f.code}|${f.subject}|${f.excerpt}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
