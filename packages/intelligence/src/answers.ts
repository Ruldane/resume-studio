import type { CountMode, QuestionType } from '@resume-studio/domain';

/**
 * Deterministic application-answer constraints (§12.2). Answers are validated, never truncated: an
 * over-limit answer is reported invalid so a bounded revision can be generated and reviewed.
 */

/**
 * Length of `text` in the employer's counting mode. `codepoints` (default) counts Unicode scalar values, so an
 * emoji ZWJ sequence such as 👨‍👩‍👧 counts 5 and a decomposed "é" counts 2. Grapheme counting is not offered
 * because employers' forms almost never count that way; confirm the method when unknown.
 */
export function countText(text: string, mode: CountMode = 'codepoints'): number {
  switch (mode) {
    case 'utf16':
      return text.length;
    case 'utf8_bytes':
      return new TextEncoder().encode(text).length;
    default: {
      let n = 0;
      for (const _ of text) n++;
      return n;
    }
  }
}

/** Whitespace-separated tokens that contain at least one letter or digit ("state-of-the-art" = 1 word). */
export function countWords(text: string): number {
  return text
    .trim()
    .split(/\s+/)
    .filter((t) => /[\p{L}\p{N}]/u.test(t)).length;
}

export type AnswerLimitsInput = {
  maxWords?: number;
  maxChars?: number;
  minChars?: number;
  countMode?: CountMode;
};

export type ValidatableQuestion = {
  type: QuestionType;
  required: boolean;
  options?: readonly { id: string; label: string }[];
  limits?: AnswerLimitsInput;
};

export type AnswerErrorCode =
  | 'required'
  | 'max_chars'
  | 'min_chars'
  | 'max_words'
  | 'invalid_option'
  | 'duplicate_option'
  | 'expected_single_option'
  | 'expected_option_list'
  | 'options_unconfirmed'
  | 'expected_boolean'
  | 'expected_number'
  | 'expected_text';

export type AnswerValidation = {
  valid: boolean;
  errors: { code: AnswerErrorCode; message: string }[];
  counts: { chars: number; words: number; mode: CountMode; remainingChars?: number };
};

const MODE_LABEL: Record<CountMode, string> = {
  codepoints: 'Unicode code points',
  utf16: 'UTF-16 code units',
  utf8_bytes: 'UTF-8 bytes',
};

function isEmpty(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    (typeof value === 'string' && value.trim() === '') ||
    (Array.isArray(value) && value.length === 0)
  );
}

