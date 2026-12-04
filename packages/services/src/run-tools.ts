/**
 * Host tool broker for runs (SPEC §9.6, §18.1). Models never call tools directly: the run engine plans reads and
 * writes and executes them here. The broker enforces, outside model control:
 *  - an allow-list of host tools (anything else is denied and logged),
 *  - per-tool host permissions (effective = skill-requested ∩ granted; `script:execute` is always denied),
 *  - the run's candidate scope (tools take no candidate id; document ids are verified against the run candidate),
 *  - a per-run tool-call budget,
 *  - a run event for every call, successful or not.
 */

import { DraftOperation } from '@resume-studio/ai';
import { type DbOrTx, documents } from '@resume-studio/db';
import {
  blockHash,
  collectIds,
  findBlock,
  findEntry,
  findSection,
  listBlocks,
  uniqueLocalId,
} from '@resume-studio/documents';
import {
  type AnyDocument,
  Id,
  type ProposalOperation,
  ProposalOperation as ProposalOperationSchema,
  ResumeEntry,
} from '@resume-studio/domain';
import { redactObject } from '@resume-studio/security';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Actor } from './actor';

// ───────────────────────────── data access contract ─────────────────────────────

export interface ClaimLite {
  id: string;
  entityLabel: string;
  predicate: string;
  valueText: string;
}

export interface JobLite {
  title: string;
  company: string;
  requirements: Array<{
    id: string;
    phrase: string;
    priority: string;
    weight: number;
    canonical?: string;
    type?: string;
  }>;
  postingText: string;
}

export interface DocumentLite {
  id: string;
  candidateId: string;
  applicationId: string | null;
  kind: string;
  title: string;
  draftRevision: number;
  content: AnyDocument;
}

/** The only data the run engine reads. Implemented over the evidence/jobs/documents services; fakeable in tests. */
export interface RunDataSources {
  /** Confirmed claims usable as assertions (never disputed, inferred or unknown). */
  listConfirmedClaims(actor: Actor, candidateId: string): Promise<ClaimLite[]>;
  getApplication(
    actor: Actor,
    applicationId: string,
  ): Promise<{ id: string; candidateId: string; jobId: string; jobSnapshotId: string | null }>;
  getJob(actor: Actor, jobId: string, snapshotId?: string | null): Promise<JobLite>;
  getDocument(actor: Actor, documentId: string): Promise<DocumentLite>;
}

export interface ProposalWriter {
  create(
    tx: DbOrTx,
    actor: Actor,
    documentId: string,
    input: { baseRevision: number; summary: string; operations: ProposalOperation[]; runId: string },
  ): Promise<{ id: string }>;
}

// ───────────────────────────── proposal edits (deterministic guard) ─────────────────────────────

export interface ModelEdit {
  blockId: string;
  text: string;
  rationale: string;
  claimIds: string[];
}

export interface RejectedEdit {
  blockId: string;
  reason:
    | 'block_not_found'
    | 'block_locked'
    | 'no_change'
    | 'duplicate_block'
    | 'no_supporting_claim'
    | 'unknown_claim'
    | 'unsupported_number'
    | 'target_not_found'
    | 'target_locked'
    | 'invalid_operation';
}

const NUMBER_RE = /\d[\d.,]*\d%?|\d%?/g;
export const numbersIn = (text: string) =>
  new Set((text.match(NUMBER_RE) ?? []).map((n) => n.replace(/[.,]+$/, '')));

/**
 * Turns model-suggested edits into typed `replaceText` operations, keeping only edits the host can verify:
 * the block exists and is unlocked, every cited claim is a confirmed claim of this candidate, at least one claim is
 * cited, and no number appears that is absent from the original text and the cited claims. Anything else is dropped
 * and reported; the model cannot widen the evidence set.
 */
