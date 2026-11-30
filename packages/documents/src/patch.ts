import {
  type AnyDocument,
  DomainError,
  LetterDocument,
  ProposalOperation,
  ResumeDocument,
  type ResumeEntry,
  ResumeStyle,
} from '@resume-studio/domain';
import { blockHash } from './hash';
import { moveSectionInPlace } from './section-order';
import { collectIds, containerLocked, findBlockSlot, findDuplicateIds, resolveContainer } from './traverse';

export type RejectionReason =
  | 'invalid_operation'
  | 'not_found'
  | 'stale'
  | 'locked'
  | 'duplicate_id'
  | 'unsupported'
  | 'invalid_style'
  | 'invalid_result';

export interface OperationRejection {
  index: number;
  reason: RejectionReason;
  message: string;
}

export interface ApplyResult<T extends AnyDocument> {
  /** New document (the input is never mutated). A deep copy of the input when nothing applied. */
  doc: T;
  /** Indexes (into the `ops` argument) of operations that were applied, in order. */
  applied: number[];
  rejected: OperationRejection[];
}

export interface ApplyOptions {
  /**
   * `reject` (default): operations touching locked blocks, entries or sections are rejected.
   * `allow`: only for user-originated operations after the user explicitly unlocked the target in the UI.
   * AI / external-agent proposals must always use `reject`.
   */
  lockedPolicy?: 'reject' | 'allow';
}

class Rejection extends Error {
  constructor(
    public readonly reason: RejectionReason,
    message: string,
  ) {
    super(message);
  }
}

const rejection = (reason: RejectionReason, message: string) => new Rejection(reason, message);

function entryBlockIds(entry: ResumeEntry): string[] {
  return [...entry.description, ...entry.bullets].map((b) => b.id);
}

function applyOne(doc: AnyDocument, op: ProposalOperation, allowLocked: boolean): void {
  switch (op.op) {
    case 'insertBlock': {
      const list = resolveContainer(doc, op.container);
      if (!list)
        throw rejection(
          'not_found',
          `Container ${JSON.stringify(op.container)} does not exist in this ${doc.kind}`,
        );
      if (!allowLocked && containerLocked(doc, op.container)) {
        throw rejection('locked', 'Cannot insert into a locked entry or section');
      }
      if (collectIds(doc).includes(op.block.id))
        throw rejection('duplicate_id', `Id "${op.block.id}" already exists`);
      let at = 0;
      if (op.afterBlockId !== null) {
        const i = list.findIndex((b) => b.id === op.afterBlockId);
        if (i < 0) throw rejection('not_found', `Block "${op.afterBlockId}" is not in the target container`);
        at = i + 1;
      }
      list.splice(at, 0, structuredClone(op.block));
      return;
    }
    case 'replaceText':
    case 'removeBlock': {
      const slot = findBlockSlot(doc, op.blockId);
      if (!slot) throw rejection('not_found', `Block "${op.blockId}" does not exist`);
      if (!allowLocked && slot.effectiveLocked) throw rejection('locked', `Block "${op.blockId}" is locked`);
      if (blockHash(slot.block) !== op.oldHash) {
        throw rejection('stale', `Block "${op.blockId}" changed since the proposal was created`);
      }
      if (op.op === 'replaceText') {
        slot.block.text = op.text;
        // Provenance follows the new text when the operation cites claims/requirements.
        if (op.claimIds.length) slot.block.claimIds = [...op.claimIds];
        if (op.requirementIds.length) slot.block.requirementIds = [...op.requirementIds];
      } else if (slot.list) {
        slot.list.splice(slot.index, 1);
      } else if (doc.kind === 'resume') {
        doc.headline = null;
      }
      return;
    }
    case 'moveSection': {
      if (doc.kind !== 'resume') throw rejection('unsupported', 'Letters have no sections');
      const section = doc.sections.find((s) => s.id === op.sectionId);
      if (!section) throw rejection('not_found', `Section "${op.sectionId}" does not exist`);
      if (op.toIndex >= doc.sections.length)
        throw rejection('invalid_operation', `toIndex ${op.toIndex} is out of range`);
      if (!allowLocked && section.locked) throw rejection('locked', `Section "${op.sectionId}" is locked`);
      moveSectionInPlace(doc, op.sectionId, op.toIndex);
      return;
    }
    case 'addEntry': {
      if (doc.kind !== 'resume') throw rejection('unsupported', 'Letters have no entries');
      const section = doc.sections.find((s) => s.id === op.sectionId);
      if (!section) throw rejection('not_found', `Section "${op.sectionId}" does not exist`);
      if (!allowLocked && section.locked) throw rejection('locked', `Section "${op.sectionId}" is locked`);
      const existing = new Set(collectIds(doc));
      const incoming = [op.entry.id, ...entryBlockIds(op.entry)];
      const clash = incoming.find((id, i) => existing.has(id) || incoming.indexOf(id) !== i);
      if (clash) throw rejection('duplicate_id', `Id "${clash}" already exists`);
      let at = 0;
      if (op.afterEntryId !== null) {
        const i = section.entries.findIndex((e) => e.id === op.afterEntryId);
        if (i < 0)
          throw rejection('not_found', `Entry "${op.afterEntryId}" is not in section "${op.sectionId}"`);
        at = i + 1;
      }
      section.entries.splice(at, 0, structuredClone(op.entry));
      return;
    }
    case 'setStyle': {
      const patch = Object.fromEntries(Object.entries(op.patch).filter(([, v]) => v !== undefined));
      const merged = ResumeStyle.safeParse({ ...doc.style, ...patch });
      if (!merged.success) {
        throw rejection(
          'invalid_style',
          merged.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        );
      }
      doc.style = merged.data;
      return;
    }
  }
}

