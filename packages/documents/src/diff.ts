import type { AnyDocument, ResumeDocument, ResumeEntry, ResumeSection } from '@resume-studio/domain';
import { canonicalJson } from './hash';
import { type BlockLocation, type BlockRef, listBlocks, sortedSections } from './traverse';

export interface WordSegment {
  op: 'equal' | 'insert' | 'delete';
  text: string;
}

export type ContentChange =
  | { type: 'document_field_changed'; field: string; before: unknown; after: unknown }
  | { type: 'header_field_changed'; field: string; before: unknown; after: unknown }
  | { type: 'section_added'; sectionId: string; label: string; index: number }
  | { type: 'section_removed'; sectionId: string; label: string; index: number }
  | { type: 'section_reordered'; sectionId: string; label: string; fromIndex: number; toIndex: number }
  | { type: 'section_renamed'; sectionId: string; before: string; after: string }
  | { type: 'section_hidden_changed'; sectionId: string; hidden: boolean }
  | { type: 'section_kind_changed'; sectionId: string; before: string; after: string }
  | { type: 'lock_changed'; target: 'section' | 'entry' | 'block'; id: string; locked: boolean }
  | { type: 'entry_added'; sectionId: string; entryId: string; title: string; index: number }
  | { type: 'entry_removed'; sectionId: string; entryId: string; title: string; index: number }
  | {
      type: 'entry_moved';
      entryId: string;
      title: string;
      fromSectionId: string;
      toSectionId: string;
      fromIndex: number;
      toIndex: number;
    }
  | { type: 'entry_field_changed'; entryId: string; field: string; before: unknown; after: unknown }
  | { type: 'block_added'; blockId: string; container: BlockLocation; path: string; text: string }
  | { type: 'block_removed'; blockId: string; container: BlockLocation; path: string; text: string }
  | {
      type: 'block_text_changed';
      blockId: string;
      container: BlockLocation;
      path: string;
      before: string;
      after: string;
      segments: WordSegment[];
    }
  | {
      type: 'block_moved';
      blockId: string;
      from: BlockLocation;
      to: BlockLocation;
      fromPath: string;
      toPath: string;
    }
  | { type: 'block_kind_changed'; blockId: string; before: string; after: string }
  | {
      type: 'block_links_changed';
      blockId: string;
      claimIds: { added: string[]; removed: string[] };
      requirementIds: { added: string[]; removed: string[] };
    };

export interface StyleChange {
  type: 'style_token_changed';
  /** Dotted token path, e.g. `fontSizePt` or `marginsMm.top`. */
  token: string;
  before: unknown;
  after: unknown;
}

export interface DocumentDiff {
  /** Content changes in deterministic document order (header, sections, entries, blocks). */
  contentChanges: ContentChange[];
  /** Style/design token changes, reported separately from content (§11.3, §13.1). */
  styleChanges: StyleChange[];
  hasChanges: boolean;
}

const eq = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);

/** Indexes (into `a`) of elements that belong to a longest common subsequence of `a` and `b`. */
function lcsKeep<T>(
  a: readonly T[],
  b: readonly T[],
  same: (x: T, y: T) => boolean,
): { inA: boolean[]; inB: boolean[] } {
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i]![j] = same(a[i]!, b[j]!) ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const inA = new Array<boolean>(n).fill(false);
  const inB = new Array<boolean>(m).fill(false);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (same(a[i]!, b[j]!)) {
      inA[i] = true;
      inB[j] = true;
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else j++;
  }
  return { inA, inB };
}

/**
 * Splits text into word tokens that carry their trailing whitespace (plus a leading-whitespace token when
 * present). Concatenating the tokens yields the input. Keeping whitespace attached avoids diffs that
 * "match" on single spaces and fragment replacements.
 */
export function tokenizeWords(text: string): string[] {
  return text.match(/^\s+|\S+\s*/g) ?? [];
}

const MAX_LCS_CELLS = 4_000_000;

/**
 * Word-level diff using an LCS over word/whitespace tokens. Adjacent segments with the same op are merged.
 * Invariant: joining `equal`+`delete` segments yields `before`; joining `equal`+`insert` yields `after`.
 */