export function buildEditOperations(
  doc: AnyDocument,
  allowedClaims: ReadonlyMap<string, ClaimLite>,
  edits: readonly ModelEdit[],
): { operations: ProposalOperation[]; rejected: RejectedEdit[] } {
  const operations: ProposalOperation[] = [];
  const rejected: RejectedEdit[] = [];
  const seen = new Set<string>();
  for (const edit of edits) {
    const reject = (reason: RejectedEdit['reason']) =>
      rejected.push({ blockId: edit.blockId.slice(0, 80), reason });
    if (seen.has(edit.blockId)) {
      reject('duplicate_block');
      continue;
    }
    const ref = findBlock(doc, edit.blockId);
    if (!ref) {
      reject('block_not_found');
      continue;
    }
    if (ref.effectiveLocked) {
      reject('block_locked');
      continue;
    }
    if (edit.text.trim() === ref.block.text.trim()) {
      reject('no_change');
      continue;
    }
    const cited = [...new Set(edit.claimIds)];
    if (cited.length === 0) {
      reject('no_supporting_claim');
      continue;
    }
    if (cited.some((id) => !allowedClaims.has(id))) {
      reject('unknown_claim');
      continue;
    }
    const known = new Set([
      ...numbersIn(ref.block.text),
      ...cited.flatMap((id) => [...numbersIn(allowedClaims.get(id)?.valueText ?? '')]),
    ]);
    const novel = [...numbersIn(edit.text)].filter((n) => !known.has(n));
    if (novel.length > 0) {
      reject('unsupported_number');
      continue;
    }
    seen.add(edit.blockId);
    operations.push(
      ProposalOperationSchema.parse({
        op: 'replaceText',
        blockId: edit.blockId,
        oldHash: blockHash(ref.block),
        text: edit.text,
        rationale: edit.rationale,
        claimIds: cited,
        risk: numbersIn(edit.text).size > 0 ? 'medium' : 'low',
      }),
    );
  }
  return { operations, rejected };
}

// ───────────────────────────── typed draft operations (deterministic guard) ─────────────────────────────

export interface DraftBuildOptions {
  /** Requirement ids of the run job. Model-supplied requirement refs outside this set are dropped. */
  requirementIds?: ReadonlySet<string>;
}

/**
 * Turns model draft operations into typed `ProposalOperation`s the user can accept one by one. The host generates
 * every id, computes every `oldHash`, derives claim refs for removals from the block itself and verifies:
 * the target exists and is unlocked, every cited claim is a confirmed claim of this candidate, at least one claim is
 * cited for any added or rewritten text, and no number appears that the cited claims (and, for rewrites, the
 * original text) do not contain. Anything else is dropped and reported; the model cannot widen the evidence set.
 */
