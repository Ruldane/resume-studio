import type { LetterDocument, ResumeDocument, ResumeStyle } from '@resume-studio/domain';
import { type InlineNode, parseInline } from '@resume-studio/domain';
import {
  AlignmentType,
  BorderStyle,
  convertMillimetersToTwip,
  Document,
  ExternalHyperlink,
  Footer,
  HeadingLevel,
  LevelFormat,
  Packer,
  PageNumber,
  Paragraph,
  type ParagraphChild,
  TabStopType,
  TextRun,
} from 'docx';
import { FONT_INFO } from './fonts';
import { PAPER_MM } from './geometry';
import { contentHash } from './hash';
import { RENDERER_VERSION } from './version';
import {
  type ContactPart,
  documentTitle,
  docView,
  type EntryView,
  type LetterView,
  type ResumeView,
} from './view';

export interface DocxResult {
  bytes: Uint8Array;
  /** Visual-fidelity differences from the PDF/HTML rendering. */
  warnings: string[];
  rendererVersion: string;
  contentHash: string;
}

const INK = '1B2120';
const MUTED = '4A5452';
const RULE = 'C3C9C5';
const tw = (mm: number) => Math.round(convertMillimetersToTwip(mm));

interface Fmt {
  bold?: boolean;
  italics?: boolean;
}

function inlineRuns(nodes: InlineNode[], fmt: Fmt = {}): ParagraphChild[] {
  const out: ParagraphChild[] = [];
  for (const n of nodes) {
    if (n.type === 'text') out.push(new TextRun({ text: n.text, ...fmt }));
    else if (n.type === 'bold') out.push(...inlineRuns(n.children, { ...fmt, bold: true }));
    else if (n.type === 'italic') out.push(...inlineRuns(n.children, { ...fmt, italics: true }));
    else out.push(new ExternalHyperlink({ link: n.href, children: hyperlinkRuns(n.children, fmt) }));
  }
  return out;
}

function hyperlinkRuns(nodes: InlineNode[], fmt: Fmt = {}): TextRun[] {
  return nodes.flatMap((n) => {
    if (n.type === 'text') return [new TextRun({ text: n.text, style: 'Hyperlink', ...fmt })];
    if (n.type === 'bold') return hyperlinkRuns(n.children, { ...fmt, bold: true });
    if (n.type === 'italic') return hyperlinkRuns(n.children, { ...fmt, italics: true });
    return hyperlinkRuns(n.children, fmt);
  });
}

function rich(src: string): ParagraphChild[] {
  return inlineRuns(parseInline(src));
}

function linkRun(text: string, href: string | undefined, fmt: Fmt = {}): ParagraphChild {
  return href
    ? new ExternalHyperlink({ link: href, children: [new TextRun({ text, style: 'Hyperlink', ...fmt })] })
    : new TextRun({ text, ...fmt });
}

function contactParagraph(
  parts: ContactPart[],
  align: (typeof AlignmentType)[keyof typeof AlignmentType],
): Paragraph {
  const children: ParagraphChild[] = [];
  parts.forEach((p, i) => {
    if (i > 0) children.push(new TextRun({ text: ' · ', color: MUTED }));
    children.push(linkRun(p.text, p.kind === 'link' || p.kind === 'email' ? p.href : undefined));
  });
  return new Paragraph({ style: 'ContactLine', alignment: align, children });
}

function entryParagraphs(e: EntryView, contentWidthTw: number): Paragraph[] {
  const out: Paragraph[] = [];
  const hasBody = e.description.length + e.bullets.length > 0 || !!e.items;
  if (e.showHead) {
    out.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_2,
        keepNext: hasBody,
        tabStops: [{ type: TabStopType.RIGHT, position: contentWidthTw }],
        children: [
          new TextRun({ text: e.title }),
          ...(e.dates ? [new TextRun({ text: `\t${e.dates}`, bold: false, color: MUTED })] : []),
        ],
      }),
    );
    const meta = [e.organization, e.location].filter(Boolean).join(' · ');
    if (meta)
      out.push(
        new Paragraph({ style: 'EntryMeta', keepNext: hasBody, children: [new TextRun({ text: meta })] }),
      );
    if (e.subtitle)
      out.push(
        new Paragraph({
          style: 'EntryMeta',
          keepNext: hasBody,
          children: [new TextRun({ text: e.subtitle })],
        }),
      );
    if (e.link) out.push(new Paragraph({ keepNext: hasBody, children: [linkRun(e.link.text, e.link.href)] }));
  }
  for (const d of e.description) out.push(new Paragraph({ spacing: { before: 40 }, children: rich(d.text) }));
  if (e.items) {
    out.push(
      new Paragraph({
        spacing: { before: 60 },
        children: [
          ...(e.items.label ? [new TextRun({ text: `${e.items.label}: `, bold: true })] : []),
          new TextRun({ text: e.items.text }),
        ],
      }),
    );
  }
  for (const b of e.bullets) {
    out.push(
      new Paragraph({
        numbering: { reference: 'rs-bullets', level: 0 },
        spacing: { before: 30 },
        children: rich(b.text),
      }),
    );
  }
  return out;
}

