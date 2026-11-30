import {
  type AnyDocument,
  type BlockContainer,
  type ContactFields,
  type DocumentBlock,
  DomainError,
  type EntryKind,
  type LetterDocument,
  PartialDate,
  type ResumeDocument,
  type ResumeEntry,
  type ResumeSection,
  type SectionKind,
} from '@resume-studio/domain';
import { uniqueLocalId } from './ids';
import { moveSectionInPlace } from './section-order';
import {
  collectIds,
  containerLocked,
  findBlockSlot,
  resolveContainer,
  sortedSections,
  validateDocument,
} from './traverse';

/**
 * Pure manual-edit helpers used by the editor and the API. Each returns a new, schema-validated document
 * (the input is never mutated) or throws `DomainError`:
 * - `not_found` for unknown ids,
 * - `policy_blocked` when the target (or its entry/section) is locked — the user must unlock it first,
 * - `validation_failed` when the result would not match the schema,
 * - `bad_request` for operations that do not apply to the document kind.
 */

export type MoveDirection = 'up' | 'down';

export type LockTarget = { kind: 'block' | 'entry' | 'section'; id: string };

const notFound = (what: string, id: string) => new DomainError('not_found', `${what} "${id}" does not exist`);
const locked = (what: string, id: string) =>
  new DomainError('policy_blocked', `${what} "${id}" is locked; unlock it before editing`);

function asResume(doc: AnyDocument, action: string): ResumeDocument {
  if (doc.kind !== 'resume') throw new DomainError('bad_request', `${action} applies to resumes only`);
  return doc;
}

function mutableSection(doc: ResumeDocument, sectionId: string, allowLocked = false): ResumeSection {
  const section = doc.sections.find((s) => s.id === sectionId);
  if (!section) throw notFound('Section', sectionId);
  if (!allowLocked && section.locked) throw locked('Section', sectionId);
  return section;
}

function mutableEntry(doc: ResumeDocument, entryId: string): { entry: ResumeEntry; section: ResumeSection } {
  for (const section of doc.sections) {
    const entry = section.entries.find((e) => e.id === entryId);
    if (entry) {
      if (section.locked) throw locked('Section', section.id);
      if (entry.locked) throw locked('Entry', entryId);
      return { entry, section };
    }
  }
  throw notFound('Entry', entryId);
}

function newBlock(id: string, kind: DocumentBlock['kind'], text: string): DocumentBlock {
  return { id, kind, text, claimIds: [], requirementIds: [], locked: false };
}

function swap<T>(list: T[], index: number, direction: MoveDirection): void {
  const to = direction === 'up' ? index - 1 : index + 1;
  if (to < 0 || to >= list.length) return;
  [list[index], list[to]] = [list[to]!, list[index]!];
}

/** Replaces a block's text (manual edit). Provenance links are kept; new claims still go through checks. */
export function updateBlockText<T extends AnyDocument>(doc: T, blockId: string, text: string): T {
  const next = structuredClone(doc);
  const slot = findBlockSlot(next, blockId);
  if (!slot) throw notFound('Block', blockId);
  if (slot.effectiveLocked) throw locked('Block', blockId);
  slot.block.text = text;
  return validateDocument(next);
}

/**
 * Inserts an empty (or given-text) block into a container. `afterBlockId`: `undefined` appends at the end,
 * `null` inserts first, an id inserts after that block. Returns the new document and the new block id.
 */
export function addBlock<T extends AnyDocument>(
  doc: T,
  container: BlockContainer,
  options: { afterBlockId?: string | null; kind?: DocumentBlock['kind']; text?: string } = {},
): { doc: T; id: string } {
  const next = structuredClone(doc);
  const list = resolveContainer(next, container);
  if (!list) throw new DomainError('not_found', `Container ${JSON.stringify(container)} does not exist`);
  if (containerLocked(next, container)) throw locked('Container', JSON.stringify(container));
  let at = list.length;
  if (options.afterBlockId === null) at = 0;
  else if (options.afterBlockId !== undefined) {
    const i = list.findIndex((b) => b.id === options.afterBlockId);
    if (i < 0) throw notFound('Block', options.afterBlockId);
    at = i + 1;
  }
  const defaultKind = container.area === 'entry' && container.field === 'bullets' ? 'bullet' : 'paragraph';
  const id = uniqueLocalId('blk', new Set(collectIds(next)));
  list.splice(at, 0, newBlock(id, options.kind ?? defaultKind, options.text ?? ''));
  return { doc: validateDocument(next), id };
}

