import type { ResumeStyle, TemplateId } from '@resume-studio/domain';
import { escapeHtml, inlineToHtml } from '@resume-studio/domain';
import type { Flow } from './geometry';
import type { BlockView, ContactPart, EntryView, LetterView, ResumeView, SectionView } from './view';

/**
 * One atomic, measurable block of a document flow. Blocks are laid out as direct children of a flow (bullets are
 * grouped into a <ul> per entry), use padding rather than margins (so block heights add up exactly) and are never
 * split across pages. Templates contain no scripts and no remote resources.
 */
export interface FlowItem {
  id: string;
  flow: Flow;
  html: string;
  keepWithNext: boolean;
  /** Consecutive items with the same list key are wrapped in one <ul>. */
  listKey?: string | undefined;
}

const esc = escapeHtml;

function dataAttrs(a: { block: string; section?: string | undefined; entry?: string | undefined }): string {
  let s = ` data-block-id="${esc(a.block)}"`;
  if (a.section) s += ` data-section-id="${esc(a.section)}"`;
  if (a.entry) s += ` data-entry-id="${esc(a.entry)}"`;
  return s;
}

function link(text: string, href: string | undefined): string {
  return href ? `<a href="${esc(href)}">${esc(text)}</a>` : esc(text);
}

const SEP = '<span class="rs-sep" aria-hidden="true"> · </span>';

function contactInline(parts: ContactPart[]): string {
  if (!parts.length) return '';
  const inner = parts
    .map((p) => `<span class="rs-contact-item rs-c-${p.kind}">${link(p.text, p.href)}</span>`)
    .join(SEP);
  return `<p class="rs-contact">${inner}</p>`;
}

function contactStacked(parts: ContactPart[]): string {
  if (!parts.length) return '';
  const inner = parts
    .map((p) => `<span class="rs-contact-line rs-c-${p.kind}">${link(p.text, p.href)}</span>`)
    .join('');
  return `<p class="rs-contact rs-contact-stacked">${inner}</p>`;
}

function joinParts(parts: Array<string | undefined>): string {
  return parts.filter((p): p is string => !!p).join(SEP);
}

// ---------------------------------------------------------------------------------------------------------------
// Entry heads: the same fields in every template, arranged differently.
// ---------------------------------------------------------------------------------------------------------------

function span(cls: string, text: string | undefined): string | undefined {
  return text ? `<span class="${cls}">${esc(text)}</span>` : undefined;
}

function extraLines(e: EntryView): string {
  let s = '';
  if (e.subtitle) s += `<div class="rs-subtitle">${esc(e.subtitle)}</div>`;
  if (e.link) s += `<div class="rs-link">${link(e.link.text, e.link.href)}</div>`;
  return s;
}

function headLedger(e: EntryView): string {
  let s = `<div class="rs-line"><h3 class="rs-title">${esc(e.title)}</h3>${span('rs-dates', e.dates) ?? ''}</div>`;
  if (e.organization || e.location) {
    s += `<div class="rs-line rs-meta">${span('rs-org', e.organization) ?? '<span></span>'}${span('rs-loc', e.location) ?? ''}</div>`;
  }
  return s + extraLines(e);
}

function headFieldnotes(e: EntryView): string {
  const title = joinParts([span('rs-title-text', e.title), span('rs-org', e.organization)]);
  let s = `<div class="rs-line"><h3 class="rs-title">${title}</h3>${span('rs-dates', e.dates) ?? ''}</div>`;
  const meta = joinParts([
    span('rs-loc', e.location),
    span('rs-subtitle-inline', e.subtitle),
    e.link ? `<span class="rs-link-inline">${link(e.link.text, e.link.href)}</span>` : undefined,
  ]);
  if (meta) s += `<div class="rs-meta">${meta}</div>`;
  return s;
}

function headIndex(e: EntryView): string {
  let s = '';
  if (e.organization) {
    s += `<div class="rs-line"><span class="rs-org">${esc(e.organization)}</span>${span('rs-loc', e.location) ?? ''}</div>`;
    s += `<div class="rs-line"><h3 class="rs-title">${esc(e.title)}</h3>${span('rs-dates', e.dates) ?? ''}</div>`;
  } else {
    s += `<div class="rs-line"><h3 class="rs-title rs-title-solo">${esc(e.title)}</h3>${span('rs-dates', e.dates) ?? ''}</div>`;
    if (e.location) s += `<div class="rs-meta">${esc(e.location)}</div>`;
  }
  return s + extraLines(e);
}

function headContour(e: EntryView): string {
  let s = `<h3 class="rs-title">${esc(e.title)}</h3>`;
  const meta = joinParts([span('rs-org', e.organization), span('rs-loc', e.location)]);
  if (meta) s += `<div class="rs-meta">${meta}</div>`;
  if (e.dates) s += `<div class="rs-dates">${esc(e.dates)}</div>`;
  return s + extraLines(e);
}

