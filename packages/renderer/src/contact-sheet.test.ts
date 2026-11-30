import { createLetterFromResume, documentHash } from '@resume-studio/documents';
import { extractText, getDocumentProxy } from 'unpdf';
import { afterAll, describe, expect, it } from 'vitest';
import { buildDemoResume } from '../../test-fixtures/src';
import {
  CHECKLIST_NOTICE,
  checklistMarkdown,
  closeRenderer,
  mergePdfs,
  renderChecklistPdf,
  renderPdf,
  renderVariant,
} from './index';

const SLOW = 120_000;

afterAll(async () => {
  await closeRenderer();
});

async function textOf(bytes: Uint8Array): Promise<{ text: string; pages: number }> {
  const pdf = await getDocumentProxy(bytes.slice());
  const { text, totalPages } = await extractText(pdf, { mergePages: true });
  return { text, pages: totalPages };
}

describe('renderVariant (contact sheet entry)', () => {
  it(
    'reports pages, parse recall with denominators and the same HTML the PDF is printed from',
    async () => {
      const doc = buildDemoResume();
      const v = await renderVariant(doc);
      expect(v.html).toContain('class="rs-page"');
      expect(v.html).not.toMatch(/<script/i);
      expect(v.pages).toBeGreaterThanOrEqual(2);
      expect(v.parse.recall).toBeGreaterThanOrEqual(0.98);
      expect(v.parse.expectedTokenCount).toBeGreaterThan(100);
      expect(v.parse.matchedTokenCount).toBeLessThanOrEqual(v.parse.expectedTokenCount);
      expect(v.wordCount).toBeGreaterThan(100);
      expect(v.pageSize.widthMm).toBeCloseTo(210, 0);
      // Style changes leave the word count identical (style never changes content).
      const alt = buildDemoResume();
      alt.style = { ...alt.style, templateId: 'index', fontSizePt: 11 };
      const v2 = await renderVariant(alt);
      expect(v2.wordCount).toBe(v.wordCount);
      expect(v2.contentHash).not.toBe(v.contentHash);
      // No single score field is ever produced.
      expect(JSON.stringify(v)).not.toMatch(/"score"/);
    },
    SLOW,
  );
});

describe('mergePdfs and checklist PDF', () => {
  it(
    'merges resume and letter keeping all text selectable',
    async () => {
      const resume = buildDemoResume();
      const letter = createLetterFromResume(resume, { company: 'Northstar Labs' });
      letter.body = [{ id: 'p1', text: 'I am writing about the platform role.' } as never];
      const a = await renderPdf(resume);
      const b = await renderPdf(letter);
      const merged = await mergePdfs([a.bytes, b.bytes], 'Packet');
      expect(merged.pages).toBe(a.pages + b.pages);
      const { text, pages } = await textOf(merged.bytes);
      expect(pages).toBe(merged.pages);
      expect(text).toContain('Avery Lindqvist');
      expect(text).toContain('I am writing about the platform role.');
      const raw = new TextDecoder('latin1').decode(merged.bytes);
      expect(raw).not.toMatch(/pdf-lib/i);
      expect(raw).not.toContain(resume.candidateId);
      expect(documentHash(resume)).toBeTruthy();
    },
    SLOW,
  );

  it(
    'renders the internal checklist as Markdown and PDF with an internal-only notice',
    async () => {
      const c = {
        title: 'Packet checklist: Northstar Labs',
        sections: [
          {
            heading: 'Approvals',
            items: [
              { text: 'Resume approved at v3', state: 'ok' as const },
              { text: 'Sponsorship answer needs your confirmation', state: 'blocked' as const },
              { text: 'Mark as applied after you submit it yourself', state: 'todo' as const },
            ],
          },
        ],
      };
      const md = checklistMarkdown(c);
      expect(md).toContain(CHECKLIST_NOTICE);
      expect(md).toContain('[x] Resume approved at v3');
      expect(md).toContain('[!] Sponsorship answer needs your confirmation');
      const pdf = await renderChecklistPdf(c);
      const { text } = await textOf(pdf);
      expect(text).toContain('INTERNAL');
      expect(text).toContain('Sponsorship answer needs your confirmation');
    },
    SLOW,
  );

  it(
    'escapes markup in checklist items',
    async () => {
      const pdf = await renderChecklistPdf({
        title: 'T',
        sections: [{ heading: '<b>H</b>', items: [{ text: '<script>alert(1)</script>' }] }],
      });
      const { text } = await textOf(pdf);
      expect(text).toContain('<script>alert(1)</script>');
    },
    SLOW,
  );
});
