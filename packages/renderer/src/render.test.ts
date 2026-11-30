import type { LetterDocument, ResumeDocument } from '@resume-studio/domain';
import { getMeta } from 'unpdf';
import { afterAll, describe, expect, it } from 'vitest';
import { buildDemoResume } from '../../test-fixtures/src';
import { closeRenderer, contentHash, paginate, renderDocx, renderPdf, verifyArtifact } from './index';

const SLOW = 120_000;

afterAll(async () => {
  await closeRenderer();
});

/** A deliberately long fixture: the experience section repeated with fresh ids (~4 pages). */
function buildLongResume(): ResumeDocument {
  const doc = buildDemoResume();
  const exp = doc.sections[0]!;
  const extra = [1, 2, 3].flatMap((round) =>
    exp.entries.map((e) => ({
      ...e,
      id: `${e.id}-r${round}`,
      bullets: e.bullets.map((b) => ({ ...b, id: `${b.id}-r${round}` })),
    })),
  );
  exp.entries = [...exp.entries, ...extra];
  return doc;
}

describe('paginate', () => {
  it(
    'lays the demo fixture out on fixed pages with a block map in millimetres',
    async () => {
      const r = await paginate(buildDemoResume());
      expect(r.pages).toBeGreaterThanOrEqual(1);
      expect(r.pages).toBeLessThanOrEqual(3);
      expect(r.overflow).toEqual([]);
      expect(r.html).not.toMatch(/<script/i);
      expect((r.html.match(/class="rs-page"/g) ?? []).length).toBe(r.pages);
      const head = r.blockMap.find((b) => b.blockId === 'header')!;
      expect(head.page).toBe(1);
      expect(head.x).toBeCloseTo(16, 0);
      expect(head.y).toBeCloseTo(16, 0);
      for (const b of r.blockMap) {
        expect(b.y + b.h).toBeLessThanOrEqual(297 - 16 + 0.5);
      }
    },
    SLOW,
  );

  it(
    'is deterministic: same document gives same hash, pages and block map',
    async () => {
      const a = await paginate(buildDemoResume());
      const b = await paginate(buildDemoResume());
      expect(contentHash(buildDemoResume())).toBe(contentHash(buildDemoResume()));
      expect(b.pages).toBe(a.pages);
      expect(b.blockMap).toEqual(a.blockMap);
      expect(b.html).toBe(a.html);
    },
    SLOW,
  );

  it(
    'paginates a long 4-page fixture without clipping or overflow',
    async () => {
      const r = await paginate(buildLongResume());
      expect(r.pages).toBeGreaterThanOrEqual(3);
      expect(r.overflow).toEqual([]);
      // an entry header is never the last block on a page (kept with its first bullet)
      const byPage = new Map<number, string[]>();
      for (const b of r.blockMap) byPage.set(b.page, [...(byPage.get(b.page) ?? []), b.blockId]);
      for (const ids of byPage.values()) {
        const last = ids[ids.length - 1]!;
        expect(last.startsWith('entry:') || last.startsWith('section:')).toBe(false);
      }
    },
    SLOW,
  );

  it(
    'reports a block taller than the page as overflow',
    async () => {
      const doc = buildDemoResume();
      doc.summary[0]!.text = 'word '.repeat(800);
      doc.style = { ...doc.style, fontSizePt: 14, lineHeight: 1.8 };
      const r = await paginate(doc);
      expect(r.overflow.map((o) => o.blockId)).toContain(doc.summary[0]!.id);
    },
    SLOW,
  );

  it(
    'warns that the two-column Contour template may change reading order',
    async () => {
      const doc = buildDemoResume();
      doc.style = { ...doc.style, templateId: 'contour', columns: 2 };
      const r = await paginate(doc);
      expect(r.warnings.join(' ')).toMatch(/column/i);
      expect(r.overflow).toEqual([]);
    },
    SLOW,
  );
});

describe('PDF export and verification', () => {
  it(
    'renders the demo fixture to a PDF that passes the local parsing check',
    async () => {
      const doc = buildDemoResume();
      const pdf = await renderPdf(doc);
      expect(new TextDecoder('latin1').decode(pdf.bytes.slice(0, 5))).toBe('%PDF-');
      expect(pdf.contentHash).toBe(contentHash(doc));
      const report = await verifyArtifact(doc, { kind: 'pdf', bytes: pdf.bytes, layout: pdf });
      expect(report.criticalMissing).toEqual([]);
      expect(report.recall).toBeGreaterThanOrEqual(0.98);
      expect(report.status).toBe('pass');
      expect(report.pageCount).toBe(pdf.pages);
      expect(report.artifactChecksum).toMatch(/^[0-9a-f]{64}$/);
      expect(report.disclaimer).toMatch(/not .*ATS/i);
      expect(report.extractedText).toContain('Avery Lindqvist');
      const text = new TextDecoder('latin1').decode(pdf.bytes);
      expect(text).not.toContain(doc.candidateId);
    },
    SLOW,
  );

  it(
    'every template exports a passing (or warning-only) PDF',
    async () => {
      for (const templateId of ['ledger', 'fieldnotes', 'index', 'contour'] as const) {
        const doc = buildDemoResume();
        doc.style = { ...doc.style, templateId, columns: templateId === 'contour' ? 2 : 1 };
        const pdf = await renderPdf(doc);
        const report = await verifyArtifact(doc, { kind: 'pdf', bytes: pdf.bytes, layout: pdf });
        expect(report.criticalMissing, templateId).toEqual([]);
        expect(report.recall, templateId).toBeGreaterThanOrEqual(0.98);
        if (templateId === 'contour') {
          expect(report.status).toBe('warn');
          expect([...report.orderWarnings, ...report.warnings].join(' ')).toMatch(/order|column/i);
        } else {
          expect(report.status, `${templateId}: ${report.warnings.join('; ')}`).toBe('pass');
        }
      }
    },
    SLOW * 2,
  );

  it(
    'the long fixture PDF passes with at least three pages',
    async () => {
      const doc = buildLongResume();
      const pdf = await renderPdf(doc);
      expect(pdf.pages).toBeGreaterThanOrEqual(3);
      const report = await verifyArtifact(doc, { kind: 'pdf', bytes: pdf.bytes, layout: pdf });
      expect(report.pageCount).toBe(pdf.pages);
      expect(report.overflow).toEqual([]);
      expect(report.status).toBe('pass');
    },
    SLOW,
  );

  it(
    'fails verification when the artifact does not contain the document',
    async () => {
      const doc = buildDemoResume();
      const other = buildDemoResume();
      other.header.fullName = 'Someone Else';
      other.sections = other.sections.slice(2);
      const pdf = await renderPdf(other);
      const report = await verifyArtifact(doc, { kind: 'pdf', bytes: pdf.bytes, layout: pdf });
      expect(report.status).toBe('fail');
      expect(report.criticalMissing.length).toBeGreaterThan(0);
    },
    SLOW,
  );
});

