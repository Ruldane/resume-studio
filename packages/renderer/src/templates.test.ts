import { designParseWarnings, TEMPLATE_CATALOG, templateStyle } from '@resume-studio/documents';
import { afterAll, describe, expect, it } from 'vitest';
import { buildDemoResume } from '../../test-fixtures/src';
import { closeRenderer, renderDocx, renderPdf, verifyArtifact } from './index';

const SLOW = 180_000;

afterAll(async () => {
  await closeRenderer();
});

/** PDF/DOCX parity for every SPEC 13.1 template on the two-page fixture (A15, A16). */
describe.each(TEMPLATE_CATALOG)('template $id: PDF and DOCX parity', (tpl) => {
  it(
    'exports a verified PDF and DOCX with the same critical content',
    async () => {
      const doc = buildDemoResume();
      doc.style = templateStyle(doc.style, tpl.id);

      const pdf = await renderPdf(doc);
      expect(pdf.pages).toBeGreaterThanOrEqual(2);
      expect(pdf.overflow).toEqual([]);
      const pdfReport = await verifyArtifact(doc, { kind: 'pdf', bytes: pdf.bytes, layout: pdf });
      expect(pdfReport.criticalMissing).toEqual([]);
      expect(pdfReport.recall).toBeGreaterThanOrEqual(0.98);
      expect(pdfReport.extractedText).toContain(doc.header.fullName);

      const docx = await renderDocx(doc);
      const docxReport = await verifyArtifact(doc, { kind: 'docx', bytes: docx.bytes });
      expect(docxReport.criticalMissing).toEqual([]);
      expect(docxReport.recall).toBeGreaterThanOrEqual(0.98);
      expect(docxReport.status).not.toBe('fail');

      if (tpl.singleColumn) {
        expect(pdfReport.orderWarnings, 'single-column reading order').toEqual([]);
        expect(pdfReport.status, pdfReport.warnings.join('; ')).toBe('pass');
        expect(designParseWarnings(doc.style).join(' ')).not.toMatch(/two-column/i);
      } else {
        // The unsupported-layout warning is surfaced both by the design check and the export check.
        expect(designParseWarnings(doc.style).join(' ')).toMatch(/two-column/i);
        expect(pdfReport.status).toBe('warn');
        expect(docx.warnings.join(' ')).toMatch(/single column/i);
      }
    },
    SLOW,
  );
});