export function buildDraftOperations(
  doc: AnyDocument,
  allowedClaims: ReadonlyMap<string, ClaimLite>,
  ops: readonly DraftOperation[],
  opts: DraftBuildOptions = {},
): { operations: ProposalOperation[]; rejected: RejectedEdit[] } {
  const operations: ProposalOperation[] = [];
  const rejected: RejectedEdit[] = [];
  const touched = new Set<string>();
  const taken = new Set(collectIds(doc));
  const movedSections = new Set<string>();
  const reqs = (ids: readonly string[]) =>
    [...new Set(ids)].filter((id) => Id.safeParse(id).success && (opts.requirementIds?.has(id) ?? false));

  const claimNumbers = (ids: readonly string[]) =>
    new Set(ids.flatMap((id) => [...numbersIn(allowedClaims.get(id)?.valueText ?? '')]));
  const novelNumbers = (texts: readonly string[], known: ReadonlySet<string>) =>
    texts.flatMap((t) => [...numbersIn(t)]).filter((n) => !known.has(n));
  const newId = (prefix: string) => {
    const id = uniqueLocalId(prefix, taken);
    taken.add(id);
    return id;
  };

  for (const op of ops) {
    const target =
      op.op === 'moveSection'
        ? op.sectionId
        : op.op === 'insertBlock'
          ? op.entryId
          : op.op === 'addEntry'
            ? op.entry.title
            : op.blockId;
    const reject = (reason: RejectedEdit['reason']) =>
      rejected.push({ blockId: target.slice(0, 80), reason });

    /** Returns the de-duplicated citations, or null after recording why the operation cannot be verified. */
    const checkCitations = (claimIds: readonly string[]): string[] | null => {
      const cited = [...new Set(claimIds)];
      if (cited.length === 0) {
        reject('no_supporting_claim');
        return null;
      }
      if (cited.some((id) => !allowedClaims.has(id))) {
        reject('unknown_claim');
        return null;
      }
      return cited;
    };

    switch (op.op) {
      case 'replaceText': {
        if (touched.has(op.blockId)) {
          reject('duplicate_block');
          break;
        }
        const r = buildEditOperations(doc, allowedClaims, [op]);
        if (r.rejected.length > 0) {
          rejected.push(...r.rejected);
          break;
        }
        touched.add(op.blockId);
        for (const o of r.operations) {
          operations.push(
            o.op === 'replaceText'
              ? ProposalOperationSchema.parse({ ...o, requirementIds: reqs(op.requirementIds) })
              : o,
          );
        }
        break;
      }
      case 'removeBlock': {
        if (touched.has(op.blockId)) {
          reject('duplicate_block');
          break;
        }
        const ref = findBlock(doc, op.blockId);
        if (!ref) {
          reject('block_not_found');
          break;
        }
        if (ref.effectiveLocked) {
          reject('block_locked');
          break;
        }
        touched.add(op.blockId);
        operations.push(
          ProposalOperationSchema.parse({
            op: 'removeBlock',
            blockId: op.blockId,
            oldHash: blockHash(ref.block),
            rationale: op.rationale,
            // Provenance of the removed text, so the omission ledger can attach this rationale to its claims.
            claimIds: ref.block.claimIds.filter((id) => Id.safeParse(id).success),
            risk: 'medium',
          }),
        );
        break;
      }
      case 'insertBlock': {
        if (doc.kind !== 'resume') {
          reject('invalid_operation');
          break;
        }
        const section = findSection(doc, op.sectionId);
        const entry = findEntry(doc, op.entryId);
        if (!section || !entry || entry.section.id !== section.section.id) {
          reject('target_not_found');
          break;
        }
        if (entry.effectiveLocked) {
          reject('target_locked');
          break;
        }
        const cited = checkCitations(op.claimIds);
        if (!cited) break;
        if (novelNumbers([op.text], claimNumbers(cited)).length > 0) {
          reject('unsupported_number');
          break;
        }
        const list = entry.entry[op.field];
        const after =
          op.afterBlockId !== null && list.some((b) => b.id === op.afterBlockId)
            ? op.afterBlockId
            : (list.at(-1)?.id ?? null);
        operations.push(
          ProposalOperationSchema.parse({
            op: 'insertBlock',
            container: { area: 'entry', sectionId: op.sectionId, entryId: op.entryId, field: op.field },
            afterBlockId: after,
            block: {
              id: newId('blk'),
              kind: op.field === 'bullets' ? 'bullet' : 'paragraph',
              text: op.text,
              claimIds: cited,
              requirementIds: reqs(op.requirementIds),
              locked: false,
            },
            rationale: op.rationale,
            claimIds: cited,
            requirementIds: reqs(op.requirementIds),
            risk: numbersIn(op.text).size > 0 ? 'medium' : 'low',
          }),
        );
        break;
      }
      case 'addEntry': {
        if (doc.kind !== 'resume') {
          reject('invalid_operation');
          break;
        }
        const section = findSection(doc, op.sectionId);
        if (!section) {
          reject('target_not_found');
          break;
        }
        if (section.section.locked) {
          reject('target_locked');
          break;
        }
        const e = op.entry;
        const bulletCitations: string[][] = [];
        let bad = false;
        for (const b of e.bullets) {
          const c = checkCitations(b.claimIds);
          if (!c) {
            bad = true;
            break;
          }
          bulletCitations.push(c);
        }
        if (bad) break;
        const cited = checkCitations([...op.claimIds, ...bulletCitations.flat()]);
        if (!cited) break;
        const texts = [
          e.title,
          e.organization ?? '',
          e.subtitle ?? '',
          ...e.description,
          ...e.bullets.map((b) => b.text),
          ...e.items,
        ];
        if (novelNumbers(texts, claimNumbers(cited)).length > 0) {
          reject('unsupported_number');
          break;
        }
        const after =
          op.afterEntryId !== null && section.section.entries.some((x) => x.id === op.afterEntryId)
            ? op.afterEntryId
            : (section.section.entries.at(-1)?.id ?? null);
        const block = (kind: 'bullet' | 'paragraph', text: string, claimIds: string[]) => ({
          id: newId('blk'),
          kind,
          text,
          claimIds,
          requirementIds: [] as string[],
          locked: false,
        });
        const entry = ResumeEntry.safeParse({
          id: newId('ent'),
          kind: e.kind,
          title: e.title,
          organization: e.organization,
          subtitle: e.subtitle,
          description: e.description.map((t) => block('paragraph', t, cited)),
          bullets: e.bullets.map((b, i) => block('bullet', b.text, bulletCitations[i] ?? cited)),
          items: e.items,
          claimIds: cited,
          locked: false,
        });
        if (!entry.success) {
          reject('invalid_operation');
          break;
        }
        operations.push(
          ProposalOperationSchema.parse({
            op: 'addEntry',
            sectionId: op.sectionId,
            afterEntryId: after,
            entry: entry.data,
            rationale: op.rationale,
            claimIds: cited,
            requirementIds: reqs(op.requirementIds),
            risk: texts.some((t) => numbersIn(t).size > 0) ? 'medium' : 'low',
          }),
        );
        break;
      }
      case 'moveSection': {
        if (doc.kind !== 'resume') {
          reject('invalid_operation');
          break;
        }
        const section = findSection(doc, op.sectionId);
        if (!section) {
          reject('target_not_found');
          break;
        }
        if (section.section.locked) {
          reject('target_locked');
          break;
        }
        if (op.toIndex >= doc.sections.length || movedSections.has(op.sectionId)) {
          reject('invalid_operation');
          break;
        }
        movedSections.add(op.sectionId);
        operations.push(
          ProposalOperationSchema.parse({
            op: 'moveSection',
            sectionId: op.sectionId,
            toIndex: op.toIndex,
            rationale: op.rationale,
            risk: 'low',
          }),
        );
        break;
      }
    }
  }
  return { operations, rejected };
}

