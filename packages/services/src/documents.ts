import { randomUUID } from 'node:crypto';
import {
  applications,
  artifacts,
  careerProfiles,
  type Db,
  type DbOrTx,
  documents,
  documentVersions,
  evaluations,
  jobs,
  proposals,
} from '@resume-studio/db';
import {
  applyAtomically,
  checkDocument,
  createEmptyResume,
  diffDocuments,
  documentHash,
  hasBlockingFindings,
} from '@resume-studio/documents';
import {
  AnyDocument,
  ContactFields,
  DocumentKind,
  DomainError,
  Locale,
  POLICY_VERSION,
  ProposalOperation,
  ProposalOrigin,
} from '@resume-studio/domain';
import {
  artifactFilename,
  type ParserReport,
  paginate,
  RENDERER_VERSION,
  renderDocx,
  renderJson,
  renderMarkdown,
  renderPdf,
  renderPlainText,
  verifyArtifact,
} from '@resume-studio/renderer';
import { and, desc, eq, isNull, max } from 'drizzle-orm';
import { z } from 'zod';
import {
  type Actor,
  candidateInScope,
  requireScope,
  requireUserOrScope,
  requireWriteOrAnyScope,
  requireWriteOrScope,
} from './actor';
import { audit } from './audit';
import { loadCandidate } from './candidates';
import { type ObjectStorage, storageKeys } from './storage';

/** Deterministic structural gate, evaluated before any rendering. Blocks approval/final export (§14). */
function assertNoBlockers(content: AnyDocument, action: string) {
  const findings = checkDocument(content);
  if (hasBlockingFindings(findings)) {
    throw new DomainError('policy_blocked', `Resolve the blocking checks before ${action}.`, {
      findings: findings.filter((f) => f.severity === 'blocker'),
    });
  }
}

/** Documents are created by document tools and, for an application's resume or letter, by application tools. */
const DOCUMENT_CREATE_SCOPES = ['documents:write', 'applications:write'] as const;

export const CreateDocumentInput = z.object({
  candidateId: z.uuid(),
  applicationId: z.uuid().optional(),
  kind: DocumentKind,
  title: z.string().trim().min(1).max(160),
  isMaster: z.boolean().default(false),
  content: AnyDocument,
  /** Document this one is forked from (same candidate). Its current content is snapshotted as the ledger base. */
  baseDocumentId: z.uuid().optional(),
});

export const SaveDraftInput = z.object({ content: AnyDocument, revision: z.number().int().positive() });

export const CreateProposalInput = z.object({
  baseRevision: z.number().int().positive(),
  origin: ProposalOrigin,
  summary: z.string().trim().min(1).max(500),
  operations: z.array(ProposalOperation).min(1).max(100),
  runId: z.uuid().optional(),
});

export const ResolveProposalInput = z.object({
  accept: z.array(z.number().int().min(0)).max(100),
  baseRevision: z.number().int().positive(),
});

export const ExportFormat = z.enum(['pdf', 'docx', 'md', 'txt', 'json']);
export type ExportFormat = z.infer<typeof ExportFormat>;

type DocRow = typeof documents.$inferSelect;

export type DocumentTypeFilter = 'master' | 'tailored' | 'letter';
export type DocumentStatusFilter = DocRow['status'];

export interface DocumentListRow {
  id: string;
  candidateId: string;
  applicationId: string | null;
  kind: DocRow['kind'];
  title: string;
  isMaster: boolean;
  baseDocumentId: string | null;
  status: DocRow['status'];
  draftRevision: number;
  updatedAt: Date;
  /** Linked application's job, when the document belongs to an application. */
  jobTitle: string | null;
  company: string | null;
  /** Career lens (profile) of the linked application. */
  profileId: string | null;
  profileTitle: string | null;
}

export function documentType(r: Pick<DocumentListRow, 'kind' | 'isMaster'>): DocumentTypeFilter {
  return r.kind === 'letter' ? 'letter' : r.isMaster ? 'master' : 'tailored';
}

