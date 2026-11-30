import {
  type AnyDocument,
  type BlockContainer,
  type DocumentBlock,
  DomainError,
  LetterDocument,
  ResumeDocument,
  type ResumeEntry,
  type ResumeSection,
} from '@resume-studio/domain';

/**
 * Where a block lives. Extends the domain `BlockContainer` with the resume headline, which is a single
 * optional block rather than a list (proposal `insertBlock` cannot target it; `replaceText`/`removeBlock` can).
 */
export type BlockLocation = BlockContainer | { area: 'headline' };

export interface BlockRef {
  block: DocumentBlock;
  container: BlockLocation;
  sectionId?: string;
  entryId?: string;
  /** Index inside its container list (0 for the headline). */
  index: number;
  /** JSON-pointer style path into the document, e.g. `/sections/0/entries/1/bullets/2`. */
  path: string;
  /** True when the block itself, its entry or its section is locked. */
  effectiveLocked: boolean;
}

/** Internal: a block ref plus the mutable list that owns it (`null` for the headline). */
export interface BlockSlot extends BlockRef {
  list: DocumentBlock[] | null;
}

export function sortedSections(doc: ResumeDocument): ResumeSection[] {
  return doc.sections
    .map((s, i) => ({ s, i }))
    .sort((a, b) => a.s.order - b.s.order || a.i - b.i)
    .map((x) => x.s);
}

export function blockSlots(doc: AnyDocument): BlockSlot[] {
  const out: BlockSlot[] = [];
  if (doc.kind === 'letter') {
    doc.body.forEach((block, index) => {
      out.push({
        block,
        container: { area: 'letter_body' },
        index,
        path: `/body/${index}`,
        effectiveLocked: block.locked,
        list: doc.body,
      });
    });
    return out;
  }
  if (doc.headline) {
    out.push({
      block: doc.headline,
      container: { area: 'headline' },
      index: 0,
      path: '/headline',
      effectiveLocked: doc.headline.locked,
      list: null,
    });
  }
  doc.summary.forEach((block, index) => {
    out.push({
      block,
      container: { area: 'summary' },
      index,
      path: `/summary/${index}`,
      effectiveLocked: block.locked,
      list: doc.summary,
    });
  });
  doc.sections.forEach((section, si) => {
    section.entries.forEach((entry, ei) => {
      for (const field of ['description', 'bullets'] as const) {
        entry[field].forEach((block, index) => {
          out.push({
            block,
            container: { area: 'entry', sectionId: section.id, entryId: entry.id, field },
            sectionId: section.id,
            entryId: entry.id,
            index,
            path: `/sections/${si}/entries/${ei}/${field}/${index}`,
            effectiveLocked: block.locked || entry.locked || section.locked,
            list: entry[field],
          });
        });
      }
    });
  });
  return out;
}

/** Every block in document order (headline, summary, then sections in array order; or letter body). */
export function listBlocks(doc: AnyDocument): BlockRef[] {
  return blockSlots(doc).map(({ list: _list, ...ref }) => ref);
}

export function findBlockSlot(doc: AnyDocument, blockId: string): BlockSlot | undefined {
  return blockSlots(doc).find((s) => s.block.id === blockId);
}

export function findBlock(doc: AnyDocument, blockId: string): BlockRef | undefined {
  const slot = findBlockSlot(doc, blockId);
  if (!slot) return undefined;
  const { list: _list, ...ref } = slot;
  return ref;
}

export interface SectionRef {
  section: ResumeSection;
  /** Index in `doc.sections` (array order). */
  index: number;
}

export interface EntryRef {
  entry: ResumeEntry;
  section: ResumeSection;
  sectionIndex: number;
  entryIndex: number;
  effectiveLocked: boolean;
}

export function findSection(doc: AnyDocument, sectionId: string): SectionRef | undefined {
  if (doc.kind !== 'resume') return undefined;
  const index = doc.sections.findIndex((s) => s.id === sectionId);
  return index < 0 ? undefined : { section: doc.sections[index]!, index };
}

export function findEntry(doc: AnyDocument, entryId: string): EntryRef | undefined {
  if (doc.kind !== 'resume') return undefined;
  for (let si = 0; si < doc.sections.length; si++) {
    const section = doc.sections[si]!;
    const ei = section.entries.findIndex((e) => e.id === entryId);
    if (ei >= 0) {
      const entry = section.entries[ei]!;
      return {
        entry,
        section,
        sectionIndex: si,
        entryIndex: ei,
        effectiveLocked: entry.locked || section.locked,
      };
    }
  }
  return undefined;
}

/** All local ids (sections, entries, blocks) in document order, including duplicates. */
export function collectIds(doc: AnyDocument): string[] {
  const ids: string[] = [];
  if (doc.kind === 'resume') {
    for (const s of doc.sections) {
      ids.push(s.id);
      for (const e of s.entries) ids.push(e.id);
    }
  }
  for (const b of blockSlots(doc)) ids.push(b.block.id);
  return ids;
}

/** Ids that occur more than once. Sections, entries and blocks share one id namespace. */
export function findDuplicateIds(doc: AnyDocument): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const id of collectIds(doc)) {
    if (seen.has(id)) dup.add(id);
    seen.add(id);
  }
  return [...dup];
}

/** Throws `DomainError('validation_failed')` when any section/entry/block id is duplicated. */
export function assertUniqueIds(doc: AnyDocument): void {
  const dup = findDuplicateIds(doc);
  if (dup.length) {
    throw new DomainError('validation_failed', `Duplicate document ids: ${dup.join(', ')}`, {
      duplicateIds: dup,
    });
  }
}

/**
 * Validates a document against its schema and id uniqueness. Returns the parsed (defaults-filled) copy.
 * Throws `DomainError('validation_failed')` with zod issues.
 */
export function validateDocument<T extends AnyDocument>(doc: T): T {
  const schema = doc.kind === 'letter' ? LetterDocument : ResumeDocument;
  const parsed = schema.safeParse(doc);
  if (!parsed.success) {
    throw new DomainError('validation_failed', 'Document does not match its schema', {
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  const out = parsed.data as T;
  assertUniqueIds(out);
  return out;
}

/** Resolves a container to its mutable block list, or undefined if it does not exist / fits the other kind. */
export function resolveContainer(doc: AnyDocument, container: BlockContainer): DocumentBlock[] | undefined {
  if (container.area === 'letter_body') return doc.kind === 'letter' ? doc.body : undefined;
  if (doc.kind !== 'resume') return undefined;
  if (container.area === 'summary') return doc.summary;
  const section = doc.sections.find((s) => s.id === container.sectionId);
  const entry = section?.entries.find((e) => e.id === container.entryId);
  return entry ? entry[container.field] : undefined;
}

/** True when content in this container cannot change because its entry or section is locked. */
export function containerLocked(doc: AnyDocument, container: BlockContainer): boolean {
  if (container.area !== 'entry' || doc.kind !== 'resume') return false;
  const section = doc.sections.find((s) => s.id === container.sectionId);
  const entry = section?.entries.find((e) => e.id === container.entryId);
  return Boolean(section?.locked || entry?.locked);
}