const ENTRY_HEAD: Record<TemplateId, (e: EntryView) => string> = {
  ledger: headLedger,
  fieldnotes: headFieldnotes,
  index: headIndex,
  contour: headContour,
};

// ---------------------------------------------------------------------------------------------------------------
// Flow items
// ---------------------------------------------------------------------------------------------------------------

const SIDE_KINDS = new Set(['skills', 'languages', 'certifications']);

function inlineBlock(
  tag: string,
  cls: string,
  b: BlockView,
  ids: { section?: string; entry?: string } = {},
): string {
  return `<${tag} class="rs-block ${cls}"${dataAttrs({ block: b.id, ...ids })}>${inlineToHtml(b.text)}</${tag}>`;
}

function sectionItems(section: SectionView, tpl: TemplateId, flow: Flow): FlowItem[] {
  const items: FlowItem[] = [];
  items.push({
    id: `section:${section.id}`,
    flow,
    keepWithNext: true,
    html: `<h2 class="rs-block rs-heading rs-s-${section.kind}"${dataAttrs({ block: `section:${section.id}`, section: section.id })}><span class="rs-heading-text">${esc(section.label)}</span></h2>`,
  });
  section.entries.forEach((e, index) => {
    const ids = { section: section.id, entry: e.id };
    const kindCls = `rs-k-${e.kind.replace(/_/g, '-')}`;
    const firstCls = index === 0 ? ' rs-first' : '';
    const hasBody = e.description.length > 0 || e.bullets.length > 0 || !!e.items;
    if (e.showHead) {
      items.push({
        id: `entry:${e.id}`,
        flow,
        keepWithNext: hasBody,
        html: `<div class="rs-block rs-entry-head ${kindCls}${firstCls}"${dataAttrs({ block: `entry:${e.id}`, ...ids })}>${ENTRY_HEAD[tpl](e)}</div>`,
      });
    }
    for (const d of e.description)
      items.push({
        id: d.id,
        flow,
        keepWithNext: false,
        html: inlineBlock('p', `rs-desc ${kindCls}`, d, ids),
      });
    if (e.items) {
      const label = e.items.label ? `<span class="rs-items-label">${esc(e.items.label)}:</span> ` : '';
      const cls = `rs-items ${kindCls}${e.items.label ? '' : ' rs-items-nolabel'}${!e.showHead && index === 0 ? ' rs-first' : ''}`;
      items.push({
        id: `items:${e.id}`,
        flow,
        keepWithNext: false,
        html: `<p class="rs-block ${cls}"${dataAttrs({ block: `items:${e.id}`, ...ids })}>${label}<span class="rs-items-text">${esc(e.items.text)}</span></p>`,
      });
    }
    for (const b of e.bullets) {
      items.push({
        id: b.id,
        flow,
        keepWithNext: false,
        listKey: e.id,
        html: inlineBlock('li', `rs-bullet ${kindCls}`, b, ids),
      });
    }
  });
  return items;
}

export function resumeItems(view: ResumeView, style: ResumeStyle): FlowItem[] {
  const tpl = style.templateId;
  const twoCol = tpl === 'contour';
  const headFlow: Flow = twoCol ? 'side' : 'main';
  const items: FlowItem[] = [];
  const contact = twoCol ? contactStacked(view.contact) : contactInline(view.contact);
  items.push({
    id: 'header',
    flow: headFlow,
    keepWithNext: !twoCol && !!view.headline,
    html: `<header class="rs-block rs-masthead"${dataAttrs({ block: 'header' })}><h1 class="rs-name">${esc(view.name)}</h1>${contact}</header>`,
  });
  if (view.headline)
    items.push({
      id: view.headline.id,
      flow: 'main',
      keepWithNext: false,
      html: inlineBlock('p', 'rs-headline', view.headline),
    });
  view.summary.forEach((p, i) => {
    items.push({
      id: p.id,
      flow: 'main',
      keepWithNext: false,
      html: inlineBlock('p', `rs-summary${i === 0 ? ' rs-first' : ''}`, p),
    });
  });
  for (const section of view.sections) {
    const flow: Flow = twoCol && SIDE_KINDS.has(section.kind) ? 'side' : 'main';
    items.push(...sectionItems(section, tpl, flow));
  }
  return items;
}

