import { createHash, randomUUID } from 'node:crypto';
import {
  claimSupports,
  type Db,
  type DbOrTx,
  evidenceClaims,
  sourceSnapshots,
  sourceSpans,
  sources,
} from '@resume-studio/db';
import { AssertionStatus, ClaimPredicate, DomainError } from '@resume-studio/domain';
import { redactSecrets, safeFetch, scanForSecrets } from '@resume-studio/security';
import { and, asc, desc, eq, getTableColumns, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type Actor, requireWrite, requireWriteOrScope } from './actor';
import { audit } from './audit';
import { loadCandidate } from './candidates';
import {
  type ClaimDraft,
  detectUploadType,
  EXTRACTOR_VERSION,
  type Extraction,
  type Extractor,
  extractFromText,
  MAX_SNAPSHOT_CHARS,
  normalizeText,
  parseGithubUrl,
  slugKey,
  type UploadType,
} from './evidence-extract';
import { type FetchLike, readGithubRepository } from './evidence-github';
import { type ObjectStorage, storageKeys } from './storage';

export { MAX_UPLOAD_BYTES } from './evidence-extract';

const sha256 = (v: string | Uint8Array) => createHash('sha256').update(v).digest('hex');
const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();

export const ImportTextInput = z.object({
  kind: z.enum(['text_note', 'linkedin_paste']).default('text_note'),
  title: z.string().trim().min(1).max(200),
  text: z.string().min(1).max(MAX_SNAPSHOT_CHARS),
});
export const ImportGithubInput = z.object({ url: z.string().trim().min(1).max(500) });

export const ClaimQuery = z.object({
  status: z.union([AssertionStatus, z.literal('all')]).default('all'),
  predicate: z.string().trim().max(60).optional(),
  q: z.string().trim().max(200).optional(),
  sourceId: z.uuid().optional(),
  limit: z.number().int().min(1).max(500).default(300),
  offset: z.number().int().min(0).default(0),
});

export const ManualClaimInput = z.object({
  predicate: ClaimPredicate,
  entityLabel: z.string().trim().min(1).max(200),
  valueText: z.string().trim().min(1).max(2000),
  entityKey: z.string().trim().min(1).max(200).optional(),
  value: z.record(z.string(), z.unknown()).optional(),
  precision: z.enum(['month', 'year', 'exact', 'unknown']).optional(),
});

export const EditClaimInput = z.object({
  valueText: z.string().trim().min(1).max(2000).optional(),
  entityLabel: z.string().trim().min(1).max(200).optional(),
  value: z.record(z.string(), z.unknown()).optional(),
  revision: z.number().int().positive(),
});

export const ClaimDecision = z.enum(['confirm', 'reject', 'dispute', 'reopen']);
export type ClaimDecision = z.infer<typeof ClaimDecision>;

const { search: _search, ...claimCols } = getTableColumns(evidenceClaims);
export type ClaimRow = Omit<typeof evidenceClaims.$inferSelect, 'search'>;
export type SourceRow = typeof sources.$inferSelect;

export interface ClaimSupportView {
  spanId: string | null;
  snapshotId: string | null;
  sourceId: string | null;
  sourceTitle: string | null;
  sourceKind: string | null;
  relation: string;
  startOffset: number | null;
  endOffset: number | null;
  lineStart: number | null;
  path: string | null;
  excerpt: string;
}
export type ClaimView = ClaimRow & { conflictWith: string[]; supports: ClaimSupportView[] };

/** Predicates that hold one value per entity: differing values from different sources are a conflict (A02). */
const SINGLE_VALUED = new Set(['employed_at', 'earned_degree', 'holds_certification']);

function signature(c: Pick<ClaimRow, 'predicate' | 'value'>): string {
  const v = (c.value ?? {}) as Record<string, unknown>;
  switch (c.predicate) {
    case 'employed_at':
      return v.start ? `${v.start}|${v.end ?? 'present'}` : '';
    case 'earned_degree':
    case 'holds_certification':
      return typeof v.year === 'string' ? v.year : '';
    default:
      return '';
  }
}

const ACTIVE = ['proposed', 'confirmed', 'disputed'] as const;

export interface EvidenceDeps {
  /** Replaceable in tests; production uses the SSRF-safe fetcher. */
  fetch?: FetchLike;
  /** M3 seam: swap in an AI extractor. It still only yields `proposed` claims. */
  extractor?: Extractor;
}

interface IngestInput {
  kind: string;
  title: string;
  originalFilename?: string;
  url?: string;
  mimeType?: string;
  raw: Uint8Array;
  text: string;
  parserVersion: string;
  provenance: Record<string, unknown>;
  extraction?: Extraction;
  /** Re-reading a URL source: add a new snapshot to this source instead of creating one. */
  sourceId?: string;
}