function resumeBody(v: ResumeView, style: ResumeStyle, contentWidthTw: number): Paragraph[] {
  const align = style.headerAlign === 'center' ? AlignmentType.CENTER : AlignmentType.LEFT;
  const out: Paragraph[] = [
    new Paragraph({
      heading: HeadingLevel.TITLE,
      alignment: align,
      children: [new TextRun({ text: v.name })],
    }),
  ];
  if (v.headline)
    out.push(new Paragraph({ style: 'Headline', alignment: align, children: rich(v.headline.text) }));
  if (v.contact.length) out.push(contactParagraph(v.contact, align));
  for (const p of v.summary) out.push(new Paragraph({ spacing: { before: 80 }, children: rich(p.text) }));
  for (const s of v.sections) {
    out.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun({ text: s.label })] }));
    for (const e of s.entries) out.push(...entryParagraphs(e, contentWidthTw));
  }
  return out;
}

function letterBody(v: LetterView, style: ResumeStyle): Paragraph[] {
  const align = style.headerAlign === 'center' ? AlignmentType.CENTER : AlignmentType.LEFT;
  const out: Paragraph[] = [
    new Paragraph({
      heading: HeadingLevel.TITLE,
      alignment: align,
      children: [new TextRun({ text: v.name })],
    }),
  ];
  if (v.contact.length) out.push(contactParagraph(v.contact, align));
  if (v.date)
    out.push(new Paragraph({ spacing: { before: tw(9) }, children: [new TextRun({ text: v.date })] }));
  v.recipient.forEach((line, i) => {
    out.push(
      new Paragraph({ spacing: { before: i === 0 ? tw(5) : 0 }, children: [new TextRun({ text: line })] }),
    );
  });
  if (v.salutation)
    out.push(
      new Paragraph({
        spacing: { before: tw(7) },
        keepNext: true,
        children: [new TextRun({ text: v.salutation })],
      }),
    );
  for (const p of v.body) out.push(new Paragraph({ spacing: { before: tw(3.2) }, children: rich(p.text) }));
  if (v.closing)
    out.push(
      new Paragraph({
        spacing: { before: tw(6) },
        keepNext: true,
        children: [new TextRun({ text: v.closing })],
      }),
    );
  if (v.signature)
    out.push(
      new Paragraph({
        spacing: { before: tw(9) },
        children: [new TextRun({ text: v.signature, bold: true })],
      }),
    );
  return out;
}

/**
 * Structured DOCX: Title / Heading 1 / Heading 2 styles, real numbered-bullet lists, hyperlinks, page size and
 * margins from the style tokens, fonts referenced by name. Footer holds page numbers only (never contact details).
 */
