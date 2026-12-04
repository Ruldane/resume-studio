/**
 * Design atelier services (SPEC 3.4, 3.5, 13.2): live style preview, presets per workspace, comparison contact sheet
 * and design reconstruction from an uploaded resume PDF.
 *
 * - Style never changes content. Previews and contact sheets render the real document with a style override and
 *   persist nothing.
 * - Presets live in `workspaces.settings.designPresets` (validated, capped).
 * - Reconstruction stores the uploaded file as a source (explicit consent required), reads layout hints
 *   deterministically and returns a *proposal* (`setStyle`) for the review tray; it never edits the document.
 */
import { createHash, randomUUID } from 'node:crypto';
import { type Db, sources, workspaces } from '@resume-studio/db';
import {
  applySectionLayout,
  designParseWarnings,
  listBlocks,
  type SectionLayoutItem,
  styleDiff,
  templateStyle,
} from '@resume-studio/documents';
import { type AnyDocument, DomainError, ResumeStyle, TemplateId } from '@resume-studio/domain';
import {
  paginate,
  RECONSTRUCT_VERSION,
  type ReconstructionReport,
  reconstructDesign,
  renderVariant,
  type VariantRender,
} from '@resume-studio/renderer';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { type Actor, candidateInScope, requireWriteOrScope } from './actor';
import { audit } from './audit';
import { loadCandidate } from './candidates';
import type { DocumentService } from './documents';
import { MAX_UPLOAD_BYTES } from './evidence-extract';
import { type ObjectStorage, storageKeys } from './storage';

export const MAX_PRESETS = 24;

export const PresetInput = z.object({
  name: z.string().trim().min(1).max(60),
  style: ResumeStyle,
});

export interface DesignPreset {
  id: string;
  name: string;
  style: ResumeStyle;
  createdAt: string;
}

const StoredPresets = z.array(
  z.object({ id: z.string(), name: z.string(), style: ResumeStyle, createdAt: z.string() }),
);

export const VariantSource = z.discriminatedUnion('type', [
  z.object({ type: z.literal('current') }),
  z.object({ type: z.literal('version'), versionId: z.uuid() }),
  z.object({ type: z.literal('template'), templateId: TemplateId }),
  z.object({ type: z.literal('style'), style: ResumeStyle }),
]);
export type VariantSource = z.infer<typeof VariantSource>;

export const ContactSheetInput = z.object({
  variants: z
    .array(z.object({ label: z.string().trim().max(60).optional(), source: VariantSource }))
    .min(2)
    .max(4),
});

export interface ContactSheetEntry extends VariantRender {
  label: string;
  source: VariantSource;
  templateId: TemplateId;
  designWarnings: string[];
  evidence: { blocksWithClaims: number; blocks: number };
  /** Differences from the first variant. Facts with denominators; never a combined score. */
  delta: {
    pages: number;
    words: number;
    recall: number;
    evidenceLinkedBlocks: number;
    sameContentAsFirst: boolean;
    styleChanges: Array<{ token: string; before: unknown; after: unknown }>;
  } | null;
  /** API path of the word diff between this variant's content and the first (versions only). */
  wordDiff: string | null;
}

function evidenceCounts(doc: AnyDocument): { blocksWithClaims: number; blocks: number } {
  const blocks = listBlocks(doc);
  return {
    blocksWithClaims: blocks.filter((b) => b.block.claimIds.length > 0).length,
    blocks: blocks.length,
  };
}

export interface DesignDeps {
  db: Db;
  storage: ObjectStorage;
  documents: DocumentService;
}

