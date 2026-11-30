import { LetterDocument, ResumeDocument } from '@resume-studio/domain';
import { describe, expect, it } from 'vitest';
import { buildDemoResume, DEMO_CANDIDATE_ID } from '../../test-fixtures/src';
import {
  charCount,
  createEmptyResume,
  createLetterFromResume,
  DRAFT_PROMPT_PREFIX,
  isDraftPrompt,
  wordCount,
} from './index';

describe('createEmptyResume', () => {
  it('creates a schema-valid resume with empty starter sections and no invented content', () => {
    const doc = createEmptyResume(
      DEMO_CANDIDATE_ID,
      { fullName: 'Avery Lindqvist', links: [] },
      { locale: 'en-GB' },
    );
    expect(ResumeDocument.safeParse(doc).success).toBe(true);
    expect(doc.headline).toBeNull();
    expect(doc.summary).toEqual([]);
    expect(doc.sections.map((s) => [s.kind, s.order, s.entries.length])).toEqual([
      ['experience', 0, 0],
      ['projects', 1, 0],
      ['skills', 2, 0],
      ['education', 3, 0],
    ]);
  });

  it('rejects an invalid candidate id', () => {
    expect(() => createEmptyResume('not-a-uuid', { fullName: 'X', links: [] })).toThrow();
  });
});

describe('createLetterFromResume', () => {
  it('creates a schema-valid letter with labelled draft prompts only', () => {
    const resume = buildDemoResume();
    const letter = createLetterFromResume(resume, { company: 'Example Logistics (fictional)' });
    expect(LetterDocument.safeParse(letter).success).toBe(true);
    expect(letter.candidateId).toBe(resume.candidateId);
    expect(letter.sender).toEqual(resume.header);
    expect(letter.recipient).toEqual({ company: 'Example Logistics (fictional)' });
    expect(letter.salutation).toBe('Dear Example Logistics (fictional) hiring team,');
    expect(letter.closing).toBe('Kind regards,');
    expect(letter.signature).toBe('Avery Lindqvist');
    expect(letter.body.length).toBeGreaterThanOrEqual(3);
    expect(letter.body.every((b) => isDraftPrompt(b.text) && b.text.startsWith(DRAFT_PROMPT_PREFIX))).toBe(
      true,
    );
    expect(letter.body.every((b) => b.claimIds.length === 0)).toBe(true);
    expect(new Set(letter.body.map((b) => b.id)).size).toBe(letter.body.length);
    expect(letter.style).toEqual(resume.style);
    expect(letter.style).not.toBe(resume.style);
  });

  it('uses the recipient name when given', () => {
    const letter = createLetterFromResume(buildDemoResume(), {
      recipientName: 'Jordan Example',
      company: 'Example Co',
    });
    expect(letter.salutation).toBe('Dear Jordan Example,');
    expect(letter.recipient).toEqual({ name: 'Jordan Example', company: 'Example Co' });
    expect(createLetterFromResume(buildDemoResume()).salutation).toBe('Dear Hiring Manager,');
  });

  it('isDraftPrompt distinguishes prompts from written text', () => {
    expect(isDraftPrompt('I am applying for the role.')).toBe(false);
  });
});

describe('wordCount / charCount', () => {
  it('counts words ignoring stray punctuation', () => {
    expect(wordCount('')).toBe(0);
    expect(wordCount('   ')).toBe(0);
    expect(wordCount('Hello world')).toBe(2);
    expect(wordCount(' Built  C++ services — state-of-the-art, don’t stop. ')).toBe(6);
    expect(wordCount('**FastAPI** and pgvector')).toBe(3);
    expect(wordCount('line one\nline two\ttab')).toBe(5);
  });

  it('counts characters by code points, UTF-16 units or UTF-8 bytes', () => {
    expect(charCount('abc')).toBe(3);
    expect(charCount('é', 'codepoints')).toBe(1);
    expect(charCount('é', 'utf8_bytes')).toBe(2);
    expect(charCount('🙂', 'codepoints')).toBe(1);
    expect(charCount('🙂', 'utf16')).toBe(2);
    expect(charCount('🙂', 'utf8_bytes')).toBe(4);
    expect(charCount('日本', 'utf8_bytes')).toBe(6);
  });
});