// ───────────────────────────── broker ─────────────────────────────

export type ToolDenialCode =
  | 'unknown_tool'
  | 'permission_denied'
  | 'budget_exceeded'
  | 'invalid_args'
  | 'out_of_scope'
  | 'stale_document'
  | 'unavailable';

export class ToolDeniedError extends Error {
  override readonly name = 'ToolDeniedError';
  constructor(
    readonly code: ToolDenialCode,
    message: string,
  ) {
    super(message);
  }
}

export interface ToolContext {
  actor: Actor;
  runId: string;
  candidateId: string;
  applicationId?: string | null;
  documentId?: string | null;
  data: RunDataSources;
  proposals?: ProposalWriter;
  /** Present only while committing a step: writes made by tools join the step's transaction. */
  tx?: DbOrTx;
  /** Data read before the commit transaction opened (avoids extra connections while a transaction is held). */
  prefetched?: { document?: DocumentLite; claims?: ClaimLite[]; requirementIds?: ReadonlySet<string> };
}

export interface BrokerTool<A = unknown, R = unknown> {
  name: string;
  description: string;
  /** Host permission required to call the tool. */
  permission: string;
  args: z.ZodType<A>;
  run(ctx: ToolContext, args: A): Promise<R>;
  /** Small, PII-light summary for the run event (never the full result). */
  summarize(result: R): Record<string, unknown>;
}

const NoArgs = z.object({}).strict();
const DocArg = z.object({ documentId: z.uuid().optional() }).strict();

async function loadScopedDocument(ctx: ToolContext, requested?: string) {
  const id = requested ?? ctx.documentId;
  if (!id) throw new ToolDeniedError('invalid_args', 'No document is attached to this run.');
  const doc = await ctx.data.getDocument(ctx.actor, id);
  // Defence in depth on top of the worker actor's candidate scope.
  if (doc.candidateId !== ctx.candidateId) {
    throw new ToolDeniedError('out_of_scope', 'That document does not belong to the run candidate.');
  }
  return doc;
}

/**
 * Claims that tell what the candidate did come before bare skill tags, so a capped read or prompt keeps
 * roles, duties, projects and degrees first. The sort is stable within each rank.
 */
const PREDICATE_RANK: Record<string, number> = {
  held_title: 0,
  employed_at: 0,
  responsible_for: 1,
  achieved: 1,
  worked_on_project: 1,
  earned_degree: 2,
  holds_certification: 2,
  speaks_language: 3,
  contact_detail: 3,
  used_skill: 4,
};

export function rankClaims<T extends { predicate: string }>(claims: readonly T[]): T[] {
  const rank = (c: T) => PREDICATE_RANK[c.predicate] ?? 3;
  return claims
    .map((c, i) => ({ c, i }))
    .sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i)
    .map(({ c }) => c);
}

