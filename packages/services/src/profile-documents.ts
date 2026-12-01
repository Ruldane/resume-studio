/**
 * Profile "Documents & context" (NEXT_STEPS 29 and its 2026-12-01 extension).
 *
 * The candidate adds a file, a URL (fetched only on this explicit action, through the SSRF-safe fetcher) or pasted text
 * with an optional statement ("I completed this course on ..."). Each document is one evidence source of kind
 * `context_document`; the skills it covers are read by the model (task class `extraction`, API provider or external
 * agent) and stored as PROPOSED claims whose spans point at exact text of the document. Nothing is confirmed by the model:
 * the candidate reviews all new facts in one place (confirm all, pick, reject), and only then are the candidate's open
 * applications matched again.
 *
 * Trust rules:
 *  - the document and the model output are untrusted; `context-guards.ts` keeps only facts whose quote is in the
 *    document, and the stored wording is composed by the host (a course never becomes workplace experience);
 *  - the candidate's own statement is a candidate-attested fact: confirmed at once for a signed-in user, but PROPOSED for an
 *    MCP token (the agent must not attest on the user's behalf);
 *  - removing a document retires its unconfirmed facts only; confirmed facts stay until the candidate retires them.
 *
 * Replay safety: the model call(s) come first inside one resumable operation keyed by the document; the only side effects
 * after them (attaching claims, updating the document) are idempotent.
 */
import {
  type AdapterOptions,
  getOperationContract,
  LEARNING_EXTRACT_CONTRACT,
  LearningExtractOutput,
  ProviderError,
} from '@resume-studio/ai';
import {
  claimSupports,
  type Db,
  evidenceClaims,
  profileDocuments as profileDocumentsTable,
  sourceSnapshots,
  sourceSpans,
  sources,
} from '@resume-studio/db';
import {
  DomainError,
  isModelTaskPending,
  modelTaskPending,
  pendingTaskIds,
  untrustedBlock,
} from '@resume-studio/domain';
import { redactSecrets } from '@resume-studio/security';
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type Actor, requireUserOrScope, requireWriteOrAnyScope } from './actor';
import { audit } from './audit';
import { loadCandidate } from './candidates';
import {
  gateLearningFacts,
  LEARNING_DROP_TEXT,
  LEARNING_TYPES,
  type LearningType,
  learningExtraction,
  MAX_LEARNING_PROMPT_CHARS,
} from './context-guards';
import type { DocumentService } from './documents';
import type { EvidenceService } from './evidence';
import { extractFromText, slugKey } from './evidence-extract';
import type { JobService } from './jobs';
import { operationKey } from './model-tasks';
import type { ProviderService } from './providers';
import { createRematcher, type RematchImpact } from './rematch';
import { assemblePrompt } from './run-plan';
import type { ObjectStorage } from './storage';

const DOC_SCOPES = ['profile:write', 'evidence:write'] as const;
const MAX_FILE_BYTES = 10 * 1024 * 1024;

const Meta = z.object({
  title: z.string().trim().max(200).optional(),
  learningType: z.enum(LEARNING_TYPES).default('other'),
  /** The candidate's own words about this item. Stored once as a candidate-attested fact. */
  statement: z.string().trim().max(1000).optional(),
  /** Free text date ("2026-03-14", "March 2026"). Shown with the statement; never interpreted. */
  completedOn: z.string().trim().max(40).optional(),
});

export const AddProfileDocumentInput = z.discriminatedUnion('origin', [
  Meta.extend({ origin: z.literal('url'), url: z.string().trim().min(1).max(1000) }),
  Meta.extend({ origin: z.literal('text'), text: z.string().min(20).max(300_000) }),
]);
export type AddProfileDocumentInput = z.input<typeof AddProfileDocumentInput>;

export interface AddProfileFileInput {
  filename: string;
  bytes: Uint8Array;
  title?: string;
  learningType?: LearningType;
  statement?: string;
  completedOn?: string;
}

