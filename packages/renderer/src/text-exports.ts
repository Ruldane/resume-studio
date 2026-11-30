import type { InlineNode, LetterDocument, ResumeDocument } from '@resume-studio/domain';
import { inlineToPlain, parseInline } from '@resume-studio/domain';
import { stableStringify } from './hash';
import { tokenize } from './normalize';
import { type DocView, docView, type EntryView, type LetterView, type ResumeView } from './view';

// ---------------------------------------------------------------------------------------------------------------
// Plain text
// ---------------------------------------------------------------------------------------------------------------

function entryPlain(e: EntryView): string[] {
  const lines: string[] = [];
  if (e.showHead) {
    lines.push([e.title, e.organization, e.location, e.dates].filter(Boolean).join(' | '));
    if (e.subtitle) lines.push(e.subtitle);
    if (e.link) lines.push(e.link.text);
  }
  for (const d of e.description) lines.push(inlineToPlain(d.text));
  if (e.items) lines.push(e.items.label ? `${e.items.label}: ${e.items.text}` : e.items.text);
  for (const b of e.bullets) lines.push(`- ${inlineToPlain(b.text)}`);
  return lines;
}

function resumePlain(v: ResumeView): string {
  const out: string[] = [v.name];
  if (v.headline) out.push(inlineToPlain(v.headline.text));
  if (v.contact.length) out.push(v.contact.map((c) => c.text).join(' | '));
  for (const p of v.summary) out.push('', inlineToPlain(p.text));
  for (const s of v.sections) {
    out.push('', s.label.toUpperCase());
    s.entries.forEach((e, i) => {
      if (i > 0 && e.showHead) out.push('');
      out.push(...entryPlain(e));
    });
  }
  return `${out.join('\n')}\n`;
}

function letterPlain(v: LetterView): string {
  const out: string[] = [v.name];
  if (v.contact.length) out.push(v.contact.map((c) => c.text).join(' | '));
  if (v.date) out.push('', v.date);
  if (v.recipient.length) out.push('', ...v.recipient);
  if (v.salutation) out.push('', v.salutation);
  for (const p of v.body) out.push('', inlineToPlain(p.text));
  if (v.closing) out.push('', v.closing);
  if (v.signature) out.push('', v.signature);
  return `${out.join('\n')}\n`;
}

function viewPlain(v: DocView): string {
  return v.kind === 'letter' ? letterPlain(v) : resumePlain(v);
}

/** Deterministic plain-text export (UTF-8, LF line endings, no markup, no internal ids). */
export function renderPlainText(doc: ResumeDocument | LetterDocument): string {
  return viewPlain(docView(doc));
}

// ---------------------------------------------------------------------------------------------------------------
// Markdown
// ---------------------------------------------------------------------------------------------------------------