function validateWhole<T extends AnyDocument>(doc: T): T {
  const schema = doc.kind === 'letter' ? LetterDocument : ResumeDocument;
  const parsed = schema.safeParse(doc);
  if (!parsed.success) {
    throw rejection(
      'invalid_result',
      parsed.error.issues
        .slice(0, 5)
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; '),
    );
  }
  const dup = findDuplicateIds(parsed.data);
  if (dup.length) throw rejection('duplicate_id', `Duplicate ids: ${dup.join(', ')}`);
  return parsed.data as T;
}

/**
 * Applies typed proposal operations to a document, in order, each against the result of the previous
 * accepted ones. Pure: the input is deep-cloned and never mutated. Each operation is validated
 * (operation schema, target existence, lock state, `oldHash` freshness, id uniqueness, style bounds) and
 * the resulting document is re-validated against its schema; a failing operation is rejected and leaves
 * the working document exactly as before that operation.
 */
export function applyOperations<T extends AnyDocument>(
  doc: T,
  ops: readonly unknown[],
  options: ApplyOptions = {},
): ApplyResult<T> {
  const allowLocked = options.lockedPolicy === 'allow';
  let working = structuredClone(doc);
  const applied: number[] = [];
  const rejected: OperationRejection[] = [];
  ops.forEach((raw, index) => {
    const parsed = ProposalOperation.safeParse(raw);
    if (!parsed.success) {
      const isStyle = typeof raw === 'object' && raw !== null && (raw as { op?: unknown }).op === 'setStyle';
      rejected.push({
        index,
        reason: isStyle ? 'invalid_style' : 'invalid_operation',
        message: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      });
      return;
    }
    const candidate = structuredClone(working);
    try {
      applyOne(candidate, parsed.data, allowLocked);
      working = validateWhole(candidate);
      applied.push(index);
    } catch (err) {
      if (err instanceof Rejection) rejected.push({ index, reason: err.reason, message: err.message });
      else throw err;
    }
  });
  return { doc: working, applied, rejected };
}

/**
 * Applies operations all-or-nothing (used when a user accepts a subset of a proposal: the caller passes
 * only the accepted operations). Returns the new document; throws `DomainError` without producing any
 * partial result if ANY operation is rejected:
 * `stale_revision` (409) when an operation is stale, `policy_blocked` when one targets locked content,
 * otherwise `validation_failed`. `details.rejected` lists every rejection.
 */
export function applyAtomically<T extends AnyDocument>(
  doc: T,
  ops: readonly unknown[],
  options: ApplyOptions = {},
): T {
  const result = applyOperations(doc, ops, options);
  if (result.rejected.length === 0) return result.doc;
  const reasons = new Set(result.rejected.map((r) => r.reason));
  const code = reasons.has('stale')
    ? 'stale_revision'
    : reasons.has('locked')
      ? 'policy_blocked'
      : 'validation_failed';
  const first = result.rejected[0]!;
  throw new DomainError(
    code,
    `${result.rejected.length} of ${ops.length} operation(s) rejected; nothing was applied. First: #${first.index} ${first.reason}: ${first.message}`,
    { rejected: result.rejected },
  );
}
