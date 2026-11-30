import { describe, expect, it } from 'vitest';
import {
  type ClaimDraft,
  detectUploadType,
  extractFromText,
  normalizeText,
  parseDateRange,
  parseGithubUrl,
  slugKey,
} from './evidence-extract';

const SAMPLE = `Avery Lindqvist
avery@example.org | https://github.com/avery-demo | linkedin.com/in/avery-demo

Experience
Senior Backend Engineer, Harbourline Systems  Jan 2020 - Mar 2023
- Built a Go service handling 12,000 requests per second
- Maintained the on-call rotation for the billing API
Quarry Labs | Software Engineer | 2017 – 2019
- Wrote internal tooling

Education
BSc Computer Science, Northfield University, 2016

Certifications
Cloud Practitioner - Example Cloud Academy, 2021

Skills
Languages: Python, Go, SQL
Tools: PostgreSQL, Docker, Kafka

Languages
English (native), French (B2)
`;

function byPredicate(claims: ClaimDraft[], p: string) {
  return claims.filter((c) => c.predicate === p);
}

describe('normalizeText', () => {
  it('normalises newlines, strips control characters and NFC-composes', () => {
    expect(normalizeText('a\r\nb\rc\u0000d e')).toBe('a\nb\ncd e');
    expect(normalizeText('é')).toBe('é');
  });
});

describe('slugKey', () => {
  it('drops legal suffixes and diacritics', () => {
    expect(slugKey('Harbourline Systems Ltd.')).toBe('harbourline-systems');
    expect(slugKey('Café Étude GmbH')).toBe('cafe-etude');
  });
});

describe('parseDateRange', () => {
  it('parses month ranges, year ranges and present', () => {
    expect(parseDateRange('Jan 2020 - Mar 2023')).toMatchObject({
      start: '2020-01',
      end: '2023-03',
      current: false,
    });
    expect(parseDateRange('2017 – 2019')).toMatchObject({ start: '2017', end: '2019' });
    expect(parseDateRange('03/2021 — Present')).toMatchObject({ start: '2021-03', end: null, current: true });
    expect(parseDateRange('no dates here')).toBeNull();
  });
});