export function diffWords(before: string, after: string): WordSegment[] {
  if (before === after) return before ? [{ op: 'equal', text: before }] : [];
  const a = tokenizeWords(before);
  const b = tokenizeWords(after);
  const raw: WordSegment[] = [];
  if ((a.length + 1) * (b.length + 1) > MAX_LCS_CELLS) {
    if (before) raw.push({ op: 'delete', text: before });
    if (after) raw.push({ op: 'insert', text: after });
    return raw;
  }
  const { inA, inB } = lcsKeep(a, b, (x, y) => x === y);
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && !inA[i]) raw.push({ op: 'delete', text: a[i++]! });
    else if (j < b.length && !inB[j]) raw.push({ op: 'insert', text: b[j++]! });
    else {
      raw.push({ op: 'equal', text: a[i]! });
      i++;
      j++;
    }
  }
  const merged: WordSegment[] = [];
  for (const seg of raw) {
    const last = merged[merged.length - 1];
    if (last && last.op === seg.op) last.text += seg.text;
    else merged.push({ ...seg });
  }
  return merged;
}

function flatten(value: unknown, prefix: string, out: Map<string, unknown>): void {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of Object.keys(value).sort()) {
      flatten((value as Record<string, unknown>)[key], prefix ? `${prefix}.${key}` : key, out);
    }
  } else {
    out.set(prefix, value);
  }
}

function fieldChanges(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  fields: readonly string[],
  prefix: string,
): Array<{ field: string; before: unknown; after: unknown }> {
  const out: Array<{ field: string; before: unknown; after: unknown }> = [];
  for (const f of fields) {
    if (!eq(before[f], after[f])) out.push({ field: `${prefix}${f}`, before: before[f], after: after[f] });
  }
  return out;
}

const CONTACT_FIELDS = ['fullName', 'email', 'phone', 'location', 'links'] as const;
const ENTRY_FIELDS = [
  'kind',
  'title',
  'organization',
  'location',
  'subtitle',
  'url',
  'start',
  'end',
  'items',
  'claimIds',
] as const;

function diffSections(before: ResumeDocument, after: ResumeDocument, out: ContentChange[]): void {
  const bSorted = sortedSections(before);
  const aSorted = sortedSections(after);
  const bById = new Map(bSorted.map((s, i) => [s.id, { s, i }]));
  const aById = new Map(aSorted.map((s, i) => [s.id, { s, i }]));

  bSorted.forEach((s, i) => {
    if (!aById.has(s.id)) out.push({ type: 'section_removed', sectionId: s.id, label: s.label, index: i });
  });
  aSorted.forEach((s, i) => {
    if (!bById.has(s.id)) out.push({ type: 'section_added', sectionId: s.id, label: s.label, index: i });
  });

  const commonB = bSorted.filter((s) => aById.has(s.id)).map((s) => s.id);
  const commonA = aSorted.filter((s) => bById.has(s.id)).map((s) => s.id);
  const { inB: keptA } = lcsKeep(commonB, commonA, (x, y) => x === y);
  commonA.forEach((id, k) => {
    if (!keptA[k]) {
      const b = bById.get(id)!;
      const a = aById.get(id)!;
      out.push({ type: 'section_reordered', sectionId: id, label: a.s.label, fromIndex: b.i, toIndex: a.i });
    }
  });

  for (const s of aSorted) {
    const prev = bById.get(s.id)?.s;
    if (!prev) continue;
    if (prev.label !== s.label)
      out.push({ type: 'section_renamed', sectionId: s.id, before: prev.label, after: s.label });
    if (prev.kind !== s.kind)
      out.push({ type: 'section_kind_changed', sectionId: s.id, before: prev.kind, after: s.kind });
    if (prev.hidden !== s.hidden)
      out.push({ type: 'section_hidden_changed', sectionId: s.id, hidden: s.hidden });
    if (prev.locked !== s.locked)
      out.push({ type: 'lock_changed', target: 'section', id: s.id, locked: s.locked });
  }
}

interface EntryPos {
  entry: ResumeEntry;
  section: ResumeSection;
  index: number;
}

function entryPositions(doc: ResumeDocument): Map<string, EntryPos> {
  const m = new Map<string, EntryPos>();
  for (const section of sortedSections(doc)) {
    section.entries.forEach((entry, index) => {
      m.set(entry.id, { entry, section, index });
    });
  }
  return m;
}