/** Adds a bullet to an entry (after `afterBlockId`, or at the end when omitted). */
export function addBullet(
  doc: ResumeDocument,
  sectionId: string,
  entryId: string,
  afterBlockId?: string | null,
  text = '',
): { doc: ResumeDocument; id: string } {
  return addBlock(
    doc,
    { area: 'entry', sectionId, entryId, field: 'bullets' },
    { afterBlockId, kind: 'bullet', text },
  );
}

/** Removes a block. Removing the headline sets it to `null`. */
export function removeBlock<T extends AnyDocument>(doc: T, blockId: string): T {
  const next = structuredClone(doc);
  const slot = findBlockSlot(next, blockId);
  if (!slot) throw notFound('Block', blockId);
  if (slot.effectiveLocked) throw locked('Block', blockId);
  if (slot.list) slot.list.splice(slot.index, 1);
  else if (next.kind === 'resume') next.headline = null;
  return validateDocument(next);
}

/** Moves a block one position within its container. A move past either end is a no-op. */
export function moveBlock<T extends AnyDocument>(doc: T, blockId: string, direction: MoveDirection): T {
  const next = structuredClone(doc);
  const slot = findBlockSlot(next, blockId);
  if (!slot) throw notFound('Block', blockId);
  if (!slot.list) throw new DomainError('bad_request', 'The headline cannot be moved');
  if (slot.effectiveLocked) throw locked('Block', blockId);
  swap(slot.list, slot.index, direction);
  return validateDocument(next);
}

/** Moves an entry one position within its section. A move past either end is a no-op. */
export function moveEntry(doc: ResumeDocument, entryId: string, direction: MoveDirection): ResumeDocument {
  const next = structuredClone(asResume(doc, 'moveEntry'));
  const { section } = mutableEntry(next, entryId);
  swap(
    section.entries,
    section.entries.findIndex((e) => e.id === entryId),
    direction,
  );
  return validateDocument(next);
}

/** Moves a section one position in display order and renumbers `order` 0..n-1. */
export function moveSection(
  doc: ResumeDocument,
  sectionId: string,
  direction: MoveDirection,
): ResumeDocument {
  const next = structuredClone(asResume(doc, 'moveSection'));
  mutableSection(next, sectionId);
  const from = sortedSections(next).findIndex((s) => s.id === sectionId);
  const to = Math.max(0, Math.min(next.sections.length - 1, direction === 'up' ? from - 1 : from + 1));
  moveSectionInPlace(next, sectionId, to);
  return validateDocument(next);
}

/** Moves a section to an absolute display index and renumbers `order` 0..n-1. */
export function moveSectionTo(doc: ResumeDocument, sectionId: string, toIndex: number): ResumeDocument {
  const next = structuredClone(asResume(doc, 'moveSectionTo'));
  mutableSection(next, sectionId);
  if (!Number.isInteger(toIndex) || toIndex < 0 || toIndex >= next.sections.length) {
    throw new DomainError('bad_request', `toIndex ${toIndex} is out of range`);
  }
  moveSectionInPlace(next, sectionId, toIndex);
  return validateDocument(next);
}

