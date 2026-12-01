/**
 * Document review, omission ledger and proposal preview (SPEC §11.4, §14, A08/A14/A16).
 * Everything here is deterministic or reads stored run output; nothing writes. There is deliberately no composite
 * score and no ATS pass probability: findings, measured parse facts and conservative metrics only.
 */
import { ReviewFindingsOutput } from '@resume-studio/ai';
import { type Db, evidenceClaims, proposals, runSteps, runs } from '@resume-studio/db';
import { applyOperations, checkDocument, type DocumentFinding } from '@resume-studio/documents';
import {
  type AnyDocument,
  type DocumentReview,
  DomainError,
  ProposalOperation,
  type ProposalPreviewInput,
  ProposalPreviewInput as ProposalPreviewSchema,
  type ReviewFinding,
  WorkflowNode,
} from '@resume-studio/domain';
import {
  type CoverageRequirement,
  computeKeywordCoverage,
  type OmissionLedger,
} from '@resume-studio/intelligence';
import { type ParserReport, renderPdf, renderPlainText, verifyArtifact } from '@resume-studio/renderer';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Actor } from './actor';
import type { DocumentService } from './documents';
import type { JobService } from './jobs';
import type { ProviderService } from './providers';
import {
  computeLedger,
  documentClaimRefs,
  lintEnglish,
  lintToFindings,
  unreferencedFactBlocks,
} from './review-core';

export type RenderParse = (content: AnyDocument) => Promise<ParserReport>;

export interface ReviewDeps {
  db: Db;
  documents: DocumentService;
  jobs: JobService;
  providers?: Pick<ProviderService, 'resolveForTask'>;
  /** Test seam; the default renders the real PDF and verifies its extracted text. */
  renderParse?: RenderParse;
  now?: () => Date;
}

export interface LedgerView {
  baseDocumentId: string | null;
  ledger: OmissionLedger | null;
}

export interface ProposalPreview {
  content: AnyDocument;
  findings: DocumentFinding[];
  ledger: OmissionLedger | null;
  conflicts: Array<{ index: number; reason: string }>;
}

const MODEL_DIMENSIONS = ['hr_review', 'technical_review', 'completeness_review'] as const;
const MAX_UNREFERENCED = 60;

const defaultRenderParse: RenderParse = async (content) => {
  const pdf = await renderPdf(content);
  return verifyArtifact(content, { kind: 'pdf', bytes: pdf.bytes, layout: pdf });
};

