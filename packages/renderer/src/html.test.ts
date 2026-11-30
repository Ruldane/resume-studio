import type { ResumeDocument, TemplateId } from '@resume-studio/domain';
import { describe, expect, it } from 'vitest';
import { buildDemoResume } from '../../test-fixtures/src';
import { buildDocumentHtml, expectedText, formatDateRange, formatPartialDate } from './index';

const TEMPLATES: TemplateId[] = ['ledger', 'fieldnotes', 'index', 'contour'];

function withTemplate(doc: ResumeDocument, templateId: TemplateId): ResumeDocument {
  return { ...doc, style: { ...doc.style, templateId } };
}

/** Text content of an HTML string with tags and the <style> element removed. */
function visibleText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/g, ' ')
    .replace(/<title>[\s\S]*?<\/title>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');
}

describe('date formatting honours precision', () => {
  it('keeps a year-only date as a year', () => {
    expect(formatPartialDate({ precision: 'year', year: 2023 }, 'en-GB')).toBe('2023');
  });
  it('formats month precision as an abbreviated month', () => {
    expect(formatPartialDate({ precision: 'month', year: 2021, month: 3 }, 'en-US')).toBe('Mar 2021');
  });
  it('orders day precision by locale', () => {
    expect(formatPartialDate({ precision: 'day', year: 2021, month: 3, day: 5 }, 'en-GB')).toBe('5 Mar 2021');
    expect(formatPartialDate({ precision: 'day', year: 2021, month: 3, day: 5 }, 'en-US')).toBe(
      'Mar 5, 2021',
    );
  });
  it('never invents an unknown date', () => {
    expect(formatPartialDate({ precision: 'unknown' }, 'en-GB')).toBeUndefined();
  });
  it('renders an open range as Present and collapses identical ends', () => {
    expect(formatDateRange({ precision: 'month', year: 2021, month: 3 }, null, 'en-GB')).toBe(
      'Mar 2021 – Present',
    );
    expect(
      formatDateRange({ precision: 'year', year: 2024 }, { precision: 'year', year: 2024 }, 'en-GB'),
    ).toBe('2024');
    expect(formatDateRange({ precision: 'year', year: 2022 }, undefined, 'en-GB')).toBe('2022');
  });
});

describe('buildDocumentHtml', () => {
  it('escapes script injection in bullets and drops javascript: links', () => {
    const doc = buildDemoResume();
    const first = doc.sections[0]!.entries[0]!;
    first.bullets[0]!.text = 'Shipped <script>alert(1)</script> and [click](javascript:alert(2)) safely';
    doc.header.links.push({ label: 'evil', url: 'javascript:alert(3)' });
    const html = buildDocumentHtml(doc);
    expect(html).not.toContain('<script');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toMatch(/href="javascript:/i);
    expect(html).not.toMatch(/href="[^"]*alert\(3\)/);
  });

  it('never emits claim ids, requirement ids or the candidate id', () => {
    const doc = buildDemoResume();
    const claimId = '11111111-1111-4111-8111-111111111111';
    const reqId = '22222222-2222-4222-8222-222222222222';
    doc.sections[0]!.entries[0]!.bullets[0]!.claimIds = [claimId];
    doc.sections[0]!.entries[0]!.bullets[0]!.requirementIds = [reqId];
    doc.sections[0]!.entries[0]!.claimIds = [claimId];
    for (const t of TEMPLATES) {
      const html = buildDocumentHtml(withTemplate(doc, t));
      expect(html).not.toContain(claimId);
      expect(html).not.toContain(reqId);
      expect(html).not.toContain(doc.candidateId);
    }
  });

  it('is static: no scripts, no remote resources, editor mapping attributes present', () => {
    const html = buildDocumentHtml(buildDemoResume());
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/(src|href)="\/\//);
    expect(html).not.toMatch(/url\((?!data:)/);
    expect(html).toContain('data-block-id="blk-002"');
    expect(html).toContain('data-entry-id="exp-harbourline"');
    expect(html).toContain('data-section-id="sec-experience"');
    expect(html).toContain('<title>Avery Lindqvist — Resume</title>');
  });

  it.each(TEMPLATES)('template %s renders all critical content of the demo fixture', (t) => {
    const doc = withTemplate(buildDemoResume(), t);
    const html = buildDocumentHtml(doc);
    expect(html).toContain(`rs-tpl-${t}`);
    const text = visibleText(html);
    for (const needle of [
      'Avery Lindqvist',
      'avery.lindqvist@example.com',
      '+44 20 7946 0000',
      'Senior Backend Engineer',
      'Harbourline Freight (fictional)',
      'Mar 2021 – Present',
      'Selected projects',
      'github.com/avery-demo/quarry',
      'English (native)',
      'AWS Certified Developer – Associate',
    ]) {
      expect(text).toContain(needle);
    }
    // contact info is body text, never in a header/footer element of the page
    expect(html).not.toMatch(/<footer[^>]*>[^<]*avery\.lindqvist/);
  });

  it('does not render hidden sections', () => {
    const doc = buildDemoResume();
    doc.sections[5]!.hidden = true;
    expect(visibleText(buildDocumentHtml(doc))).not.toContain('Swedish');
  });

  it('renders a coordinated cover letter layout', () => {
    const resume = buildDemoResume();
    const html = buildDocumentHtml({
      schemaVersion: 1,
      kind: 'letter',
      candidateId: resume.candidateId,
      locale: 'en-GB',
      sender: resume.header,
      recipient: { name: 'Hiring team', company: 'Harbourline Freight (fictional)' },
      date: '30 November 2026',
      salutation: 'Dear hiring team,',
      body: [
        {
          id: 'p1',
          kind: 'paragraph',
          text: 'I am applying for the **Senior AI Engineer** role.',
          claimIds: [],
          requirementIds: [],
          locked: false,
        },
      ],
      closing: 'Kind regards,',
      signature: 'Avery Lindqvist',
      style: resume.style,
    });
    expect(html).toContain('rs-letter');
    expect(html).toContain('<strong>Senior AI Engineer</strong>');
    expect(html).toContain('<title>Avery Lindqvist — Cover letter</title>');
  });
});

describe('expectedText', () => {
  it('is independent of style and template (A15: content unchanged)', () => {
    const base = expectedText(buildDemoResume());
    for (const t of TEMPLATES) {
      const doc = withTemplate(buildDemoResume(), t);
      doc.style = {
        ...doc.style,
        fontSizePt: 11.5,
        headingCase: 'small-caps',
        accentColor: '#9A4A2A',
        paper: 'Letter',
      };
      expect(expectedText(doc)).toEqual(base);
    }
  });

  it('lists critical fields: name, contact, headings, titles, organisations, dates, bullet openings', () => {
    const { criticalFields, tokens } = expectedText(buildDemoResume());
    const labels = criticalFields.map((f) => f.label);
    expect(labels).toContain('Full name');
    expect(labels).toContain('Email');
    expect(labels).toContain('Phone');
    expect(criticalFields).toContainEqual(
      expect.objectContaining({ label: 'Section heading', text: 'Experience' }),
    );
    expect(criticalFields).toContainEqual(expect.objectContaining({ text: 'Senior Backend Engineer' }));
    expect(criticalFields).toContainEqual(expect.objectContaining({ text: 'Mar 2021 – Present' }));
    const bullet = criticalFields.find((f) => f.label.startsWith('Bullet'));
    expect(bullet!.text.split(' ').length).toBeLessThanOrEqual(8);
    expect(tokens.length).toBeGreaterThan(300);
    expect(tokens).toContain('fastapi');
  });
});