function mdEscape(text: string): string {
  return text
    .replace(/([\\`*_{}[\]<>#|!~])/g, '\\$1')
    .replace(/\\\]\(/g, '\\]\\(')
    .replace(/^(\s*)([-+]|\d+\.)(\s)/, '$1\\$2$3');
}

function mdHref(href: string): string {
  return href.replace(/[()\s<>]/g, (c) => encodeURIComponent(c));
}

function nodesToMd(nodes: InlineNode[]): string {
  return nodes
    .map((n) => {
      switch (n.type) {
        case 'text':
          return mdEscape(n.text);
        case 'bold':
          return `**${nodesToMd(n.children)}**`;
        case 'italic':
          return `_${nodesToMd(n.children)}_`;
        default:
          return `[${nodesToMd(n.children)}](${mdHref(n.href)})`;
      }
    })
    .join('');
}

/** Inline subset re-serialised from the parsed tree, so unsafe links stay literal (escaped) text. */
export function inlineToMarkdown(src: string): string {
  return nodesToMd(parseInline(src));
}

function mdLink(text: string, href: string | undefined): string {
  return href ? `[${mdEscape(text)}](${mdHref(href)})` : mdEscape(text);
}

function resumeMd(v: ResumeView): string {
  const out: string[] = [`# ${mdEscape(v.name)}`];
  if (v.headline) out.push('', inlineToMarkdown(v.headline.text));
  if (v.contact.length)
    out.push(
      '',
      v.contact.map((c) => (c.kind === 'link' ? mdLink(c.text, c.href) : mdEscape(c.text))).join(' · '),
    );
  for (const p of v.summary) out.push('', inlineToMarkdown(p.text));
  for (const s of v.sections) {
    out.push('', `## ${mdEscape(s.label)}`);
    for (const e of s.entries) {
      if (e.showHead) {
        out.push('', `### ${mdEscape([e.title, e.organization].filter(Boolean).join(' — '))}`);
        const meta = [e.location, e.dates].filter(Boolean).map((m) => mdEscape(m!));
        const lines = [
          meta.join(' · '),
          e.subtitle ? mdEscape(e.subtitle) : '',
          e.link ? mdLink(e.link.text, e.link.href) : '',
        ].filter(Boolean);
        if (lines.length) out.push('', lines.join('  \n'));
      }
      for (const d of e.description) out.push('', inlineToMarkdown(d.text));
      if (e.items)
        out.push(
          '',
          e.items.label
            ? `**${mdEscape(e.items.label)}:** ${mdEscape(e.items.text)}`
            : mdEscape(e.items.text),
        );
      if (e.bullets.length) out.push('', ...e.bullets.map((b) => `- ${inlineToMarkdown(b.text)}`));
    }
  }
  return `${out.join('\n')}\n`;
}

function letterMd(v: LetterView): string {
  const out: string[] = [`# ${mdEscape(v.name)}`];
  if (v.contact.length)
    out.push(
      '',
      v.contact.map((c) => (c.kind === 'link' ? mdLink(c.text, c.href) : mdEscape(c.text))).join(' · '),
    );
  if (v.date) out.push('', mdEscape(v.date));
  if (v.recipient.length) out.push('', v.recipient.map(mdEscape).join('  \n'));
  if (v.salutation) out.push('', mdEscape(v.salutation));
  for (const p of v.body) out.push('', inlineToMarkdown(p.text));
  if (v.closing || v.signature)
    out.push('', [v.closing, v.signature].filter(Boolean).map(mdEscape).join('  \n'));
  return `${out.join('\n')}\n`;
}

/** Deterministic Markdown export. */
export function renderMarkdown(doc: ResumeDocument | LetterDocument): string {
  const v = docView(doc);
  return v.kind === 'letter' ? letterMd(v) : resumeMd(v);
}

// ---------------------------------------------------------------------------------------------------------------
// JSON
// ---------------------------------------------------------------------------------------------------------------

const PROVENANCE_KEYS = new Set([
  'claimIds',
  'requirementIds',
  'locked',
  'candidateId',
  'sourceVersionIds',
  'templateVersionId',
]);

function stripProvenance(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripProvenance);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (PROVENANCE_KEYS.has(k)) continue;
      out[k] = stripProvenance(v);
    }
    return out;
  }
  return value;
}

/**
 * Deterministic JSON (sorted keys, 2-space indent). The public form drops internal provenance (claim/requirement
 * ids, lock flags, candidate and source-version ids) and hidden sections; `includeProvenance` keeps everything
 * (private studio bundle only).
 */
export function renderJson(
  doc: ResumeDocument | LetterDocument,
  opts: { includeProvenance?: boolean } = {},
): string {
  if (opts.includeProvenance) return `${stableStringify(doc, 2)}\n`;
  const visible = doc.kind === 'resume' ? { ...doc, sections: doc.sections.filter((s) => !s.hidden) } : doc;
  return `${stableStringify(stripProvenance(visible), 2)}\n`;
}

// ---------------------------------------------------------------------------------------------------------------
// Expected text for verification
// ---------------------------------------------------------------------------------------------------------------

export interface CriticalField {
  label: string;
  text: string;
  /** Whether this field takes part in the reading-order check (contact details and dates may move per template). */
  ordered: boolean;
}

export interface ExpectedText {
  /** Canonical plain text of the structured document. */
  text: string;
  /** Normalised multiset of word tokens. */
  tokens: string[];
  criticalFields: CriticalField[];
}

function firstWords(text: string, n = 8): string {
  return text.split(/\s+/).filter(Boolean).slice(0, n).join(' ');
}

/** Canonical expected text and critical fields, computed from content only (style and template never change it). */
export function expectedText(doc: ResumeDocument | LetterDocument): ExpectedText {
  const v = docView(doc);
  const text = viewPlain(v);
  const fields: CriticalField[] = [];
  const add = (label: string, value: string | undefined, ordered: boolean) => {
    if (value && tokenize(value).length) fields.push({ label, text: value, ordered });
  };
  add('Full name', v.name, true);
  for (const c of v.contact) {
    if (c.kind === 'email') add('Email', c.text, false);
    if (c.kind === 'phone') add('Phone', c.text, false);
  }
  if (v.kind === 'resume') {
    for (const s of v.sections) {
      add('Section heading', s.label, true);
      for (const e of s.entries) {
        if (e.showHead) {
          add('Title', e.title, true);
          add('Organization', e.organization, false);
          add('Dates', e.dates, false);
        }
        for (const b of e.bullets)
          add(`Bullet (${e.title || s.label})`, firstWords(inlineToPlain(b.text)), true);
      }
    }
  } else {
    add('Salutation', v.salutation, true);
    v.body.forEach((p, i) => {
      add(`Paragraph ${i + 1}`, firstWords(inlineToPlain(p.text)), true);
    });
    add('Closing', v.closing, true);
    add('Signature', v.signature, true);
  }
  return { text, tokens: tokenize(text), criticalFields: fields };
}