/** Keeps each tool strongly typed at its definition while the registry stores them uniformly. */
function defineTool<A, R>(tool: BrokerTool<A, R>): BrokerTool {
  return tool as unknown as BrokerTool;
}

export const HOST_TOOLS: ReadonlyArray<BrokerTool> = [
  defineTool({
    name: 'read_candidate_claims',
    description: 'Confirmed evidence claims of the run candidate.',
    permission: 'candidate:read',
    args: z.object({ limit: z.number().int().min(1).max(2_000).default(1_000) }).strict(),
    run: async (ctx, args: { limit: number }) =>
      rankClaims(await ctx.data.listConfirmedClaims(ctx.actor, ctx.candidateId)).slice(0, args.limit),
    summarize: (r: ClaimLite[]) => ({ claims: r.length }),
  }),
  defineTool({
    name: 'read_job_requirements',
    description: 'Requirements and posting text of the run application.',
    permission: 'job:read',
    args: NoArgs,
    run: async (ctx): Promise<JobLite> => {
      if (!ctx.applicationId)
        throw new ToolDeniedError('invalid_args', 'No application is attached to this run.');
      const app = await ctx.data.getApplication(ctx.actor, ctx.applicationId);
      if (app.candidateId !== ctx.candidateId) {
        throw new ToolDeniedError('out_of_scope', 'That application does not belong to the run candidate.');
      }
      return ctx.data.getJob(ctx.actor, app.jobId, app.jobSnapshotId);
    },
    summarize: (r: JobLite) => ({ requirements: r.requirements.length }),
  }),
  defineTool({
    name: 'read_document',
    description: 'Blocks of the run document with ids, hashes and lock state.',
    permission: 'candidate:read',
    args: DocArg,
    run: async (ctx, args: { documentId?: string }) => {
      const doc = await loadScopedDocument(ctx, args.documentId);
      return {
        id: doc.id,
        title: doc.title,
        kind: doc.kind,
        revision: doc.draftRevision,
        sections:
          doc.content.kind === 'resume'
            ? doc.content.sections.map((s) => ({
                id: s.id,
                kind: s.kind,
                label: s.label,
                locked: s.locked,
                entries: s.entries.map((e) => ({
                  id: e.id,
                  kind: e.kind,
                  title: e.title,
                  organization: e.organization ?? null,
                  locked: e.locked || s.locked,
                })),
              }))
            : [],
        blocks: listBlocks(doc.content).map((b) => ({
          id: b.block.id,
          kind: b.block.kind,
          text: b.block.text,
          sectionId: b.sectionId ?? null,
          entryId: b.entryId ?? null,
          locked: b.effectiveLocked,
          hash: blockHash(b.block),
          path: b.path,
        })),
      };
    },
    summarize: (r: { blocks: unknown[]; revision: number }) => ({
      blocks: r.blocks.length,
      revision: r.revision,
    }),
  }),
  defineTool({
    name: 'propose_document_edit',
    description: 'Create a pending proposal of verified text edits. Never edits the document directly.',
    permission: 'proposal:write',
    args: z
      .object({
        documentId: z.uuid().optional(),
        baseRevision: z.number().int().positive(),
        summary: z.string().trim().min(1).max(500),
        edits: z
          .array(
            z.object({
              blockId: z.string().min(1).max(80),
              text: z.string().min(1).max(4000),
              rationale: z.string().min(1).max(1000),
              claimIds: z.array(z.string().max(80)).max(12),
            }),
          )
          .max(50)
          .default([]),
        operations: z.array(DraftOperation).max(50).default([]),
      })
      .strict(),
    run: async (
      ctx,
      args: {
        documentId?: string;
        baseRevision: number;
        summary: string;
        edits: ModelEdit[];
        operations: DraftOperation[];
      },
    ) => {
      if (!ctx.tx || !ctx.proposals)
        throw new ToolDeniedError('unavailable', 'Proposals can only be written while committing a step.');
      const wanted = args.documentId ?? ctx.documentId;
      const pre = ctx.prefetched?.document;
      const doc = pre && pre.id === wanted ? pre : await loadScopedDocument(ctx, args.documentId);
      if (doc.candidateId !== ctx.candidateId) {
        throw new ToolDeniedError('out_of_scope', 'That document does not belong to the run candidate.');
      }
      // Staleness is judged against the live row inside the commit transaction.
      const [live] = await ctx.tx
        .select({ rev: documents.draftRevision })
        .from(documents)
        .where(eq(documents.id, doc.id));
      if (doc.draftRevision !== args.baseRevision || !live || live.rev !== args.baseRevision) {
        throw new ToolDeniedError(
          'stale_document',
          'The document changed while the model was working. Resume the run to read the current version.',
        );
      }
      const claimList =
        ctx.prefetched?.claims ?? (await ctx.data.listConfirmedClaims(ctx.actor, ctx.candidateId));
      const claims = new Map(claimList.map((c) => [c.id, c]));
      const fromEdits = buildEditOperations(doc.content, claims, args.edits);
      const fromDraft = buildDraftOperations(
        doc.content,
        claims,
        // A block already edited through `edits` is not edited a second time.
        args.operations.filter(
          (o) =>
            !('blockId' in o) || !fromEdits.operations.some((x) => 'blockId' in x && x.blockId === o.blockId),
        ),
        { requirementIds: ctx.prefetched?.requirementIds },
      );
      const operations = [...fromEdits.operations, ...fromDraft.operations];
      const rejected = [...fromEdits.rejected, ...fromDraft.rejected];
      if (operations.length === 0) return { proposalId: null as string | null, accepted: 0, rejected };
      const created = await ctx.proposals.create(ctx.tx, ctx.actor, doc.id, {
        baseRevision: doc.draftRevision,
        summary: args.summary,
        operations,
        runId: ctx.runId,
      });
      return { proposalId: created.id as string | null, accepted: operations.length, rejected };
    },
    summarize: (r: { accepted: number; rejected: unknown[] }) => ({
      accepted: r.accepted,
      rejected: r.rejected.length,
    }),
  }),
];