export function letterItems(view: LetterView): FlowItem[] {
  const items: FlowItem[] = [];
  items.push({
    id: 'header',
    flow: 'main',
    keepWithNext: false,
    html: `<header class="rs-block rs-masthead"${dataAttrs({ block: 'header' })}><h1 class="rs-name">${esc(view.name)}</h1>${contactInline(view.contact)}</header>`,
  });
  if (view.date)
    items.push({
      id: 'letter:date',
      flow: 'main',
      keepWithNext: false,
      html: `<p class="rs-block rs-letter-date"${dataAttrs({ block: 'letter:date' })}>${esc(view.date)}</p>`,
    });
  if (view.recipient.length) {
    items.push({
      id: 'letter:recipient',
      flow: 'main',
      keepWithNext: false,
      html: `<address class="rs-block rs-recipient"${dataAttrs({ block: 'letter:recipient' })}>${view.recipient.map((l) => `<span class="rs-recipient-line">${esc(l)}</span>`).join('')}</address>`,
    });
  }
  if (view.salutation) {
    items.push({
      id: 'letter:salutation',
      flow: 'main',
      keepWithNext: true,
      html: `<p class="rs-block rs-salutation"${dataAttrs({ block: 'letter:salutation' })}>${esc(view.salutation)}</p>`,
    });
  }
  view.body.forEach((p, i) => {
    items.push({
      id: p.id,
      flow: 'main',
      keepWithNext: i === view.body.length - 1,
      html: inlineBlock('p', 'rs-letter-p', p),
    });
  });
  if (view.closing || view.signature) {
    items.push({
      id: 'letter:closing',
      flow: 'main',
      keepWithNext: false,
      html: `<div class="rs-block rs-closing"${dataAttrs({ block: 'letter:closing' })}>${view.closing ? `<p class="rs-closing-text">${esc(view.closing)}</p>` : ''}${view.signature ? `<p class="rs-signature">${esc(view.signature)}</p>` : ''}</div>`,
    });
  }
  return items;
}

// ---------------------------------------------------------------------------------------------------------------
// Styles. Document design is independent from the product chrome: neutral paper, ink and one accent colour.
// ---------------------------------------------------------------------------------------------------------------

function mix(hex: string, amount: number): string {
  const n = Number.parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => Math.round(255 + (c - 255) * amount));
  return `#${ch.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

function headingCaseCss(style: ResumeStyle, sizeEm: number): string {
  switch (style.headingCase) {
    case 'upper':
      return `text-transform:uppercase;letter-spacing:0.05em;font-size:${(sizeEm * 0.9).toFixed(3)}em;`;
    case 'small-caps':
      return `font-variant-caps:all-small-caps;letter-spacing:0.04em;font-size:${(sizeEm * 1.05).toFixed(3)}em;`;
    default:
      return `font-size:${sizeEm.toFixed(3)}em;`;
  }
}

export function templateCss(style: ResumeStyle, kind: 'resume' | 'letter'): string {
  const tpl = style.templateId;
  const center = style.headerAlign === 'center';
  const tint = mix(style.accentColor, 0.075);
  const base = `