export function validateAnswer(question: ValidatableQuestion, value: unknown): AnswerValidation {
  const mode = question.limits?.countMode ?? 'codepoints';
  const errors: AnswerValidation['errors'] = [];
  const isText = typeof value === 'string';
  const chars = isText ? countText(value, mode) : 0;
  const words = isText ? countWords(value) : 0;
  const counts: AnswerValidation['counts'] = { chars, words, mode };
  const maxChars = question.limits?.maxChars;
  if (maxChars !== undefined) counts.remainingChars = maxChars - chars;
  const done = () => ({ valid: errors.length === 0, errors, counts });

  if (isEmpty(value)) {
    if (question.required) errors.push({ code: 'required', message: 'An answer is required.' });
    return done();
  }

  if (question.type === 'single_choice' || question.type === 'multiple_choice') {
    const ids = new Set((question.options ?? []).map((o) => o.id));
    if (ids.size === 0) {
      errors.push({
        code: 'options_unconfirmed',
        message: 'The allowed options are unknown; confirm them before answering.',
      });
      return done();
    }
    if (question.type === 'single_choice') {
      if (typeof value !== 'string') {
        errors.push({ code: 'expected_single_option', message: 'Select exactly one option id.' });
      } else if (!ids.has(value)) {
        errors.push({ code: 'invalid_option', message: `"${value}" is not one of the allowed option ids.` });
      }
      return done();
    }
    if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
      errors.push({ code: 'expected_option_list', message: 'Provide a list of option ids.' });
      return done();
    }
    if (new Set(value).size !== value.length) {
      errors.push({ code: 'duplicate_option', message: 'Each option may be selected only once.' });
    }
    const invalid = value.filter((v) => !ids.has(v));
    if (invalid.length) {
      errors.push({ code: 'invalid_option', message: `Not allowed option ids: ${invalid.join(', ')}.` });
    }
    return done();
  }

  if (question.type === 'yes_no') {
    if (typeof value !== 'boolean') errors.push({ code: 'expected_boolean', message: 'Answer yes or no.' });
    return done();
  }

  if (question.type === 'numeric') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      errors.push({ code: 'expected_number', message: 'Provide a number.' });
    }
    return done();
  }

  if (!isText) {
    errors.push({ code: 'expected_text', message: 'Provide a text answer.' });
    return done();
  }
  const limits = question.limits ?? {};
  if (limits.maxChars !== undefined && chars > limits.maxChars) {
    errors.push({
      code: 'max_chars',
      message: `${chars} ${MODE_LABEL[mode]} exceeds the limit of ${limits.maxChars} by ${chars - limits.maxChars}. Revise the answer; it is never truncated automatically.`,
    });
  }
  if (limits.minChars !== undefined && chars < limits.minChars) {
    errors.push({
      code: 'min_chars',
      message: `${chars} ${MODE_LABEL[mode]} is below the minimum of ${limits.minChars}.`,
    });
  }
  if (limits.maxWords !== undefined && words > limits.maxWords) {
    errors.push({ code: 'max_words', message: `${words} words exceeds the limit of ${limits.maxWords}.` });
  }
  return done();
}

// ---------------------------------------------------------------------------------------------------------
// Question classification (heuristic; an AI step may refine type, but sensitivity rules stay deterministic).

export type QuestionSensitivityLevel = 'normal' | 'personal' | 'sensitive';

export type QuestionClassification = {
  type: QuestionType;
  sensitivity: QuestionSensitivityLevel;
  limits: { maxChars?: number; maxWords?: number; minChars?: number };
  /** true = marked required, false = marked optional, null = not stated (ask the candidate). */
  required: boolean | null;
  /** Material/personal facts that must be explicitly confirmed by the candidate for this application. */
  requiresConfirmation: boolean;
  constraintNotes: string[];
  /** Which rule produced the type. */
  evidence: string;
};

const RULES: [QuestionType, RegExp][] = [
  [
    'demographic',
    /\b(gender|pronouns?|race|racial|ethnicity|ethnic|veteran|disabilit(y|ies)|disabled|sexual orientation|lgbt\w*|religio\w*|marital status|pregnan\w*|date of birth|age|hispanic|latin[oax]|transgender)\b/i,
  ],
  [
    'work_authorization',
    /\b(sponsor\w*|visas?|work authori[sz]ation|authori[sz]ed to work|right to work|eligible to work|work permit|citizen\w*|permanent resident|green card|immigration|relocat\w*)\b/i,
  ],
  [
    'salary',
    /\b(salary|compensation|pay expectations?|expected pay|desired pay|remuneration|rate expectations?|hourly rate|day rate)\b/i,
  ],
  [
    'availability',
    /\b(notice period|start date|when can you start|earliest (possible )?start|available to start|availability|how soon)\b/i,
  ],
  ['multiple_choice', /\b(select|check|choose) all that apply\b/i],
  ['single_choice', /\b(select|choose) (one|only one)\b/i],
  ['numeric', /\b(how many|number of)\b/i],
  [
    'behavioral',
    /\b(tell (me|us) about a time|describe a (time|situation)|give (me |us )?an example of a time|a time (when|where)|a situation (when|where)|STAR)\b/i,
  ],
  [
    'fit',
    /\b(why (are you|would you be) (a |an )?(good |great |strong |ideal |the right )?(fit|match|candidate)|why should we hire|what makes you (a good|a great|the right|qualified|a strong|suitable)|qualif(y|ies) you)\b/i,
  ],
  [
    'motivation',
    /\b(why (do you want|are you (interested|applying)|this (role|company|position|team)|us\b|join|our company)|what (interests|excites|attracts|motivates) you|motivat\w*)/i,
  ],
  [
    'technical',
    /\b(describe|explain|walk (me|us) through|tell (me|us) about)\b.*\b(experience|project|system|architecture|implementation|technical|built|design(ed)?|stack|code)\b/i,
  ],
  ['yes_no', /^\s*(are|do|have|will|can|is|did|would|has|were|does)\b[^?]*\?\s*(\([^)]*\))?\s*\*?\s*$/i],
];

