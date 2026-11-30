import { z } from 'zod';
import { Id, LocalId } from './common';
import { DocumentBlock, ResumeEntry, ResumeStyle } from './documents';

/** Where a block lives: header summary, an entry's description/bullets, or the letter body. */
export const BlockContainer = z.discriminatedUnion('area', [
  z.object({ area: z.literal('summary') }),
  z.object({ area: z.literal('letter_body') }),
  z.object({
    area: z.literal('entry'),
    sectionId: LocalId,
    entryId: LocalId,
    field: z.enum(['description', 'bullets']),
  }),
]);
export type BlockContainer = z.infer<typeof BlockContainer>;

const OpBase = {
  rationale: z.string().min(1).max(2000),
  claimIds: z.array(Id).default([]),
  requirementIds: z.array(Id).default([]),
  risk: z.enum(['low', 'medium', 'high']).default('low'),
};

/** Typed patch operations targeting stable ids (§11.3). `oldHash` guards against stale edits. */
export const ProposalOperation = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('insertBlock'),
    container: BlockContainer,
    afterBlockId: LocalId.nullable(),
    block: DocumentBlock,
    ...OpBase,
  }),
  z.object({
    op: z.literal('replaceText'),
    blockId: LocalId,
    oldHash: z.string().min(8),
    text: z.string().max(4000),
    ...OpBase,
  }),
  z.object({ op: z.literal('removeBlock'), blockId: LocalId, oldHash: z.string().min(8), ...OpBase }),
  z.object({ op: z.literal('moveSection'), sectionId: LocalId, toIndex: z.number().int().min(0), ...OpBase }),
  z.object({
    op: z.literal('addEntry'),
    sectionId: LocalId,
    afterEntryId: LocalId.nullable(),
    entry: ResumeEntry,
    ...OpBase,
  }),
  z.object({ op: z.literal('setStyle'), patch: ResumeStyle.partial(), ...OpBase }),
]);
export type ProposalOperation = z.infer<typeof ProposalOperation>;

export const ProposalStatus = z.enum(['pending', 'partially_applied', 'applied', 'rejected', 'stale']);
export type ProposalStatus = z.infer<typeof ProposalStatus>;

export const ProposalOrigin = z.enum(['copilot', 'workflow', 'external_agent', 'user']);
