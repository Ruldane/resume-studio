import { describe, expect, it } from 'vitest';
import {
  classifyQuestionHeuristic,
  countText,
  countWords,
  parseQuestionList,
  validateAnswer,
} from './answers';

describe('countText', () => {
  it('counts accented characters per mode (precomposed vs decomposed)', () => {
    const composed = 'café';
    expect(countText(composed, 'codepoints')).toBe(4);
    expect(countText(composed, 'utf16')).toBe(4);
    expect(countText(composed, 'utf8_bytes')).toBe(5);
    const decomposed = 'café';
    expect(countText(decomposed, 'codepoints')).toBe(5);
  });
  it('counts emoji per mode', () => {
    expect(countText('👍', 'codepoints')).toBe(1);
    expect(countText('👍', 'utf16')).toBe(2);
    expect(countText('👍', 'utf8_bytes')).toBe(4);
    const family = '👨‍👩‍👧';
    expect(countText(family, 'codepoints')).toBe(5);
    expect(countText(family, 'utf16')).toBe(8);
    expect(countText(family, 'utf8_bytes')).toBe(18);
  });
});

describe('countWords', () => {
  it('counts whitespace-separated tokens containing a letter or digit', () => {
    expect(countWords('Hello,  world — this is state-of-the-art.')).toBe(5);
    expect(countWords('   ')).toBe(0);
    expect(countWords('Résumé naïve 2026')).toBe(3);
  });
});

describe('validateAnswer', () => {
  const text = (limits?: object, required = true) => ({ type: 'short_text' as const, required, limits });

  it('requires a value for required questions', () => {
    const r = validateAnswer(text(), '   ');
    expect(r.valid).toBe(false);
    expect(r.errors.map((e) => e.code)).toEqual(['required']);
  });

  it('accepts an empty optional answer', () => {
    expect(validateAnswer(text(undefined, false), null).valid).toBe(true);
  });

  it('enforces maxChars in code points by default and never truncates', () => {
    const value = 'a'.repeat(501);
    const r = validateAnswer(text({ maxChars: 500 }), value);
    expect(r.valid).toBe(false);
    expect(r.errors[0]!.code).toBe('max_chars');
    expect(r.counts).toMatchObject({ chars: 501, mode: 'codepoints', remainingChars: -1 });
    expect(value).toHaveLength(501);
  });

  it('uses the employer counting mode when known', () => {
    const value = `${'a'.repeat(499)}👍`; // 500 code points, 501 UTF-16 units, 503 UTF-8 bytes
    const cp = validateAnswer(text({ maxChars: 500 }), value);
    expect(cp.valid).toBe(true);
    expect(cp.counts).toMatchObject({ chars: 500, mode: 'codepoints', remainingChars: 0 });
    const r = validateAnswer(text({ maxChars: 500, countMode: 'utf16' }), value);
    expect(r.valid).toBe(false);
    expect(r.errors[0]!.code).toBe('max_chars');
    expect(r.counts).toMatchObject({ chars: 501, mode: 'utf16', remainingChars: -1 });
    expect(validateAnswer(text({ maxChars: 502, countMode: 'utf8_bytes' }), value).counts.chars).toBe(503);
  });

  it('enforces minChars and maxWords', () => {
    expect(validateAnswer(text({ minChars: 10 }), 'short').errors[0]!.code).toBe('min_chars');
    const r = validateAnswer(text({ maxWords: 3 }), 'one two three four');
    expect(r.errors[0]!.code).toBe('max_words');
    expect(r.counts.words).toBe(4);
  });

  it('accepts only exact option ids for single choice', () => {
    const q = {
      type: 'single_choice' as const,
      required: true,
      options: [
        { id: 'yes', label: 'Yes' },
        { id: 'no', label: 'No' },
      ],
    };
    expect(validateAnswer(q, 'yes').valid).toBe(true);
    expect(validateAnswer(q, 'Yes').errors[0]!.code).toBe('invalid_option');
    expect(validateAnswer(q, ['yes']).errors[0]!.code).toBe('expected_single_option');
  });

  it('validates multiple choice ids, duplicates and type', () => {
    const q = {
      type: 'multiple_choice' as const,
      required: true,
      options: [
        { id: 'aws', label: 'AWS' },
        { id: 'gcp', label: 'GCP' },
      ],
    };
    expect(validateAnswer(q, ['aws', 'gcp']).valid).toBe(true);
    expect(validateAnswer(q, ['aws', 'aws']).errors[0]!.code).toBe('duplicate_option');
    expect(validateAnswer(q, ['azure']).errors[0]!.code).toBe('invalid_option');
    expect(validateAnswer(q, 'aws').errors[0]!.code).toBe('expected_option_list');
    expect(validateAnswer(q, []).errors[0]!.code).toBe('required');
  });

  it('requires options to be known for choice questions', () => {
    expect(validateAnswer({ type: 'single_choice', required: true }, 'x').errors[0]!.code).toBe(
      'options_unconfirmed',
    );
  });

  it('requires a boolean for yes/no and a finite number for numeric', () => {
    expect(validateAnswer({ type: 'yes_no', required: true }, true).valid).toBe(true);
    expect(validateAnswer({ type: 'yes_no', required: true }, 'yes').errors[0]!.code).toBe(
      'expected_boolean',
    );
    expect(validateAnswer({ type: 'numeric', required: true }, 4).valid).toBe(true);
    expect(validateAnswer({ type: 'numeric', required: true }, '4').errors[0]!.code).toBe('expected_number');
    expect(validateAnswer({ type: 'numeric', required: true }, Number.NaN).errors[0]!.code).toBe(
      'expected_number',
    );
  });

  it('rejects non-text values for text questions', () => {
    expect(validateAnswer(text(), 42).errors[0]!.code).toBe('expected_text');
  });
});

