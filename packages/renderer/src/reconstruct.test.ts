import { ResumeStyle, type TemplateId } from '@resume-studio/domain';
import { afterAll, describe, expect, it } from 'vitest';
import { buildDemoResume } from '../../test-fixtures/src';
import { closeRenderer, renderPdf } from './index';
import { allowlistedFont, embeddedFontNames, reconstructDesign } from './reconstruct';

const SLOW = 120_000;

afterAll(async () => {
  await closeRenderer();
});

async function pdfFor(templateId: TemplateId, patch: Partial<ResumeStyle> = {}) {
  const doc = buildDemoResume();
  doc.style = { ...doc.style, templateId, columns: templateId === 'contour' ? 2 : 1, ...patch };
  return { doc, pdf: await renderPdf(doc) };
}

describe('reconstructDesign (deterministic PDF layout hints)', () => {
  it(
    'recovers paper, body size, fonts, accent, heading case and margins of a known single-column design',
    async () => {
      const { doc, pdf } = await pdfFor('ledger', {
        paper: 'Letter',
        fontSizePt: 11,
        accentColor: '#9A4A2A',
        headingCase: 'upper',
        marginsMm: { top: 18, right: 18, bottom: 18, left: 18 },
      });
      const r = await reconstructDesign(pdf.bytes);
      expect(r.profile.page.paper).toBe('Letter');
      expect(r.proposedStyle.paper).toBe('Letter');
      expect(r.proposedStyle.fontSizePt).toBe(11);
      expect(r.proposedStyle.columns).toBe(1);
      expect(r.proposedStyle.headingCase).toBe('upper');
      expect(r.proposedStyle.bodyFont).toBe(doc.style.bodyFont);
      expect(r.proposedStyle.headingFont).toBe(doc.style.headingFont);
      expect(r.proposedStyle.accentColor?.toUpperCase()).toBe('#9A4A2A');
      const m = r.proposedStyle.marginsMm!;
      expect(Math.abs(m.left - 18)).toBeLessThanOrEqual(2);
      expect(Math.abs(m.top - 18)).toBeLessThanOrEqual(3);
      expect(r.proposedStyle.lineHeight).toBeGreaterThan(1.1);
      expect(r.closestTemplate.id).toBe('ledger');
      // The proposed tokens are always valid style values.
      expect(() => ResumeStyle.parse({ ...doc.style, ...r.proposedStyle })).not.toThrow();
    },
    SLOW,
  );

  it(
    'detects the two-column layout and proposes Contour with a parse caution',
    async () => {
      const { pdf } = await pdfFor('contour');
      const r = await reconstructDesign(pdf.bytes);
      expect(r.profile.columns).toBe(2);
      expect(r.closestTemplate.id).toBe('contour');
    },
    SLOW,
  );

  it(
    'does not mistake the single-column templates for two columns',
    async () => {
      for (const t of ['fieldnotes', 'index'] as const) {
        const { pdf } = await pdfFor(t);
        const r = await reconstructDesign(pdf.bytes);
        expect(r.profile.columns, t).toBe(1);
      }
    },
    SLOW,
  );

  it(
    'reports what it could not reconstruct and never claims pixel fidelity',
    async () => {
      const { pdf } = await pdfFor('ledger');
      const r = await reconstructDesign(pdf.bytes);
      expect(r.unsupported.join(' ')).toMatch(/rules|images|shading/i);
      expect(JSON.stringify(r)).not.toMatch(/pixel.perfect|exact match/i);
      expect(r.tokens.every((t) => ['high', 'medium', 'low'].includes(t.confidence))).toBe(true);
    },
    SLOW,
  );

  it('handles a file without selectable text by reporting it, not guessing', async () => {
    // A minimal valid PDF with one empty page.
    const empty =
      '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>endobj\ntrailer<</Root 1 0 R/Size 4>>\n%%EOF';
    const r = await reconstructDesign(new TextEncoder().encode(empty));
    expect(r.proposedStyle).toEqual({});
    expect(r.unsupported.join(' ')).toMatch(/no selectable text/i);
  });
});

describe('font name helpers', () => {
  it(
    'maps embedded names to the allowlist and reads names from a PDF',
    async () => {
      expect(allowlistedFont('SourceSerif4-Bold')).toBe('source-serif-4');
      expect(allowlistedFont('IBMPlexSans-Regular')).toBe('ibm-plex-sans');
      expect(allowlistedFont('Calibri')).toBeNull();
      const { pdf } = await pdfFor('ledger');
      expect(embeddedFontNames(pdf.bytes).join(' ')).toMatch(/SourceSerif4/);
    },
    SLOW,
  );
});