export const ReviewFactsInput = z
  .object({
    action: z.enum(['confirm', 'reject']),
    /** Specific facts to decide ("pick"). */
    claimIds: z.array(z.uuid()).max(300).optional(),
    /** Every fact still waiting for review (of one document when `documentId` is given). */
    all: z.boolean().optional(),
    documentId: z.uuid().optional(),
  })
  .refine((v) => v.all === true || (v.claimIds?.length ?? 0) > 0, {
    message: 'Choose facts to decide, or choose all.',
  });

type DocRow = typeof profileDocumentsTable.$inferSelect;

export type DocumentStatus = 'extracting' | 'awaiting_agent' | 'review' | 'done' | 'failed';

export interface ContextFactView {
  claimId: string;
  /** `statement` is the candidate's own words; `skill` and `certification` were read from the document. */
  kind: 'skill' | 'certification' | 'statement' | 'other';
  label: string;
  valueText: string;
  status: string;
  verification: string;
  quote: string | null;
  confidence: number | null;
}

export interface ProfileDocumentView {
  id: string;
  candidateId: string;
  title: string;
  origin: DocRow['origin'];
  learningType: LearningType;
  url: string | null;
  filename: string | null;
  sourceId: string;
  statement: string | null;
  completedOn: string | null;
  status: DocumentStatus;
  message: string | null;
  counts: { proposed: number; confirmed: number; rejected: number };
  facts: ContextFactView[];
  /** Model tasks the external agent still has to answer for this document. */
  pendingTaskIds: string[];
  impact: RematchImpact | null;
  createdAt: string;
}

interface ExtractionState {
  message?: string;
  proposed?: number;
  linked?: number;
  skippedSensitive?: number;
  dropped?: number;
  droppedReasons?: Record<string, number>;
  method?: 'model' | 'built_in_reader';
  model?: string;
  truncated?: boolean;
}

export interface ProfileDocumentDeps {
  db: Db;
  evidence: EvidenceService;
  jobs: JobService;
  documents: Pick<DocumentService, 'list'>;
  providers: Pick<ProviderService, 'resolveForTask' | 'modelAdapterFor' | 'taskStore'>;
  storage?: ObjectStorage | null;
  adapterOptions?: AdapterOptions;
  now?: () => Date;
}

const NOUN_BY_TYPE: Record<LearningType, string> = {
  course: 'Course',
  certificate: 'Certificate',
  talk: 'Talk',
  article: 'Article',
  portfolio: 'Portfolio page',
  other: 'Document',
};