export function createReviewService(deps: ReviewDeps) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const renderParse = deps.renderParse ?? defaultRenderParse;
  // Rendering a PDF is the slowest check, so the measured facts are cached by content hash (bounded).
  const parseCache = new Map<string, Promise<ParserReport>>();

  function parseOnce(hash: string, content: AnyDocument): Promise<ParserReport> {
    let p = parseCache.get(hash);
    if (!p) {
      p = renderParse(content);
      parseCache.set(hash, p);
      p.catch(() => parseCache.delete(hash));
      if (parseCache.size > 40) parseCache.delete(parseCache.keys().next().value as string);
    }
    return p;
  }

  /** claimId -> rationale of an accepted removal, so the ledger can show why detail left the document. */
  async function removalJustifications(documentId: string): Promise<Record<string, string>> {
    const rows = await db
      .select()
      .from(proposals)
      .where(
        and(
          eq(proposals.documentId, documentId),
          inArray(proposals.status, ['applied', 'partially_applied']),
        ),
      )
      .orderBy(proposals.createdAt);
    const out: Record<string, string> = {};
    for (const p of rows) {
      const ops = z.array(ProposalOperation).safeParse(p.operations);
      const accepted = (p.resolution as { accepted?: number[] } | null)?.accepted ?? [];
      if (!ops.success) continue;
      for (const i of accepted) {
        const op = ops.data[i];
        if (op?.op === 'removeBlock') for (const id of op.claimIds) out[id] = op.rationale;
      }
    }
    return out;
  }

  /** Critical claims = claims that support must-have requirements of the linked application. */
  async function criticalContext(actor: Actor, applicationId: string | null) {
    if (!applicationId) return { criticalClaimIds: [] as string[], requirementSupport: {} };
    const ctx = await deps.jobs.candidateContext(actor, applicationId, { limit: 300 });
    const job = await deps.jobs.get(
      actor,
      ctx.application.jobId,
      ctx.application.jobSnapshotId ? { snapshotId: ctx.application.jobSnapshotId } : {},
    );
    const must = new Set(job.requirements.filter((r) => r.priority === 'must').map((r) => r.id));
    const requirementSupport: Record<string, string[]> = {};
    const critical = new Set<string>();
    for (const c of ctx.claims) {
      for (const rid of c.matchedRequirementIds) {
        if (!must.has(rid)) continue;
        critical.add(c.id);
        const list = requirementSupport[rid] ?? [];
        list.push(c.id);
        requirementSupport[rid] = list;
      }
    }
    return { criticalClaimIds: [...critical], requirementSupport };
  }

  async function baseContent(
    actor: Actor,
    doc: { baseDocumentId: string | null; baseVersionId: string | null },
  ) {
    if (!doc.baseDocumentId) return null;
    if (doc.baseVersionId)
      return (await deps.documents.getVersion(actor, doc.baseDocumentId, doc.baseVersionId)).content;
    return (await deps.documents.get(actor, doc.baseDocumentId)).content;
  }

  async function ledgerOf(
    actor: Actor,
    doc: {
      id: string;
      applicationId: string | null;
      baseDocumentId: string | null;
      baseVersionId: string | null;
    },
    draft: AnyDocument,
  ): Promise<LedgerView> {
    const base = await baseContent(actor, doc);
    if (!base) return { baseDocumentId: doc.baseDocumentId, ledger: null };
    const [crit, justifications] = await Promise.all([
      criticalContext(actor, doc.applicationId),
      removalJustifications(doc.id),
    ]);
    return {
      baseDocumentId: doc.baseDocumentId,
      ledger: computeLedger(base, draft, { ...crit, justifications }),
    };
  }

  const service = {
    /** Omission ledger of a document against the base it was forked from. `ledger` is null without a base. */
    async ledger(actor: Actor, documentId: string): Promise<LedgerView> {
      const doc = await deps.documents.get(actor, documentId);
      if (!doc.baseDocumentId) return { baseDocumentId: null, ledger: null };
      return ledgerOf(actor, doc, doc.content);
    },

    /** Dry run: applies the selected operations in memory. Nothing is written; stale operations are conflicts. */
    async previewProposal(
      actor: Actor,
      proposalId: string,
      input: ProposalPreviewInput,
    ): Promise<ProposalPreview> {
      const data = ProposalPreviewSchema.parse(input);
      const p = await deps.documents.getProposal(actor, proposalId);
      if (p.status !== 'pending' && p.status !== 'stale')
        throw new DomainError('conflict', `This proposal is already ${p.status}.`);
      const doc = await deps.documents.get(actor, p.documentId);
      const ops = z.array(ProposalOperation).parse(p.operations);
      const accepted = [...new Set(data.accept)].filter((i) => i < ops.length).sort((a, b) => a - b);
      const result = applyOperations(
        doc.content,
        accepted.map((i) => ops[i] as ProposalOperation),
      );
      const conflicts = result.rejected.map((r) => ({
        index: accepted[r.index] as number,
        reason: r.message,
      }));
      const findings = checkDocument(result.doc);
      const { ledger } = await ledgerOf(actor, doc, result.doc);
      return { content: result.doc, findings, ledger, conflicts };
    },

    async review(
      actor: Actor,
      documentId: string,
      opts: { applicationId?: string } = {},
    ): Promise<DocumentReview> {
      const doc = await deps.documents.get(actor, documentId);
      const content = doc.content;
      const notes: string[] = [];
      const findings: ReviewFinding[] = [];

      // Application scope: an explicit application must belong to the same candidate as the document.
      let applicationId: string | null = doc.applicationId;
      if (opts.applicationId) {
        const app = await deps.jobs.getApplication(actor, opts.applicationId);
        if (app.candidateId !== doc.candidateId) throw new DomainError('not_found', 'Application not found.');
        applicationId = app.id;
      }

      // parse: measured facts from the real artifact
      let parse: DocumentReview['parse'] = null;
      try {
        const report = await parseOnce(doc.draftHash, content);
        const failures = [
          ...report.failures,
          ...report.criticalMissing.map((c) => `Missing from the export: ${c.label}`),
        ];
        parse = {
          pages: report.pageCount ?? 0,
          recall: report.recall,
          failures,
          orderWarnings: report.orderWarnings,
        };
        for (const [i, m] of failures.entries()) {
          findings.push({
            id: `parse:failure:${i}`,
            dimension: 'parse',
            severity: 'blocker',
            code: 'parse_failure',
            message: m,
          });
        }
        for (const [i, m] of [...report.warnings, ...report.orderWarnings].entries()) {
          findings.push({
            id: `parse:warning:${i}`,
            dimension: 'parse',
            severity: 'warning',
            code: 'parse_warning',
            message: m,
          });
        }
        notes.push(
          `Parse facts were measured on the rendered PDF (${report.rendererVersion}); ${report.disclaimer}`,
        );
      } catch {
        notes.push('The PDF could not be rendered here, so parse compatibility was not measured.');
      }

      // english
      findings.push(...lintToFindings(lintEnglish(content, content.locale)));

      // completeness (structural, deterministic)
      for (const f of checkDocument(content)) {
        findings.push({
          id: `completeness:${f.id}`,
          dimension: 'completeness',
          severity: f.severity,
          code: f.code,
          message: f.message,
          ...(f.blockId && { blockId: f.blockId }),
          ...(f.sectionId && { sectionId: f.sectionId }),
          ...(f.entryId && { entryId: f.entryId }),
        });
      }

      // factual: traceability to confirmed claims of this candidate
      const refs = documentClaimRefs(content);
      const claimIds = [...new Set(refs.map((r) => r.claimId))];
      const rows = claimIds.length
        ? await db.select().from(evidenceClaims).where(inArray(evidenceClaims.id, claimIds))
        : [];
      const byId = new Map(rows.map((r) => [r.id, r]));
      for (const r of refs) {
        const c = byId.get(r.claimId);
        const where = {
          ...(r.blockId && { blockId: r.blockId }),
          ...(r.sectionId && { sectionId: r.sectionId }),
          ...(r.entryId && { entryId: r.entryId }),
          claimIds: [r.claimId],
        };
        const id = `factual:${r.blockId ?? r.entryId ?? 'doc'}:${r.claimId}`;
        if (!c) {
          findings.push({
            id,
            dimension: 'factual',
            severity: 'blocker',
            code: 'unknown_claim',
            message: 'This text cites a claim that does not exist.',
            ...where,
          });
        } else if (c.candidateId !== doc.candidateId || c.workspaceId !== doc.workspaceId) {
          findings.push({
            id,
            dimension: 'factual',
            severity: 'blocker',
            code: 'foreign_claim',
            message: 'This text cites evidence that belongs to another candidate.',
            ...where,
          });
        } else if (
          c.assertionStatus !== 'confirmed' ||
          c.verification === 'inferred' ||
          c.verification === 'unknown'
        ) {
          findings.push({
            id,
            dimension: 'factual',
            severity: 'blocker',
            code: 'unconfirmed_claim',
            message: `This text cites a claim that is ${c.assertionStatus === 'confirmed' ? `only ${c.verification}` : c.assertionStatus}. Confirm the evidence or remove the text.`,
            ...where,
          });
        }
      }
      const unref = unreferencedFactBlocks(content);
      for (const b of unref.slice(0, MAX_UNREFERENCED)) {
        findings.push({
          id: `factual:unreferenced:${b.block.id}`,
          dimension: 'factual',
          severity: 'warning',
          code: 'unreferenced_fact',
          message:
            'This text states numbers, dates or a title but cites no confirmed claim, so it cannot be traced to evidence.',
          blockId: b.block.id,
          ...(b.sectionId && { sectionId: b.sectionId }),
          ...(b.entryId && { entryId: b.entryId }),
          suggestion: 'Link the supporting claim, or remove the detail if it cannot be supported.',
        });
      }
      if (unref.length > MAX_UNREFERENCED) {
        findings.push({
          id: 'factual:unreferenced:more',
          dimension: 'factual',
          severity: 'info',
          code: 'unreferenced_fact_more',
          message: `${unref.length - MAX_UNREFERENCED} more blocks state numbers, dates or titles without a claim reference.`,
        });
      }

      // keywords (application-scoped, supported terms only)
      let keywords: DocumentReview['keywords'] = null;
      if (!applicationId) {
        notes.push('No application is selected, so keyword coverage was not computed.');
      } else {
        const view = await deps.jobs.getMatches(actor, applicationId);
        if (!view.ran) {
          notes.push('Run the evidence match for this application to compute supported keyword coverage.');
        } else {
          const items = view.items.filter((i) => i.requirement.type !== 'logistics');
          const coverage = computeKeywordCoverage({
            documentText: renderPlainText(content as never),
            requirements: items.map(
              ({ requirement, match }): CoverageRequirement => ({
                requirementId: requirement.id,
                canonical: requirement.canonical,
                phrase: requirement.phrase,
                weight: requirement.weight as 1 | 2 | 3,
                grade: match?.grade ?? 'unknown',
              }),
            ),
          });
          const present = coverage.exact.count + coverage.alias.count;
          const supported = present + coverage.notRepresented.length;
          const unsupported = [
            ...new Set(
              items
                .filter(({ match }) => !match || match.grade === 'missing' || match.grade === 'unknown')
                .map(({ requirement }) => requirement.canonical),
            ),
          ].slice(0, 200);
          keywords = {
            supportedTerms: supported,
            presentTerms: present,
            ratio: supported === 0 ? null : present / supported,
            missingSupported: coverage.notRepresented.slice(0, 200),
            unsupported,
          };
          if (coverage.notRepresented.length > 0) {
            findings.push({
              id: 'keywords:missing_supported',
              dimension: 'keywords',
              severity: 'info',
              code: 'supported_terms_missing',
              message: `Supported job terms not yet in the document: ${coverage.notRepresented.join(', ')}.`,
              suggestion: 'Add them only where they describe work you did, in natural wording.',
            });
          }
          notes.push(
            'Keyword coverage counts only job terms your confirmed evidence supports; terms without evidence are listed separately and should not be added blindly.',
          );
        }
      }

      // model reviews: the latest completed outputs for this document, if any run produced them
      const modelReviews = await storedModelReviews(doc.id, doc.workspaceId, doc.candidateId, content);
      const have = new Set(modelReviews.map((m) => m.dimension));
      const missing = (['hr', 'technical', 'completeness'] as const).filter((d) => !have.has(d));
      if (missing.length > 0) {
        let provider = true;
        if (deps.providers) {
          provider = await deps.providers.resolveForTask(doc.workspaceId, 'review').then(
            () => true,
            () => false,
          );
        }
        notes.push(
          provider
            ? `Model review not run yet: ${missing.join(', ')}. Start a review run on this document to add it; model findings are advisory and cannot raise blockers.`
            : `No AI provider is configured: ${missing.join(', ')} model review${missing.length > 1 ? 's were' : ' was'} not run. The deterministic checks above still apply.`,
        );
      }
      notes.push(
        'These are measured facts and findings about this document, not a prediction of any employer ATS or hiring outcome.',
      );

      return {
        documentId: doc.id,
        revision: doc.draftRevision,
        contentHash: doc.draftHash,
        applicationId,
        generatedAt: now().toISOString(),
        findings,
        parse,
        keywords,
        modelReviews,
        notes,
      };
    },
  };

  async function storedModelReviews(
    documentId: string,
    workspaceId: string,
    candidateId: string,
    content: AnyDocument,
  ): Promise<DocumentReview['modelReviews']> {
    const recent = await db
      .select()
      .from(runs)
      .where(
        and(
          eq(runs.workspaceId, workspaceId),
          eq(runs.candidateId, candidateId),
          sql`${runs.input}->>'documentId' = ${documentId}`,
        ),
      )
      .orderBy(desc(runs.createdAt))
      .limit(30);
    if (recent.length === 0) return [];
    const steps = await db
      .select()
      .from(runSteps)
      .where(
        and(
          inArray(
            runSteps.runId,
            recent.map((r) => r.id),
          ),
          eq(runSteps.state, 'completed'),
        ),
      );
    const blockIds = new Set<string>();
    const collect = (c: AnyDocument) => {
      for (const ref of documentClaimRefs(c)) if (ref.blockId) blockIds.add(ref.blockId);
    };
    collect(content);
    const out: DocumentReview['modelReviews'] = [];
    const done = new Set<string>();
    for (const run of recent) {
      const nodes = z.array(WorkflowNode).safeParse((run.contextSnapshot as { nodes?: unknown })?.nodes);
      if (!nodes.success) continue;
      for (const step of steps.filter((s) => s.runId === run.id).sort((a, b) => b.attempt - a.attempt)) {
        const op = nodes.data.find((n) => n.id === step.nodeId)?.operation;
        if (!op || !(MODEL_DIMENSIONS as readonly string[]).includes(op)) continue;
        const dimension = op.replace('_review', '') as 'hr' | 'technical' | 'completeness';
        if (done.has(dimension)) continue;
        const parsed = ReviewFindingsOutput.safeParse(step.output);
        if (!parsed.success) continue;
        done.add(dimension);
        out.push({
          dimension,
          runId: run.id,
          createdAt: (step.finishedAt ?? run.createdAt).toISOString(),
          findings: parsed.data.findings.slice(0, 100).map((f, i) => ({
            id: `${dimension}:${run.id.slice(0, 8)}:${i}`,
            dimension: dimension === 'completeness' ? ('completeness' as const) : dimension,
            // Model findings are advisory: only deterministic checks can block.
            severity: f.severity === 'blocker' ? ('warning' as const) : f.severity,
            code: f.code,
            message: f.message,
            ...(f.blockId && { blockId: f.blockId }),
            ...(f.suggestion && { suggestion: f.suggestion }),
          })),
        });
      }
    }
    return out;
  }

  return service;
}

export type ReviewService = ReturnType<typeof createReviewService>;