:root{--accent:${style.accentColor};--tint:${tint};--ink:#1B2120;--muted:#4A5452;--rule:#C3C9C5;--sec:${style.sectionSpacingMm}mm}
.rs-masthead{text-align:${center ? 'center' : 'left'}}
.rs-name{font-family:var(--heading);font-weight:700;font-size:2.05em;line-height:1.12;color:var(--ink)}
.rs-contact{padding-top:1.3mm;color:var(--muted);font-size:0.94em}
.rs-contact a{color:inherit}
.rs-contact-item{white-space:nowrap}
.rs-contact-line{overflow-wrap:anywhere}
.rs-sep{color:#8A9491}
.rs-headline{padding-top:1.8mm;font-family:var(--heading);font-size:1.1em;line-height:1.3;${center ? 'text-align:center;' : ''}}
.rs-summary{padding-top:1.4mm}
.rs-summary.rs-first{padding-top:2.6mm}
.rs-heading{padding-top:var(--sec);font-family:var(--heading);font-weight:600;line-height:1.2;color:var(--accent)}
.rs-heading-text{display:block;${headingCaseCss(style, 1.12)}}
.rs-entry-head{padding-top:2.8mm}
.rs-entry-head.rs-first{padding-top:1.8mm}
.rs-line{display:flex;justify-content:space-between;align-items:baseline;column-gap:4mm}
.rs-title{font-weight:600;color:var(--ink)}
.rs-dates{flex:none;white-space:nowrap;font-variant-numeric:tabular-nums lining-nums;color:var(--muted)}
.rs-meta,.rs-subtitle{color:var(--muted)}
.rs-link a,.rs-link-inline a{color:var(--accent)}
.rs-desc{padding-top:0.9mm}
.rs-items{padding-top:1.2mm}
.rs-items.rs-first{padding-top:1.8mm}
.rs-items-label{font-weight:600;color:var(--ink)}
.rs-bullet{padding-top:0.75mm;padding-left:4.4mm}
.rs-bullet::before{content:"\\2022";display:inline-block;width:4.4mm;margin-left:-4.4mm;padding-left:1.2mm;color:var(--accent)}
`;
  const rules = style.rules;
  const t: Record<TemplateId, string> = {
    ledger: `
.rs-tpl-ledger .rs-heading-text{${rules ? 'border-bottom:0.25mm solid var(--rule);padding-bottom:0.9mm;' : ''}}
.rs-tpl-ledger .rs-org{font-style:italic}
.rs-tpl-ledger .rs-masthead{${rules ? 'padding-bottom:0.5mm;' : ''}}
`,
    fieldnotes: `
.rs-tpl-fieldnotes .rs-masthead{${rules ? 'border-bottom:0.7mm solid var(--accent);padding-bottom:2.6mm;' : ''}}
.rs-tpl-fieldnotes .rs-heading-text{display:flex;align-items:center;column-gap:2mm}
.rs-tpl-fieldnotes .rs-heading-text::before{content:"";flex:none;width:1.7mm;height:1.7mm;background:var(--accent)}
.rs-tpl-fieldnotes .rs-heading-text::after{content:"";flex:1 1 auto;${rules ? 'border-bottom:0.25mm solid var(--rule);' : ''}}
.rs-tpl-fieldnotes .rs-title .rs-org{font-weight:400;color:var(--muted)}
.rs-tpl-fieldnotes .rs-k-project.rs-entry-head .rs-title-text{color:var(--accent)}
.rs-tpl-fieldnotes .rs-k-project.rs-entry-head,.rs-tpl-fieldnotes .rs-k-project.rs-bullet,.rs-tpl-fieldnotes .rs-k-project.rs-desc{border-left:0.6mm solid var(--tint);margin-left:0;padding-left:3.2mm}
.rs-tpl-fieldnotes .rs-k-project.rs-bullet{padding-left:7.2mm}
.rs-tpl-fieldnotes .rs-meta{font-size:0.94em}
.rs-tpl-fieldnotes .rs-items{display:grid;grid-template-columns:32mm 1fr;column-gap:3mm}
.rs-tpl-fieldnotes .rs-items-nolabel{display:block}
`,
    index: `
.rs-tpl-index .rs-masthead{${rules ? 'border-bottom:0.8mm double var(--ink);padding-bottom:2.4mm;' : ''}}
.rs-tpl-index .rs-name{font-weight:600;letter-spacing:0.01em}
.rs-tpl-index .rs-headline{font-style:italic}
.rs-tpl-index .rs-heading{color:var(--ink)}
.rs-tpl-index .rs-heading-text{${rules ? 'border-bottom:0.25mm solid var(--ink);padding-bottom:0.8mm;' : ''}}
.rs-tpl-index .rs-org{font-weight:600;color:var(--accent)}
.rs-tpl-index .rs-title{font-weight:400;font-style:italic}
.rs-tpl-index .rs-title-solo{font-weight:600;font-style:normal}
.rs-tpl-index .rs-loc{color:var(--muted)}
`,
    contour: `
.rs-tpl-contour .rs-flow-side{font-size:0.93em}
.rs-tpl-contour .rs-flow-side .rs-name{font-size:1.85em}
.rs-tpl-contour .rs-contact-stacked{padding-top:2.4mm}
.rs-tpl-contour .rs-contact-line{display:block;padding-top:0.5mm}
.rs-tpl-contour .rs-flow-side .rs-heading-text{${rules ? 'border-bottom:0.25mm solid var(--accent);padding-bottom:0.7mm;' : ''}}
.rs-tpl-contour .rs-flow-main .rs-heading-text{${rules ? 'border-left:1mm solid var(--accent);padding-left:2.2mm;' : ''}}
.rs-tpl-contour .rs-flow-main .rs-headline{padding-top:0}
.rs-tpl-contour .rs-flow-side .rs-items-label{display:block}
.rs-tpl-contour .rs-dates{padding-top:0.2mm;font-size:0.94em}
.rs-tpl-contour .rs-meta{font-style:italic}
.rs-tpl-contour .rs-side-band{background:var(--tint)}
.rs-continuous.rs-tpl-contour .rs-flow-side{background:var(--tint)}
`,
  };
  const letter =
    kind === 'letter'
      ? `
.rs-letter.rs-tpl-ledger .rs-masthead,.rs-letter.rs-tpl-contour .rs-masthead{${rules ? 'border-bottom:0.25mm solid var(--accent);padding-bottom:2.4mm;' : ''}}
.rs-letter-date{padding-top:9mm}
.rs-recipient{padding-top:5mm;font-style:normal}
.rs-recipient-line{display:block}
.rs-salutation{padding-top:7mm}
.rs-letter-p{padding-top:3.2mm}
.rs-closing{padding-top:6mm}
.rs-signature{padding-top:9mm;font-weight:600}
`
      : '';
  return base + t[tpl] + letter;
}