export type BrokerEventSink = (event: {
  type: 'tool.started' | 'tool.completed';
  payload: Record<string, unknown>;
}) => void;

export interface ToolBrokerOptions {
  ctx: ToolContext;
  /** Effective host permissions for this step. */
  permissions: ReadonlySet<string>;
  /** Total tool calls allowed for the run and how many were already used. */
  maxCalls: number;
  usedCalls: number;
  emit: BrokerEventSink;
  tools?: ReadonlyArray<BrokerTool>;
  now?: () => number;
}

export function createToolBroker(opts: ToolBrokerOptions) {
  const tools = new Map((opts.tools ?? HOST_TOOLS).map((t) => [t.name, t]));
  const now = opts.now ?? Date.now;
  let made = 0;

  return {
    names: () => [...tools.keys()],
    callsMade: () => made,
    async call<R = unknown>(name: string, rawArgs: unknown = {}): Promise<R> {
      const started = now();
      const label = String(name)
        .replace(/[^A-Za-z0-9_.-]/g, '')
        .slice(0, 60);
      opts.emit({ type: 'tool.started', payload: { tool: label } });
      const deny = (code: ToolDenialCode, message: string): never => {
        opts.emit({
          type: 'tool.completed',
          payload: { tool: label, ok: false, code, message, ms: now() - started },
        });
        throw new ToolDeniedError(code, message);
      };
      const tool = tools.get(name) as BrokerTool | undefined;
      if (!tool) return deny('unknown_tool', 'That tool is not on the host allow-list.');
      if (!opts.permissions.has(tool.permission)) {
        return deny('permission_denied', `Permission ${tool.permission} is not granted for this step.`);
      }
      if (opts.usedCalls + made >= opts.maxCalls) {
        return deny('budget_exceeded', 'The tool-call budget for this run is used up.');
      }
      const parsed = tool.args.safeParse(rawArgs);
      if (!parsed.success) return deny('invalid_args', 'The tool arguments are not valid.');
      made++;
      try {
        const result = await tool.run(opts.ctx, parsed.data);
        opts.emit({
          type: 'tool.completed',
          payload: {
            tool: label,
            ok: true,
            ms: now() - started,
            ...(redactObject(tool.summarize(result)) as Record<string, unknown>),
          },
        });
        return result as R;
      } catch (e) {
        if (e instanceof ToolDeniedError) return deny(e.code, e.message);
        opts.emit({
          type: 'tool.completed',
          payload: { tool: label, ok: false, code: 'tool_error', ms: now() - started },
        });
        throw e;
      }
    },
  };
}

export type ToolBroker = ReturnType<typeof createToolBroker>;