export function createProfileDocumentService(deps: ProfileDocumentDeps) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const rematch = createRematcher({ jobs: deps.jobs, documents: deps.documents, now });
  /** Extractions running in this process: a second request for the same document returns its current state. */
  const inFlight = new Set<string>();

  // ───────────── loading ─────────────

  async function loadDoc(actor: Actor, candidateId: string, id: string): Promise<DocRow> {
    await loadCandidate(db, actor, candidateId);
    if (!z.uuid().safeParse(id).success) throw new DomainError('not_found', 'Document not found.');
    const [row] = await db
      .select()
      .from(profileDocumentsTable)
      .where(
        and(
          eq(profileDocumentsTable.id, id),
          eq(profileDocumentsTable.candidateId, candidateId),
          eq(profileDocumentsTable.workspaceId, actor.workspaceId),
        ),
      );
    if (!row) throw new DomainError('not_found', 'Document not found.');
    return row;
  }

  /** Document by id for resumed operations (the candidate is read from the row, then checked against the actor). */
  async function loadDocById(actor: Actor, id: string): Promise<DocRow> {
    if (!z.uuid().safeParse(id).success) throw new DomainError('not_found', 'Document not found.');
    const [row] = await db
      .select()
      .from(profileDocumentsTable)
      .where(and(eq(profileDocumentsTable.id, id), eq(profileDocumentsTable.workspaceId, actor.workspaceId)));
    if (!row) throw new DomainError('not_found', 'Document not found.');
    await loadCandidate(db, actor, row.candidateId);
    return row;
  }

  /** Claims whose support lies in the snapshots of the given sources (the facts of those documents). */
  async function factsOf(candidateId: string, sourceIds: string[]) {
    if (sourceIds.length === 0) return new Map<string, ContextFactView[]>();
    const rows = await db
      .select({
        sourceId: sourceSnapshots.sourceId,
        claimId: evidenceClaims.id,
        predicate: evidenceClaims.predicate,
        label: evidenceClaims.entityLabel,
        valueText: evidenceClaims.valueText,
        status: evidenceClaims.assertionStatus,
        verification: evidenceClaims.verification,
        confidence: evidenceClaims.confidenceHint,
        excerpt: claimSupports.excerpt,
        createdAt: evidenceClaims.createdAt,
      })
      .from(claimSupports)
      .innerJoin(evidenceClaims, eq(claimSupports.claimId, evidenceClaims.id))
      .innerJoin(sourceSpans, eq(claimSupports.spanId, sourceSpans.id))
      .innerJoin(sourceSnapshots, eq(sourceSpans.snapshotId, sourceSnapshots.id))
      .where(
        and(
          eq(claimSupports.candidateId, candidateId),
          inArray(sourceSnapshots.sourceId, sourceIds),
          ne(evidenceClaims.assertionStatus, 'superseded'),
        ),
      )
      .orderBy(asc(evidenceClaims.createdAt));
    const out = new Map<string, ContextFactView[]>();
    const seen = new Set<string>();
    for (const r of rows) {
      const key = `${r.sourceId}|${r.claimId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const list = out.get(r.sourceId) ?? [];
      list.push({
        claimId: r.claimId,
        kind:
          r.predicate === 'holds_certification'
            ? 'certification'
            : r.predicate === 'used_skill'
              ? 'skill'
              : 'other',
        label: r.label,
        valueText: r.valueText,
        status: r.status,
        verification: r.verification,
        quote: r.excerpt || null,
        confidence: r.confidence,
      });
      out.set(r.sourceId, list);
    }
    return out;
  }

  async function statementFact(candidateId: string, claimId: string | null): Promise<ContextFactView | null> {
    if (!claimId) return null;
    const [c] = await db
      .select()
      .from(evidenceClaims)
      .where(and(eq(evidenceClaims.id, claimId), eq(evidenceClaims.candidateId, candidateId)));
    if (!c) return null;
    return {
      claimId: c.id,
      kind: 'statement',
      label: c.entityLabel,
      valueText: c.valueText,
      status: c.assertionStatus,
      verification: c.verification,
      quote: null,
      confidence: null,
    };
  }

  async function view(actor: Actor, row: DocRow): Promise<ProfileDocumentView> {
    const facts = (await factsOf(row.candidateId, [row.sourceId])).get(row.sourceId) ?? [];
    const stmt = await statementFact(row.candidateId, row.statementClaimId);
    const all = stmt ? [stmt, ...facts] : facts;
    const counts = {
      proposed: all.filter((f) => f.status === 'proposed').length,
      confirmed: all.filter((f) => f.status === 'confirmed').length,
      rejected: all.filter((f) => f.status === 'rejected').length,
    };
    const state = (row.extraction ?? {}) as ExtractionState;
    const status: DocumentStatus =
      row.state === 'extracted' ? (counts.proposed > 0 ? 'review' : 'done') : row.state;
    const pending =
      row.state === 'awaiting_agent'
        ? await deps.providers.taskStore.openTaskIds(actor.workspaceId, opKey(row.id))
        : [];
    return {
      id: row.id,
      candidateId: row.candidateId,
      title: row.title,
      origin: row.origin,
      learningType: row.learningType,
      url: row.url,
      filename: row.filename,
      sourceId: row.sourceId,
      statement: row.statement,
      completedOn: row.completedOn,
      status,
      message: state.message ?? null,
      counts,
      facts: all,
      pendingTaskIds: pending,
      impact: (row.impact as RematchImpact | null) ?? null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  const opKey = (docId: string) => operationKey('profile_doc.extract', [docId]);

  async function setState(id: string, state: DocRow['state'], extraction: ExtractionState) {
    await db
      .update(profileDocumentsTable)
      .set({ state, extraction, updatedAt: now() })
      .where(eq(profileDocumentsTable.id, id));
  }

  // ───────────── the candidate's statement ─────────────

  /**
   * The candidate's own words as a candidate-attested fact. A signed-in user wrote it, so it is confirmed at once; an
   * agent acting through an MCP token must not attest on the user's behalf, so it stays PROPOSED for the user to confirm.
   */
  async function recordStatement(actor: Actor, row: DocRow): Promise<string | null> {
    const text = row.statement?.trim();
    if (!text) return null;
    const entityKey = `learning:${slugKey(row.title)}`;
    const valueText = redactSecrets(row.completedOn ? `${text} (completed: ${row.completedOn})` : text).slice(
      0,
      2000,
    );
    const [existing] = await db
      .select({ id: evidenceClaims.id })
      .from(evidenceClaims)
      .where(
        and(
          eq(evidenceClaims.candidateId, row.candidateId),
          eq(evidenceClaims.entityKey, entityKey),
          eq(evidenceClaims.valueText, valueText),
        ),
      );
    if (existing) return existing.id;
    const status = actor.kind === 'mcp_token' ? 'proposed' : 'confirmed';
    return db.transaction(async (tx) => {
      const [claim] = await tx
        .insert(evidenceClaims)
        .values({
          workspaceId: row.workspaceId,
          candidateId: row.candidateId,
          entityKey,
          entityLabel: row.title,
          predicate: row.learningType === 'certificate' ? 'holds_certification' : 'other',
          value: {
            text,
            completedOn: row.completedOn,
            learningType: row.learningType,
            documentId: row.id,
            origin: 'context_document_statement',
          },
          valueText,
          assertionStatus: status,
          verification: 'candidate_attested',
          precision: 'unknown',
        })
        .returning({ id: evidenceClaims.id });
      await tx.insert(claimSupports).values({
        workspaceId: row.workspaceId,
        candidateId: row.candidateId,
        claimId: claim!.id,
        spanId: null,
        relation: 'supports',
        excerpt: valueText.slice(0, 500),
        extractor: 'candidate',
        extractorVersion: '1',
      });
      await audit(tx, actor, 'profile_document.statement', { type: 'evidence_claim', id: claim!.id }, 'ok', {
        documentId: row.id,
        status,
      });
      return claim!.id;
    });
  }

  // ───────────── extraction ─────────────

  /** Reads the document with the model (or, with no usable model, the built-in reader) and attaches PROPOSED claims. */
  async function runExtraction(
    actor: Actor,
    row: DocRow,
  ): Promise<{ document: ProfileDocumentView; pending?: { taskIds: string[] } }> {
    const done = async () => ({ document: await view(actor, await loadDocById(actor, row.id)) });
    if (inFlight.has(row.id)) return done();
    inFlight.add(row.id);
    try {
      const snap = await deps.evidence.latestSnapshot(actor, row.candidateId, row.sourceId);
      const text = snap.text;
      const ctx = { title: row.title, learningType: row.learningType as LearningType };
      const target = await deps.providers
        .resolveForTask(actor.workspaceId, 'extraction')
        .catch((e: unknown) => {
          if (e instanceof DomainError && e.code === 'unavailable') return null;
          throw e;
        });

      if (!target?.enabled || !target.dataConsent) {
        // No model may read this document: the deterministic reader proposes what it can recognise (skill lists,
        // certifications, languages). Every result is still a PROPOSED claim.
        const stored = await deps.evidence.attachExtraction(
          actor,
          row.candidateId,
          row.sourceId,
          extractFromText(text),
        );
        await setState(row.id, 'extracted', {
          method: 'built_in_reader',
          proposed: stored.created,
          linked: stored.linked,
          message: !target
            ? 'No AI provider is configured, so only the built-in reader looked at this document. Add a provider, or route Extraction to your external agent in Settings, to read course topics.'
            : 'The AI provider is disabled or data sharing is off, so only the built-in reader looked at this document.',
        });
        await audit(db, actor, 'profile_document.extract', { type: 'profile_document', id: row.id }, 'ok', {
          method: 'built_in_reader',
          proposed: stored.created,
        });
        return done();
      }

      await setState(row.id, 'extracting', {});
      const contract = getOperationContract(LEARNING_EXTRACT_CONTRACT.operation) ?? LEARNING_EXTRACT_CONTRACT;
      const adapter = deps.providers.modelAdapterFor(target, {
        workspaceId: actor.workspaceId,
        source: 'profile_document',
        adapterOptions: deps.adapterOptions,
      });
      const truncated = text.length > MAX_LEARNING_PROMPT_CHARS;
      try {
        await deps.providers.taskStore.runOperation(
          {
            actor,
            candidateId: row.candidateId,
            key: opKey(row.id),
            feature: 'profile_document',
            origin: { kind: 'operation', name: 'profile_doc.extract', args: { documentId: row.id } },
          },
          async () => {
            const prompt = assemblePrompt({
              contract,
              request: `List the skills and credentials this ${row.learningType} document names. Document title: ${row.title}. The candidate marked it as: ${NOUN_BY_TYPE[row.learningType as LearningType]}.`,
              skills: [],
            });
            const r = await adapter.generateStructured(
              {
                system: prompt.system,
                prompt: [
                  prompt.prompt,
                  untrustedBlock('learning document', text.slice(0, MAX_LEARNING_PROMPT_CHARS)),
                ].join('\n\n'),
                task: { contract: `${contract.operation}@${contract.version}`, purpose: contract.title },
              },
              LearningExtractOutput,
            );
            const gated = gateLearningFacts(r.value, text, ctx);
            const stored = await deps.evidence.attachExtraction(
              actor,
              row.candidateId,
              row.sourceId,
              learningExtraction(gated.kept, text, ctx),
            );
            const reasons: Record<string, number> = {};
            for (const d of gated.dropped) reasons[d.reason] = (reasons[d.reason] ?? 0) + 1;
            const notes = Object.entries(reasons)
              .map(
                ([k, n]) =>
                  `${n} dropped because ${LEARNING_DROP_TEXT[k as keyof typeof LEARNING_DROP_TEXT]}`,
              )
              .join('; ');
            await setState(row.id, 'extracted', {
              method: 'model',
              model: adapter.model,
              proposed: stored.created,
              linked: stored.linked,
              skippedSensitive: gated.skippedSensitive,
              dropped: gated.dropped.length,
              droppedReasons: reasons,
              truncated,
              message:
                [
                  stored.created === 0 && stored.linked === 0
                    ? 'No skill or credential could be tied to a quote in this document.'
                    : '',
                  truncated ? 'Only the first part of a long document was read.' : '',
                  notes ? `Host checks: ${notes}.` : '',
                ]
                  .filter(Boolean)
                  .join(' ') || undefined,
            });
            await audit(
              db,
              actor,
              'profile_document.extract',
              { type: 'profile_document', id: row.id },
              'ok',
              {
                method: 'model',
                proposed: stored.created,
                dropped: gated.dropped.length,
                skippedSensitive: gated.skippedSensitive,
              },
            );
            return stored;
          },
        );
      } catch (e) {
        if (isModelTaskPending(e)) {
          await setState(row.id, 'awaiting_agent', {
            message:
              'Waiting for your external agent: ask Claude Code or Codex to run the pending Resume Studio tasks.',
          });
          return {
            document: await view(actor, await loadDocById(actor, row.id)),
            pending: { taskIds: pendingTaskIds(e) },
          };
        }
        const message =
          e instanceof ProviderError || e instanceof DomainError
            ? e.message
            : 'The document could not be read with the model.';
        await setState(row.id, 'failed', { message });
        await audit(
          db,
          actor,
          'profile_document.extract',
          { type: 'profile_document', id: row.id },
          'error',
          {},
        );
        return done();
      }
      return done();
    } finally {
      inFlight.delete(row.id);
    }
  }

  // Shared tail of `add` and `addFile`.
  async function finishAdd(
    actor: Actor,
    candidateId: string,
    imported: Awaited<ReturnType<EvidenceService['importContext']>>,
    o: {
      origin: DocRow['origin'];
      url: string | null;
      filename: string | null;
      meta: z.infer<typeof Meta>;
    },
  ): Promise<{ document: ProfileDocumentView; duplicate: boolean; pending?: { taskIds: string[] } }> {
    const existing = await db
      .select()
      .from(profileDocumentsTable)
      .where(eq(profileDocumentsTable.sourceId, imported.source.id));
    if (existing[0]) {
      // The same content was added before: nothing is duplicated and nothing is read again.
      return { document: await view(actor, existing[0]), duplicate: true as const };
    }
    const [row] = await db
      .insert(profileDocumentsTable)
      .values({
        workspaceId: actor.workspaceId,
        candidateId,
        title: (o.meta.title?.trim() || imported.source.title).slice(0, 200),
        origin: o.origin,
        learningType: o.meta.learningType,
        url: o.url,
        filename: o.filename,
        sourceId: imported.source.id,
        statement: o.meta.statement ? redactSecrets(o.meta.statement) : null,
        completedOn: o.meta.completedOn || null,
        state: 'extracting',
      })
      .onConflictDoNothing()
      .returning();
    if (!row) {
      const [again] = await db
        .select()
        .from(profileDocumentsTable)
        .where(eq(profileDocumentsTable.sourceId, imported.source.id));
      return { document: await view(actor, again!), duplicate: true as const };
    }
    const statementClaimId = await recordStatement(actor, row);
    if (statementClaimId)
      await db
        .update(profileDocumentsTable)
        .set({ statementClaimId })
        .where(eq(profileDocumentsTable.id, row.id));
    await audit(db, actor, 'profile_document.add', { type: 'profile_document', id: row.id }, 'ok', {
      origin: o.origin,
      learningType: o.meta.learningType,
    });
    const r = await runExtraction(actor, { ...row, statementClaimId });
    return { ...r, duplicate: false as const };
  }

  // ───────────── service ─────────────

  return {
    async list(actor: Actor, candidateId: string) {
      await loadCandidate(db, actor, candidateId);
      const rows = await db
        .select()
        .from(profileDocumentsTable)
        .where(
          and(
            eq(profileDocumentsTable.candidateId, candidateId),
            eq(profileDocumentsTable.workspaceId, actor.workspaceId),
          ),
        )
        .orderBy(desc(profileDocumentsTable.createdAt));
      const items: ProfileDocumentView[] = [];
      for (const r of rows) items.push(await view(actor, r));
      const toReview = items.reduce((n, d) => n + d.counts.proposed, 0);
      return { items, toReview };
    },

    async get(actor: Actor, candidateId: string, id: string) {
      return view(actor, await loadDoc(actor, candidateId, id));
    },

    /** Adds a URL or pasted text. A URL is fetched here and only here (explicit action, SSRF-safe, untrusted text). */
    async add(actor: Actor, candidateId: string, input: AddProfileDocumentInput) {
      requireWriteOrAnyScope(actor, DOC_SCOPES);
      await loadCandidate(db, actor, candidateId);
      const data = AddProfileDocumentInput.parse(input);
      const imported =
        data.origin === 'url'
          ? await deps.evidence.importContext(actor, candidateId, {
              origin: 'url',
              url: data.url,
              title: data.title,
            })
          : await deps.evidence.importContext(actor, candidateId, {
              origin: 'text',
              title: data.title || 'Pasted text',
              text: data.text,
            });
      return finishAdd(actor, candidateId, imported, {
        origin: data.origin,
        url: data.origin === 'url' ? imported.source.url : null,
        filename: null,
        meta: data,
      });
    },

    /** Adds an uploaded pdf, docx, txt or md file (validated by extension and magic bytes). */
    async addFile(actor: Actor, candidateId: string, input: AddProfileFileInput) {
      requireWriteOrAnyScope(actor, DOC_SCOPES);
      await loadCandidate(db, actor, candidateId);
      if (input.bytes.byteLength > MAX_FILE_BYTES)
        throw new DomainError('payload_too_large', 'Files can be at most 10 MB.');
      const meta = Meta.parse(input);
      const imported = await deps.evidence.importContext(actor, candidateId, {
        origin: 'file',
        filename: input.filename,
        bytes: input.bytes,
        title: meta.title,
      });
      return finishAdd(actor, candidateId, imported, {
        origin: 'file',
        url: null,
        filename: imported.source.originalFilename,
        meta,
      });
    },

    /** Reads the document again (after a failure, or once a provider or the external agent is set up). */
    async extract(actor: Actor, candidateId: string, id: string) {
      requireWriteOrAnyScope(actor, DOC_SCOPES);
      const row = await loadDoc(actor, candidateId, id);
      return runExtraction(actor, row);
    },

    /** Resumes an extraction that waited for an external agent (registered as `profile_doc.extract`). Idempotent. */
    async continueExtraction(actor: Actor, documentId: string) {
      requireWriteOrAnyScope(actor, [...DOC_SCOPES, 'ai:run']);
      const row = await loadDocById(actor, documentId);
      if (row.state === 'extracted') return { document: await view(actor, row) };
      return runExtraction(actor, row);
    },

    /** The waiting task was cancelled: the document says so and can be read again later. */
    async cancelExtraction(actor: Actor, documentId: string) {
      const row = await loadDocById(actor, documentId).catch(() => null);
      if (row?.state !== 'awaiting_agent') return;
      await setState(row.id, 'failed', {
        message: 'The extraction task was cancelled. Read the document again when ready.',
      });
    },

    /**
     * Decides facts in one place. `confirm` makes them usable evidence and then re-runs matching for the candidate's
     * open applications; `reject` retires them. Only facts of context documents (and the statements the agent proposed)
     * can be decided here.
     */
    async review(actor: Actor, candidateId: string, input: z.input<typeof ReviewFactsInput>) {
      requireUserOrScope(actor, 'approve');
      await loadCandidate(db, actor, candidateId);
      const data = ReviewFactsInput.parse(input);
      const rows = await db
        .select()
        .from(profileDocumentsTable)
        .where(
          and(
            eq(profileDocumentsTable.candidateId, candidateId),
            ...(data.documentId ? [eq(profileDocumentsTable.id, data.documentId)] : []),
          ),
        );
      if (data.documentId && rows.length === 0) throw new DomainError('not_found', 'Document not found.');
      const bySource = await factsOf(
        candidateId,
        rows.map((r) => r.sourceId),
      );
      const reviewable = new Map<string, { claimId: string; docId: string; label: string }>();
      for (const r of rows) {
        const facts = [
          ...(bySource.get(r.sourceId) ?? []),
          await statementFact(candidateId, r.statementClaimId),
        ];
        for (const f of facts) {
          if (f && f.status === 'proposed')
            reviewable.set(f.claimId, { claimId: f.claimId, docId: r.id, label: f.label });
        }
      }
      const targets = data.all ? [...reviewable.keys()] : (data.claimIds ?? []);
      const unknown = targets.filter((id) => !reviewable.has(id));
      if (unknown.length > 0 && !data.all)
        throw new DomainError(
          'not_found',
          'Some of these facts are not waiting for review on this profile.',
          {
            claimIds: unknown,
          },
        );
      const decided: string[] = [];
      const failed: Array<{ claimId: string; message: string }> = [];
      for (const claimId of targets) {
        try {
          if (data.action === 'confirm') await deps.evidence.confirm(actor, claimId);
          else await deps.evidence.reject(actor, claimId);
          decided.push(claimId);
        } catch (e) {
          failed.push({
            claimId,
            message: e instanceof DomainError ? e.message : 'The fact could not be updated.',
          });
        }
      }
      await audit(
        db,
        actor,
        `profile_document.${data.action}`,
        { type: 'candidate', id: candidateId },
        'ok',
        {
          decided: decided.length,
          failed: failed.length,
        },
      );
      let impact: RematchImpact | null = null;
      if (data.action === 'confirm' && decided.length > 0) {
        impact = await rematch(actor, candidateId);
        const docIds = [...new Set(decided.map((id) => reviewable.get(id)!.docId))];
        for (const id of docIds)
          await db
            .update(profileDocumentsTable)
            .set({ impact, updatedAt: now() })
            .where(eq(profileDocumentsTable.id, id));
        await audit(db, actor, 'profile_document.rematch', { type: 'candidate', id: candidateId }, 'ok', {
          checked: impact.checked,
          improved: impact.applications.length,
        });
      }
      return { action: data.action, decided: decided.length, failed, impact };
    },

    /**
     * Removes a document from the profile. Unconfirmed facts that only this document supported are deleted; confirmed
     * facts stay (retire them in Evidence). The source is kept while a confirmed fact still points at its text.
     */
    async remove(actor: Actor, candidateId: string, id: string) {
      requireWriteOrAnyScope(actor, DOC_SCOPES);
      const row = await loadDoc(actor, candidateId, id);
      const facts = (await factsOf(candidateId, [row.sourceId])).get(row.sourceId) ?? [];
      const stmt = await statementFact(candidateId, row.statementClaimId);
      const result = await db.transaction(async (tx) => {
        // Detach first: the statement claim is referenced by the document row.
        await tx.delete(profileDocumentsTable).where(eq(profileDocumentsTable.id, row.id));
        const unconfirmed = facts.filter((f) => f.status === 'proposed').map((f) => f.claimId);
        if (stmt?.status === 'proposed') unconfirmed.push(stmt.claimId);
        let retired = 0;
        for (const claimId of unconfirmed) {
          // A claim another source also supports only loses this document's support.
          const supports = await tx
            .select({ id: claimSupports.id, sourceId: sourceSnapshots.sourceId })
            .from(claimSupports)
            .leftJoin(sourceSpans, eq(claimSupports.spanId, sourceSpans.id))
            .leftJoin(sourceSnapshots, eq(sourceSpans.snapshotId, sourceSnapshots.id))
            .where(eq(claimSupports.claimId, claimId));
          const mine = supports.filter((s) => s.sourceId === row.sourceId).map((s) => s.id);
          const others = supports.length - mine.length;
          if (others > 0) {
            if (mine.length) await tx.delete(claimSupports).where(inArray(claimSupports.id, mine));
          } else {
            await tx
              .delete(evidenceClaims)
              .where(and(eq(evidenceClaims.id, claimId), eq(evidenceClaims.candidateId, candidateId)));
            retired++;
          }
        }
        // Keep the source while confirmed facts still point at its text; otherwise it is only clutter.
        const [stillUsed] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(claimSupports)
          .innerJoin(sourceSpans, eq(claimSupports.spanId, sourceSpans.id))
          .innerJoin(sourceSnapshots, eq(sourceSpans.snapshotId, sourceSnapshots.id))
          .where(and(eq(sourceSnapshots.sourceId, row.sourceId), eq(claimSupports.candidateId, candidateId)));
        let sourceRemoved = false;
        if ((stillUsed?.n ?? 0) === 0) {
          const [src] = await tx
            .delete(sources)
            .where(and(eq(sources.id, row.sourceId), eq(sources.candidateId, candidateId)))
            .returning({ storageKey: sources.storageKey });
          sourceRemoved = !!src;
          if (src?.storageKey && deps.storage)
            await deps.storage.delete(src.storageKey).catch(() => undefined);
        }
        await audit(tx, actor, 'profile_document.remove', { type: 'profile_document', id: row.id }, 'ok', {
          retiredUnconfirmed: retired,
          keptConfirmed: facts.filter((f) => f.status === 'confirmed').length,
          sourceRemoved,
        });
        return {
          retiredUnconfirmed: retired,
          keptConfirmed: facts.filter((f) => f.status === 'confirmed').length,
          sourceKept: !sourceRemoved,
        };
      });
      return { removed: true as const, ...result };
    },
  };
}

export type ProfileDocumentService = ReturnType<typeof createProfileDocumentService>;

/** Pending extraction as a thrown 202 (used by routes); MCP tools report it as a normal result instead. */
export function throwIfPending(r: { pending?: { taskIds: string[] } }): void {
  if (r.pending) throw modelTaskPending(r.pending.taskIds);
}
