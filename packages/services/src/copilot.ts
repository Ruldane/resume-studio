/**
 * Application copilot (SPEC §12, A17-A19, A25): cover letter, employer questions and answers, answer bank,
 * consistency, packet and the basic tracker. The model only ever proposes text. Everything that decides what is
 * allowed (which questions a model may draft, limits, sensitive facts, grounding, staleness, approval, the packet gate)
 * is deterministic and lives here or in @resume-studio/intelligence.
 */
import {
  type AdapterOptions,
  AnswerDraftOutput,
  getOperationContract,
  LetterDraftOutput,
  LetterStrategyOutput,
  ProviderError,
} from '@resume-studio/ai';
import {
  answerVersions,
  applicationPackets,
  auditEvents,
  candidateAnswers,
  type Db,
  documents,
  documentVersions,
  evidenceClaims,
  questions,
} from '@resume-studio/db';
import {
  blockHash,
  collectIds,
  createEmptyResume,
  createLetterFromResume,
  isDraftPrompt,
  uniqueLocalId,
} from '@resume-studio/documents';
import {
  DomainError,
  type LetterDocument,
  type ProposalOperation,
  type ResumeDocument,
  untrustedBlock,
} from '@resume-studio/domain';
import {
  type ApplicationQuestionClass,
  type CopilotFinding,
  classifyApplicationQuestion,
  consistencyFindings,
  groundingFindings,
  normalizeForMatch,
  parseQuestionList,
  validateAnswer,
} from '@resume-studio/intelligence';
import { artifactFilename, mergePdfs, renderPlainText } from '@resume-studio/renderer';
import { and, asc, desc, eq, inArray, max } from 'drizzle-orm';
import { z } from 'zod';
import {
  type Actor,
  canApprove,
  candidateInScope,
  requireUserOrScope,
  requireWrite,
  requireWriteOrScope,
} from './actor';
import { audit } from './audit';
import { loadCandidate } from './candidates';
import {
  type ArtifactState,
  answersMarkdown,
  answersPlainText,
  assertEmployerSafe,
  type ContextParts,
  contextHashOf,
  formatAnswerValue,
  type LetterBasis,
  letterText,
  resumeFacts,
  sha256,
  staleReasons,
} from './copilot-support';
import type { DocumentService } from './documents';
import type { JobService } from './jobs';
import { operationKey } from './model-tasks';
import type { ProviderService } from './providers';
import { assemblePrompt } from './run-plan';
import { type ObjectStorage, storageKeys } from './storage';
import { listSubmissions, recordSubmission } from './submissions';
import { createZip } from './zip';

// ───────────────────────────── contracts ─────────────────────────────

const LimitsInput = z.object({
  maxChars: z.number().int().positive().max(100_000).optional(),
  maxWords: z.number().int().positive().max(20_000).optional(),
  minChars: z.number().int().min(0).max(100_000).optional(),
  countMode: z.enum(['codepoints', 'utf16', 'utf8_bytes']).default('codepoints'),
});
const OptionsInput = z
  .array(z.object({ id: z.string().trim().min(1).max(80), label: z.string().trim().min(1).max(400) }))
  .max(60);
const QuestionTypeInput = z.enum([
  'motivation',
  'fit',
  'technical',
  'behavioral',
  'short_text',
  'long_text',
  'yes_no',
  'single_choice',
  'multiple_choice',
  'numeric',
  'availability',
  'salary',
  'work_authorization',
  'demographic',
  'custom',
]);

export const PasteQuestionsInput = z.object({ text: z.string().trim().min(1).max(40_000) });
export const AddQuestionInput = z.object({
  text: z.string().trim().min(1).max(4000),
  type: QuestionTypeInput.optional(),
  required: z.boolean().optional(),
  limits: LimitsInput.optional(),
  options: OptionsInput.optional(),
});
export const UpdateQuestionInput = z.object({
  type: QuestionTypeInput.optional(),
  required: z.boolean().optional(),
  limits: LimitsInput.nullable().optional(),
  options: OptionsInput.nullable().optional(),
  includeInPacket: z.boolean().optional(),
});
export const SaveAnswerInput = z.object({
  value: z.union([z.string().max(20_000), z.number(), z.boolean(), z.array(z.string().max(200)).max(60)]),
  /** The user explicitly confirms this value is accurate for this application (required for sensitive facts). */
  confirm: z.boolean().default(false),
});
export const DraftAnswerInput = z.object({ instruction: z.string().trim().max(1000).optional() });
export const GenerateLetterInput = z.object({
  tone: z.enum(['direct', 'warm', 'formal', 'concise']).default('direct'),
  targetWords: z.number().int().min(80).max(1200).optional(),
  /** Language of the letter, by name ("English", "French"). English unless the user asks for another one. */
  language: z
    .string()
    .trim()
    .regex(/^[\p{L} ()-]{2,40}$/u)
    .default('English'),
  /** The candidate's own reason for this role or company. Never invented by the model. */
  motivation: z.string().trim().max(1500).optional(),
  /** Facts the user confirms for the letter, e.g. the recruiter's name. */
  facts: z.string().trim().max(1000).optional(),
});

// ───────────────────────────── view types ─────────────────────────────

export interface AnswerView {
  revision: number;
  value: unknown;
  status: ArtifactState | 'draft' | 'ready';
  storedStatus: string;
  origin: string;
  rationale: string;
  missingFacts: string[];
  claimIds: string[];
  approvedAt: string | null;
  stale: boolean;
  validation: ReturnType<typeof validateAnswer>;
}

export interface QuestionView {
  id: string;
  applicationId: string;
  order: number;
  originalText: string;
  type: string;
  required: boolean;
  options: Array<{ id: string; label: string }> | null;
  limits: { maxChars?: number; maxWords?: number; minChars?: number; countMode: string } | null;
  sensitivity: string;
  requiresConfirmation: boolean;
  modelDraftable: boolean;
  constraintNotes: string[];
  includeInPacket: boolean;
  answer: AnswerView | null;
  revisions: number;
}

export interface PacketItem {
  kind: 'resume' | 'letter' | 'answer';
  label: string;
  state: ArtifactState;
  detail: string;
  documentId?: string;
  questionId?: string;
}

export interface PacketPreflight {
  applicationId: string;
  items: PacketItem[];
  findings: CopilotFinding[];
  blocked: boolean;
  reasons: string[];
  includeLetter: boolean;
}

export interface CopilotDeps {
  db: Db;
  storage: ObjectStorage;
  documents: DocumentService;
  jobs: JobService;
  providers: Pick<ProviderService, 'resolveForTask' | 'modelAdapterFor' | 'taskStore'>;
  /** Test seam: supplies the language model instead of the vendor SDK. */
  adapterOptions?: AdapterOptions;
  now?: () => Date;
}

type QuestionRow = typeof questions.$inferSelect;
type AnswerRow = typeof answerVersions.$inferSelect;

const CLIP = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n[clipped]` : s);
const MAX_USER_TEXTS = 20;

/** Statuses before sending: "Mark as applied" moves these to applied; later ones keep their status. */
const PRE_APPLY = new Set(['saved', 'analyzing', 'drafting', 'ready']);

/** A sending day (YYYY-MM-DD), stored at noon UTC so it shows as the same day everywhere. Not in the future. */
function appliedOnDate(value: string): Date {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00Z`) : new Date(Number.NaN);
  const tomorrow = Date.now() + 86_400_000;
  if (
    Number.isNaN(d.getTime()) ||
    d.toISOString().slice(0, 10) !== value ||
    d.getTime() > tomorrow ||
    d.getUTCFullYear() < 2000
  )
    throw new DomainError(
      'validation_failed',
      'The sending date must be a real day (YYYY-MM-DD), not in the future.',
    );
  return d;
}