describe('extractFromText', () => {
  const out = extractFromText(normalizeText(SAMPLE));
  const text = normalizeText(SAMPLE);

  it('labels the result as heuristic and links every claim to an exact span', () => {
    expect(out.method).toBe('heuristic');
    expect(out.claims.length).toBeGreaterThan(10);
    for (const c of out.claims) {
      const s = out.spans[c.span]!;
      expect(s).toBeDefined();
      expect(s.end).toBeGreaterThan(s.start);
      expect(text.slice(s.start, s.end).length).toBe(s.end - s.start);
    }
  });

  it('extracts title, organisation and dates from role lines', () => {
    const title = byPredicate(out.claims, 'held_title').find((c) => c.valueText.includes('Harbourline'))!;
    expect(title.value).toMatchObject({
      title: 'Senior Backend Engineer',
      organization: 'Harbourline Systems',
    });
    const emp = byPredicate(out.claims, 'employed_at').find((c) => c.entityKey.includes('harbourline'))!;
    expect(emp.value).toMatchObject({ start: '2020-01', end: '2023-03', current: false });
    expect(text.slice(out.spans[emp.span]!.start, out.spans[emp.span]!.end)).toContain('Jan 2020 - Mar 2023');
  });

  it('handles org-first role lines by title keyword', () => {
    const t = byPredicate(out.claims, 'held_title').find((c) => c.valueText.includes('Quarry'))!;
    expect(t.value).toMatchObject({ title: 'Software Engineer', organization: 'Quarry Labs' });
  });

  it('attaches bullets to the role and flags metric bullets as achievements', () => {
    const ach = byPredicate(out.claims, 'achieved');
    expect(
      ach.some((c) => c.valueText.includes('12,000 requests') && c.entityKey.includes('harbourline')),
    ).toBe(true);
    expect(
      byPredicate(out.claims, 'responsible_for').some((c) => c.valueText.includes('on-call rotation')),
    ).toBe(true);
    const c = ach[0]!;
    expect(text.slice(out.spans[c.span]!.start, out.spans[c.span]!.end)).toBe(c.valueText);
  });

  it('extracts skills with exact term offsets, education, certifications, languages and links', () => {
    const skills = byPredicate(out.claims, 'used_skill');
    const py = skills.find((c) => c.value.skill === 'Python')!;
    expect(py).toBeDefined();
    const ps = out.spans[py.span]!;
    expect(text.slice(ps.start, ps.end)).toBe('Python');
    expect(skills.some((c) => c.value.skill === 'PostgreSQL')).toBe(true);
    const edu = byPredicate(out.claims, 'earned_degree')[0]!;
    expect(edu.value).toMatchObject({ institution: 'Northfield University', year: '2016' });
    expect(byPredicate(out.claims, 'holds_certification')[0]!.value).toMatchObject({
      name: 'Cloud Practitioner',
      year: '2021',
    });
    expect(byPredicate(out.claims, 'speaks_language').map((c) => c.value.language)).toEqual([
      'English',
      'French',
    ]);
    const links = byPredicate(out.claims, 'contact_detail').map((c) => c.value.value ?? c.value.url);
    expect(links).toContain('https://github.com/avery-demo');
    expect(links).toContain('https://linkedin.com/in/avery-demo');
    expect(links).toContain('avery@example.org');
  });

  it('never invents: a text without clear facts yields no claims', () => {
    const none = extractFromText('I like long walks and I am passionate about excellence.');
    expect(none.claims).toEqual([]);
  });

  it('reads LinkedIn-style three-line roles (title, company, dates)', () => {
    const li = normalizeText(
      `Experience\nStaff Engineer\nHarbourline Systems · Full-time\nFeb 2021 - Present · 3 yrs\nLondon\n`,
    );
    const r = extractFromText(li);
    const t = byPredicate(r.claims, 'held_title')[0]!;
    expect(t.value).toMatchObject({ title: 'Staff Engineer', organization: 'Harbourline Systems' });
    expect(byPredicate(r.claims, 'employed_at')[0]!.value).toMatchObject({
      start: '2021-02',
      end: null,
      current: true,
    });
  });
});

describe('detectUploadType', () => {
  const enc = (s: string) => new TextEncoder().encode(s);
  it('accepts pdf/docx/txt/md by magic bytes and extension', () => {
    expect(detectUploadType('cv.pdf', enc('%PDF-1.7\n...'))).toMatchObject({ type: 'pdf' });
    expect(detectUploadType('notes.md', enc('# hello'))).toMatchObject({ type: 'md' });
    expect(detectUploadType('notes.TXT', enc('hello'))).toMatchObject({ type: 'txt' });
  });
  it('rejects mismatches, executables, macro-enabled and binary-as-text', () => {
    expect(() => detectUploadType('cv.pdf', enc('hello world'))).toThrow(/pdf/i);
    expect(() => detectUploadType('cv.exe', enc('MZ\u0090'))).toThrow();
    expect(() => detectUploadType('cv.docm', new Uint8Array([0x50, 0x4b, 3, 4]))).toThrow();
    expect(() => detectUploadType('notes.txt', new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0]))).toThrow();
    expect(() => detectUploadType('notes.txt', new Uint8Array([104, 0, 105]))).toThrow();
    expect(() => detectUploadType('cv.docx', enc('not a zip'))).toThrow();
  });
});

describe('parseGithubUrl', () => {
  it('accepts only github.com owner/repo URLs', () => {
    expect(parseGithubUrl('https://github.com/octo/demo-repo')).toEqual({
      owner: 'octo',
      repo: 'demo-repo',
      ref: undefined,
    });
    expect(parseGithubUrl('https://github.com/octo/demo.git/')).toMatchObject({ repo: 'demo' });
    expect(parseGithubUrl('https://github.com/octo/demo/tree/main/src')).toMatchObject({ ref: 'main' });
    expect(() => parseGithubUrl('https://evil.example/octo/demo')).toThrow();
    expect(() => parseGithubUrl('https://github.com/octo')).toThrow();
    expect(() => parseGithubUrl('http://github.com/a/b')).toThrow();
  });
});