describe('DOCX export and verification', () => {
  it(
    'renders a semantic DOCX that passes the local parsing check',
    async () => {
      const doc = buildDemoResume();
      const docx = await renderDocx(doc);
      expect(docx.bytes[0]).toBe(0x50); // PK zip
      expect(docx.warnings.join(' ')).toMatch(/font/i);
      const report = await verifyArtifact(doc, { kind: 'docx', bytes: docx.bytes });
      expect(report.criticalMissing).toEqual([]);
      expect(report.recall).toBeGreaterThanOrEqual(0.98);
      expect(report.status).toBe('pass');
    },
    SLOW,
  );

  it(
    'flattens Contour to one column with a fidelity warning',
    async () => {
      const doc = buildDemoResume();
      doc.style = { ...doc.style, templateId: 'contour', columns: 2 };
      const docx = await renderDocx(doc);
      expect(docx.warnings.join(' ')).toMatch(/single column/i);
    },
    SLOW,
  );
});

describe('cover letter, metadata and non-ASCII text', () => {
  function buildLetter(): LetterDocument {
    const resume = buildDemoResume();
    return {
      schemaVersion: 1,
      kind: 'letter',
      candidateId: resume.candidateId,
      locale: 'en-GB',
      sender: resume.header,
      recipient: {
        name: 'Hiring team',
        company: 'Harbourline Freight (fictional)',
        address: '1 Quay Street\nBristol',
      },
      date: '30 November 2026',
      salutation: 'Dear hiring team,',
      body: [
        'I am applying for the Senior AI Engineer role. For the last two years I have built retrieval systems and evaluation harnesses behind production FastAPI services.',
        'At Harbourline I designed a document question-answering service over shipping contracts and introduced an offline evaluation harness that runs in CI.',
        'I would welcome the chance to discuss how this experience fits your team.',
      ].map((text, i) => ({
        id: `p${i + 1}`,
        kind: 'paragraph' as const,
        text,
        claimIds: [],
        requirementIds: [],
        locked: false,
      })),
      closing: 'Kind regards,',
      signature: 'Avery Lindqvist',
      style: { ...resume.style },
    };
  }

  it(
    'renders a cover letter PDF and DOCX that pass verification',
    async () => {
      const letter = buildLetter();
      const pdf = await renderPdf(letter);
      expect(pdf.pages).toBe(1);
      const report = await verifyArtifact(letter, { kind: 'pdf', bytes: pdf.bytes, layout: pdf });
      expect(report.criticalMissing).toEqual([]);
      expect(report.status).toBe('pass');
      const docx = await renderDocx(letter);
      const docxReport = await verifyArtifact(letter, { kind: 'docx', bytes: docx.bytes });
      expect(docxReport.status).toBe('pass');
    },
    SLOW,
  );

  it(
    'sets a neutral title, no author, and keeps byte-identical output for identical input',
    async () => {
      const doc = buildDemoResume();
      const a = await renderPdf(doc);
      const b = await renderPdf(doc);
      const meta = await getMeta(a.bytes.slice());
      expect(meta.info.Title).toBe('Avery Lindqvist — Resume');
      expect(meta.info.Author ?? '').toBe('');
      expect(Buffer.from(a.bytes).equals(Buffer.from(b.bytes))).toBe(true);
    },
    SLOW,
  );

  it(
    'embeds Latin Extended glyphs and verifies a non-ASCII name',
    async () => {
      const doc = buildDemoResume();
      doc.header.fullName = 'Zoë Łukasiewicz-Ørsted';
      doc.sections[0]!.entries[0]!.bullets[0]!.text =
        'Coordinated a café pricing pilot in Malmö and Kraków with naïve-Bayes baselines.';
      const pdf = await renderPdf(doc);
      const report = await verifyArtifact(doc, { kind: 'pdf', bytes: pdf.bytes, layout: pdf });
      expect(report.criticalMissing).toEqual([]);
      expect(report.status).toBe('pass');
    },
    SLOW,
  );
});