/** Locks or unlocks a block, entry or section. Locking is always allowed; this is the explicit unlock path. */
export function setLocked<T extends AnyDocument>(doc: T, target: LockTarget, isLocked: boolean): T {
  const next = structuredClone(doc);
  if (target.kind === 'block') {
    const slot = findBlockSlot(next, target.id);
    if (!slot) throw notFound('Block', target.id);
    slot.block.locked = isLocked;
  } else {
    const resume = asResume(next, 'Locking entries and sections');
    if (target.kind === 'section') {
      mutableSection(resume, target.id, true).locked = isLocked;
    } else {
      const entry = resume.sections.flatMap((s) => s.entries).find((e) => e.id === target.id);
      if (!entry) throw notFound('Entry', target.id);
      entry.locked = isLocked;
    }
  }
  return validateDocument(next);
}

const ENTRY_TEXT_FIELDS = ['organization', 'location', 'subtitle', 'url'] as const;

/**
 * Patch for entry metadata. For optional fields, `null`, an empty string, or a present key with value
 * `undefined` clears the field. `end: null` means "present" (ongoing); to remove the end date entirely,
 * pass `end: undefined` explicitly. Dates are validated as `PartialDate` (no invented precision).
 */
export interface EntryFieldsPatch {
  title?: string;
  organization?: string | null;
  location?: string | null;
  subtitle?: string | null;
  url?: string | null;
  start?: PartialDate | null;
  end?: PartialDate | null;
  /** Skill-group / language items. Trimmed; empty items are dropped. */
  items?: string[];
}

export function updateEntryFields(
  doc: ResumeDocument,
  entryId: string,
  patch: EntryFieldsPatch,
): ResumeDocument {
  const next = structuredClone(asResume(doc, 'updateEntryFields'));
  const { entry } = mutableEntry(next, entryId);
  if ('title' in patch && patch.title !== undefined) entry.title = patch.title.trim();
  if (patch.items !== undefined) entry.items = patch.items.map((i) => i.trim()).filter(Boolean);
  for (const f of ENTRY_TEXT_FIELDS) {
    if (!(f in patch)) continue;
    const v = patch[f];
    if (v === null || v === undefined || v.trim() === '') delete entry[f];
    else entry[f] = v.trim();
  }
  for (const f of ['start', 'end'] as const) {
    if (!(f in patch)) continue;
    const v = patch[f];
    if (v === undefined || (v === null && f === 'start')) {
      delete entry[f];
      continue;
    }
    if (v === null) {
      entry.end = null;
      continue;
    }
    const parsed = PartialDate.safeParse(v);
    if (!parsed.success) {
      throw new DomainError('validation_failed', `Invalid ${f} date`, {
        issues: parsed.error.issues.map((i) => i.message),
      });
    }
    entry[f] = parsed.data;
  }
  return validateDocument(next);
}

/** Updates contact fields: the resume header, or the letter sender. `null`/'' clears optional fields. */
export function updateHeader<T extends AnyDocument>(
  doc: T,
  patch: {
    fullName?: string;
    email?: string | null;
    phone?: string | null;
    location?: string | null;
    links?: ContactFields['links'];
  },
): T {
  const next = structuredClone(doc);
  const header = next.kind === 'resume' ? next.header : next.sender;
  if (patch.fullName !== undefined) header.fullName = patch.fullName.trim();
  for (const f of ['email', 'phone', 'location'] as const) {
    if (!(f in patch)) continue;
    const v = patch[f];
    if (v === null || v === undefined || v.trim() === '') delete header[f];
    else header[f] = v.trim();
  }
  if (patch.links !== undefined) header.links = structuredClone(patch.links);
  return validateDocument(next);
}

/** Updates letter-only fields (recipient, date, salutation, closing, signature). */
export function updateLetterFields(
  doc: LetterDocument,
  patch: Partial<Pick<LetterDocument, 'recipient' | 'salutation' | 'closing' | 'signature'>> & {
    date?: string | null;
  },
): LetterDocument {
  if (doc.kind !== 'letter')
    throw new DomainError('bad_request', 'updateLetterFields applies to letters only');
  const next = structuredClone(doc);
  if (patch.recipient !== undefined) next.recipient = structuredClone(patch.recipient);
  if (patch.salutation !== undefined) next.salutation = patch.salutation;
  if (patch.closing !== undefined) next.closing = patch.closing;
  if (patch.signature !== undefined) next.signature = patch.signature;
  if ('date' in patch) {
    if (patch.date === null || patch.date === undefined || patch.date.trim() === '') delete next.date;
    else next.date = patch.date.trim();
  }
  return validateDocument(next);
}