export function createEvidenceService(db: Db, storage: ObjectStorage | null, deps: EvidenceDeps = {}) {
  const fetchImpl: FetchLike = deps.fetch ?? ((url, opts) => safeFetch(url, opts));
  const extractor: Extractor = deps.extractor ?? extractFromText;

  // ───────────── loading helpers (every path goes through loadCandidate: A03) ─────────────

  async function loadSource(actor: Actor, candidateId: string, sourceId: string): Promise<SourceRow> {
    await loadCandidate(db, actor, candidateId);
    if (!z.uuid().safeParse(sourceId).success) throw new DomainError('not_found', 'Source not found.');
    const [row] = await db
      .select()
      .from(sources)
      .where(
        and(
          eq(sources.id, sourceId),
          eq(sources.candidateId, candidateId),
          eq(sources.workspaceId, actor.workspaceId),
        ),
      );
    if (!row) throw new DomainError('not_found', 'Source not found.');
    return row;
  }

  async function loadClaim(actor: Actor, claimId: string, tx: DbOrTx = db): Promise<ClaimRow> {
    if (!z.uuid().safeParse(claimId).success) throw new DomainError('not_found', 'Claim not found.');
    const [row] = await tx
      .select(claimCols)
      .from(evidenceClaims)
      .where(and(eq(evidenceClaims.id, claimId), eq(evidenceClaims.workspaceId, actor.workspaceId)));
    if (!row) throw new DomainError('not_found', 'Claim not found.');
    await loadCandidate(tx, actor, row.candidateId); // not_found when out of scope
    return row;
  }

  async function conflictMap(candidateId: string, tx: DbOrTx = db): Promise<Map<string, string[]>> {
    const rows = await tx
      .select({
        id: evidenceClaims.id,
        entityKey: evidenceClaims.entityKey,
        predicate: evidenceClaims.predicate,
        value: evidenceClaims.value,
      })
      .from(evidenceClaims)
      .where(
        and(
          eq(evidenceClaims.candidateId, candidateId),
          inArray(evidenceClaims.predicate, [...SINGLE_VALUED]),
          inArray(evidenceClaims.assertionStatus, [...ACTIVE]),
        ),
      );
    const groups = new Map<string, Array<{ id: string; sig: string }>>();
    for (const r of rows) {
      const sig = signature({ predicate: r.predicate, value: r.value });
      if (!sig) continue;
      const key = `${r.entityKey}|${r.predicate}`;
      groups.set(key, [...(groups.get(key) ?? []), { id: r.id, sig }]);
    }
    const out = new Map<string, string[]>();
    for (const g of groups.values()) {
      if (new Set(g.map((x) => x.sig)).size < 2) continue;
      for (const a of g)
        out.set(
          a.id,
          g.filter((b) => b.sig !== a.sig).map((b) => b.id),
        );
    }
    return out;
  }

  async function supportsFor(
    candidateId: string,
    claimIds: string[],
  ): Promise<Map<string, ClaimSupportView[]>> {
    const out = new Map<string, ClaimSupportView[]>();
    if (claimIds.length === 0) return out;
    const rows = await db
      .select({
        claimId: claimSupports.claimId,
        relation: claimSupports.relation,
        excerpt: claimSupports.excerpt,
        spanId: claimSupports.spanId,
        snapshotId: sourceSpans.snapshotId,
        startOffset: sourceSpans.startOffset,
        endOffset: sourceSpans.endOffset,
        lineStart: sourceSpans.lineStart,
        path: sourceSpans.path,
        sourceId: sources.id,
        sourceTitle: sources.title,
        sourceKind: sources.kind,
      })
      .from(claimSupports)
      .leftJoin(sourceSpans, eq(claimSupports.spanId, sourceSpans.id))
      .leftJoin(sourceSnapshots, eq(sourceSpans.snapshotId, sourceSnapshots.id))
      .leftJoin(sources, eq(sourceSnapshots.sourceId, sources.id))
      .where(and(eq(claimSupports.candidateId, candidateId), inArray(claimSupports.claimId, claimIds)))
      .orderBy(asc(claimSupports.createdAt));
    for (const r of rows) {
      const { claimId, ...rest } = r;
      const list = out.get(claimId) ?? [];
      if (list.length < 6) list.push(rest);
      out.set(claimId, list);
    }
    return out;
  }

  async function syncSourceStatuses(tx: DbOrTx, candidateId: string, claimId: string) {
    const srcRows = await tx
      .selectDistinct({ id: sourceSnapshots.sourceId })
      .from(claimSupports)
      .innerJoin(sourceSpans, eq(claimSupports.spanId, sourceSpans.id))
      .innerJoin(sourceSnapshots, eq(sourceSpans.snapshotId, sourceSnapshots.id))
      .where(and(eq(claimSupports.claimId, claimId), eq(claimSupports.candidateId, candidateId)));
    for (const { id } of srcRows) {
      const [open] = await tx
        .select({ n: sql<number>`count(distinct ${evidenceClaims.id})::int` })
        .from(claimSupports)
        .innerJoin(evidenceClaims, eq(claimSupports.claimId, evidenceClaims.id))
        .innerJoin(sourceSpans, eq(claimSupports.spanId, sourceSpans.id))
        .innerJoin(sourceSnapshots, eq(sourceSpans.snapshotId, sourceSnapshots.id))
        .where(and(eq(sourceSnapshots.sourceId, id), eq(evidenceClaims.assertionStatus, 'proposed')));
      await tx
        .update(sources)
        .set({ status: (open?.n ?? 0) > 0 ? 'review' : 'committed', updatedAt: new Date() })
        .where(and(eq(sources.id, id), inArray(sources.status, ['review', 'committed'])));
    }
  }

  // ───────────── ingestion ─────────────

  async function ingest(actor: Actor, candidateId: string, input: IngestInput) {
    requireWriteOrScope(actor, 'profile:write');
    await loadCandidate(db, actor, candidateId);

    const normalized = normalizeText(input.text);
    const secretFindings = scanForSecrets(normalized).length;
    let text = redactSecrets(normalized);
    const truncated = text.length > MAX_SNAPSHOT_CHARS;
    if (truncated) text = text.slice(0, MAX_SNAPSHOT_CHARS);
    if (!text.trim()) throw new DomainError('bad_request', 'No readable text was found in this source.');

    const rawHash = sha256(input.raw);
    const textHash = sha256(text);
    const [dupe] = await db
      .select()
      .from(sources)
      .where(
        input.sourceId
          ? and(eq(sources.id, input.sourceId), eq(sources.candidateId, candidateId))
          : and(
              eq(sources.candidateId, candidateId),
              eq(sources.sha256, rawHash),
              eq(sources.parserVersion, input.parserVersion),
            ),
      );
    if (dupe && (!input.sourceId || dupe.sha256 === rawHash)) {
      await audit(db, actor, 'source.import_duplicate', { type: 'source', id: dupe.id });
      return {
        source: dupe,
        snapshotId: null as string | null,
        duplicate: true,
        counts: { claims: 0, linked: 0, skippedRejected: 0, spans: 0 },
      };
    }

    const extraction = input.extraction ?? extractor(text);
    const sourceId = dupe?.id ?? randomUUID();
    const storageKey = storage
      ? storageKeys.source(actor.workspaceId, candidateId, `${sourceId}/${rawHash.slice(0, 16)}`)
      : null;
    if (storage && storageKey) await storage.put(storageKey, input.raw);

    try {
      return await db.transaction(async (tx) => {
        const now = new Date();
        const provenance = {
          ...input.provenance,
          extractionMethod: extraction.method,
          extractor: extraction.extractor,
          extractorVersion: extraction.extractorVersion,
          secretFindings,
          truncated,
        };
        let source: SourceRow | undefined;
        if (dupe) {
          [source] = await tx
            .update(sources)
            .set({
              sha256: rawHash,
              sizeBytes: input.raw.byteLength,
              storageKey,
              status: 'review',
              provenance,
              fetchedAt: now,
              updatedAt: now,
            })
            .where(eq(sources.id, sourceId))
            .returning();
        } else {
          [source] = await tx
            .insert(sources)
            .values({
              id: sourceId,
              workspaceId: actor.workspaceId,
              candidateId,
              kind: input.kind,
              title: input.title,
              originalFilename: input.originalFilename ?? null,
              url: input.url ?? null,
              sha256: rawHash,
              storageKey,
              mimeType: input.mimeType ?? null,
              sizeBytes: input.raw.byteLength,
              status: 'review',
              parserVersion: input.parserVersion,
              provenance,
              fetchedAt: input.url ? now : null,
            })
            .returning();
        }

        const [snap] = await tx
          .insert(sourceSnapshots)
          .values({
            workspaceId: actor.workspaceId,
            candidateId,
            sourceId,
            textHash,
            normalizedText: text,
            meta: {
              chars: text.length,
              truncated,
              secretFindings,
              extractionMethod: extraction.method,
              extractorVersion: extraction.extractorVersion,
            },
          })
          .returning();

        // Only spans referenced by a claim are stored.
        const drafts = extraction.claims.filter((c) => {
          const s = extraction.spans[c.span];
          return s && s.start >= 0 && s.end > s.start && s.end <= text.length;
        });
        const spanIdByIndex = new Map<number, string>();
        const spanRows: Array<typeof sourceSpans.$inferInsert> = [];
        for (const c of drafts) {
          if (spanIdByIndex.has(c.span)) continue;
          const s = extraction.spans[c.span]!;
          const slice = text.slice(s.start, s.end);
          const pageBreaks = text.slice(0, s.start).split('\f').length - 1;
          const id = randomUUID();
          spanIdByIndex.set(c.span, id);
          spanRows.push({
            id,
            workspaceId: actor.workspaceId,
            candidateId,
            snapshotId: snap!.id,
            startOffset: s.start,
            endOffset: s.end,
            page: text.includes('\f') ? pageBreaks + 1 : null,
            path: s.path ?? null,
            lineStart: s.lineStart,
            lineEnd: s.lineEnd,
            commitSha: s.commitSha ?? null,
            textHash: sha256(slice),
            excerpt: slice.slice(0, 500),
          });
        }
        for (let i = 0; i < spanRows.length; i += 200)
          await tx.insert(sourceSpans).values(spanRows.slice(i, i + 200));

        // Re-imports never duplicate facts: an identical claim only gains an extra support.
        const existing = await tx
          .select({
            id: evidenceClaims.id,
            entityKey: evidenceClaims.entityKey,
            predicate: evidenceClaims.predicate,
            valueText: evidenceClaims.valueText,
            status: evidenceClaims.assertionStatus,
          })
          .from(evidenceClaims)
          .where(eq(evidenceClaims.candidateId, candidateId));
        const keyOf = (c: { entityKey: string; predicate: string; valueText: string }) =>
          `${c.entityKey}|${c.predicate}|${collapse(c.valueText).toLowerCase()}`;
        const byKey = new Map(existing.map((e) => [keyOf(e), e]));

        const claimRows: Array<typeof evidenceClaims.$inferInsert> = [];
        const supportRows: Array<typeof claimSupports.$inferInsert> = [];
        let linked = 0;
        let skippedRejected = 0;
        const supportFor = (claimId: string, c: ClaimDraft) => {
          const s = extraction.spans[c.span]!;
          return {
            workspaceId: actor.workspaceId,
            candidateId,
            claimId,
            spanId: spanIdByIndex.get(c.span)!,
            relation: 'supports',
            excerpt: text.slice(s.start, s.end).slice(0, 500),
            extractor: extraction.extractor,
            extractorVersion: extraction.extractorVersion,
          };
        };
        for (const c of drafts) {
          const k = keyOf(c);
          const prior = byKey.get(k);
          if (prior) {
            if (prior.status === 'rejected') skippedRejected++;
            else {
              supportRows.push(supportFor(prior.id, c));
              linked++;
            }
            continue;
          }
          const id = randomUUID();
          byKey.set(k, {
            id,
            entityKey: c.entityKey,
            predicate: c.predicate,
            valueText: c.valueText,
            status: 'proposed',
          });
          claimRows.push({
            id,
            workspaceId: actor.workspaceId,
            candidateId,
            entityKey: c.entityKey,
            entityLabel: c.entityLabel,
            predicate: c.predicate,
            value: c.value,
            valueText: collapse(c.valueText),
            assertionStatus: 'proposed',
            verification: c.verification,
            precision: c.precision ?? null,
            confidenceHint: c.confidenceHint,
          });
          supportRows.push(supportFor(id, c));
        }
        for (let i = 0; i < claimRows.length; i += 200)
          await tx.insert(evidenceClaims).values(claimRows.slice(i, i + 200));
        for (let i = 0; i < supportRows.length; i += 200)
          await tx.insert(claimSupports).values(supportRows.slice(i, i + 200));

        await audit(tx, actor, 'source.import', { type: 'source', id: sourceId }, 'ok', {
          kind: input.kind,
          claims: claimRows.length,
          linked,
          skippedRejected,
          secretFindings,
        });
        return {
          source: source!,
          snapshotId: snap!.id as string | null,
          duplicate: false,
          counts: { claims: claimRows.length, linked, skippedRejected, spans: spanRows.length },
        };
      });
    } catch (err) {
      if (storage && storageKey && !dupe) await storage.delete(storageKey).catch(() => undefined);
      throw err;
    }
  }

  // ───────────── file text extraction ─────────────

  async function extractUploadText(
    type: UploadType,
    bytes: Uint8Array,
  ): Promise<{ text: string; pages: number | null; links: string[] }> {
    if (type === 'txt' || type === 'md')
      return { text: new TextDecoder('utf-8').decode(bytes), pages: null, links: [] };
    try {
      if (type === 'docx') {
        const mammoth = (await import('mammoth')).default;
        const buffer = Buffer.from(bytes);
        const raw = await mammoth.extractRawText({ buffer });
        const html = await mammoth.convertToHtml({ buffer });
        const links = [...html.value.matchAll(/href="([^"]+)"/g)].map((m) => m[1]!.replace(/&amp;/g, '&'));
        return { text: raw.value, pages: null, links };
      }
      const { extractLinks, extractTextItems, getDocumentProxy } = await import('unpdf');
      const pdf = await getDocumentProxy(bytes.slice());
      try {
        if (pdf.numPages > 100)
          throw new DomainError('payload_too_large', 'Documents can have at most 100 pages.');
        const { items } = await extractTextItems(pdf);
        const { links } = await extractLinks(pdf);
        return { text: items.map(joinPdfItems).join('\n\f\n'), pages: pdf.numPages, links: links.flat() };
      } finally {
        await pdf.loadingTask.destroy();
      }
    } catch (err) {
      if (err instanceof DomainError) throw err;
      throw new DomainError(
        'unsupported_media_type',
        'This document could not be read. Export it again or paste its text.',
      );
    }
  }

  const withLinks = (text: string, links: string[]) => {
    const urls = [...new Set(links.filter((l) => /^https?:\/\//i.test(l)))].slice(0, 30);
    return urls.length
      ? `${text.trimEnd()}\n\nHyperlinks embedded in the document:\n${urls.join('\n')}\n`
      : text;
  };

  async function decide(
    actor: Actor,
    claimId: string,
    decision: ClaimDecision,
    opts: { revision?: number } = {},
  ) {
    requireWrite(actor);
    const d = ClaimDecision.parse(decision);
    const cur = await loadClaim(actor, claimId);
    if (opts.revision !== undefined && opts.revision !== cur.revision) {
      throw new DomainError('stale_revision', 'This claim was changed elsewhere. Reload and retry.');
    }
    if (cur.assertionStatus === 'superseded') {
      throw new DomainError(
        'conflict',
        'This claim was superseded by another claim. Create or reopen the newer claim instead.',
      );
    }
    if (d === 'confirm') {
      const conflicts = (await conflictMap(cur.candidateId)).get(cur.id);
      if (conflicts?.length) {
        throw new DomainError(
          'conflict',
          'This claim conflicts with another claim. Choose which one to keep first.',
          { conflictWith: conflicts },
        );
      }
    }
    const status = { confirm: 'confirmed', reject: 'rejected', dispute: 'disputed', reopen: 'proposed' }[
      d
    ] as z.infer<typeof AssertionStatus>;
    return db.transaction(async (tx) => {
      const [row] = await tx
        .update(evidenceClaims)
        .set({ assertionStatus: status, revision: cur.revision + 1, updatedAt: new Date() })
        .where(
          and(
            eq(evidenceClaims.id, cur.id),
            eq(evidenceClaims.revision, cur.revision),
            eq(evidenceClaims.candidateId, cur.candidateId),
          ),
        )
        .returning(claimCols);
      if (!row)
        throw new DomainError('stale_revision', 'This claim was changed elsewhere. Reload and retry.');
      await syncSourceStatuses(tx, cur.candidateId, cur.id);
      await audit(tx, actor, `claim.${d}`, { type: 'evidence_claim', id: cur.id }, 'ok', {
        from: cur.assertionStatus,
        to: status,
      });
      return row;
    });
  }

  return {
    async listSources(actor: Actor, candidateId: string) {
      await loadCandidate(db, actor, candidateId);
      const rows = await db
        .select()
        .from(sources)
        .where(and(eq(sources.candidateId, candidateId), eq(sources.workspaceId, actor.workspaceId)))
        .orderBy(desc(sources.createdAt));
      const counts = await db
        .select({
          sourceId: sourceSnapshots.sourceId,
          status: evidenceClaims.assertionStatus,
          n: sql<number>`count(distinct ${evidenceClaims.id})::int`,
        })
        .from(claimSupports)
        .innerJoin(evidenceClaims, eq(claimSupports.claimId, evidenceClaims.id))
        .innerJoin(sourceSpans, eq(claimSupports.spanId, sourceSpans.id))
        .innerJoin(sourceSnapshots, eq(sourceSpans.snapshotId, sourceSnapshots.id))
        .where(eq(claimSupports.candidateId, candidateId))
        .groupBy(sourceSnapshots.sourceId, evidenceClaims.assertionStatus);
      return rows.map((s) => {
        const mine = counts.filter((c) => c.sourceId === s.id);
        return {
          ...s,
          claimCount: mine.reduce((a, c) => a + c.n, 0),
          proposedCount: mine.find((c) => c.status === 'proposed')?.n ?? 0,
        };
      });
    },

    /** Source with a snapshot's text and spans, for the source reader / source-thread inspector. */
    async getSnapshot(actor: Actor, candidateId: string, sourceId: string, snapshotId?: string) {
      const source = await loadSource(actor, candidateId, sourceId);
      const [snap] = await db
        .select()
        .from(sourceSnapshots)
        .where(
          and(
            eq(sourceSnapshots.sourceId, sourceId),
            eq(sourceSnapshots.candidateId, candidateId),
            ...(snapshotId ? [eq(sourceSnapshots.id, snapshotId)] : []),
          ),
        )
        .orderBy(desc(sourceSnapshots.createdAt))
        .limit(1);
      if (!snap) throw new DomainError('not_found', 'Snapshot not found.');
      const spans = await db
        .select({
          id: sourceSpans.id,
          startOffset: sourceSpans.startOffset,
          endOffset: sourceSpans.endOffset,
          lineStart: sourceSpans.lineStart,
          page: sourceSpans.page,
          path: sourceSpans.path,
        })
        .from(sourceSpans)
        .where(and(eq(sourceSpans.snapshotId, snap.id), eq(sourceSpans.candidateId, candidateId)))
        .orderBy(asc(sourceSpans.startOffset));
      return {
        source,
        snapshot: {
          id: snap.id,
          text: snap.normalizedText,
          textHash: snap.textHash,
          createdAt: snap.createdAt,
          meta: snap.meta,
        },
        spans,
      };
    },

    importText(actor: Actor, candidateId: string, input: z.input<typeof ImportTextInput>) {
      const data = ImportTextInput.parse(input);
      const raw = new TextEncoder().encode(data.text);
      return ingest(actor, candidateId, {
        kind: data.kind,
        title: data.title,
        mimeType: 'text/plain',
        raw,
        text: data.text,
        parserVersion: `text/${EXTRACTOR_VERSION}`,
        provenance: { importer: 'paste' },
      });
    },

    /** Uploaded file: pdf / docx / txt / md, validated by extension and magic bytes. LinkedIn exports use `origin`. */
    async importFile(
      actor: Actor,
      candidateId: string,
      input: { filename: string; bytes: Uint8Array; title?: string; origin?: 'linkedin' | 'resume' },
    ) {
      requireWrite(actor);
      await loadCandidate(db, actor, candidateId);
      const filename = input.filename.replace(/[\\/]/g, '_').slice(0, 200);
      const { type, mimeType } = detectUploadType(filename, input.bytes);
      const { text, pages, links } = await extractUploadText(type, input.bytes);
      if (!text.trim()) {
        throw new DomainError(
          'unsupported_media_type',
          'No selectable text was found. Scanned images need OCR, which is not enabled; paste the text instead.',
        );
      }
      const kind =
        input.origin === 'linkedin'
          ? 'linkedin_export'
          : type === 'pdf'
            ? 'resume_pdf'
            : type === 'docx'
              ? 'resume_docx'
              : 'text_note';
      return ingest(actor, candidateId, {
        kind,
        title: (input.title?.trim() || filename.replace(/\.[^.]+$/, '')).slice(0, 200) || 'Uploaded document',
        originalFilename: filename,
        mimeType,
        raw: input.bytes,
        text: withLinks(text, links),
        parserVersion: `${type}/${EXTRACTOR_VERSION}`,
        provenance: { importer: 'upload', fileType: type, ...(pages !== null && { pages }) },
      });
    },

    /** Public GitHub repository via the REST API only (no clone, no execution). A re-read adds a new snapshot. */
    async importGithub(actor: Actor, candidateId: string, input: z.input<typeof ImportGithubInput>) {
      requireWriteOrScope(actor, 'profile:write');
      await loadCandidate(db, actor, candidateId);
      const ref = parseGithubUrl(ImportGithubInput.parse(input).url);
      const read = await readGithubRepository(ref, fetchImpl);
      const url = `https://github.com/${ref.owner}/${ref.repo}`;
      const [prior] = await db
        .select({ id: sources.id })
        .from(sources)
        .where(
          and(
            eq(sources.candidateId, candidateId),
            eq(sources.kind, 'github_repository'),
            eq(sources.url, url),
          ),
        );
      const raw = new TextEncoder().encode(read.text);
      return ingest(actor, candidateId, {
        kind: 'github_repository',
        title: read.meta.repository,
        url,
        mimeType: 'text/plain',
        raw,
        text: read.text,
        parserVersion: `github/${EXTRACTOR_VERSION}`,
        provenance: { importer: 'github_rest', ...read.meta },
        extraction: read.extraction,
        sourceId: prior?.id,
      });
    },

    // ───────────── claims ─────────────

    async listClaims(actor: Actor, candidateId: string, query: z.input<typeof ClaimQuery> = {}) {
      await loadCandidate(db, actor, candidateId);
      const q = ClaimQuery.parse(query);
      const conds = [
        eq(evidenceClaims.candidateId, candidateId),
        eq(evidenceClaims.workspaceId, actor.workspaceId),
      ];
      if (q.status !== 'all') conds.push(eq(evidenceClaims.assertionStatus, q.status));
      if (q.predicate) conds.push(eq(evidenceClaims.predicate, q.predicate));
      if (q.sourceId) {
        const inSource = db
          .select({ id: claimSupports.claimId })
          .from(claimSupports)
          .innerJoin(sourceSpans, eq(claimSupports.spanId, sourceSpans.id))
          .innerJoin(sourceSnapshots, eq(sourceSpans.snapshotId, sourceSnapshots.id))
          .where(and(eq(sourceSnapshots.sourceId, q.sourceId), eq(sourceSnapshots.candidateId, candidateId)));
        conds.push(inArray(evidenceClaims.id, inSource));
      }
      let rank = sql`0`;
      if (q.q) {
        const like = `%${q.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
        const tsq = sql`websearch_to_tsquery('english', ${q.q})`;
        conds.push(
          or(
            sql`${evidenceClaims.search} @@ ${tsq}`,
            ilike(evidenceClaims.valueText, like),
            ilike(evidenceClaims.entityLabel, like),
          )!,
        );
        rank = sql`ts_rank(${evidenceClaims.search}, ${tsq})`;
      }
      const rows = await db
        .select(claimCols)
        .from(evidenceClaims)
        .where(and(...conds))
        .orderBy(
          q.q ? desc(rank) : asc(evidenceClaims.entityLabel),
          asc(evidenceClaims.createdAt),
          asc(evidenceClaims.id),
        )
        .limit(q.limit)
        .offset(q.offset);
      const [conflicts, supports] = await Promise.all([
        conflictMap(candidateId),
        supportsFor(
          candidateId,
          rows.map((r) => r.id),
        ),
      ]);
      const items: ClaimView[] = rows.map((r) => ({
        ...r,
        conflictWith: conflicts.get(r.id) ?? [],
        supports: supports.get(r.id) ?? [],
      }));
      return { items };
    },

    async getClaim(actor: Actor, claimId: string): Promise<ClaimView> {
      const claim = await loadClaim(actor, claimId);
      const [conflicts, supports] = await Promise.all([
        conflictMap(claim.candidateId),
        supportsFor(claim.candidateId, [claim.id]),
      ]);
      return {
        ...claim,
        conflictWith: conflicts.get(claim.id) ?? [],
        supports: supports.get(claim.id) ?? [],
      };
    },

    /** Groups of claims for one entity+predicate whose values disagree. Unresolved until the candidate chooses. */
    async listConflicts(actor: Actor, candidateId: string) {
      await loadCandidate(db, actor, candidateId);
      const map = await conflictMap(candidateId);
      const ids = [...map.keys()];
      if (ids.length === 0)
        return {
          groups: [] as Array<{
            entityKey: string;
            entityLabel: string;
            predicate: string;
            claims: ClaimRow[];
          }>,
        };
      const rows = await db
        .select(claimCols)
        .from(evidenceClaims)
        .where(and(eq(evidenceClaims.candidateId, candidateId), inArray(evidenceClaims.id, ids)));
      const groups = new Map<string, ClaimRow[]>();
      for (const r of rows)
        groups.set(`${r.entityKey}|${r.predicate}`, [
          ...(groups.get(`${r.entityKey}|${r.predicate}`) ?? []),
          r,
        ]);
      return {
        groups: [...groups.values()].map((claims) => ({
          entityKey: claims[0]!.entityKey,
          entityLabel: claims[0]!.entityLabel,
          predicate: claims[0]!.predicate,
          claims,
        })),
      };
    },

    /** Candidate-attested claim typed by the candidate (no document support). */
    async createClaim(actor: Actor, candidateId: string, input: z.input<typeof ManualClaimInput>) {
      requireWrite(actor);
      await loadCandidate(db, actor, candidateId);
      const data = ManualClaimInput.parse(input);
      const v = data.value ?? {};
      const org = typeof v.organization === 'string' ? v.organization : undefined;
      const title = typeof v.title === 'string' ? v.title : undefined;
      const entityKey =
        data.entityKey ??
        (org && title && (data.predicate === 'employed_at' || data.predicate === 'held_title')
          ? `exp:${slugKey(org)}:${slugKey(title)}`
          : `manual:${slugKey(data.entityLabel)}`);
      return db.transaction(async (tx) => {
        const [row] = await tx
          .insert(evidenceClaims)
          .values({
            workspaceId: actor.workspaceId,
            candidateId,
            entityKey,
            entityLabel: data.entityLabel,
            predicate: data.predicate,
            value: { ...v, text: data.valueText },
            valueText: collapse(data.valueText),
            assertionStatus: 'confirmed',
            verification: 'candidate_attested',
            precision: data.precision ?? null,
          })
          .returning(claimCols);
        await tx.insert(claimSupports).values({
          workspaceId: actor.workspaceId,
          candidateId,
          claimId: row!.id,
          spanId: null,
          relation: 'supports',
          excerpt: collapse(data.valueText).slice(0, 500),
          extractor: 'candidate',
          extractorVersion: '1',
        });
        await audit(tx, actor, 'claim.create', { type: 'evidence_claim', id: row!.id });
        return row!;
      });
    },

    decide,
    confirm: (actor: Actor, claimId: string, opts?: { revision?: number }) =>
      decide(actor, claimId, 'confirm', opts),
    reject: (actor: Actor, claimId: string, opts?: { revision?: number }) =>
      decide(actor, claimId, 'reject', opts),
    dispute: (actor: Actor, claimId: string, opts?: { revision?: number }) =>
      decide(actor, claimId, 'dispute', opts),
    reopen: (actor: Actor, claimId: string, opts?: { revision?: number }) =>
      decide(actor, claimId, 'reopen', opts),

    /**
     * Edit wording. A changed statement is the candidate's own and becomes `candidate_attested`; the original
     * source link is kept as context. Status is unchanged (editing is not approving).
     */
    async edit(actor: Actor, claimId: string, input: z.input<typeof EditClaimInput>) {
      requireWrite(actor);
      const data = EditClaimInput.parse(input);
      const cur = await loadClaim(actor, claimId);
      if (cur.assertionStatus === 'superseded')
        throw new DomainError('conflict', 'Superseded claims cannot be edited.');
      const valueText = data.valueText !== undefined ? collapse(data.valueText) : cur.valueText;
      const changed = valueText !== cur.valueText || data.value !== undefined;
      return db.transaction(async (tx) => {
        const [row] = await tx
          .update(evidenceClaims)
          .set({
            valueText,
            ...(data.entityLabel !== undefined && { entityLabel: data.entityLabel }),
            value: {
              ...(cur.value as object),
              ...(data.value ?? {}),
              text: valueText,
              ...(changed && { editedByCandidate: true }),
            },
            ...(changed && { verification: 'candidate_attested' }),
            revision: cur.revision + 1,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(evidenceClaims.id, cur.id),
              eq(evidenceClaims.revision, data.revision),
              eq(evidenceClaims.candidateId, cur.candidateId),
            ),
          )
          .returning(claimCols);
        if (!row)
          throw new DomainError('stale_revision', 'This claim was changed elsewhere. Reload and retry.');
        await audit(tx, actor, 'claim.edit', { type: 'evidence_claim', id: cur.id });
        return row;
      });
    },

    /** Keeps `claimId`, confirms it, and supersedes the other conflicting claims (history is retained). */
    async resolveConflict(actor: Actor, claimId: string) {
      requireWrite(actor);
      const keep = await loadClaim(actor, claimId);
      const conflicts = (await conflictMap(keep.candidateId)).get(keep.id) ?? [];
      if (conflicts.length === 0) throw new DomainError('conflict', 'This claim has no unresolved conflict.');
      return db.transaction(async (tx) => {
        const now = new Date();
        await tx
          .update(evidenceClaims)
          .set({
            assertionStatus: 'superseded',
            supersededBy: keep.id,
            updatedAt: now,
            revision: sql`${evidenceClaims.revision} + 1`,
          })
          .where(
            and(inArray(evidenceClaims.id, conflicts), eq(evidenceClaims.candidateId, keep.candidateId)),
          );
        const [row] = await tx
          .update(evidenceClaims)
          .set({ assertionStatus: 'confirmed', updatedAt: now, revision: keep.revision + 1 })
          .where(and(eq(evidenceClaims.id, keep.id), eq(evidenceClaims.candidateId, keep.candidateId)))
          .returning(claimCols);
        for (const id of [keep.id, ...conflicts]) await syncSourceStatuses(tx, keep.candidateId, id);
        await audit(tx, actor, 'claim.resolve_conflict', { type: 'evidence_claim', id: keep.id }, 'ok', {
          superseded: conflicts.length,
        });
        return row!;
      });
    },

    /** Count of claims by status for the candidate (never crosses candidates). */
    async statusCounts(actor: Actor, candidateId: string) {
      await loadCandidate(db, actor, candidateId);
      const rows = await db
        .select({ status: evidenceClaims.assertionStatus, n: sql<number>`count(*)::int` })
        .from(evidenceClaims)
        .where(
          and(eq(evidenceClaims.candidateId, candidateId), ne(evidenceClaims.assertionStatus, 'superseded')),
        )
        .groupBy(evidenceClaims.assertionStatus);
      return Object.fromEntries(rows.map((r) => [r.status, r.n])) as Record<string, number>;
    },
  };
}

export type EvidenceService = ReturnType<typeof createEvidenceService>;

/** Joins pdf.js text items in content-stream order (space/newline where glyph runs are separated). */
function joinPdfItems(
  items: Array<{ str: string; x: number; y: number; width: number; fontSize: number; hasEOL: boolean }>,
): string {
  let out = '';
  let prev: (typeof items)[number] | undefined;
  for (const it of items) {
    if (it.str === '') {
      if (it.hasEOL) out += '\n';
      continue;
    }
    if (prev && out && !/\s$/.test(out) && !/^\s/.test(it.str)) {
      const size = Math.max(1, prev.fontSize);
      const sameLine = Math.abs(it.y - prev.y) < size * 0.4;
      const gap = it.x - (prev.x + prev.width);
      if (!sameLine) out += '\n';
      else if (gap > size * 0.12) out += ' ';
    }
    out += it.str;
    if (it.hasEOL) out += '\n';
    prev = it;
  }
  return out;
}