export async function renderDocx(doc: ResumeDocument | LetterDocument): Promise<DocxResult> {
  const style = doc.style;
  const view = docView(doc);
  const paper = PAPER_MM[style.paper];
  const m = style.marginsMm;
  const contentWidthTw = tw(paper.w - m.left - m.right);
  const body = FONT_INFO[style.bodyFont].family;
  const heading = FONT_INFO[style.headingFont].family;
  const accent = style.accentColor.slice(1).toUpperCase();
  const half = (pt: number) => Math.round(pt * 2);
  const fs = style.fontSizePt;

  const warnings: string[] = [
    `Fonts are referenced by name (${[...new Set([body, heading])].join(', ')}) and not embedded; Word substitutes a similar font when they are not installed, which can change line breaks.`,
    'Page breaks are computed by the word processor and can differ from the PDF.',
  ];
  if (doc.kind === 'resume' && style.templateId === 'contour') {
    warnings.push(
      'The two-column Contour layout is flattened to a single column in DOCX (sidebar content follows document order).',
    );
  }
  if (doc.kind === 'resume' && style.templateId !== 'ledger') {
    warnings.push('Template-specific decoration (rules, markers, sidebar tint) is simplified in DOCX.');
  }

  const children = view.kind === 'letter' ? letterBody(view, style) : resumeBody(view, style, contentWidthTw);
  const upper = style.headingCase === 'upper';
  const small = style.headingCase === 'small-caps';

  const document = new Document({
    title: documentTitle(view),
    creator: 'Resume Studio',
    lastModifiedBy: 'Resume Studio',
    styles: {
      default: {
        document: {
          run: { font: body, size: half(fs), color: INK },
          paragraph: { spacing: { line: Math.round(240 * style.lineHeight), before: 0, after: 0 } },
        },
      },
      paragraphStyles: [
        {
          id: 'Title',
          name: 'Title',
          basedOn: 'Normal',
          next: 'Normal',
          quickFormat: true,
          run: { font: heading, size: half(fs * 2.05), bold: true, color: INK },
          paragraph: { spacing: { after: 40, line: 240 } },
        },
        {
          id: 'Heading1',
          name: 'Heading 1',
          basedOn: 'Normal',
          next: 'Normal',
          quickFormat: true,
          run: {
            font: heading,
            size: half(fs * (upper ? 1.0 : 1.12)),
            bold: true,
            color: accent,
            allCaps: upper,
            smallCaps: small,
          },
          paragraph: {
            keepNext: true,
            spacing: { before: tw(style.sectionSpacingMm), after: 60 },
            ...(style.rules
              ? { border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: RULE, space: 1 } } }
              : {}),
          },
        },
        {
          id: 'Heading2',
          name: 'Heading 2',
          basedOn: 'Normal',
          next: 'Normal',
          quickFormat: true,
          run: { font: body, size: half(fs), bold: true, color: INK },
          paragraph: { keepNext: true, spacing: { before: 140 } },
        },
        {
          id: 'EntryMeta',
          name: 'Entry Meta',
          basedOn: 'Normal',
          next: 'Normal',
          run: { italics: true, color: MUTED },
        },
        {
          id: 'ContactLine',
          name: 'Contact Line',
          basedOn: 'Normal',
          next: 'Normal',
          run: { color: MUTED, size: half(fs * 0.94) },
          paragraph: { spacing: { before: 60 } },
        },
        {
          id: 'Headline',
          name: 'Headline',
          basedOn: 'Normal',
          next: 'Normal',
          run: { font: heading, size: half(fs * 1.1) },
          paragraph: { spacing: { before: 80 } },
        },
      ],
    },
    numbering: {
      config: [
        {
          reference: 'rs-bullets',
          levels: [
            {
              level: 0,
              format: LevelFormat.BULLET,
              text: '•',
              alignment: AlignmentType.LEFT,
              style: { paragraph: { indent: { left: tw(4.6), hanging: tw(3.4) } }, run: { color: accent } },
            },
          ],
        },
      ],
    },
    sections: [
      {
        properties: {
          page: {
            size: { width: tw(paper.w), height: tw(paper.h) },
            margin: {
              top: tw(m.top),
              right: tw(m.right),
              bottom: tw(m.bottom),
              left: tw(m.left),
              header: tw(m.top / 2),
              footer: tw(m.bottom / 2),
            },
          },
        },
        ...(style.pageNumbers
          ? {
              footers: {
                default: new Footer({
                  children: [
                    new Paragraph({
                      alignment: AlignmentType.RIGHT,
                      children: [
                        new TextRun({
                          children: ['Page ', PageNumber.CURRENT, ' of ', PageNumber.TOTAL_PAGES],
                          size: 16,
                          color: MUTED,
                        }),
                      ],
                    }),
                  ],
                }),
              },
            }
          : {}),
        children,
      },
    ],
  });
  const buffer = await Packer.toBuffer(document);
  return {
    bytes: new Uint8Array(buffer),
    warnings,
    rendererVersion: RENDERER_VERSION,
    contentHash: contentHash(doc),
  };
}