function diffEntries(before: ResumeDocument, after: ResumeDocument, out: ContentChange[]): void {
  const bPos = entryPositions(before);
  const aPos = entryPositions(after);
  for (const [id, p] of bPos) {
    if (!aPos.has(id)) {
      out.push({
        type: 'entry_removed',
        sectionId: p.section.id,
        entryId: id,
        title: p.entry.title,
        index: p.index,
      });
    }
  }
  for (const [id, p] of aPos) {
    if (!bPos.has(id)) {
      out.push({
        type: 'entry_added',
        sectionId: p.section.id,
        entryId: id,
        title: p.entry.title,
        index: p.index,
      });
    }
  }
  // Moves: across sections, or out of LCS order within the same section.
  for (const section of sortedSections(after)) {
    const prevSection = before.sections.find((s) => s.id === section.id);
    const prevIds = (prevSection?.entries ?? [])
      .map((e) => e.id)
      .filter((id) => aPos.get(id)?.section.id === section.id);
    const curIds = section.entries.map((e) => e.id).filter((id) => bPos.get(id)?.section.id === section.id);
    const { inB } = lcsKeep(prevIds, curIds, (x, y) => x === y);
    for (const [k, entry] of section.entries.entries()) {
      const prev = bPos.get(entry.id);
      if (!prev) continue;
      const crossSection = prev.section.id !== section.id;
      const reordered = !crossSection && !inB[curIds.indexOf(entry.id)];
      if (crossSection || reordered) {
        out.push({
          type: 'entry_moved',
          entryId: entry.id,
          title: entry.title,
          fromSectionId: prev.section.id,
          toSectionId: section.id,
          fromIndex: prev.index,
          toIndex: k,
        });
      }
    }
  }
  for (const [id, p] of aPos) {
    const prev = bPos.get(id);
    if (!prev) continue;
    const b = prev.entry as unknown as Record<string, unknown>;
    const a = p.entry as unknown as Record<string, unknown>;
    for (const c of fieldChanges(b, a, ENTRY_FIELDS, ''))
      out.push({ type: 'entry_field_changed', entryId: id, ...c });
    if (prev.entry.locked !== p.entry.locked)
      out.push({ type: 'lock_changed', target: 'entry', id, locked: p.entry.locked });
  }
}

const containerKey = (c: BlockLocation) => canonicalJson(c);

function setDiff(before: string[], after: string[]) {
  const b = new Set(before);
  const a = new Set(after);
  return { added: after.filter((x) => !b.has(x)), removed: before.filter((x) => !a.has(x)) };
}