export function createCopilotService(deps: CopilotDeps) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());

  // ───────────────────────────── shared context ─────────────────────────────

  async function appContext(actor: Actor, applicationId: string) {
    const app = await deps.jobs.getApplication(actor, applicationId);
    const view = await deps.jobs.get(
      actor,
      app.jobId,
      app.jobSnapshotId ? { snapshotId: app.jobSnapshotId } : {},
    );
    const candidate = await loadCandidate(db, actor, app.candidateId);
    const docs = await deps.documents.list(actor, { applicationId: app.id });
    let resumeRef = docs.find((d) => d.kind === 'resume');
    if (!resumeRef) {
      const all = await deps.documents.list(actor, { candidateId: app.candidateId });
      resumeRef = all.find((d) => d.kind === 'resume' && d.isMaster);
    }
    const resume = resumeRef ? await deps.documents.get(actor, resumeRef.id) : null;
    const letterRef = docs.find((d) => d.kind === 'letter');
    return { app, view, candidate, resume, letterRef };
  }
  type AppContext = Awaited<ReturnType<typeof appContext>>;

  const resumeContent = (ctx: AppContext): ResumeDocument | null =>
    ctx.resume && ctx.resume.content.kind === 'resume' ? ctx.resume.content : null;

  async function usableClaims(actor: Actor, applicationId: string) {
    const c = await deps.jobs.candidateContext(actor, applicationId, { limit: 300 });
    return c.claims;
  }

  async function claimStamps(candidateId: string, ids: readonly string[]) {
    const unique = [...new Set(ids)];
    const out: Record<string, string> = {};
    if (unique.length === 0) return out;
    const rows = await db
      .select({
        id: evidenceClaims.id,
        revision: evidenceClaims.revision,
        status: evidenceClaims.assertionStatus,
      })
      .from(evidenceClaims)
      .where(and(eq(evidenceClaims.candidateId, candidateId), inArray(evidenceClaims.id, unique)));
    const byId = new Map(rows.map((r) => [r.id, `${r.revision}:${r.status}`]));
    for (const id of unique) out[id] = byId.get(id) ?? 'missing';
    return out;
  }

  async function liveContext(
    ctx: AppContext,
    claimIds: readonly string[],
  ): Promise<ContextParts & { hash: string }> {
    const parts: ContextParts = {
      resumeDocumentId: ctx.resume?.id ?? null,
      resumeHash: ctx.resume?.draftHash ?? null,
      jobSnapshotId: ctx.view.snapshot.id,
      claimStamps: await claimStamps(ctx.app.candidateId, claimIds),
    };
    return { ...parts, hash: contextHashOf(parts) };
  }

  async function researchTexts(ctx: AppContext) {
    return ctx.view.companyResearch.map(
      (r) => `${r.sourceType} (${r.url}): ${r.pageTitle ? `${r.pageTitle}. ` : ''}${r.excerpt}`,
    );
  }

  function groundingSources(
    ctx: AppContext,
    claims: ReadonlyArray<{ valueText: string; entityLabel: string }>,
    userTexts: string[],
    extra: string[] = [],
  ) {
    const resume = resumeContent(ctx);
    return {
      claims: claims.map((c) => `${c.entityLabel}: ${c.valueText}`),
      job: `${ctx.view.job.title}\n${ctx.view.job.company}\n${ctx.view.snapshot.normalizedText}`,
      research: ctx.view.companyResearch.map((r) => `${r.pageTitle ?? ''} ${r.excerpt}`),
      userTexts,
      resume: resume ? renderPlainText(resume) : '',
      allow: [ctx.candidate.displayName, ctx.view.job.company, ctx.view.job.title, ...extra],
    };
  }

  async function runModel<T>(
    actor: Actor,
    operation: 'letter_strategy' | 'letter_draft' | 'answer_draft',
    schema: z.ZodType<T>,
    input: {
      request: string;
      claims?: Array<{ id: string; entityLabel: string; predicate: string; valueText: string }>;
      job?: {
        title: string;
        company: string;
        postingText: string;
        requirements: Array<{ id: string; phrase: string; priority: string; weight: number }>;
      };
      answers?: Array<{ nodeId: string; question: string; answer: string }>;
      priors?: Array<{ nodeId: string; operation: string; output: unknown }>;
      extraBlocks?: string[];
    },
  ) {
    const contract = getOperationContract(operation);
    if (!contract) throw new DomainError('internal', `Unknown operation ${operation}.`);
    // Drafting class: a provider ('unavailable' when none is configured) or the external agent.
    const provider = await deps.providers.resolveForTask(actor.workspaceId, 'drafting');
    if (!provider.enabled) throw new DomainError('policy_blocked', 'The default AI provider is disabled.');
    if (!provider.dataConsent)
      throw new DomainError(
        'policy_blocked',
        'Data sharing is not enabled for the AI provider. Turn it on in Settings to draft with a model.',
      );
    const prompt = assemblePrompt({
      contract,
      request: input.request,
      skills: [],
      claims: input.claims,
      job: input.job,
      answers: input.answers,
      priors: input.priors,
    });
    const adapter = deps.providers.modelAdapterFor(provider, {
      workspaceId: actor.workspaceId,
      source: 'copilot',
      adapterOptions: deps.adapterOptions,
    });
    try {
      const r = await adapter.generateStructured(
        {
          system: prompt.system,
          prompt: [prompt.prompt, ...(input.extraBlocks ?? [])].join('\n\n'),
          task: { contract: `${contract.operation}@${contract.version}`, purpose: contract.title },
        },
        schema,
      );
      return {
        value: r.value,
        model: adapter.model,
        usage: r.usage,
        contract: `${contract.operation}@${contract.version}`,
      };
    } catch (e) {
      if (e instanceof ProviderError)
        throw new DomainError(
          'provider_error',
          e.message,
          { kind: e.kind, ...(e.extra.detail && { detail: e.extra.detail }) },
          e.retryable,
        );
      throw e;
    }
  }

  const jobLite = (ctx: AppContext) => ({
    title: ctx.view.job.title,
    company: ctx.view.job.company,
    postingText: ctx.view.snapshot.normalizedText,
    requirements: ctx.view.requirements.map((r) => ({
      id: r.id,
      phrase: r.phrase,
      priority: r.priority,
      weight: r.weight,
    })),
  });

  // ───────────────────────────── letter ─────────────────────────────

  async function loadLetterDoc(actor: Actor, ctx: AppContext) {
    if (!ctx.letterRef) return null;
    return deps.documents.get(actor, ctx.letterRef.id);
  }

  const basisOf = (doc: { basis: unknown } | null): LetterBasis | null =>
    doc?.basis && typeof doc.basis === 'object' ? (doc.basis as LetterBasis) : null;

  async function ensureLetterDoc(actor: Actor, ctx: AppContext) {
    const existing = await loadLetterDoc(actor, ctx);
    if (existing) return existing;
    const base: ResumeDocument =
      resumeContent(ctx) ??
      createEmptyResume(
        ctx.app.candidateId,
        { fullName: ctx.candidate.displayName, links: [], ...(ctx.candidate.contact as object) },
        {},
      );
    const content = createLetterFromResume(base, { company: ctx.view.job.company || undefined });
    const title =
      `Cover letter: ${ctx.view.job.title}${ctx.view.job.company ? ` at ${ctx.view.job.company}` : ''}`.slice(
        0,
        160,
      );
    const row = await deps.documents.create(actor, {
      candidateId: ctx.app.candidateId,
      applicationId: ctx.app.id,
      kind: 'letter',
      title,
      content,
    });
    return deps.documents.get(actor, row.id);
  }

  async function saveBasis(documentId: string, basis: LetterBasis) {
    await db.update(documents).set({ basis }).where(eq(documents.id, documentId));
  }

  async function letterAnalysis(
    actor: Actor,
    ctx: AppContext,
    doc: Awaited<ReturnType<typeof loadLetterDoc>>,
  ) {
    if (doc?.content.kind !== 'letter') return null;
    const content = doc.content;
    const basis = basisOf(doc);
    const claims = await usableClaims(actor, ctx.app.id);
    const live = await liveContext(ctx, basis?.claimIds ?? []);
    const reasons = basis ? staleReasons(basis, live) : [];
    const userTexts = [
      ...(basis?.userTexts ?? []),
      ...(content.recipient.name ? [content.recipient.name] : []),
    ];
    const findings = letterText(content).trim()
      ? groundingFindings(letterText(content), groundingSources(ctx, claims, userTexts), {
          subject: 'Cover letter',
          kind: 'letter',
          salutation: content.salutation,
          hasConfirmedMotivation: !!basis?.hasMotivation,
        })
      : [];
    return { content, basis, reasons, findings, claims, live };
  }

  const letter = {
    async get(actor: Actor, applicationId: string) {
      const ctx = await appContext(actor, applicationId);
      const doc = await loadLetterDoc(actor, ctx);
      const a = await letterAnalysis(actor, ctx, doc);
      const providerReady = await deps.providers.resolveForTask(actor.workspaceId, 'drafting').then(
        (p) => p.enabled && p.dataConsent,
        () => false,
      );
      const proposals = doc ? await deps.documents.listProposals(actor, doc.id) : [];
      const approvedHash = doc?.approvedVersionId
        ? (
            await db
              .select({ h: documentVersions.contentHash })
              .from(documentVersions)
              .where(eq(documentVersions.id, doc.approvedVersionId))
          )[0]?.h
        : undefined;
      return {
        document: doc
          ? {
              id: doc.id,
              status: doc.status,
              revision: doc.draftRevision,
              title: doc.title,
              approved: doc.status === 'approved' && approvedHash === doc.draftHash,
              hasBody: !!a && letterText(a.content).trim().length > 0,
              wordCount: a ? letterText(a.content).split(/\s+/).filter(Boolean).length : 0,
            }
          : null,
        basis: a?.basis
          ? {
              generatedAt: a.basis.generatedAt,
              contracts: a.basis.contracts,
              model: a.basis.model,
              openQuestions: a.basis.openQuestions,
              userTexts: a.basis.userTexts,
              hasMotivation: a.basis.hasMotivation,
            }
          : null,
        stale: (a?.reasons.length ?? 0) > 0,
        staleReasons: a?.reasons ?? [],
        findings: a?.findings ?? [],
        pendingProposals: proposals.filter((p) => p.status === 'pending').length,
        providerReady,
      };
    },

    /** Creates the application's letter from the resume header with draft prompts (no invented content). */
    async ensure(actor: Actor, applicationId: string) {
      requireWriteOrScope(actor, 'applications:write');
      const ctx = await appContext(actor, applicationId);
      const doc = await ensureLetterDoc(actor, ctx);
      return { documentId: doc.id };
    },

    /** The user confirms a fact for the letter (e.g. the recruiter's name). It becomes an allowed grounding source. */
    async addFact(actor: Actor, applicationId: string, text: string) {
      requireWriteOrScope(actor, 'applications:write');
      const fact = z.string().trim().min(1).max(500).parse(text);
      const ctx = await appContext(actor, applicationId);
      const doc = await ensureLetterDoc(actor, ctx);
      const basis = basisOf(doc) ?? (await emptyBasis(actor, ctx));
      if (basis.userTexts.length >= MAX_USER_TEXTS)
        throw new DomainError('validation_failed', 'Too many confirmed facts; remove some first.');
      basis.userTexts = [...new Set([...basis.userTexts, fact])];
      await saveBasis(doc.id, basis);
      await audit(db, actor, 'letter.fact', { type: 'document', id: doc.id });
      return { userTexts: basis.userTexts };
    },

    /** The user re-confirms the letter against the current resume and evidence (clears staleness, not approval). */
    async confirmContext(actor: Actor, applicationId: string) {
      requireUserOrScope(actor, 'approve');
      const ctx = await appContext(actor, applicationId);
      const doc = await loadLetterDoc(actor, ctx);
      if (!doc) throw new DomainError('not_found', 'There is no letter for this application yet.');
      const basis = basisOf(doc) ?? (await emptyBasis(actor, ctx));
      const live = await liveContext(ctx, basis.claimIds);
      await saveBasis(doc.id, {
        ...basis,
        contextHash: live.hash,
        resumeDocumentId: live.resumeDocumentId,
        resumeHash: live.resumeHash,
        jobSnapshotId: live.jobSnapshotId,
        claimStamps: live.claimStamps,
      });
      await audit(db, actor, 'letter.confirm_context', { type: 'document', id: doc.id });
      return { ok: true };
    },

    /**
     * Strategy then draft, both through the versioned contracts. The result is a PENDING proposal on the letter
     * document (replace existing unlocked paragraphs, insert the rest): the user's text is never overwritten silently.
     */
    async generate(actor: Actor, applicationId: string, input: z.input<typeof GenerateLetterInput> = {}) {
      requireWrite(actor);
      const data = GenerateLetterInput.parse(input);
      const app = await deps.jobs.getApplication(actor, applicationId);
      // One replayable operation (strategy then draft); with an external agent each call waits for its output.
      return deps.providers.taskStore.runOperation(
        {
          actor,
          candidateId: app.candidateId,
          key: operationKey('letter', [applicationId], data),
          feature: 'letter',
          origin: {
            kind: 'operation',
            name: 'copilot.letter.generate',
            args: { applicationId, input: data },
          },
        },
        async () => {
          const ctx = await appContext(actor, applicationId);
          const claims = await usableClaims(actor, applicationId);
          if (claims.length === 0)
            throw new DomainError(
              'policy_blocked',
              'There is no confirmed evidence to write from. Confirm claims first.',
            );
          const doc = await ensureLetterDoc(actor, ctx);
          const content = doc.content as LetterDocument;
          const existing = basisOf(doc) ?? (await emptyBasis(actor, ctx));
          const userTexts = [...existing.userTexts];
          if (data.motivation) userTexts.push(data.motivation);
          if (data.facts) userTexts.push(data.facts);
          const hasMotivation =
            existing.hasMotivation || !!data.motivation || (await bankHasMotivation(ctx.app.candidateId));

          const requestParts = [
            `Write a cover letter for the role "${ctx.view.job.title}"${ctx.view.job.company ? ` at ${ctx.view.job.company}` : ''}.`,
            `Tone: ${data.tone}. Target length: ${data.targetWords ? `about ${data.targetWords} words` : '250-400 words'}. Format: formal letter body (no salutation or sign-off).`,
            `Language: write the letter in ${data.language}.`,
          ];
          const answers = [
            ...(data.motivation
              ? [
                  {
                    nodeId: 'motivation',
                    question: "The candidate's own reason for this role or company (their words)",
                    answer: data.motivation,
                  },
                ]
              : []),
            ...(data.facts
              ? [{ nodeId: 'facts', question: 'Facts the user confirms for this letter', answer: data.facts }]
              : []),
          ];
          const research = await researchTexts(ctx);
          const researchBlock = untrustedBlock(
            'company research',
            research.length
              ? research.map((r) => `- ${CLIP(r, 600)}`).join('\n')
              : 'No company research is stored for this job.',
          );
          const base = {
            claims: claims.map((c) => ({
              id: c.id,
              entityLabel: c.entityLabel,
              predicate: c.predicate,
              valueText: c.valueText,
            })),
            job: jobLite(ctx),
            answers,
            extraBlocks: [researchBlock],
          };
          const strategy = await runModel(actor, 'letter_strategy', LetterStrategyOutput, {
            request: requestParts.join('\n'),
            ...base,
          });
          const draft = await runModel(actor, 'letter_draft', LetterDraftOutput, {
            request: requestParts.join('\n'),
            ...base,
            priors: [{ nodeId: 'letter_strategy', operation: 'letter_strategy', output: strategy.value }],
          });

          // Host verification: the model can only cite this candidate's usable claims.
          const allowed = new Set(claims.map((c) => c.id));
          const paragraphs = draft.value.paragraphs.map((p) => ({
            text: p.text.trim(),
            claimIds: [...new Set(p.claimIds.filter((id) => allowed.has(id)))],
          }));
          const cited = [
            ...new Set([
              ...paragraphs.flatMap((p) => p.claimIds),
              ...strategy.value.arguments.flatMap((a) => a.claimIds.filter((id) => allowed.has(id))),
            ]),
          ];
          if (cited.length === 0)
            throw new DomainError(
              'policy_blocked',
              'The model returned a letter that cites no confirmed evidence, so it was discarded.',
            );

          const letterContent = doc.content as LetterDocument;
          const taken = new Set(collectIds(letterContent));
          const unlocked = letterContent.body.filter((b) => !b.locked);
          const ops: ProposalOperation[] = [];
          let lastId: string | null = letterContent.body.at(-1)?.id ?? null;
          paragraphs.forEach((p, i) => {
            const risk = /\d/.test(p.text) ? ('medium' as const) : ('low' as const);
            const rationale = strategy.value.arguments[i]?.point ?? draft.value.summary;
            const old = unlocked[i];
            if (old) {
              ops.push({
                op: 'replaceText',
                blockId: old.id,
                oldHash: blockHash(old),
                text: p.text,
                rationale,
                claimIds: p.claimIds,
                requirementIds: [],
                risk,
              });
            } else {
              const id = uniqueLocalId('blk', taken);
              taken.add(id);
              ops.push({
                op: 'insertBlock',
                container: { area: 'letter_body' },
                afterBlockId: lastId,
                block: {
                  id,
                  kind: 'paragraph',
                  text: p.text,
                  claimIds: p.claimIds,
                  requirementIds: [],
                  locked: false,
                },
                rationale,
                claimIds: p.claimIds,
                requirementIds: [],
                risk,
              });
              lastId = id;
            }
          });

          // Leftover scaffold prompts ("Replace this draft prompt...") are proposed for removal; real user text never is.
          for (const b of unlocked.slice(paragraphs.length)) {
            if (!isDraftPrompt(b.text.trim())) continue;
            ops.push({
              op: 'removeBlock',
              blockId: b.id,
              oldHash: blockHash(b),
              rationale: 'Removes an unused drafting prompt from the letter scaffold.',
              claimIds: [],
              requirementIds: [],
              risk: 'low',
            });
          }

          const findings = groundingFindings(
            paragraphs.map((p) => p.text).join('\n\n'),
            groundingSources(ctx, claims, userTexts),
            {
              subject: 'Cover letter draft',
              kind: 'letter',
              salutation: content.salutation,
              hasConfirmedMotivation: hasMotivation,
            },
          );
          if (!hasMotivation && draft.value.usedCandidateMotivation)
            findings.push({
              code: 'unconfirmed_motivation',
              severity: 'blocker',
              subject: 'Cover letter draft',
              message: 'The draft claims to use a motivation, but you have not supplied one.',
            });
          const proposal = await deps.documents.createProposal(actor, doc.id, {
            baseRevision: doc.draftRevision,
            origin: 'copilot',
            summary: `Cover letter draft (${data.tone}): ${draft.value.summary}`.slice(0, 500),
            operations: ops,
          });

          const live = await liveContext(ctx, cited);
          const openQuestions = [
            ...new Set([...strategy.value.questionsForCandidate, ...draft.value.openQuestions]),
          ].slice(0, 8);
          await saveBasis(doc.id, {
            contextHash: live.hash,
            resumeDocumentId: live.resumeDocumentId,
            resumeHash: live.resumeHash,
            jobSnapshotId: live.jobSnapshotId,
            claimStamps: live.claimStamps,
            claimIds: cited,
            userTexts: userTexts.slice(-MAX_USER_TEXTS),
            hasMotivation,
            generatedAt: now().toISOString(),
            contracts: [strategy.contract, draft.contract],
            model: draft.model,
            openQuestions,
          });
          await audit(db, actor, 'letter.generate', { type: 'document', id: doc.id }, 'ok', {
            proposalId: proposal.id,
            model: draft.model,
            contracts: [strategy.contract, draft.contract],
            findings: findings.length,
          });
          return {
            documentId: doc.id,
            proposalId: proposal.id,
            findings,
            openQuestions,
            motivation: strategy.value.motivation,
            angle: strategy.value.angle,
          };
        },
      );
    },
  };

  async function emptyBasis(_actor: Actor, ctx: AppContext): Promise<LetterBasis> {
    const live = await liveContext(ctx, []);
    return {
      contextHash: live.hash,
      resumeDocumentId: live.resumeDocumentId,
      resumeHash: live.resumeHash,
      jobSnapshotId: live.jobSnapshotId,
      claimStamps: {},
      claimIds: [],
      userTexts: [],
      hasMotivation: false,
      generatedAt: null,
      contracts: [],
      model: null,
      openQuestions: [],
    };
  }

  async function bankHasMotivation(candidateId: string) {
    const rows = await db
      .select({ id: candidateAnswers.id })
      .from(candidateAnswers)
      .where(and(eq(candidateAnswers.candidateId, candidateId), eq(candidateAnswers.kind, 'motivation')))
      .limit(1);
    return rows.length > 0;
  }

  // ───────────────────────────── questions & answers ─────────────────────────────

  async function loadQuestion(actor: Actor, id: string): Promise<QuestionRow> {
    if (!z.uuid().safeParse(id).success) throw new DomainError('not_found', 'Question not found.');
    const [row] = await db
      .select()
      .from(questions)
      .where(and(eq(questions.id, id), eq(questions.workspaceId, actor.workspaceId)));
    if (!row || !candidateInScope(actor, row.candidateId))
      throw new DomainError('not_found', 'Question not found.');
    return row;
  }

  const limitsOf = (q: QuestionRow) =>
    (q.limits as { maxChars?: number; maxWords?: number; minChars?: number; countMode?: string } | null) ??
    null;
  const optionsOf = (q: QuestionRow) => (q.options as Array<{ id: string; label: string }> | null) ?? null;

  const validatable = (q: QuestionRow) => ({
    type: q.type as never,
    required: q.required,
    options: optionsOf(q) ?? undefined,
    limits: limitsOf(q)
      ? { ...limitsOf(q), countMode: (limitsOf(q)?.countMode ?? 'codepoints') as never }
      : undefined,
  });

  /** A boolean is a yes/no whatever the question type (e.g. "Will you require sponsorship?"). */
  function validateValue(q: QuestionRow, value: unknown) {
    const v = validatable(q);
    return validateAnswer(typeof value === 'boolean' ? { ...v, type: 'yes_no' } : v, value);
  }

  /** Sensitive/personal types always need the user's own confirmed value; the host never lets a model fill them. */
  function classOf(q: QuestionRow): ApplicationQuestionClass {
    const c = classifyApplicationQuestion(q.originalText);
    const typeSensitive = [
      'work_authorization',
      'salary',
      'availability',
      'demographic',
      'yes_no',
      'numeric',
      'single_choice',
      'multiple_choice',
    ].includes(q.type);
    const requiresConfirmation = c.requiresConfirmation || q.sensitivity !== 'normal' || typeSensitive;
    return {
      ...c,
      requiresConfirmation,
      modelDraftable: c.modelDraftable && q.sensitivity === 'normal' && !typeSensitive,
    };
  }

  async function latestAnswers(
    questionIds: string[],
  ): Promise<Map<string, { latest: AnswerRow; count: number }>> {
    const out = new Map<string, { latest: AnswerRow; count: number }>();
    if (questionIds.length === 0) return out;
    const rows = await db
      .select()
      .from(answerVersions)
      .where(inArray(answerVersions.questionId, questionIds))
      .orderBy(desc(answerVersions.revision));
    for (const r of rows) {
      const cur = out.get(r.questionId);
      if (!cur) out.set(r.questionId, { latest: r, count: 1 });
      else cur.count++;
    }
    return out;
  }

  async function answerView(q: QuestionRow, a: AnswerRow, ctx: AppContext): Promise<AnswerView> {
    const validation = validateValue(q, a.value);
    const live = await liveContext(ctx, a.claimIds);
    const stale = a.contextHash !== live.hash;
    let status: AnswerView['status'] = a.status as never;
    if (!validation.valid && a.value !== null && a.value !== '') status = 'invalid';
    else if (stale && a.status === 'approved') status = 'stale';
    return {
      revision: a.revision,
      value: a.value,
      status,
      storedStatus: a.status,
      origin: a.origin,
      rationale: a.rationale,
      missingFacts: a.missingFacts,
      claimIds: a.claimIds,
      approvedAt: a.approvedAt ? a.approvedAt.toISOString() : null,
      stale,
      validation,
    };
  }

  async function toView(
    q: QuestionRow,
    a: { latest: AnswerRow; count: number } | undefined,
    ctx: AppContext,
  ): Promise<QuestionView> {
    const c = classOf(q);
    return {
      id: q.id,
      applicationId: q.applicationId,
      order: q.position,
      originalText: q.originalText,
      type: q.type,
      required: q.required,
      options: optionsOf(q),
      limits: limitsOf(q) ? { ...limitsOf(q)!, countMode: limitsOf(q)?.countMode ?? 'codepoints' } : null,
      sensitivity: q.sensitivity,
      requiresConfirmation: c.requiresConfirmation,
      modelDraftable: c.modelDraftable,
      constraintNotes: c.constraintNotes,
      includeInPacket: q.includeInPacket,
      answer: a ? await answerView(q, a.latest, ctx) : null,
      revisions: a?.count ?? 0,
    };
  }

  async function insertRevision(
    q: QuestionRow,
    data: {
      value: unknown;
      status: string;
      origin: string;
      claimIds?: string[];
      rationale?: string;
      missingFacts?: string[];
      contextHash: string;
      approved?: boolean;
    },
  ) {
    return db.transaction(async (tx) => {
      const [m] = await tx
        .select({ n: max(answerVersions.revision) })
        .from(answerVersions)
        .where(eq(answerVersions.questionId, q.id));
      const [row] = await tx
        .insert(answerVersions)
        .values({
          workspaceId: q.workspaceId,
          candidateId: q.candidateId,
          questionId: q.id,
          revision: (m?.n ?? 0) + 1,
          value: data.value as never,
          claimIds: data.claimIds ?? [],
          rationale: data.rationale ?? '',
          missingFacts: data.missingFacts ?? [],
          status: data.status,
          contextHash: data.contextHash,
          origin: data.origin,
          approvedAt: data.approved ? now() : null,
        })
        .returning();
      return row!;
    });
  }

  async function questionContext(actor: Actor, q: QuestionRow) {
    return appContext(actor, q.applicationId);
  }

  const qa = {
    /** Pastes a list: exact wording and order are preserved; each item is classified deterministically. */
    async paste(actor: Actor, applicationId: string, input: z.input<typeof PasteQuestionsInput>) {
      requireWriteOrScope(actor, 'applications:write');
      const data = PasteQuestionsInput.parse(input);
      const app = await deps.jobs.getApplication(actor, applicationId);
      const parsed = parseQuestionList(data.text);
      if (parsed.length === 0)
        throw new DomainError('validation_failed', 'No questions were found in the pasted text.');
      const existing = await db.select().from(questions).where(eq(questions.applicationId, app.id));
      const seen = new Set(existing.map((q) => normalizeForMatch(q.originalText)));
      let position = existing.reduce((m, q) => Math.max(m, q.position + 1), 0);
      const created: QuestionRow[] = [];
      for (const p of parsed) {
        const text = p.text.trim().slice(0, 4000);
        if (!text || seen.has(normalizeForMatch(text))) continue;
        seen.add(normalizeForMatch(text));
        const c = classifyApplicationQuestion(text);
        const hasLimits = Object.keys(c.limits).length > 0;
        const [row] = await db
          .insert(questions)
          .values({
            workspaceId: app.workspaceId,
            candidateId: app.candidateId,
            applicationId: app.id,
            originalText: text,
            type: c.type,
            required: c.required ?? false,
            limits: hasLimits ? { ...c.limits, countMode: 'codepoints' } : null,
            sensitivity: c.sensitivity,
            position: position++,
          })
          .returning();
        created.push(row!);
      }
      await audit(db, actor, 'questions.paste', { type: 'application', id: app.id }, 'ok', {
        parsed: parsed.length,
        created: created.length,
      });
      return {
        created: created.length,
        skippedDuplicates: parsed.length - created.length,
        items: await qa.list(actor, app.id),
      };
    },

    async add(actor: Actor, applicationId: string, input: z.input<typeof AddQuestionInput>) {
      requireWriteOrScope(actor, 'applications:write');
      const data = AddQuestionInput.parse(input);
      const app = await deps.jobs.getApplication(actor, applicationId);
      const c = classifyApplicationQuestion(data.text);
      const type = data.type ?? c.type;
      const [m] = await db
        .select({ n: max(questions.position) })
        .from(questions)
        .where(eq(questions.applicationId, app.id));
      const limits =
        data.limits ??
        (Object.keys(c.limits).length ? { ...c.limits, countMode: 'codepoints' as const } : null);
      const sensitivity =
        c.sensitivity !== 'normal'
          ? c.sensitivity
          : ['work_authorization', 'salary', 'availability'].includes(type)
            ? 'personal'
            : type === 'demographic'
              ? 'sensitive'
              : 'normal';
      const [row] = await db
        .insert(questions)
        .values({
          workspaceId: app.workspaceId,
          candidateId: app.candidateId,
          applicationId: app.id,
          originalText: data.text,
          type,
          required: data.required ?? c.required ?? false,
          options: data.options ?? null,
          limits,
          sensitivity,
          position: (m?.n ?? -1) + 1,
        })
        .returning();
      await audit(db, actor, 'question.add', { type: 'question', id: row!.id });
      return toView(row!, undefined, await appContext(actor, app.id));
    },

    async update(actor: Actor, questionId: string, input: z.input<typeof UpdateQuestionInput>) {
      requireWriteOrScope(actor, 'applications:write');
      const data = UpdateQuestionInput.parse(input);
      const q = await loadQuestion(actor, questionId);
      const set: Partial<typeof questions.$inferInsert> = {};
      if (data.type !== undefined) {
        set.type = data.type;
        // Raising sensitivity is automatic; lowering it never is.
        if (data.type === 'demographic') set.sensitivity = 'sensitive';
        else if (
          ['work_authorization', 'salary', 'availability'].includes(data.type) &&
          q.sensitivity === 'normal'
        )
          set.sensitivity = 'personal';
      }
      if (data.required !== undefined) set.required = data.required;
      if (data.limits !== undefined) set.limits = data.limits;
      if (data.options !== undefined) set.options = data.options;
      if (data.includeInPacket !== undefined) set.includeInPacket = data.includeInPacket;
      if (Object.keys(set).length === 0) return qa.get(actor, questionId);
      await db.update(questions).set(set).where(eq(questions.id, q.id));
      await audit(db, actor, 'question.update', { type: 'question', id: q.id });
      return qa.get(actor, questionId);
    },

    async remove(actor: Actor, questionId: string) {
      requireWriteOrScope(actor, 'applications:write');
      const q = await loadQuestion(actor, questionId);
      await db.delete(questions).where(eq(questions.id, q.id));
      await audit(db, actor, 'question.delete', { type: 'question', id: q.id });
      return { ok: true };
    },

    async get(actor: Actor, questionId: string): Promise<QuestionView> {
      const q = await loadQuestion(actor, questionId);
      const ctx = await questionContext(actor, q);
      const a = (await latestAnswers([q.id])).get(q.id);
      return toView(q, a, ctx);
    },

    async list(actor: Actor, applicationId: string): Promise<QuestionView[]> {
      const ctx = await appContext(actor, applicationId);
      const rows = await db
        .select()
        .from(questions)
        .where(eq(questions.applicationId, ctx.app.id))
        .orderBy(asc(questions.position), asc(questions.createdAt));
      const answers = await latestAnswers(rows.map((r) => r.id));
      return Promise.all(rows.map((q) => toView(q, answers.get(q.id), ctx)));
    },

    async revisions(actor: Actor, questionId: string) {
      const q = await loadQuestion(actor, questionId);
      const rows = await db
        .select()
        .from(answerVersions)
        .where(eq(answerVersions.questionId, q.id))
        .orderBy(desc(answerVersions.revision));
      return rows.map((r) => ({
        revision: r.revision,
        value: r.value,
        status: r.status,
        origin: r.origin,
        rationale: r.rationale,
        missingFacts: r.missingFacts,
        approvedAt: r.approvedAt ? r.approvedAt.toISOString() : null,
        createdAt: r.createdAt.toISOString(),
      }));
    },

    /** The user's own value. Sensitive or personal facts stay `needs_confirmation` until `confirm: true`. */
    async save(actor: Actor, questionId: string, input: z.input<typeof SaveAnswerInput>) {
      requireWriteOrScope(actor, 'applications:write');
      const data = SaveAnswerInput.parse(input);
      const q = await loadQuestion(actor, questionId);
      const c = classOf(q);
      const validation = validateValue(q, data.value);
      const ctx = await questionContext(actor, q);
      const live = await liveContext(ctx, []);
      let status: AnswerStatus = 'ready';
      if (!validation.valid) status = 'invalid';
      else if (c.requiresConfirmation && !(data.confirm && canApprove(actor))) status = 'needs_confirmation';
      await insertRevision(q, { value: data.value, status, origin: 'user', contextHash: live.hash });
      await audit(db, actor, 'answer.save', { type: 'question', id: q.id }, 'ok', { status });
      return qa.get(actor, questionId);
    },

    /**
     * Model draft for ordinary text questions only. Sensitive and material personal facts are refused before any model
     * call. Over-limit drafts get one bounded rewrite; nothing is ever truncated automatically.
     */
    async draft(actor: Actor, questionId: string, input: z.input<typeof DraftAnswerInput> = {}) {
      requireWrite(actor);
      const data = DraftAnswerInput.parse(input);
      const q0 = await loadQuestion(actor, questionId);
      return deps.providers.taskStore.runOperation(
        {
          actor,
          candidateId: q0.candidateId,
          key: operationKey('answer', [questionId], data),
          feature: 'answer',
          origin: { kind: 'operation', name: 'copilot.answer.draft', args: { questionId, input: data } },
        },
        async () => {
          const q = await loadQuestion(actor, questionId);
          const c = classOf(q);
          if (!c.modelDraftable)
            throw new DomainError(
              'policy_blocked',
              'This question asks for a personal or sensitive fact (such as work authorization, salary, availability, health or demographics). Enter your own answer and confirm it; a model never drafts it.',
              { type: q.type, sensitivity: q.sensitivity },
            );
          const ctx = await questionContext(actor, q);
          const claims = await usableClaims(actor, ctx.app.id);
          const bank = await bankMatches(ctx, q, { includeSensitive: false });
          const lim = limitsOf(q);
          const limitText = [
            lim?.maxChars
              ? `at most ${lim.maxChars} characters (counted as ${lim.countMode ?? 'codepoints'})`
              : '',
            lim?.maxWords ? `at most ${lim.maxWords} words` : '',
            lim?.minChars ? `at least ${lim.minChars} characters` : '',
          ].filter(Boolean);
          const request = [
            `Draft the answer to one application question (type: ${q.type}).`,
            limitText.length
              ? `The answer must have ${limitText.join(' and ')}.`
              : 'No length limit was stated; keep it focused.',
            data.instruction ? `Additional instruction from the user: ${data.instruction}` : '',
          ]
            .filter(Boolean)
            .join('\n');
          const research = await researchTexts(ctx);
          const blocks = [
            untrustedBlock('application question (employer wording)', q.originalText),
            untrustedBlock(
              'prior approved answers of this candidate',
              bank.length
                ? bank
                    .map((b) => `- Q: ${CLIP(b.entry.prompt, 200)}\n  A: ${CLIP(b.entry.answer, 600)}`)
                    .join('\n')
                : 'None.',
            ),
            untrustedBlock(
              'company research',
              research.length ? research.map((r) => `- ${CLIP(r, 400)}`).join('\n') : 'None stored.',
            ),
          ];
          const base = {
            claims: claims.map((x) => ({
              id: x.id,
              entityLabel: x.entityLabel,
              predicate: x.predicate,
              valueText: x.valueText,
            })),
            job: jobLite(ctx),
            extraBlocks: blocks,
          };
          let result = await runModel(actor, 'answer_draft', AnswerDraftOutput, { request, ...base });
          let validation = validateValue(q, result.value.value);
          if (
            !validation.valid &&
            validation.errors.some((e) => ['max_chars', 'max_words'].includes(e.code))
          ) {
            const retry = await runModel(actor, 'answer_draft', AnswerDraftOutput, {
              request: `${request}\nThe previous draft was rejected: ${validation.errors.map((e) => e.message).join(' ')} Rewrite it to fit; do not cut it off mid-sentence and do not add facts.`,
              ...base,
              priors: [
                {
                  nodeId: 'previous_draft',
                  operation: 'answer_draft',
                  output: { value: result.value.value },
                },
              ],
            });
            result = retry;
            validation = validateValue(q, result.value.value);
          }
          const allowed = new Set(claims.map((x) => x.id));
          const claimIds = [...new Set(result.value.claimIds.filter((id) => allowed.has(id)))];
          const missingFacts = [...result.value.missingFacts];
          if (claimIds.length === 0 && ['technical', 'fit', 'behavioral'].includes(q.type))
            missingFacts.push(
              'The draft cites no confirmed evidence; check every statement against your resume.',
            );
          const grounding = groundingFindings(
            result.value.value,
            groundingSources(
              ctx,
              claims,
              bank.map((b) => b.entry.answer),
              [q.originalText],
            ),
            { subject: `Answer ${q.position + 1}`, kind: 'answer' },
          ).filter((f) => f.severity === 'blocker');
          for (const f of grounding)
            missingFacts.push(`Not in your evidence: ${f.excerpt ?? ''} - confirm or remove it.`);
          const live = await liveContext(ctx, claimIds);
          const status: AnswerStatus = !validation.valid
            ? 'invalid'
            : missingFacts.length > 0
              ? 'needs_confirmation'
              : 'draft';
          await insertRevision(q, {
            value: result.value.value,
            status,
            origin: 'model',
            claimIds,
            rationale: result.value.rationale,
            missingFacts,
            contextHash: live.hash,
          });
          await audit(db, actor, 'answer.draft', { type: 'question', id: q.id }, 'ok', {
            model: result.model,
            contract: result.contract,
            status,
          });
          return qa.get(actor, questionId);
        },
      );
    },

    /**
     * Stores a draft produced in the offer advisor chat. Same guarantees as `draft`, applied after the fact: sensitive
     * or material personal questions are refused (the user answers them), an answer the user already confirmed or
     * approved is never overwritten, cited claims must be usable claims of this candidate, and the draft is stored as
     * `needs_confirmation` (never approved). Over-limit drafts are kept and flagged `invalid`, never truncated.
     */
    async saveAdvisorDraft(
      actor: Actor,
      applicationId: string,
      questionId: string,
      input: { value: string; claimIds: string[] },
    ) {
      requireWrite(actor);
      const q = await loadQuestion(actor, questionId);
      if (q.applicationId !== applicationId) throw new DomainError('not_found', 'Question not found.');
      const base = { questionId: q.id, position: q.position };
      if (!classOf(q).modelDraftable) return { ...base, outcome: 'sensitive' as const };
      const latest = (await latestAnswers([q.id])).get(q.id)?.latest;
      if (latest && (latest.status === 'approved' || latest.status === 'ready') && latest.value)
        return { ...base, outcome: 'kept_existing' as const };
      const ctx = await questionContext(actor, q);
      const claims = await usableClaims(actor, ctx.app.id);
      const allowed = new Set(claims.map((x) => x.id));
      const claimIds = [...new Set(input.claimIds.filter((id) => allowed.has(id)))];
      const validation = validateValue(q, input.value);
      const missingFacts: string[] = [];
      if (claimIds.length === 0)
        missingFacts.push(
          'The draft cites no confirmed evidence; check every statement against your resume.',
        );
      const grounding = groundingFindings(input.value, groundingSources(ctx, claims, [], [q.originalText]), {
        subject: `Answer ${q.position + 1}`,
        kind: 'answer',
      }).filter((f) => f.severity === 'blocker');
      for (const f of grounding)
        missingFacts.push(`Not in your evidence: ${f.excerpt ?? ''} - confirm or remove it.`);
      const live = await liveContext(ctx, claimIds);
      const status: AnswerStatus = validation.valid ? 'needs_confirmation' : 'invalid';
      await insertRevision(q, {
        value: input.value,
        status,
        origin: 'model',
        claimIds,
        rationale: 'Drafted in the offer advisor chat.',
        missingFacts,
        contextHash: live.hash,
      });
      await audit(db, actor, 'answer.advisor_draft', { type: 'question', id: q.id }, 'ok', { status });
      return {
        ...base,
        outcome: 'saved' as const,
        status,
        valid: validation.valid,
        errors: validation.valid ? [] : validation.errors.map((e) => e.message),
      };
    },

    /** The user confirms the current value is accurate (needed for sensitive facts and flagged model drafts). */
    async confirm(actor: Actor, questionId: string) {
      requireUserOrScope(actor, 'approve');
      const q = await loadQuestion(actor, questionId);
      const a = (await latestAnswers([q.id])).get(q.id)?.latest;
      if (!a || a.value === null || a.value === '')
        throw new DomainError('validation_failed', 'There is no answer to confirm yet.');
      const validation = validateValue(q, a.value);
      if (!validation.valid)
        throw new DomainError('policy_blocked', 'Fix the answer before confirming it.', {
          errors: validation.errors,
        });
      const ctx = await questionContext(actor, q);
      const live = await liveContext(ctx, a.claimIds);
      await insertRevision(q, {
        value: a.value,
        status: 'ready',
        origin: 'user',
        claimIds: a.claimIds,
        contextHash: live.hash,
      });
      await audit(db, actor, 'answer.confirm', { type: 'question', id: q.id });
      return qa.get(actor, questionId);
    },

    /** Approval freezes this revision for the packet. Over-limit, unconfirmed or invalid answers cannot be approved. */
    async approve(actor: Actor, questionId: string) {
      requireUserOrScope(actor, 'approve');
      const q = await loadQuestion(actor, questionId);
      const a = (await latestAnswers([q.id])).get(q.id)?.latest;
      if (!a || a.value === null || a.value === '')
        throw new DomainError('policy_blocked', 'There is no answer to approve yet.');
      const validation = validateValue(q, a.value);
      if (!validation.valid)
        throw new DomainError('policy_blocked', 'This answer breaks the question limits. Revise it first.', {
          errors: validation.errors,
          counts: validation.counts,
        });
      if (a.status === 'needs_confirmation' || a.status === 'invalid')
        throw new DomainError(
          'policy_blocked',
          'Confirm this answer first: it contains a sensitive fact or something the evidence does not support.',
          { missingFacts: a.missingFacts },
        );
      const ctx = await questionContext(actor, q);
      const live = await liveContext(ctx, a.claimIds);
      const subject = `Answer ${q.position + 1}`;
      const blockers = (await consistencyFor(actor, ctx)).filter(
        (f) => f.severity === 'blocker' && (f.subject === subject || f.message.includes(subject)),
      );
      if (blockers.length > 0)
        throw new DomainError('policy_blocked', 'This answer contradicts your resume or letter.', {
          findings: blockers,
        });
      await insertRevision(q, {
        value: a.value,
        status: 'approved',
        origin: a.origin,
        claimIds: a.claimIds,
        rationale: a.rationale,
        contextHash: live.hash,
        approved: true,
      });
      await audit(db, actor, 'answer.approve', { type: 'question', id: q.id });
      return qa.get(actor, questionId);
    },

    /** Approved answers in question order, ready to paste (headings, no internal ids). */
    async copyApproved(actor: Actor, applicationId: string) {
      const items = (await qa.list(actor, applicationId)).filter(
        (q) => q.includeInPacket && q.answer?.status === 'approved',
      );
      const text = answersPlainText(
        items.map((q, i) => ({
          number: i + 1,
          question: q.originalText,
          answer: formatAnswerValue(q.answer!.value, q.options),
        })),
      );
      return { count: items.length, text: items.length ? text : '' };
    },
  };

  type AnswerStatus = 'draft' | 'needs_confirmation' | 'invalid' | 'ready' | 'approved';

  // ───────────────────────────── answer bank ─────────────────────────────

  const SENSITIVE_TYPES = ['work_authorization', 'salary', 'availability', 'demographic'];

  const tokens = (s: string) =>
    new Set(
      normalizeForMatch(s)
        .split(' ')
        .filter((w) => w.length > 3),
    );

  async function bankMatches(ctx: AppContext, q: QuestionRow, opts: { includeSensitive: boolean }) {
    const rows = await db
      .select()
      .from(candidateAnswers)
      .where(
        and(
          eq(candidateAnswers.candidateId, ctx.app.candidateId),
          eq(candidateAnswers.workspaceId, ctx.app.workspaceId),
        ),
      );
    const qt = tokens(q.originalText);
    return rows
      .filter((r) => r.confirmedAt && (!r.expiresAt || r.expiresAt > now()))
      .filter((r) => opts.includeSensitive || !r.sensitive)
      .filter((r) => r.scope === 'candidate' || r.scopeId === ctx.app.id)
      .map((entry) => {
        const et = tokens(entry.prompt);
        const overlap = [...qt].filter((w) => et.has(w)).length;
        const score = overlap / Math.max(1, Math.min(qt.size, et.size));
        const sameType = entry.tags.includes(q.type);
        return { entry, score: score + (sameType ? 0.25 : 0) };
      })
      .filter((m) => m.score >= 0.3)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5);
  }

  const bank = {
    async list(actor: Actor, candidateId: string) {
      await loadCandidate(db, actor, candidateId);
      return db
        .select()
        .from(candidateAnswers)
        .where(
          and(
            eq(candidateAnswers.candidateId, candidateId),
            eq(candidateAnswers.workspaceId, actor.workspaceId),
          ),
        )
        .orderBy(desc(candidateAnswers.updatedAt));
    },

    /** Saves an approved answer as a reusable fact. Explicit user action only; sensitive entries are flagged. */
    async promote(actor: Actor, questionId: string) {
      requireUserOrScope(actor, 'approve');
      const q = await loadQuestion(actor, questionId);
      const a = (await latestAnswers([q.id])).get(q.id)?.latest;
      if (a?.status !== 'approved' || typeof a.value !== 'string')
        throw new DomainError(
          'policy_blocked',
          'Only an approved text answer can be saved to the answer bank.',
        );
      const kind =
        q.type === 'motivation'
          ? 'motivation'
          : q.type === 'behavioral'
            ? 'story'
            : ['salary', 'availability', 'work_authorization'].includes(q.type)
              ? 'preference'
              : 'fact';
      const sensitive = q.sensitivity !== 'normal' || SENSITIVE_TYPES.includes(q.type);
      const [dup] = await db
        .select()
        .from(candidateAnswers)
        .where(
          and(
            eq(candidateAnswers.candidateId, q.candidateId),
            eq(candidateAnswers.prompt, q.originalText),
            eq(candidateAnswers.answer, a.value),
          ),
        );
      if (dup) return dup;
      const [row] = await db
        .insert(candidateAnswers)
        .values({
          workspaceId: q.workspaceId,
          candidateId: q.candidateId,
          kind,
          prompt: q.originalText,
          answer: a.value,
          tags: [q.type],
          scope: 'candidate',
          sensitive,
          confirmedAt: now(),
        })
        .returning();
      await audit(db, actor, 'answer_bank.promote', { type: 'candidate_answer', id: row!.id });
      return row!;
    },

    /** Reusable answers for this question (this candidate only), each checked against the current resume. */
    async suggest(actor: Actor, questionId: string) {
      const q = await loadQuestion(actor, questionId);
      const ctx = await questionContext(actor, q);
      const matches = await bankMatches(ctx, q, { includeSensitive: true });
      const claims = await usableClaims(actor, ctx.app.id);
      return matches.map(({ entry, score }) => {
        const findings = groundingFindings(
          entry.answer,
          {
            claims: claims.map((c) => c.valueText),
            job: '',
            resume: resumeContent(ctx) ? renderPlainText(resumeContent(ctx)!) : '',
            userTexts: [],
            allow: [ctx.candidate.displayName],
          },
          { subject: 'Saved answer', kind: 'answer' },
        );
        return {
          id: entry.id,
          prompt: entry.prompt,
          answer: entry.answer,
          kind: entry.kind,
          sensitive: entry.sensitive,
          confirmedAt: entry.confirmedAt?.toISOString() ?? null,
          score: Math.round(score * 100) / 100,
          /** Statements in the saved answer that the current resume and evidence do not support. */
          conflicts: findings.filter((f) => f.severity === 'blocker'),
        };
      });
    },

    /** Uses a saved answer as the starting value. Sensitive entries always need confirmation for this application. */
    async use(actor: Actor, questionId: string, entryId: string) {
      requireWriteOrScope(actor, 'applications:write');
      const q = await loadQuestion(actor, questionId);
      if (!z.uuid().safeParse(entryId).success) throw new DomainError('not_found', 'Saved answer not found.');
      const [entry] = await db
        .select()
        .from(candidateAnswers)
        .where(and(eq(candidateAnswers.id, entryId), eq(candidateAnswers.candidateId, q.candidateId)));
      if (!entry) throw new DomainError('not_found', 'Saved answer not found.');
      const ctx = await questionContext(actor, q);
      const suggestion = (await bank.suggest(actor, questionId)).find((s) => s.id === entryId);
      const conflicts = suggestion?.conflicts ?? [];
      const validation = validateValue(q, entry.answer);
      const status: AnswerStatus = !validation.valid
        ? 'invalid'
        : entry.sensitive || classOf(q).requiresConfirmation || conflicts.length > 0
          ? 'needs_confirmation'
          : 'draft';
      const live = await liveContext(ctx, []);
      await insertRevision(q, {
        value: entry.answer,
        status,
        origin: 'bank',
        rationale: 'Reused from the answer bank.',
        missingFacts: conflicts.map((c) => `Not in your current evidence: ${c.excerpt ?? ''}`),
        contextHash: live.hash,
      });
      return qa.get(actor, questionId);
    },
  };

  // ───────────────────────────── consistency ─────────────────────────────

  async function consistencyFor(actor: Actor, ctx: AppContext): Promise<CopilotFinding[]> {
    const resume = resumeContent(ctx);
    const findings: CopilotFinding[] = [];
    const rows = await db
      .select()
      .from(questions)
      .where(eq(questions.applicationId, ctx.app.id))
      .orderBy(asc(questions.position));
    const latest = await latestAnswers(rows.map((r) => r.id));
    const statements: Array<{ subject: string; text: string }> = [];
    const answers: Array<{ subject: string; questionText: string; type: string; value: unknown }> = [];
    const letterDoc = await loadLetterDoc(actor, ctx);
    if (letterDoc && letterDoc.content.kind === 'letter' && letterText(letterDoc.content).trim())
      statements.push({ subject: 'Cover letter', text: letterText(letterDoc.content) });
    for (const q of rows) {
      const a = latest.get(q.id)?.latest;
      if (!a || a.value === null || a.value === '' || !q.includeInPacket) continue;
      answers.push({
        subject: `Answer ${q.position + 1}`,
        questionText: q.originalText,
        type: q.type,
        value: a.value,
      });
    }
    if (resume) {
      const found = consistencyFindings({
        resume: resumeFacts(resume),
        statements,
        answers,
        asOfYear: now().getUTCFullYear(),
      });
      findings.push(...found);
    }
    return findings;
  }

  const consistency = {
    /** Letter grounding + cross-document contradictions + staleness, deterministic. */
    async check(actor: Actor, applicationId: string) {
      const ctx = await appContext(actor, applicationId);
      const findings: CopilotFinding[] = [];
      const doc = await loadLetterDoc(actor, ctx);
      const a = await letterAnalysis(actor, ctx, doc);
      if (a) {
        findings.push(...a.findings);
        if (a.reasons.length > 0)
          findings.push({
            code: 'letter_stale',
            severity: 'blocker',
            subject: 'Cover letter',
            message: `The cover letter may be out of date: ${a.reasons.join(' ')} Review it, then confirm it against the current resume.`,
          });
      }
      findings.push(...(await consistencyFor(actor, ctx)));
      const qs = await qa.list(actor, applicationId);
      for (const q of qs) {
        if (q.answer?.stale && q.includeInPacket)
          findings.push({
            code: 'answer_stale',
            severity: 'blocker',
            subject: `Answer ${q.order + 1}`,
            message:
              'The resume, job posting or evidence this answer relied on changed. Review and approve it again.',
          });
      }
      const dedup = new Map(findings.map((f) => [`${f.code}|${f.subject}|${f.excerpt ?? ''}`, f]));
      const list = [...dedup.values()];
      return {
        applicationId,
        checkedAt: now().toISOString(),
        findings: list,
        blockers: list.filter((f) => f.severity === 'blocker').length,
      };
    },
  };

  // ───────────────────────────── packet ─────────────────────────────

  async function docApprovalState(doc: {
    id: string;
    status: string;
    approvedVersionId: string | null;
    draftHash: string;
  }): Promise<'approved' | 'unapproved' | 'changed'> {
    if (doc.status !== 'approved' || !doc.approvedVersionId) return 'unapproved';
    const [v] = await db
      .select({ h: documentVersions.contentHash })
      .from(documentVersions)
      .where(eq(documentVersions.id, doc.approvedVersionId));
    return v?.h === doc.draftHash ? 'approved' : 'changed';
  }

  const packet = {
    async preflight(
      actor: Actor,
      applicationId: string,
      opts: { includeLetter?: boolean } = {},
    ): Promise<PacketPreflight> {
      const ctx = await appContext(actor, applicationId);
      const items: PacketItem[] = [];
      const reasons: string[] = [];
      const check = await consistency.check(actor, applicationId);
      const blockerSubjects = new Set(
        check.findings.filter((f) => f.severity === 'blocker').map((f) => f.subject),
      );

      if (!ctx.resume) {
        items.push({
          kind: 'resume',
          label: 'Resume',
          state: 'missing',
          detail: 'There is no resume for this application. Create one from your master resume.',
        });
        reasons.push('No resume.');
      } else {
        const st = await docApprovalState(ctx.resume);
        const detail =
          st === 'approved'
            ? 'Approved version is current.'
            : st === 'changed'
              ? 'Edited after approval. Approve it again.'
              : 'Not approved yet.';
        items.push({ kind: 'resume', label: ctx.resume.title, state: st, detail, documentId: ctx.resume.id });
        if (st !== 'approved') reasons.push(`Resume: ${detail}`);
      }

      const letterDoc = await loadLetterDoc(actor, ctx);
      const hasLetter =
        !!letterDoc && letterDoc.content.kind === 'letter' && letterText(letterDoc.content).trim().length > 0;
      const includeLetter = opts.includeLetter ?? hasLetter;
      if (includeLetter && letterDoc) {
        const st = await docApprovalState(letterDoc);
        const a = await letterAnalysis(actor, ctx, letterDoc);
        let state: ArtifactState = st;
        let detail =
          st === 'approved'
            ? 'Approved version is current.'
            : st === 'changed'
              ? 'Edited after approval. Approve it again.'
              : 'Not approved yet.';
        if (st === 'approved' && (a?.reasons.length ?? 0) > 0) {
          state = 'stale';
          detail = a!.reasons.join(' ');
        } else if (blockerSubjects.has('Cover letter')) {
          state = 'inconsistent';
          detail = 'Resolve the findings below.';
        }
        items.push({ kind: 'letter', label: letterDoc.title, state, detail, documentId: letterDoc.id });
        if (state !== 'approved') reasons.push(`Cover letter: ${detail}`);
      }

      const qs = await qa.list(actor, applicationId);
      for (const q of qs) {
        const label = `Question ${q.order + 1}`;
        if (!q.includeInPacket) {
          items.push({
            kind: 'answer',
            label,
            state: 'skipped',
            detail: 'Left out of the packet.',
            questionId: q.id,
          });
          continue;
        }
        const ans = q.answer;
        if (!ans || ans.value === null || ans.value === '') {
          if (q.required) {
            items.push({
              kind: 'answer',
              label,
              state: 'unanswered',
              detail: 'Required and unanswered.',
              questionId: q.id,
            });
            reasons.push(`${label}: required and unanswered.`);
          } else {
            items.push({
              kind: 'answer',
              label,
              state: 'skipped',
              detail: 'Optional and unanswered, left out.',
              questionId: q.id,
            });
          }
          continue;
        }
        let state: ArtifactState;
        let detail: string;
        if (ans.status === 'invalid') {
          state = 'invalid';
          detail = ans.validation.errors[0]?.message ?? 'Breaks the question limits.';
        } else if (ans.stale && ans.storedStatus === 'approved') {
          state = 'stale';
          detail = 'Resume, job or evidence changed since approval.';
        } else if (ans.storedStatus === 'needs_confirmation') {
          state = 'needs_confirmation';
          detail = 'Confirm this answer.';
        } else if (ans.storedStatus !== 'approved') {
          state = 'unapproved';
          detail = 'Not approved yet.';
        } else if (blockerSubjects.has(`Answer ${q.order + 1}`)) {
          state = 'inconsistent';
          detail = 'Contradicts the resume or letter.';
        } else {
          state = 'approved';
          detail = 'Approved.';
        }
        items.push({ kind: 'answer', label, state, detail, questionId: q.id });
        if (state !== 'approved') reasons.push(`${label}: ${detail}`);
      }
      for (const f of check.findings.filter((x) => x.severity === 'blocker'))
        reasons.push(`${f.subject ?? 'Check'}: ${f.message}`);
      const unique = [...new Set(reasons)];
      return {
        applicationId,
        items,
        findings: check.findings,
        blocked: unique.length > 0,
        reasons: unique,
        includeLetter,
      };
    },

    /**
     * Builds the employer-facing ZIP from the exact approved versions. Refused (policy_blocked with the preflight)
     * when anything is unapproved, stale or inconsistent. The manifest stays in the database, never in the ZIP.
     */
    async build(
      actor: Actor,
      applicationId: string,
      opts: { includeLetter?: boolean; combinedPdf?: boolean } = {},
    ) {
      requireWriteOrScope(actor, 'export:final');
      const pre = await packet.preflight(actor, applicationId, opts);
      if (pre.blocked)
        throw new DomainError(
          'policy_blocked',
          'The packet is blocked until every included item is approved and consistent.',
          {
            items: pre.items,
            findings: pre.findings,
            reasons: pre.reasons,
          },
        );
      const ctx = await appContext(actor, applicationId);
      const company = ctx.view.job.company || undefined;
      const role = ctx.view.job.title || undefined;
      const files: Array<{ name: string; data: Uint8Array; kind: string }> = [];
      const manifestFiles: Array<Record<string, unknown>> = [];

      const addDocument = async (docId: string, kind: 'resume' | 'letter') => {
        const doc = await deps.documents.get(actor, docId);
        for (const format of ['pdf', 'docx'] as const) {
          const out = await deps.documents.export(actor, docId, { format, final: true, company, role });
          const dl = await deps.documents.downloadArtifact(actor, out.artifact.id);
          files.push({ name: out.artifact.filename, data: dl.bytes, kind });
          manifestFiles.push({
            file: out.artifact.filename,
            kind,
            format,
            documentId: docId,
            versionId: doc.approvedVersionId,
            contentHash: doc.draftHash,
            sha256: out.artifact.checksum,
          });
        }
      };
      if (ctx.resume) await addDocument(ctx.resume.id, 'resume');
      const letterItem = pre.items.find((i) => i.kind === 'letter');
      if (letterItem?.documentId) await addDocument(letterItem.documentId, 'letter');

      // Optional: resume then letter in one PDF, made from the same approved PDFs that are in the ZIP.
      if (opts.combinedPdf) {
        const resumePdf = files.find((f) => f.kind === 'resume' && f.name.endsWith('.pdf'));
        const letterPdf = files.find((f) => f.kind === 'letter' && f.name.endsWith('.pdf'));
        if (!resumePdf || !letterPdf)
          throw new DomainError(
            'policy_blocked',
            'A combined PDF needs both an approved resume and an approved letter.',
          );
        const merged = await mergePdfs(
          [resumePdf.data, letterPdf.data],
          `${ctx.candidate.displayName} application`,
        );
        const name = artifactFilename({
          candidateName: ctx.candidate.displayName,
          company,
          role,
          kind: 'Application',
          version: 1,
          ext: 'pdf',
        });
        files.push({ name, data: merged.bytes, kind: 'combined' });
        manifestFiles.push({ file: name, kind: 'combined', format: 'pdf', sha256: sha256(merged.bytes) });
      }

      const qs = await qa.list(actor, applicationId);
      const included = qs.filter(
        (q) => q.includeInPacket && q.answer && q.answer.value !== null && q.answer.value !== '',
      );
      const answersManifest: Array<Record<string, unknown>> = [];
      if (included.length > 0) {
        const items = included.map((q, i) => ({
          number: i + 1,
          question: q.originalText,
          answer: formatAnswerValue(q.answer!.value, q.options),
        }));
        const txt = answersPlainText(items);
        const md = `# Application answers\n\n${answersMarkdown(items)}`;
        assertEmployerSafe(txt, 'The answers file');
        const base = { candidateName: ctx.candidate.displayName, company, role, kind: 'answers', version: 1 };
        for (const [ext, body] of [
          ['txt', txt],
          ['md', md],
        ] as const) {
          const name = artifactFilename({ ...base, ext });
          const data = new TextEncoder().encode(body);
          files.push({ name, data, kind: 'answers' });
          manifestFiles.push({ file: name, kind: 'answers', format: ext, sha256: sha256(data) });
        }
        for (const q of included)
          answersManifest.push({
            questionId: q.id,
            revision: q.answer!.revision,
            hash: sha256(JSON.stringify(q.answer!.value)),
          });
      }

      const [m] = await db
        .select({ n: max(applicationPackets.version) })
        .from(applicationPackets)
        .where(eq(applicationPackets.applicationId, ctx.app.id));
      const version = (m?.n ?? 0) + 1;
      const zipName = artifactFilename({
        candidateName: ctx.candidate.displayName,
        company,
        role,
        kind: 'packet',
        version,
        ext: 'zip',
      });
      const zip = createZip(files.map((f) => ({ name: f.name, data: f.data })));
      const id = crypto.randomUUID();
      const key = `${storageKeys.candidatePrefix(ctx.app.workspaceId, ctx.app.candidateId)}packets/${id}.zip`;
      await deps.storage.put(key, zip);
      const manifest = {
        builtAt: now().toISOString(),
        applicationId: ctx.app.id,
        jobSnapshotId: ctx.view.snapshot.id,
        files: manifestFiles,
        answers: answersManifest,
        consistency: { findings: pre.findings.length, blockers: 0 },
      };
      const [row] = await db
        .insert(applicationPackets)
        .values({
          id,
          workspaceId: ctx.app.workspaceId,
          candidateId: ctx.app.candidateId,
          applicationId: ctx.app.id,
          version,
          filename: zipName,
          storageKey: key,
          checksum: sha256(zip),
          sizeBytes: zip.length,
          manifest,
        })
        .returning();
      // Preparing a packet moves an early-stage application to "ready". It never submits anything.
      if (['saved', 'analyzing', 'drafting'].includes(ctx.app.status)) {
        await deps.jobs.setApplicationStatus(actor, ctx.app.id, {
          status: 'ready',
          revision: ctx.app.revision,
        });
      }
      await audit(db, actor, 'packet.build', { type: 'application', id: ctx.app.id }, 'ok', {
        packetId: id,
        version,
        files: files.length,
      });
      return { packet: toPacketView(row!), bytes: zip };
    },

    async list(actor: Actor, applicationId: string) {
      const app = await deps.jobs.getApplication(actor, applicationId);
      const rows = await db
        .select()
        .from(applicationPackets)
        .where(eq(applicationPackets.applicationId, app.id))
        .orderBy(desc(applicationPackets.version));
      return rows.map(toPacketView);
    },

    async download(actor: Actor, packetId: string) {
      if (!z.uuid().safeParse(packetId).success) throw new DomainError('not_found', 'Packet not found.');
      const [row] = await db
        .select()
        .from(applicationPackets)
        .where(
          and(eq(applicationPackets.id, packetId), eq(applicationPackets.workspaceId, actor.workspaceId)),
        );
      if (!row || !candidateInScope(actor, row.candidateId))
        throw new DomainError('not_found', 'Packet not found.');
      return {
        packet: toPacketView(row),
        manifest: row.manifest,
        bytes: await deps.storage.get(row.storageKey),
      };
    },
  };

  const toPacketView = (r: typeof applicationPackets.$inferSelect) => ({
    id: r.id,
    applicationId: r.applicationId,
    version: r.version,
    filename: r.filename,
    sizeBytes: r.sizeBytes,
    checksum: r.checksum,
    createdAt: r.createdAt.toISOString(),
  });

  // ───────────────────────────── tracker ─────────────────────────────

  const tracker = {
    async get(actor: Actor, applicationId: string) {
      const app = await deps.jobs.getApplication(actor, applicationId);
      const events = await db
        .select({ at: auditEvents.at, meta: auditEvents.meta })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.workspaceId, actor.workspaceId),
            eq(auditEvents.action, 'application.status'),
            eq(auditEvents.targetId, app.id),
          ),
        )
        .orderBy(asc(auditEvents.at));
      return {
        status: app.status,
        appliedAt: app.appliedAt ? app.appliedAt.toISOString() : null,
        revision: app.revision,
        /** What was sent, newest first: frozen when the user marked the application applied. */
        submissions: await listSubmissions(db, actor, app),
        history: [
          { status: 'saved', at: app.createdAt.toISOString() },
          ...events.map((e) => ({
            status: String((e.meta as { status?: string }).status ?? ''),
            at: e.at.toISOString(),
          })),
        ],
      };
    },

    /** Only the signed-in user can say the application was sent. Nothing is ever submitted automatically. */
    async markApplied(
      actor: Actor,
      applicationId: string,
      input: {
        confirm: boolean /** YYYY-MM-DD, when they sent it; today when absent. */;
        appliedOn?: string;
      },
    ) {
      requireUserOrScope(actor, 'approve');
      if (input.confirm !== true)
        throw new DomainError('validation_failed', 'Confirm that you submitted this application yourself.');
      const appliedAt = input.appliedOn === undefined ? undefined : appliedOnDate(input.appliedOn);
      const app = await deps.jobs.getApplication(actor, applicationId);
      // Already further along (a recruiter called, an interview...): record the date, keep the status.
      if (PRE_APPLY.has(app.status))
        await deps.jobs.setApplicationStatus(actor, app.id, { status: 'applied', revision: app.revision });
      const moved = await deps.jobs.getApplication(actor, applicationId);
      if (appliedAt || !moved.appliedAt)
        await deps.jobs.setAppliedAt(actor, app.id, appliedAt ?? moved.appliedAt ?? new Date());
      const applied = await deps.jobs.getApplication(actor, applicationId);
      // Same documents the packet uses: the application's own, or the master resume when it has none.
      const ctx = await appContext(actor, applicationId);
      const docs: Array<{ id: string; kind: string }> = [];
      if (ctx.resume) docs.push({ id: ctx.resume.id, kind: 'resume' });
      if (ctx.letterRef) docs.push({ id: ctx.letterRef.id, kind: 'letter' });
      await recordSubmission(db, actor, applied, {
        documents: docs,
        load: (id) => deps.documents.get(actor, id),
        questions: await qa.list(actor, applicationId),
      });
      return tracker.get(actor, applicationId);
    },

    async setStatus(actor: Actor, applicationId: string, status: string) {
      requireWriteOrScope(actor, 'applications:write');
      if (status === 'applied')
        throw new DomainError(
          'policy_blocked',
          'Use "Mark as applied" and confirm that you submitted it yourself.',
        );
      const app = await deps.jobs.getApplication(actor, applicationId);
      await deps.jobs.setApplicationStatus(actor, app.id, {
        status: status as never,
        revision: app.revision,
      });
      return tracker.get(actor, applicationId);
    },
  };

  return { letter, questions: qa, bank, consistency, packet, tracker };
}

export type CopilotService = ReturnType<typeof createCopilotService>;