const SENSITIVITY: Partial<Record<QuestionType, QuestionSensitivityLevel>> = {
  demographic: 'sensitive',
  work_authorization: 'personal',
  salary: 'personal',
  availability: 'personal',
};

const CONFIRM_TYPES: readonly QuestionType[] = [
  'demographic',
  'work_authorization',
  'salary',
  'availability',
  'yes_no',
];

const toInt = (s: string) => Number.parseInt(s.replace(/,/g, ''), 10);

function detectLimits(text: string): { limits: QuestionClassification['limits']; notes: string[] } {
  const limits: QuestionClassification['limits'] = {};
  const notes: string[] = [];
  const range = /between\s+(\d[\d,]*)\s+and\s+(\d[\d,]*)\s*(characters?|chars?|words?)/i.exec(text);
  if (range) {
    if (/^w/i.test(range[3]!)) {
      limits.maxWords = toInt(range[2]!);
      notes.push(
        `Minimum of ${toInt(range[1]!)} words stated; minimum word counts are reported but not enforced.`,
      );
    } else {
      limits.minChars = toInt(range[1]!);
      limits.maxChars = toInt(range[2]!);
    }
  } else {
    for (const m of text.matchAll(/(\d[\d,]*)\s*[- ]?\s*(characters?|chars?|words?)\b/gi)) {
      const before = text.slice(Math.max(0, m.index - 16), m.index);
      const isMin = /(min(imum)?|at least)\W*(of\s*)?$/i.test(before);
      const n = toInt(m[1]!);
      const isWords = /^w/i.test(m[2]!);
      if (isWords && isMin)
        notes.push(`Minimum of ${n} words stated; minimum word counts are reported but not enforced.`);
      else if (isWords) limits.maxWords ??= n;
      else if (isMin) limits.minChars ??= n;
      else limits.maxChars ??= n;
    }
  }
  if (limits.maxChars !== undefined || limits.minChars !== undefined) {
    notes.push(
      'The counting method is not stated; Resume Studio counts Unicode code points by default. Confirm whether the employer counts differently (for example spaces or bytes).',
    );
  }
  return { limits, notes };
}