describe('classifyQuestionHeuristic', () => {
  it('spec scenario: production RAG question is technical with a 500 character limit', () => {
    const r = classifyQuestionHeuristic('Describe your production RAG experience (500 characters)');
    expect(r.type).toBe('technical');
    expect(r.limits.maxChars).toBe(500);
    expect(r.sensitivity).toBe('normal');
    expect(r.constraintNotes.join(' ')).toMatch(/code points/i);
  });

  it('spec scenario: sponsorship is work authorization and requires confirmation', () => {
    const r = classifyQuestionHeuristic('Will you require sponsorship?');
    expect(r.type).toBe('work_authorization');
    expect(['personal', 'sensitive']).toContain(r.sensitivity);
    expect(r.requiresConfirmation).toBe(true);
  });

  it.each([
    ['Why do you want to work at Northwind? (max 200 words)', 'motivation', 'normal', false],
    ['Why are you a good fit for this role?', 'fit', 'normal', false],
    ['What are your salary expectations?', 'salary', 'personal', true],
    ['What is your notice period?', 'availability', 'personal', true],
    ['When can you start?', 'availability', 'personal', true],
    ['Please indicate your gender (optional)', 'demographic', 'sensitive', true],
    ['Do you have a disability?', 'demographic', 'sensitive', true],
    ['Are you legally authorized to work in Portugal?', 'work_authorization', 'personal', true],
    ['Would you be willing to relocate?', 'work_authorization', 'personal', true],
    ['How many years of Python experience do you have?', 'numeric', 'normal', false],
    ['Tell me about a time you resolved a conflict with a colleague.', 'behavioral', 'normal', false],
    ['Are you willing to travel 20% of the time?', 'yes_no', 'normal', true],
    ['Select all that apply: which cloud platforms have you used?', 'multiple_choice', 'normal', false],
    ['Anything else you would like us to know?', 'custom', 'normal', false],
  ] as const)('%s -> %s', (text, type, sensitivity, confirm) => {
    const r = classifyQuestionHeuristic(text);
    expect(r.type).toBe(type);
    expect(r.sensitivity).toBe(sensitivity);
    expect(r.requiresConfirmation).toBe(confirm);
  });

  it('detects word limits, ranges and required flags', () => {
    expect(classifyQuestionHeuristic('Why us? (max 200 words)').limits.maxWords).toBe(200);
    const range = classifyQuestionHeuristic('Cover note (between 100 and 1,500 characters) *');
    expect(range.limits).toMatchObject({ minChars: 100, maxChars: 1500 });
    expect(range.type).toBe('long_text');
    expect(range.required).toBe(true);
    expect(classifyQuestionHeuristic('Please indicate your gender (optional)').required).toBe(false);
    expect(classifyQuestionHeuristic('Portfolio link').required).toBeNull();
  });
});

describe('parseQuestionList', () => {
  it('splits a numbered questionnaire and preserves exact wording and order', () => {
    const pasted = `1. Why do you want to join Northwind? (max 200 words)
2. Describe your production RAG experience
   (500 characters)
3) Will you require sponsorship?`;
    const qs = parseQuestionList(pasted);
    expect(qs.map((q) => q.order)).toEqual([0, 1, 2]);
    expect(qs[0]!.text).toBe('Why do you want to join Northwind? (max 200 words)');
    expect(qs[1]!.text).toBe('Describe your production RAG experience\n   (500 characters)');
    expect(qs[2]!.text).toBe('Will you require sponsorship?');
    for (const q of qs) expect(pasted.slice(q.span.start, q.span.end)).toBe(q.text);
  });

  it('splits unnumbered questions by line when each line is a question', () => {
    const qs = parseQuestionList(
      'Why us?\nWhat is your notice period?\n\nAre you authorized to work in the EU?',
    );
    expect(qs.map((q) => q.text)).toEqual([
      'Why us?',
      'What is your notice period?',
      'Are you authorized to work in the EU?',
    ]);
  });

  it('splits unnumbered prose by blank lines', () => {
    const qs = parseQuestionList(
      'Tell us about a project you are proud of.\nInclude your role.\n\nQ2: Salary expectations',
    );
    expect(qs.map((q) => q.text)).toEqual([
      'Tell us about a project you are proud of.\nInclude your role.',
      'Salary expectations',
    ]);
  });

  it('returns an empty list for blank input', () => {
    expect(parseQuestionList('  \n ')).toEqual([]);
  });
});
