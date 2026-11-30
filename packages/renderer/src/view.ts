import type {
  ContactFields,
  DocumentBlock,
  EntryKind,
  LetterDocument,
  Locale,
  ResumeDocument,
  ResumeEntry,
  SectionKind,
} from '@resume-studio/domain';
import { inlineToPlain } from '@resume-studio/domain';
import { contactLinkText, displayUrl, formatDateRange, safeHref } from './format';

/**
 * Canonical, renderer-neutral view of a document. Every exporter (HTML/PDF, DOCX, Markdown, plain text) and the
 * expected-text generator read this one model, so all formats show exactly the same words. Internal provenance
 * (claim ids, requirement ids, lock flags, candidate id) is deliberately absent.
 */
export interface BlockView {
  id: string;
  /** Source text in the safe inline subset (**bold**, _italic_, [label](url)). */
  text: string;
}

export interface ContactPart {
  kind: 'email' | 'phone' | 'location' | 'link';
  text: string;
  href?: string | undefined;
}

export interface EntryView {
  id: string;
  sectionId: string;
  kind: EntryKind;
  /** Whether the entry has a heading line (title/organisation/dates). Skill groups and language lists do not. */
  showHead: boolean;
  title: string;
  organization?: string | undefined;
  location?: string | undefined;
  subtitle?: string | undefined;
  link?: { text: string; href: string } | undefined;
  dates?: string | undefined;
  description: BlockView[];
  bullets: BlockView[];
  items?: { label?: string | undefined; text: string } | undefined;
}

export interface SectionView {
  id: string;
  kind: SectionKind;
  label: string;
  entries: EntryView[];
}

export interface ResumeView {
  kind: 'resume';
  locale: Locale;
  name: string;
  headline?: BlockView | undefined;
  contact: ContactPart[];
  summary: BlockView[];
  sections: SectionView[];
}

export interface LetterView {
  kind: 'letter';
  locale: Locale;
  name: string;
  contact: ContactPart[];
  date?: string | undefined;
  recipient: string[];
  salutation: string;
  body: BlockView[];
  closing: string;
  signature: string;
}

export type DocView = ResumeView | LetterView;

const clean = (s: string | undefined): string | undefined => {
  const t = s?.replace(/\s+/g, ' ').trim();
  return t ? t : undefined;
};

function blocks(list: DocumentBlock[] | undefined): BlockView[] {
  return (list ?? [])
    .filter((b) => inlineToPlain(b.text).trim().length > 0)
    .map((b) => ({ id: b.id, text: b.text.trim() }));
}

export function contactParts(c: ContactFields): ContactPart[] {
  const parts: ContactPart[] = [];
  const email = clean(c.email);
  if (email) parts.push({ kind: 'email', text: email, href: safeHref(`mailto:${email}`) });
  const phone = clean(c.phone);
  if (phone)
    parts.push({ kind: 'phone', text: phone, href: safeHref(`tel:${phone.replace(/[^+\d]/g, '')}`) });
  const location = clean(c.location);
  if (location) parts.push({ kind: 'location', text: location });
  for (const link of c.links ?? []) {
    const href = safeHref(link.url);
    // Unsafe schemes are dropped entirely: neither the link nor its text is rendered.
    if (!href) continue;
    parts.push({ kind: 'link', text: contactLinkText(link.label, href), href });
  }
  return parts;
}

function entryView(e: ResumeEntry, sectionId: string, sectionLabel: string, locale: Locale): EntryView {
  const listOnly = (e.kind === 'skill_group' || e.kind === 'language') && e.items.length > 0;
  const itemsText = e.items
    .map((i) => i.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join(', ');
  const title = clean(e.title) ?? '';
  let items: EntryView['items'];
  if (itemsText) {
    const label =
      listOnly && title && title.toLowerCase() !== sectionLabel.trim().toLowerCase() ? title : undefined;
    items = { label, text: itemsText };
  }
  const href = safeHref(e.url);
  return {
    id: e.id,
    sectionId,
    kind: e.kind,
    showHead: !listOnly && (title.length > 0 || !!clean(e.organization)),
    title,
    organization: clean(e.organization),
    location: clean(e.location),
    subtitle: clean(e.subtitle),
    link: href ? { text: displayUrl(href), href } : undefined,
    dates: formatDateRange(e.start, e.end, locale),
    description: blocks(e.description),
    bullets: blocks(e.bullets),
    items,
  };
}

export function resumeView(doc: ResumeDocument): ResumeView {
  const sections = doc.sections
    .map((s, i) => ({ s, i }))
    .filter(({ s }) => !s.hidden)
    .sort((a, b) => a.s.order - b.s.order || a.i - b.i)
    .map(({ s }) => ({
      id: s.id,
      kind: s.kind,
      label: clean(s.label) ?? s.kind,
      entries: s.entries.map((e) => entryView(e, s.id, s.label, doc.locale)),
    }))
    .map((s) => ({
      ...s,
      entries: s.entries.filter((e) => e.showHead || e.items || e.bullets.length || e.description.length),
    }))
    .filter((s) => s.entries.length > 0);
  const headline =
    doc.headline && inlineToPlain(doc.headline.text).trim()
      ? { id: doc.headline.id, text: doc.headline.text.trim() }
      : undefined;
  return {
    kind: 'resume',
    locale: doc.locale,
    name: clean(doc.header.fullName) ?? '',
    headline,
    contact: contactParts(doc.header),
    summary: blocks(doc.summary),
    sections,
  };
}

export function letterView(doc: LetterDocument): LetterView {
  const r = doc.recipient ?? {};
  const recipient = [
    clean(r.name),
    clean(r.title),
    clean(r.company),
    ...(r.address ?? '').split(/\r?\n/).map((l) => clean(l)),
  ].filter((l): l is string => !!l);
  return {
    kind: 'letter',
    locale: doc.locale,
    name: clean(doc.sender.fullName) ?? '',
    contact: contactParts(doc.sender),
    date: clean(doc.date),
    recipient,
    salutation: clean(doc.salutation) ?? '',
    body: blocks(doc.body),
    closing: clean(doc.closing) ?? '',
    signature: clean(doc.signature) ?? '',
  };
}

export function docView(doc: ResumeDocument | LetterDocument): DocView {
  return doc.kind === 'letter' ? letterView(doc) : resumeView(doc);
}

/** Line parts of an entry heading in canonical (template-independent) order. */
export function entryHeadParts(e: EntryView): string[] {
  return [e.title, e.organization, e.location, e.dates].filter((p): p is string => !!p);
}

export function documentTitle(view: DocView): string {
  const name = view.name || 'Candidate';
  return view.kind === 'letter' ? `${name} — Cover letter` : `${name} — Resume`;
}