export function classifyQuestionHeuristic(text: string): QuestionClassification {
  const { limits, notes } = detectLimits(text);
  let type: QuestionType | null = null;
  let evidence = '';
  for (const [candidate, re] of RULES) {
    const m = re.exec(text);
    if (m) {
      type = candidate;
      evidence = `matched "${m[0].trim()}"`;
      break;
    }
  }
  if (!type) {
    if ((limits.maxChars ?? 0) > 1000 || (limits.maxWords ?? 0) > 200) {
      type = 'long_text';
      evidence = 'heuristic: long length limit';
    } else if (limits.maxChars !== undefined || limits.maxWords !== undefined) {
      type = 'short_text';
      evidence = 'heuristic: short length limit';
    } else if (/\b(describe|explain|tell (me|us)|share|elaborate)\b/i.test(text)) {
      type = 'long_text';
      evidence = 'heuristic: open-ended prompt';
    } else {
      type = 'custom';
      evidence = 'heuristic: no recognized pattern; confirm type and constraints';
    }
  }
  const required = /\(\s*required\s*\)|\*\s*$|^\s*required\s*:/i.test(text)
    ? true
    : /\(\s*optional\s*\)|^\s*optional\s*:/i.test(text)
      ? false
      : null;
  if (required === null) notes.push('Required/optional status not stated; confirm with the candidate.');
  if (type === 'demographic') {
    notes.push(
      'Voluntary demographic question: never inferred or autofilled; the candidate may skip or answer explicitly.',
    );
  }
  if (type === 'work_authorization') {
    notes.push(
      'Never infer citizenship or legal status; the candidate must confirm the answer for this application.',
    );
  }
  return {
    type,
    sensitivity: SENSITIVITY[type] ?? 'normal',
    limits,
    required,
    requiresConfirmation: CONFIRM_TYPES.includes(type),
    constraintNotes: notes,
    evidence,
  };
}

// ---------------------------------------------------------------------------------------------------------
// Pasted questionnaire splitting.

export type ParsedQuestion = {
  order: number;
  text: string;
  span: { start: number; end: number };
  label: string | null;
};

const PREFIX = /^(\s*)(Q(?:uestion)?\s*\d{1,3}\s*[:.)-]?|\d{1,3}\s*[.)]|[-*•])\s+/i;
const ENDS_AS_QUESTION = /\?\s*(\([^)]*\))?\s*\*?\s*$/;

type PLine = { text: string; start: number; end: number };

/** Splits pasted questions, preserving original order and exact wording (spans index the pasted text). */
export function parseQuestionList(pasted: string): ParsedQuestion[] {
  const lines: PLine[] = [];
  let pos = 0;
  for (const raw of pasted.split('\n')) {
    const text = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    lines.push({ text, start: pos, end: pos + text.length });
    pos += raw.length + 1;
  }
  type Group = { start: number; end: number; label: string | null };
  const groups: Group[] = [];
  const contentBounds = (line: PLine, prefixLength: number) => {
    let s = prefixLength;
    while (s < line.text.length && /\s/.test(line.text[s]!)) s++;
    let e = line.text.length;
    while (e > s && /\s/.test(line.text[e - 1]!)) e--;
    return { start: line.start + s, end: line.start + e };
  };

  const numbered = lines.some((l) => PREFIX.test(l.text) && l.text.trim().length > 0);
  if (numbered) {
    let current: Group | null = null;
    for (const line of lines) {
      if (!line.text.trim()) continue;
      const m = PREFIX.exec(line.text);
      if (m) {
        current = { ...contentBounds(line, m[0].length), label: m[2]!.trim() };
        groups.push(current);
      } else if (current) {
        current.end = contentBounds(line, 0).end;
      } else if (!line.text.trim().endsWith(':')) {
        current = { ...contentBounds(line, 0), label: null };
        groups.push(current);
      }
    }
  } else {
    let block: PLine[] = [];
    const flush = () => {
      const nonEmpty = block.filter((l) => l.text.trim());
      if (nonEmpty.length > 1 && nonEmpty.every((l) => ENDS_AS_QUESTION.test(l.text))) {
        for (const l of nonEmpty) groups.push({ ...contentBounds(l, 0), label: null });
      } else if (nonEmpty.length) {
        groups.push({
          start: contentBounds(nonEmpty[0]!, 0).start,
          end: contentBounds(nonEmpty.at(-1)!, 0).end,
          label: null,
        });
      }
      block = [];
    };
    for (const line of lines) {
      if (line.text.trim()) block.push(line);
      else flush();
    }
    flush();
  }

  return groups
    .filter((g) => g.end > g.start)
    .map((g, order) => ({
      order,
      text: pasted.slice(g.start, g.end),
      span: { start: g.start, end: g.end },
      label: g.label,
    }));
}