/** Appends a new, empty section at the end of the display order. */
export function addSection(
  doc: ResumeDocument,
  kind: SectionKind,
  label: string,
): { doc: ResumeDocument; id: string } {
  const next = structuredClone(asResume(doc, 'addSection'));
  const id = uniqueLocalId('sec', new Set(collectIds(next)));
  const order = next.sections.reduce((m, s) => Math.max(m, s.order + 1), 0);
  next.sections.push({ id, kind, label: label.trim(), order, entries: [], locked: false, hidden: false });
  return { doc: validateDocument(next), id };
}

const ENTRY_KIND_FOR_SECTION: Record<SectionKind, EntryKind> = {
  experience: 'experience',
  projects: 'project',
  skills: 'skill_group',
  education: 'education',
  certifications: 'certification',
  languages: 'language',
  publications: 'publication',
  custom: 'custom',
};

/**
 * Adds an empty entry to a section. `kind` defaults from the section kind. `afterEntryId`: `undefined`
 * appends, `null` inserts first, an id inserts after that entry. The title starts empty for the user to fill.
 */
export function addEntry(
  doc: ResumeDocument,
  sectionId: string,
  kind?: EntryKind,
  afterEntryId?: string | null,
): { doc: ResumeDocument; id: string } {
  const next = structuredClone(asResume(doc, 'addEntry'));
  const section = mutableSection(next, sectionId);
  let at = section.entries.length;
  if (afterEntryId === null) at = 0;
  else if (afterEntryId !== undefined) {
    const i = section.entries.findIndex((e) => e.id === afterEntryId);
    if (i < 0) throw notFound('Entry', afterEntryId);
    at = i + 1;
  }
  const entryKind = kind ?? ENTRY_KIND_FOR_SECTION[section.kind];
  const id = uniqueLocalId(
    entryKind === 'skill_group' ? 'sk' : entryKind.slice(0, 4),
    new Set(collectIds(next)),
  );
  section.entries.splice(at, 0, {
    id,
    kind: entryKind,
    title: '',
    description: [],
    bullets: [],
    items: [],
    claimIds: [],
    locked: false,
  });
  return { doc: validateDocument(next), id };
}

/** Removes an entry (blocked when it or its section is locked). */
export function removeEntry(doc: ResumeDocument, entryId: string): ResumeDocument {
  const next = structuredClone(asResume(doc, 'removeEntry'));
  const { section } = mutableEntry(next, entryId);
  section.entries = section.entries.filter((e) => e.id !== entryId);
  return validateDocument(next);
}

/** Removes a section (blocked when locked) and renumbers `order`. */
export function removeSection(doc: ResumeDocument, sectionId: string): ResumeDocument {
  const next = structuredClone(asResume(doc, 'removeSection'));
  mutableSection(next, sectionId);
  next.sections = sortedSections(next).filter((s) => s.id !== sectionId);
  next.sections.forEach((s, i) => {
    s.order = i;
  });
  return validateDocument(next);
}

export function renameSection(doc: ResumeDocument, sectionId: string, label: string): ResumeDocument {
  const next = structuredClone(asResume(doc, 'renameSection'));
  mutableSection(next, sectionId).label = label.trim();
  return validateDocument(next);
}

/** Toggles (or sets, when `hidden` is given) whether a section is rendered. Blocked when locked. */
export function toggleSectionHidden(
  doc: ResumeDocument,
  sectionId: string,
  hidden?: boolean,
): ResumeDocument {
  const next = structuredClone(asResume(doc, 'toggleSectionHidden'));
  const section = mutableSection(next, sectionId);
  section.hidden = hidden ?? !section.hidden;
  return validateDocument(next);
}
