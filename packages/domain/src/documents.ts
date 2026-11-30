import { z } from 'zod';
import { Id, LinkUrl, LocalId, Locale, PartialDate } from './common';

/** A block of safe inline rich text with provenance links (§5.2 DocumentBlock). */
export const DocumentBlock = z.object({
  id: LocalId,
  kind: z.enum(['heading', 'paragraph', 'bullet', 'field']),
  text: z.string().max(4000),
  claimIds: z.array(Id).default([]),
  requirementIds: z.array(Id).default([]),
  locked: z.boolean().default(false),
});
export type DocumentBlock = z.infer<typeof DocumentBlock>;

export const ContactLink = z.object({ label: z.string().max(80), url: LinkUrl });

export const ContactFields = z.object({
  fullName: z.string().min(1).max(160),
  email: z.string().max(254).optional(),
  phone: z.string().max(40).optional(),
  location: z.string().max(160).optional(),
  links: z.array(ContactLink).max(8).default([]),
});
export type ContactFields = z.infer<typeof ContactFields>;

export const EntryKind = z.enum([
  'experience',
  'project',
  'education',
  'certification',
  'skill_group',
  'language',
  'publication',
  'custom',
]);
export type EntryKind = z.infer<typeof EntryKind>;

/**
 * A single resume entry. `title` is the actual title/project/degree — never rewritten into a more senior title.
 * `end: null` means "present".
 */
export const ResumeEntry = z.object({
  id: LocalId,
  kind: EntryKind,
  title: z.string().max(200),
  organization: z.string().max(200).optional(),
  location: z.string().max(160).optional(),
  subtitle: z.string().max(300).optional(),
  url: LinkUrl.optional(),
  start: PartialDate.optional(),
  end: PartialDate.nullable().optional(),
  description: z.array(DocumentBlock).default([]),
  bullets: z.array(DocumentBlock).default([]),
  /** Used by skill groups / languages: short items rendered inline. */
  items: z.array(z.string().max(120)).max(80).default([]),
  claimIds: z.array(Id).default([]),
  locked: z.boolean().default(false),
});
export type ResumeEntry = z.infer<typeof ResumeEntry>;

export const SectionKind = z.enum([
  'experience',
  'projects',
  'skills',
  'education',
  'certifications',
  'languages',
  'publications',
  'custom',
]);
export type SectionKind = z.infer<typeof SectionKind>;

export const ResumeSection = z.object({
  id: LocalId,
  kind: SectionKind,
  label: z.string().min(1).max(80),
  order: z.number().int().min(0),
  entries: z.array(ResumeEntry).default([]),
  locked: z.boolean().default(false),
  hidden: z.boolean().default(false),
});
export type ResumeSection = z.infer<typeof ResumeSection>;

export const TemplateId = z.enum(['ledger', 'fieldnotes', 'index', 'contour']);
export type TemplateId = z.infer<typeof TemplateId>;

/** Allowlisted, licensed (SIL OFL) and embeddable document fonts. */
export const DocumentFont = z.enum(['source-serif-4', 'source-sans-3', 'ibm-plex-sans', 'ibm-plex-serif']);
export type DocumentFont = z.infer<typeof DocumentFont>;

const Hex = z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Use a #RRGGBB colour');

/** Typed design tokens, separate from content (§13.1). Hard bounds; soft ranges are warnings. */
export const ResumeStyle = z.object({
  templateId: TemplateId,
  paper: z.enum(['A4', 'Letter']),
  marginsMm: z.object({
    top: z.number().min(8).max(40),
    right: z.number().min(8).max(40),
    bottom: z.number().min(8).max(40),
    left: z.number().min(8).max(40),
  }),
  bodyFont: DocumentFont,
  headingFont: DocumentFont,
  fontSizePt: z.number().min(8).max(14),
  lineHeight: z.number().min(1).max(1.8),
  sectionSpacingMm: z.number().min(1).max(14),
  accentColor: Hex,
  rules: z.boolean(),
  headingCase: z.enum(['upper', 'title', 'small-caps']),
  headerAlign: z.enum(['left', 'center']),
  pageNumbers: z.boolean(),
  columns: z.union([z.literal(1), z.literal(2)]),
});
export type ResumeStyle = z.infer<typeof ResumeStyle>;

export const ResumeDocument = z.object({
  schemaVersion: z.literal(1),
  kind: z.literal('resume'),
  candidateId: Id,
  locale: Locale,
  header: ContactFields,
  /** A target headline, not a fake job title. */
  headline: DocumentBlock.nullable().default(null),
  summary: z.array(DocumentBlock).default([]),
  sections: z.array(ResumeSection),
  style: ResumeStyle,
  templateVersionId: z.string().max(80).optional(),
  sourceVersionIds: z.array(Id).default([]),
});
export type ResumeDocument = z.infer<typeof ResumeDocument>;

export const LetterDocument = z.object({
  schemaVersion: z.literal(1),
  kind: z.literal('letter'),
  candidateId: Id,
  locale: Locale,
  sender: ContactFields,
  recipient: z
    .object({
      name: z.string().max(160).optional(),
      title: z.string().max(160).optional(),
      company: z.string().max(200).optional(),
      address: z.string().max(400).optional(),
    })
    .default({}),
  date: z.string().max(40).optional(),
  salutation: z.string().max(160),
  body: z.array(DocumentBlock),
  closing: z.string().max(120),
  signature: z.string().max(160),
  style: ResumeStyle,
});
export type LetterDocument = z.infer<typeof LetterDocument>;

export const AnyDocument = z.discriminatedUnion('kind', [ResumeDocument, LetterDocument]);
export type AnyDocument = z.infer<typeof AnyDocument>;

export const DocumentKind = z.enum(['resume', 'letter']);
export type DocumentKind = z.infer<typeof DocumentKind>;

export const DEFAULT_STYLE: ResumeStyle = {
  templateId: 'ledger',
  paper: 'A4',
  marginsMm: { top: 16, right: 16, bottom: 16, left: 16 },
  bodyFont: 'source-sans-3',
  headingFont: 'source-serif-4',
  fontSizePt: 10.5,
  lineHeight: 1.32,
  sectionSpacingMm: 5,
  accentColor: '#086B61',
  rules: true,
  headingCase: 'upper',
  headerAlign: 'left',
  pageNumbers: true,
  columns: 1,
};

/** Soft-range warnings for style tokens (§13.1). */
export function styleWarnings(style: ResumeStyle): string[] {
  const w: string[] = [];
  if (style.fontSizePt < 10) w.push('Body text below 10pt may be hard to read and to parse.');
  if (style.fontSizePt > 12) w.push('Body text above 12pt uses space without improving readability.');
  const m = style.marginsMm;
  if (Math.min(m.top, m.right, m.bottom, m.left) < 12)
    w.push('Margins below 12mm risk clipping when printed.');
  if (Math.max(m.top, m.right, m.bottom, m.left) > 25) w.push('Margins above 25mm reduce usable space.');
  if (style.lineHeight < 1.1) w.push('Line height below 1.1 makes text dense.');
  if (style.lineHeight > 1.45) w.push('Line height above 1.45 spreads content thinly.');
  if (style.columns === 2) w.push('Two-column layouts can change the reading order seen by some parsers.');
  return w;
}