/** "Job title @ company", tolerating a missing half; null when the document is not linked to an application. */
export function applicationLabel(r: Pick<DocumentListRow, 'applicationId' | 'jobTitle' | 'company'>) {
  if (!r.applicationId) return null;
  const t = r.jobTitle?.trim();
  const c = r.company?.trim();
  return t && c ? `${t} @ ${c}` : t || c || 'Untitled application';
}

function matchesFilter(
  r: DocumentListRow,
  f: {
    applicationId?: string | undefined;
    type?: DocumentTypeFilter | undefined;
    status?: DocumentStatusFilter | undefined;
    profileId?: string | undefined;
  },
) {
  return (
    (!f.applicationId || r.applicationId === f.applicationId) &&
    (!f.type || documentType(r) === f.type) &&
    (!f.status || r.status === f.status) &&
    (!f.profileId || r.profileId === f.profileId)
  );
}

export function createDocumentService(db: Db, storage: ObjectStorage) {
  async function listRows(actor: Actor, candidateId?: string, applicationId?: string) {
    const rows: DocumentListRow[] = await db
      .select({
        id: documents.id,
        candidateId: documents.candidateId,
        applicationId: documents.applicationId,
        kind: documents.kind,
        title: documents.title,
        isMaster: documents.isMaster,
        baseDocumentId: documents.baseDocumentId,
        status: documents.status,
        draftRevision: documents.draftRevision,
        updatedAt: documents.updatedAt,
        jobTitle: jobs.title,
        company: jobs.company,
        profileId: careerProfiles.id,
        profileTitle: careerProfiles.title,
      })
      .from(documents)
      .leftJoin(applications, eq(applications.id, documents.applicationId))
      .leftJoin(jobs, eq(jobs.id, applications.jobId))
      .leftJoin(careerProfiles, eq(careerProfiles.id, applications.primaryProfileId))
      .where(
        and(
          eq(documents.workspaceId, actor.workspaceId),
          candidateId ? eq(documents.candidateId, candidateId) : undefined,
          applicationId ? eq(documents.applicationId, applicationId) : undefined,
        ),
      )
      .orderBy(desc(documents.updatedAt));
    return rows.filter((r) => candidateInScope(actor, r.candidateId));
  }

  async function load(tx: DbOrTx, actor: Actor, id: string): Promise<DocRow> {
    if (!z.uuid().safeParse(id).success) throw new DomainError('not_found', 'Document not found.');
    const [row] = await tx
      .select()
      .from(documents)
      .where(and(eq(documents.id, id), eq(documents.workspaceId, actor.workspaceId)));
    if (!row || !candidateInScope(actor, row.candidateId))
      throw new DomainError('not_found', 'Document not found.');
    return row;
  }

  function parseContent(row: DocRow) {
    return AnyDocument.parse(row.draft);
  }

  async function snapshot(
    tx: DbOrTx,
    actor: Actor,
    doc: DocRow,
    reason: string,
    extra: { label?: string; acceptedProposalIds?: string[] } = {},
  ) {
    const [latest] = await tx
      .select()
      .from(documentVersions)
      .where(eq(documentVersions.documentId, doc.id))
      .orderBy(desc(documentVersions.versionNumber))
      .limit(1);
    if (latest && latest.contentHash === doc.draftHash && !extra.label) return latest;
    const [v] = await tx
      .insert(documentVersions)
      .values({
        workspaceId: doc.workspaceId,
        candidateId: doc.candidateId,
        documentId: doc.id,
        versionNumber: (latest?.versionNumber ?? 0) + 1,
        parentVersionId: latest?.id ?? null,
        reason,
        label: extra.label ?? null,
        content: doc.draft,
        contentHash: doc.draftHash,
        policyVersion: POLICY_VERSION,
        acceptedProposalIds: extra.acceptedProposalIds ?? [],
        createdBy: actor.kind === 'user' ? actor.id : null,
      })
      .returning();
    await tx.update(documents).set({ currentVersionId: v!.id }).where(eq(documents.id, doc.id));
    return v!;
  }

  function assertSameCandidate(doc: DocRow, content: AnyDocument) {
    if (content.candidateId !== doc.candidateId) {
      throw new DomainError('forbidden', 'Document content belongs to a different candidate.');
    }
    if (content.kind !== doc.kind) throw new DomainError('bad_request', 'Document kind cannot change.');
  }

  const service = {
    /**
     * Lists documents, newest update first. Filters are optional and additive: `type` (master resume, tailored resume,
     * cover letter), `status`, `applicationId` and `profileId` (the career lens of the linked application).
     */
    async list(
      actor: Actor,
      filter: {
        candidateId?: string;
        applicationId?: string;
        type?: DocumentTypeFilter;
        status?: DocumentStatusFilter;
        profileId?: string;
      } = {},
    ) {
      if (filter.candidateId) await loadCandidate(db, actor, filter.candidateId);
      const rows = await listRows(actor, filter.candidateId, filter.applicationId);
      return rows.filter((r) => matchesFilter(r, filter));
    },

    /**
     * Document drawer listing: filtered items plus per-option counts. Each facet counts documents matching all
     * the other active filters, so an option's number is what selecting it would show.
     */
    async browse(
      actor: Actor,
      input: {
        candidateId: string;
        applicationId?: string;
        type?: DocumentTypeFilter;
        status?: DocumentStatusFilter;
        profileId?: string;
      },
    ) {
      await loadCandidate(db, actor, input.candidateId);
      const all = await listRows(actor, input.candidateId);
      const sel = {
        applicationId: input.applicationId,
        type: input.type,
        status: input.status,
        profileId: input.profileId,
      };
      const without = (k: keyof typeof sel) =>
        all.filter((r) => matchesFilter(r, { ...sel, [k]: undefined }));
      const types = without('type');
      const statuses = without('status');
      const apps = without('applicationId');
      const lenses = without('profileId');
      const count = <T>(rows: T[], f: (r: T) => boolean) => rows.filter(f).length;
      const group = (
        rows: DocumentListRow[],
        key: (r: DocumentListRow) => string | null,
        label: (r: DocumentListRow) => string,
      ) => {
        const m = new Map<string, { id: string; label: string; count: number }>();
        for (const r of rows) {
          const id = key(r);
          if (!id) continue;
          const e = m.get(id) ?? { id, label: label(r), count: 0 };
          e.count++;
          m.set(id, e);
        }
        return [...m.values()].sort((a, b) => a.label.localeCompare(b.label));
      };
      // Selected options with zero matches must stay visible so the filter can be cleared in place.
      const withSelected = (
        opts: { id: string; label: string; count: number }[],
        id: string | undefined,
        label: (r: DocumentListRow) => string,
        key: (r: DocumentListRow) => string | null,
      ) => {
        if (!id || opts.some((o) => o.id === id)) return opts;
        const src = all.find((r) => key(r) === id);
        return src ? [...opts, { id, label: label(src), count: 0 }] : opts;
      };
      const appLabel = (r: DocumentListRow) => applicationLabel(r) ?? 'Application';
      const lensLabel = (r: DocumentListRow) => r.profileTitle ?? 'Lens';
      return {
        items: all.filter((r) => matchesFilter(r, sel)),
        total: all.length,
        facets: {
          type: {
            master: count(types, (r) => documentType(r) === 'master'),
            tailored: count(types, (r) => documentType(r) === 'tailored'),
            letter: count(types, (r) => documentType(r) === 'letter'),
          },
          status: {
            draft: count(statuses, (r) => r.status === 'draft'),
            approved: count(statuses, (r) => r.status === 'approved'),
            archived: count(statuses, (r) => r.status === 'archived'),
          },
          applications: withSelected(
            group(apps, (r) => r.applicationId, appLabel),
            input.applicationId,
            appLabel,
            (r) => r.applicationId,
          ),
          lenses: withSelected(
            group(lenses, (r) => r.profileId, lensLabel),
            input.profileId,
            lensLabel,
            (r) => r.profileId,
          ),
        },
      };
    },

    async create(actor: Actor, input: z.input<typeof CreateDocumentInput>) {
      requireWriteOrAnyScope(actor, DOCUMENT_CREATE_SCOPES);
      const data = CreateDocumentInput.parse(input);
      await loadCandidate(db, actor, data.candidateId);
      if (data.content.candidateId !== data.candidateId || data.content.kind !== data.kind) {
        throw new DomainError('bad_request', 'Content candidate or kind does not match the document.');
      }
      return db.transaction(async (tx) => {
        let baseVersionId: string | null = null;
        if (data.baseDocumentId) {
          // Ownership is checked here; the base must be a document of the same candidate and kind.
          const base = await load(tx, actor, data.baseDocumentId);
          if (base.candidateId !== data.candidateId || base.kind !== data.kind)
            throw new DomainError('bad_request', 'The base document does not match this candidate or kind.');
          baseVersionId = (await snapshot(tx, actor, base, 'Fork base')).id;
        }
        const [row] = await tx
          .insert(documents)
          .values({
            workspaceId: actor.workspaceId,
            candidateId: data.candidateId,
            applicationId: data.applicationId ?? null,
            kind: data.kind,
            title: data.title,
            isMaster: data.isMaster,
            draft: data.content,
            draftHash: documentHash(data.content),
            baseDocumentId: data.baseDocumentId ?? null,
            baseVersionId,
          })
          .returning();
        await snapshot(tx, actor, row!, 'Created');
        await audit(tx, actor, 'document.create', { type: 'document', id: row!.id });
        return row!;
      });
    },

    async get(actor: Actor, id: string) {
      const row = await load(db, actor, id);
      return { ...row, content: parseContent(row) };
    },

    /** Autosave target. Optimistic concurrency: stale revision → 409 stale_revision. */
    async saveDraft(actor: Actor, id: string, input: z.input<typeof SaveDraftInput>) {
      requireWriteOrScope(actor, 'documents:write');
      const data = SaveDraftInput.parse(input);
      const cur = await load(db, actor, id);
      assertSameCandidate(cur, data.content);
      const hash = documentHash(data.content);
      if (hash === cur.draftHash && data.revision === cur.draftRevision)
        return { ...cur, content: data.content };
      const [row] = await db
        .update(documents)
        .set({
          draft: data.content,
          draftHash: hash,
          draftRevision: cur.draftRevision + 1,
          // Any content/style change invalidates approval for final output (§13.4).
          status: cur.status === 'approved' && hash !== cur.draftHash ? 'draft' : cur.status,
          updatedAt: new Date(),
        })
        .where(and(eq(documents.id, id), eq(documents.draftRevision, data.revision)))
        .returning();
      if (!row) {
        throw new DomainError(
          'stale_revision',
          'This document changed in another tab or by an accepted proposal.',
          {
            currentRevision: cur.draftRevision,
          },
        );
      }
      return { ...row, content: data.content };
    },

    async rename(actor: Actor, id: string, title: string) {
      requireWriteOrScope(actor, 'documents:write');
      await load(db, actor, id);
      const t = z.string().trim().min(1).max(160).parse(title);
      await db.update(documents).set({ title: t, updatedAt: new Date() }).where(eq(documents.id, id));
    },

    async saveVersion(actor: Actor, id: string, label?: string) {
      requireWriteOrScope(actor, 'documents:write');
      return db.transaction(async (tx) => {
        const doc = await load(tx, actor, id);
        return snapshot(tx, actor, doc, 'Saved version', { label: label?.slice(0, 120) || 'Saved version' });
      });
    },

    async listVersions(actor: Actor, id: string) {
      await load(db, actor, id);
      return db
        .select({
          id: documentVersions.id,
          versionNumber: documentVersions.versionNumber,
          reason: documentVersions.reason,
          label: documentVersions.label,
          contentHash: documentVersions.contentHash,
          createdAt: documentVersions.createdAt,
        })
        .from(documentVersions)
        .where(eq(documentVersions.documentId, id))
        .orderBy(desc(documentVersions.versionNumber));
    },

    async getVersion(actor: Actor, id: string, versionId: string) {
      await load(db, actor, id);
      const [v] = await db
        .select()
        .from(documentVersions)
        .where(and(eq(documentVersions.id, versionId), eq(documentVersions.documentId, id)));
      if (!v) throw new DomainError('not_found', 'Version not found.');
      return { ...v, content: AnyDocument.parse(v.content) };
    },

    async compareVersions(actor: Actor, id: string, fromVersionId: string, toVersionId?: string) {
      const from = await this.getVersion(actor, id, fromVersionId);
      const to = toVersionId
        ? (await this.getVersion(actor, id, toVersionId)).content
        : (await this.get(actor, id)).content;
      return diffDocuments(from.content, to);
    },

    /** Restore creates a new revision; history is never rewritten (§11.3). */
    async restore(actor: Actor, id: string, versionId: string) {
      requireWriteOrScope(actor, 'documents:write');
      return db.transaction(async (tx) => {
        const doc = await load(tx, actor, id);
        const [v] = await tx
          .select()
          .from(documentVersions)
          .where(and(eq(documentVersions.id, versionId), eq(documentVersions.documentId, id)));
        if (!v) throw new DomainError('not_found', 'Version not found.');
        const [row] = await tx
          .update(documents)
          .set({
            draft: v.content,
            draftHash: v.contentHash,
            draftRevision: doc.draftRevision + 1,
            status: 'draft',
            updatedAt: new Date(),
          })
          .where(eq(documents.id, id))
          .returning();
        await snapshot(tx, actor, row!, `Restored from version ${v.versionNumber}`, {
          label: `Restored v${v.versionNumber}`,
        });
        return { ...row!, content: AnyDocument.parse(row!.draft) };
      });
    },

    // ── proposals (§11.3) ──
    async createProposal(actor: Actor, id: string, input: z.input<typeof CreateProposalInput>) {
      const data = CreateProposalInput.parse(input);
      const doc = await load(db, actor, id);
      const [row] = await db
        .insert(proposals)
        .values({
          workspaceId: doc.workspaceId,
          candidateId: doc.candidateId,
          documentId: doc.id,
          baseRevision: data.baseRevision,
          origin: data.origin,
          summary: data.summary,
          operations: data.operations,
          runId: data.runId ?? null,
          status: data.baseRevision === doc.draftRevision ? 'pending' : 'stale',
        })
        .returning();
      await audit(db, actor, 'proposal.create', { type: 'proposal', id: row!.id }, 'ok', {
        ops: data.operations.length,
      });
      return row!;
    },

    /** A proposal of this workspace and candidate scope (404 otherwise). Read-only. */
    async getProposal(actor: Actor, proposalId: string) {
      if (!z.uuid().safeParse(proposalId).success) throw new DomainError('not_found', 'Proposal not found.');
      const [p] = await db
        .select()
        .from(proposals)
        .where(and(eq(proposals.id, proposalId), eq(proposals.workspaceId, actor.workspaceId)));
      if (!p || !candidateInScope(actor, p.candidateId))
        throw new DomainError('not_found', 'Proposal not found.');
      return p;
    },

    async listProposals(actor: Actor, id: string) {
      await load(db, actor, id);
      return db
        .select()
        .from(proposals)
        .where(eq(proposals.documentId, id))
        .orderBy(desc(proposals.createdAt));
    },

    /**
     * Accept a subset of operations atomically, only if the document is still at the proposal's base revision.
     * Rejected operations never touch the base. Stale → 409 with rebase hint.
     */
    async resolveProposal(actor: Actor, proposalId: string, input: z.input<typeof ResolveProposalInput>) {
      requireUserOrScope(actor, 'approve');
      const data = ResolveProposalInput.parse(input);
      return db.transaction(async (tx) => {
        const [p] = await tx
          .select()
          .from(proposals)
          .where(and(eq(proposals.id, proposalId), eq(proposals.workspaceId, actor.workspaceId)));
        if (!p || !candidateInScope(actor, p.candidateId))
          throw new DomainError('not_found', 'Proposal not found.');
        const ops = z.array(ProposalOperation).parse(p.operations);
        const accepted = [...new Set(data.accept)].filter((i) => i < ops.length).sort((a, b) => a - b);
        const resolution = { accepted, rejected: ops.map((_, i) => i).filter((i) => !accepted.includes(i)) };
        const doc = await load(tx, actor, p.documentId);
        // Rejecting never touches the document, so a pending or stale proposal can always be dismissed.
        if (accepted.length === 0 && (p.status === 'pending' || p.status === 'stale')) {
          await tx
            .update(proposals)
            .set({ status: 'rejected', resolution, resolvedAt: new Date() })
            .where(eq(proposals.id, p.id));
          return { status: 'rejected' as const, document: { ...doc, content: parseContent(doc) } };
        }
        if (p.status !== 'pending')
          throw new DomainError('conflict', `This proposal is already ${p.status}.`);
        if (doc.draftRevision !== p.baseRevision || data.baseRevision !== doc.draftRevision) {
          await tx.update(proposals).set({ status: 'stale' }).where(eq(proposals.id, p.id));
          throw new DomainError(
            'stale_revision',
            'The document changed after this proposal was made. Review a rebased proposal.',
            {
              currentRevision: doc.draftRevision,
            },
          );
        }
        // Throws DomainError (stale_revision / policy_blocked / validation_failed) if ANY accepted op fails.
        const result = {
          doc: applyAtomically(
            parseContent(doc),
            accepted.map((i) => ops[i]!),
          ),
        };
        const hash = documentHash(result.doc);
        const [row] = await tx
          .update(documents)
          .set({
            draft: result.doc,
            draftHash: hash,
            draftRevision: doc.draftRevision + 1,
            status: 'draft',
            updatedAt: new Date(),
          })
          .where(and(eq(documents.id, doc.id), eq(documents.draftRevision, doc.draftRevision)))
          .returning();
        if (!row)
          throw new DomainError('stale_revision', 'The document changed while applying the proposal.');
        const status = accepted.length === ops.length ? 'applied' : 'partially_applied';
        await tx
          .update(proposals)
          .set({ status, resolution, resolvedAt: new Date() })
          .where(eq(proposals.id, p.id));
        await snapshot(tx, actor, row, `Applied ${accepted.length} of ${ops.length} proposed changes`, {
          acceptedProposalIds: [p.id],
          label: p.summary.slice(0, 120),
        });
        await audit(tx, actor, 'proposal.resolve', { type: 'proposal', id: p.id }, 'ok', resolution);
        return { status, document: { ...row, content: result.doc } };
      });
    },

    // ── rendering, approval and export (§13.3–13.4) ──
    async preview(actor: Actor, id: string) {
      const doc = await this.get(actor, id);
      const result = await paginate(doc.content);
      return { ...result, contentHash: doc.draftHash, revision: doc.draftRevision };
    },

    /**
     * Approve the exact current draft: renders the real PDF and verifies the extracted text. A failing parser or
     * layout check blocks approval. Returns the immutable approved version id.
     */
    async approve(actor: Actor, id: string, revision: number) {
      requireUserOrScope(actor, 'approve');
      const doc = await this.get(actor, id);
      if (doc.draftRevision !== revision)
        throw new DomainError('stale_revision', 'Approve the latest revision.');
      assertNoBlockers(doc.content, 'approving');
      const pdf = await renderPdf(doc.content);
      const report = await verifyArtifact(doc.content, { kind: 'pdf', bytes: pdf.bytes, layout: pdf });
      await db.insert(evaluations).values({
        workspaceId: doc.workspaceId,
        candidateId: doc.candidateId,
        documentId: doc.id,
        metric: 'parsing_compatibility',
        metricVersion: RENDERER_VERSION,
        subjectHash: doc.draftHash,
        result: { ...report, extractedText: undefined },
        findings: [
          ...report.failures,
          ...report.warnings,
          ...report.criticalMissing.map((c) => `Missing: ${c.label}`),
        ],
        blocking: report.status === 'fail',
      });
      if (report.status === 'fail') {
        throw new DomainError('policy_blocked', 'The exported PDF failed text or layout verification.', {
          report: { ...report, extractedText: undefined },
        });
      }
      return db.transaction(async (tx) => {
        const cur = await load(tx, actor, id);
        if (cur.draftHash !== doc.draftHash)
          throw new DomainError('stale_revision', 'The document changed during approval.');
        const v = await snapshot(tx, actor, cur, 'Approved', { label: 'Approved' });
        await tx
          .update(documents)
          .set({ status: 'approved', approvedVersionId: v.id })
          .where(eq(documents.id, id));
        await audit(tx, actor, 'document.approve', { type: 'document', id }, 'ok', {
          versionId: v.id,
          hash: v.contentHash,
        });
        return { versionId: v.id, report: { ...report, extractedText: undefined } };
      });
    },

    /**
     * Export. `final` requires the draft to equal the approved version (exact hash) and a passing verification;
     * otherwise the artifact is explicitly a draft.
     */
    async export(
      actor: Actor,
      id: string,
      opts: { format: ExportFormat; final: boolean; company?: string; role?: string },
    ) {
      // A token may render drafts with `render:draft`; a FINAL file needs its own scope (approval is checked below).
      if (opts.final && actor.kind === 'mcp_token') requireScope(actor, 'export:final');
      const doc = await this.get(actor, id);
      const content = doc.content;
      let versionId: string | null = null;
      if (opts.final) {
        assertNoBlockers(content, 'a final export');
        if (doc.status !== 'approved' || !doc.approvedVersionId) {
          throw new DomainError('policy_blocked', 'Approve this exact version before a final export.');
        }
        const [v] = await db
          .select()
          .from(documentVersions)
          .where(eq(documentVersions.id, doc.approvedVersionId));
        if (!v || v.contentHash !== doc.draftHash) {
          throw new DomainError(
            'policy_blocked',
            'The document changed after approval. Approve again before a final export.',
          );
        }
        versionId = v.id;
      }
      let bytes: Uint8Array;
      let parserReport: ParserReport | null = null;
      const ext = opts.format;
      if (opts.format === 'pdf') {
        const pdf = await renderPdf(content);
        bytes = pdf.bytes;
        parserReport = await verifyArtifact(content, { kind: 'pdf', bytes, layout: pdf });
      } else if (opts.format === 'docx') {
        bytes = (await renderDocx(content)).bytes;
        parserReport = await verifyArtifact(content, { kind: 'docx', bytes });
      } else {
        const text =
          opts.format === 'md'
            ? renderMarkdown(content)
            : opts.format === 'txt'
              ? renderPlainText(content)
              : renderJson(content);
        bytes = new TextEncoder().encode(text);
      }
      if (opts.final && parserReport && parserReport.status === 'fail') {
        throw new DomainError(
          'policy_blocked',
          'The exported file failed verification; choose another format or fix the layout.',
          {
            report: { ...parserReport, extractedText: undefined },
          },
        );
      }
      const [{ n } = { n: 0 }] = await db
        .select({ n: max(documentVersions.versionNumber) })
        .from(documentVersions)
        .where(eq(documentVersions.documentId, id));
      const name = content.kind === 'resume' ? content.header.fullName : content.sender.fullName;
      const filename = artifactFilename({
        candidateName: name,
        company: opts.company,
        role: opts.role,
        kind: `${content.kind === 'resume' ? 'Resume' : 'Cover_Letter'}${opts.final ? '' : '_DRAFT'}`,
        version: n ?? 1,
        ext,
      });
      const artifactId = randomUUID();
      const key = storageKeys.artifact(doc.workspaceId, doc.candidateId, artifactId, ext);
      await storage.put(key, bytes);
      const checksum = (await import('node:crypto')).createHash('sha256').update(bytes).digest('hex');
      const [row] = await db
        .insert(artifacts)
        .values({
          id: artifactId,
          workspaceId: doc.workspaceId,
          candidateId: doc.candidateId,
          documentId: doc.id,
          documentVersionId: versionId,
          fileType: ext,
          filename,
          checksum,
          contentHash: doc.draftHash,
          rendererVersion: RENDERER_VERSION,
          renderConfig: { style: 'style' in content ? content.style : null },
          storageKey: key,
          sizeBytes: bytes.byteLength,
          parserReport: parserReport ? { ...parserReport, extractedText: undefined } : null,
          approval: opts.final ? 'final' : 'draft',
        })
        .returning();
      await audit(db, actor, 'document.export', { type: 'artifact', id: artifactId }, 'ok', {
        format: ext,
        final: opts.final,
      });
      return { artifact: row!, report: parserReport ? { ...parserReport, extractedText: undefined } : null };
    },

    async listArtifacts(actor: Actor, id: string) {
      await load(db, actor, id);
      return db
        .select()
        .from(artifacts)
        .where(eq(artifacts.documentId, id))
        .orderBy(desc(artifacts.createdAt))
        .limit(50);
    },

    async downloadArtifact(actor: Actor, artifactId: string) {
      if (!z.uuid().safeParse(artifactId).success) throw new DomainError('not_found', 'File not found.');
      const [a] = await db
        .select()
        .from(artifacts)
        .where(and(eq(artifacts.id, artifactId), eq(artifacts.workspaceId, actor.workspaceId)));
      if (!a || !candidateInScope(actor, a.candidateId))
        throw new DomainError('not_found', 'File not found.');
      return { artifact: a, bytes: await storage.get(a.storageKey) };
    },

    /** Creates an empty master resume from the candidate's contact details (no invented content). */
    async createMaster(actor: Actor, candidateId: string) {
      const cand = await loadCandidate(db, actor, candidateId);
      const existing = await this.findMaster(actor, candidateId);
      if (existing) return existing;
      const contact = ContactFields.safeParse({
        links: [],
        ...(cand.contact as object),
        fullName: cand.displayName,
      });
      const content = createEmptyResume(
        candidateId,
        contact.success ? contact.data : { fullName: cand.displayName, links: [] },
        {
          locale: Locale.catch('en-GB').parse(cand.locale),
        },
      );
      return this.create(actor, {
        candidateId,
        kind: 'resume',
        title: 'Master resume',
        isMaster: true,
        content,
      });
    },

    /** Master resume of a candidate (first master, else most recent resume). */
    async findMaster(actor: Actor, candidateId: string) {
      await loadCandidate(db, actor, candidateId);
      const [row] = await db
        .select()
        .from(documents)
        .where(
          and(
            eq(documents.candidateId, candidateId),
            eq(documents.kind, 'resume'),
            isNull(documents.applicationId),
          ),
        )
        .orderBy(desc(documents.isMaster), desc(documents.updatedAt))
        .limit(1);
      return row ?? null;
    },
  };
  return service;
}

export type DocumentService = ReturnType<typeof createDocumentService>;