function diffBlocks(before: AnyDocument, after: AnyDocument, out: ContentChange[]): void {
  const bList = listBlocks(before);
  const aList = listBlocks(after);
  const bById = new Map(bList.map((r) => [r.block.id, r]));
  const aById = new Map(aList.map((r) => [r.block.id, r]));

  // Group surviving blocks by (same) container to find in-container reorders via LCS.
  const reordered = new Set<string>();
  const groups = new Map<string, { b: string[]; a: string[] }>();
  const push = (r: BlockRef, side: 'a' | 'b') => {
    const key = containerKey(r.container);
    const g = groups.get(key) ?? { a: [], b: [] };
    g[side].push(r.block.id);
    groups.set(key, g);
  };
  for (const r of bList) {
    const other = aById.get(r.block.id);
    if (other && containerKey(other.container) === containerKey(r.container)) push(r, 'b');
  }
  for (const r of aList) {
    const other = bById.get(r.block.id);
    if (other && containerKey(other.container) === containerKey(r.container)) push(r, 'a');
  }
  for (const g of groups.values()) {
    const { inB } = lcsKeep(g.b, g.a, (x, y) => x === y);
    g.a.forEach((id, k) => {
      if (!inB[k]) reordered.add(id);
    });
  }

  for (const r of aList) {
    const prev = bById.get(r.block.id);
    if (!prev) {
      out.push({
        type: 'block_added',
        blockId: r.block.id,
        container: r.container,
        path: r.path,
        text: r.block.text,
      });
      continue;
    }
    if (containerKey(prev.container) !== containerKey(r.container) || reordered.has(r.block.id)) {
      out.push({
        type: 'block_moved',
        blockId: r.block.id,
        from: prev.container,
        to: r.container,
        fromPath: prev.path,
        toPath: r.path,
      });
    }
    if (prev.block.text !== r.block.text) {
      out.push({
        type: 'block_text_changed',
        blockId: r.block.id,
        container: r.container,
        path: r.path,
        before: prev.block.text,
        after: r.block.text,
        segments: diffWords(prev.block.text, r.block.text),
      });
    }
    if (prev.block.kind !== r.block.kind) {
      out.push({
        type: 'block_kind_changed',
        blockId: r.block.id,
        before: prev.block.kind,
        after: r.block.kind,
      });
    }
    const claimIds = setDiff(prev.block.claimIds, r.block.claimIds);
    const requirementIds = setDiff(prev.block.requirementIds, r.block.requirementIds);
    if (
      claimIds.added.length ||
      claimIds.removed.length ||
      requirementIds.added.length ||
      requirementIds.removed.length
    ) {
      out.push({ type: 'block_links_changed', blockId: r.block.id, claimIds, requirementIds });
    }
    if (prev.block.locked !== r.block.locked) {
      out.push({ type: 'lock_changed', target: 'block', id: r.block.id, locked: r.block.locked });
    }
  }
  for (const r of bList) {
    if (!aById.has(r.block.id)) {
      out.push({
        type: 'block_removed',
        blockId: r.block.id,
        container: r.container,
        path: r.path,
        text: r.block.text,
      });
    }
  }
}

/**
 * Field-level semantic diff between two versions of the same document kind. Content and style changes are
 * returned separately. Output order is deterministic for given inputs: document/header fields, sections,
 * entries, then blocks (in `after` document order, followed by removed blocks in `before` order).
 */
export function diffDocuments(before: AnyDocument, after: AnyDocument): DocumentDiff {
  if (before.kind !== after.kind) throw new Error(`Cannot diff a ${before.kind} against a ${after.kind}`);
  const content: ContentChange[] = [];
  const b = before as unknown as Record<string, unknown>;
  const a = after as unknown as Record<string, unknown>;
  for (const c of fieldChanges(b, a, ['locale', 'candidateId'], ''))
    content.push({ type: 'document_field_changed', ...c });

  if (before.kind === 'resume' && after.kind === 'resume') {
    for (const c of fieldChanges(b, a, ['templateVersionId', 'sourceVersionIds'], '')) {
      content.push({ type: 'document_field_changed', ...c });
    }
    for (const c of fieldChanges(before.header, after.header, CONTACT_FIELDS, 'header.')) {
      content.push({ type: 'header_field_changed', ...c });
    }
    diffSections(before, after, content);
    diffEntries(before, after, content);
  } else if (before.kind === 'letter' && after.kind === 'letter') {
    for (const c of fieldChanges(before.sender, after.sender, CONTACT_FIELDS, 'sender.')) {
      content.push({ type: 'header_field_changed', ...c });
    }
    for (const c of fieldChanges(
      before.recipient,
      after.recipient,
      ['name', 'title', 'company', 'address'],
      'recipient.',
    )) {
      content.push({ type: 'header_field_changed', ...c });
    }
    for (const c of fieldChanges(b, a, ['date', 'salutation', 'closing', 'signature'], '')) {
      content.push({ type: 'header_field_changed', ...c });
    }
  }
  diffBlocks(before, after, content);

  const bStyle = new Map<string, unknown>();
  const aStyle = new Map<string, unknown>();
  flatten(before.style, '', bStyle);
  flatten(after.style, '', aStyle);
  const tokens = [...new Set([...bStyle.keys(), ...aStyle.keys()])].sort();
  const styleChanges: StyleChange[] = [];
  for (const token of tokens) {
    if (!eq(bStyle.get(token), aStyle.get(token))) {
      styleChanges.push({
        type: 'style_token_changed',
        token,
        before: bStyle.get(token),
        after: aStyle.get(token),
      });
    }
  }
  return { contentChanges: content, styleChanges, hasChanges: content.length > 0 || styleChanges.length > 0 };
}