export function createDesignService(deps: DesignDeps) {
  const { db } = deps;

  async function readPresets(workspaceId: string): Promise<DesignPreset[]> {
    const [row] = await db
      .select({ settings: workspaces.settings })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId));
    const raw = (row?.settings as { designPresets?: unknown } | null)?.designPresets;
    const parsed = StoredPresets.safeParse(raw ?? []);
    return parsed.success ? parsed.data : [];
  }

  async function writePresets(workspaceId: string, presets: DesignPreset[]) {
    await db.transaction(async (tx) => {
      const [row] = await tx
        .select({ settings: workspaces.settings })
        .from(workspaces)
        .where(eq(workspaces.id, workspaceId));
      const settings = {
        ...((row?.settings as Record<string, unknown> | null) ?? {}),
        designPresets: presets,
      };
      await tx.update(workspaces).set({ settings }).where(eq(workspaces.id, workspaceId));
    });
  }

  async function resolveVariant(
    actor: Actor,
    documentId: string,
    source: VariantSource,
  ): Promise<AnyDocument> {
    const doc = await deps.documents.get(actor, documentId);
    switch (source.type) {
      case 'current':
        return doc.content;
      case 'version': {
        const v = await deps.documents.getVersion(actor, documentId, source.versionId);
        return v.content;
      }
      case 'template':
        return { ...doc.content, style: templateStyle(doc.content.style, source.templateId) };
      case 'style':
        return { ...doc.content, style: source.style };
    }
  }

  return {
    // ───────────── presets (per workspace) ─────────────
    async listPresets(actor: Actor): Promise<DesignPreset[]> {
      return readPresets(actor.workspaceId);
    },

    async savePreset(actor: Actor, input: z.input<typeof PresetInput>): Promise<DesignPreset> {
      requireWriteOrScope(actor, 'documents:write');
      const data = PresetInput.parse(input);
      const presets = await readPresets(actor.workspaceId);
      const existing = presets.find((p) => p.name.toLowerCase() === data.name.toLowerCase());
      if (!existing && presets.length >= MAX_PRESETS)
        throw new DomainError(
          'conflict',
          `A workspace can hold up to ${MAX_PRESETS} presets. Delete one first.`,
        );
      const preset: DesignPreset = {
        id: existing?.id ?? randomUUID(),
        name: data.name,
        style: data.style,
        createdAt: existing?.createdAt ?? new Date().toISOString(),
      };
      await writePresets(actor.workspaceId, [...presets.filter((p) => p.id !== preset.id), preset]);
      await audit(db, actor, 'design.preset.save', { type: 'workspace', id: actor.workspaceId }, 'ok', {
        name: data.name,
      });
      return preset;
    },

    async deletePreset(actor: Actor, id: string) {
      requireWriteOrScope(actor, 'documents:write');
      const presets = await readPresets(actor.workspaceId);
      if (!presets.some((p) => p.id === id)) throw new DomainError('not_found', 'Preset not found.');
      await writePresets(
        actor.workspaceId,
        presets.filter((p) => p.id !== id),
      );
      await audit(db, actor, 'design.preset.delete', { type: 'workspace', id: actor.workspaceId }, 'ok', {
        id,
      });
      return { deleted: true };
    },

    // ───────────── live preview ─────────────
    /** Paged preview of the document with a style override. Nothing is saved. */
    async previewStyle(
      actor: Actor,
      documentId: string,
      style: unknown,
      layout?: readonly SectionLayoutItem[],
    ) {
      const parsed = ResumeStyle.safeParse(style);
      if (!parsed.success)
        throw new DomainError(
          'validation_failed',
          'That style is not valid.',
          parsed.error.issues.slice(0, 5),
        );
      const doc = await deps.documents.get(actor, documentId);
      let content = { ...doc.content, style: parsed.data } as AnyDocument;
      if (layout && content.kind === 'resume') content = applySectionLayout(content, layout);
      const result = await paginate(content);
      return {
        ...result,
        warnings: [...new Set([...result.warnings, ...designParseWarnings(parsed.data)])],
        changes: styleDiff(doc.content.style, parsed.data),
      };
    },

    // ───────────── comparison contact sheet ─────────────
    async contactSheet(actor: Actor, documentId: string, input: z.input<typeof ContactSheetInput>) {
      const data = ContactSheetInput.parse(input);
      const entries: ContactSheetEntry[] = [];
      const contents: AnyDocument[] = [];
      for (const [i, v] of data.variants.entries()) {
        const content = await resolveVariant(actor, documentId, v.source);
        contents.push(content);
        const render = await renderVariant(content);
        entries.push({
          ...render,
          label:
            v.label ??
            (v.source.type === 'current'
              ? 'Current draft'
              : v.source.type === 'version'
                ? 'Saved version'
                : v.source.type === 'template'
                  ? `Template ${v.source.templateId}`
                  : `Variant ${i + 1}`),
          source: v.source,
          templateId: content.style.templateId,
          designWarnings: designParseWarnings(content.style),
          evidence: evidenceCounts(content),
          delta: null,
          wordDiff: null,
        });
      }
      const first = entries[0]!;
      const firstDoc = contents[0]!;
      const firstSource = data.variants[0]!.source;
      for (const [i, e] of entries.entries()) {
        if (i === 0) continue;
        const content = contents[i]!;
        e.delta = {
          pages: e.pages - first.pages,
          words: e.wordCount - first.wordCount,
          recall: Math.round((e.parse.recall - first.parse.recall) * 1000) / 1000,
          evidenceLinkedBlocks: e.evidence.blocksWithClaims - first.evidence.blocksWithClaims,
          sameContentAsFirst: stripStyle(content) === stripStyle(firstDoc),
          styleChanges: styleDiff(firstDoc.style, content.style),
        };
        // Word diff link: two saved versions, or a saved version against the current draft.
        const other = data.variants[i]!.source;
        if (firstSource.type === 'version' && other.type === 'version')
          e.wordDiff = `/api/v1/documents/${documentId}/compare?from=${firstSource.versionId}&to=${other.versionId}`;
        else if (firstSource.type === 'version' && other.type === 'current')
          e.wordDiff = `/api/v1/documents/${documentId}/compare?from=${firstSource.versionId}`;
        else if (firstSource.type === 'current' && other.type === 'version')
          e.wordDiff = `/api/v1/documents/${documentId}/compare?from=${other.versionId}`;
      }
      return {
        documentId,
        entries,
        note: 'Facts only: pages, parse recall with token counts and evidence-linked blocks. No combined score and no vendor ATS prediction.',
      };
    },

    // ───────────── reconstruction from an uploaded resume PDF ─────────────
    /**
     * Stores the PDF as a candidate source (consent required), reads layout hints deterministically and, when a
     * document is given, creates a `setStyle` proposal for the review tray. Never edits the document directly and
     * never extracts claims from the file.
     */
    async reconstruct(
      actor: Actor,
      candidateId: string,
      input: {
        filename: string;
        bytes: Uint8Array;
        consent: boolean;
        documentId?: string | undefined;
        baseRevision?: number | undefined;
      },
    ): Promise<{
      sourceId: string;
      report: ReconstructionReport;
      proposalId: string | null;
      styleChanges: Array<{ token: string; before: unknown; after: unknown }>;
    }> {
      requireWriteOrScope(actor, 'documents:write');
      if (input.consent !== true)
        throw new DomainError(
          'policy_blocked',
          'Confirm that you may use this file. It is stored as a source for this candidate and analysed on this server only.',
        );
      const cand = await loadCandidate(db, actor, candidateId);
      if (!candidateInScope(actor, cand.id)) throw new DomainError('not_found', 'Candidate not found.');
      if (input.bytes.byteLength > MAX_UPLOAD_BYTES)
        throw new DomainError('payload_too_large', 'Files can be at most 10 MB.');
      const head = new TextDecoder('latin1').decode(input.bytes.slice(0, 5));
      if (head !== '%PDF-')
        throw new DomainError('unsupported_media_type', 'Design reconstruction reads PDF files only.');

      let report: ReconstructionReport;
      try {
        report = await reconstructDesign(input.bytes);
      } catch {
        throw new DomainError(
          'unsupported_media_type',
          'This PDF could not be read. It may be damaged or encrypted.',
        );
      }

      // Documents of the same candidate only (no cross-candidate leakage).
      let doc: Awaited<ReturnType<DocumentService['get']>> | null = null;
      if (input.documentId) {
        doc = await deps.documents.get(actor, input.documentId);
        if (doc.candidateId !== cand.id) throw new DomainError('not_found', 'Document not found.');
        if (input.baseRevision === undefined)
          throw new DomainError('bad_request', 'Send the revision you are proposing against.');
      }

      const sha256 = createHash('sha256').update(input.bytes).digest('hex');
      const parserVersion = RECONSTRUCT_VERSION;
      const [dupe] = await db
        .select({ id: sources.id })
        .from(sources)
        .where(
          and(
            eq(sources.candidateId, cand.id),
            eq(sources.sha256, sha256),
            eq(sources.parserVersion, parserVersion),
          ),
        );
      let sourceId = dupe?.id;
      if (!sourceId) {
        sourceId = randomUUID();
        const key = storageKeys.source(actor.workspaceId, cand.id, sourceId);
        await deps.storage.put(key, input.bytes);
        const filename = input.filename.replace(/[\\/]/g, '_').slice(0, 200);
        await db.insert(sources).values({
          id: sourceId,
          workspaceId: actor.workspaceId,
          candidateId: cand.id,
          kind: 'design_reference',
          title: `Design reference: ${filename.replace(/\.[^.]+$/, '')}`.slice(0, 200),
          originalFilename: filename,
          sha256,
          storageKey: key,
          mimeType: 'application/pdf',
          sizeBytes: input.bytes.byteLength,
          status: 'committed',
          parserVersion,
          provenance: {
            importer: 'design_reconstruction',
            consent: true,
            profile: report.profile,
            unsupported: report.unsupported,
            closestTemplate: report.closestTemplate,
          },
        });
      }

      let proposalId: string | null = null;
      let styleChanges: Array<{ token: string; before: unknown; after: unknown }> = [];
      if (doc) {
        const merged = ResumeStyle.safeParse({ ...doc.content.style, ...report.proposedStyle });
        if (merged.success) {
          styleChanges = styleDiff(doc.content.style, merged.data);
          if (styleChanges.length > 0) {
            const p = await deps.documents.createProposal(actor, doc.id, {
              baseRevision: input.baseRevision!,
              origin: 'user',
              summary: `Apply the reconstructed design (closest template: ${report.closestTemplate.id})`,
              operations: [
                {
                  op: 'setStyle',
                  patch: report.proposedStyle,
                  rationale: `Reconstructed from the uploaded PDF with ${report.tokens.length} measured tokens. ${report.unsupported.length} aspects could not be reconstructed. Review before accepting; this is an approximation, not a pixel-exact copy.`,
                  claimIds: [],
                  requirementIds: [],
                  risk: 'low',
                },
              ],
            });
            proposalId = p.id;
          }
        }
      }
      await audit(db, actor, 'design.reconstruct', { type: 'candidate', id: cand.id }, 'ok', {
        sourceId,
        proposalId,
        tokens: report.tokens.length,
      });
      return { sourceId, report, proposalId, styleChanges };
    },
  };
}

function stripStyle(doc: AnyDocument): string {
  const { style: _style, ...rest } = doc as AnyDocument & { style: unknown };
  return JSON.stringify(rest);
}

export type DesignService = ReturnType<typeof createDesignService>;
