/**
 * Interview simulator: a text practice interview for ONE application. A deterministic planner picks what to probe
 * (weak points first); the model only phrases each question, checks one answer against the candidate's confirmed
 * claims and writes the debrief prose. The host verifies claim ids, grounds the STAR rewrite, computes statuses and
 * never confirms a fact: statements the candidate made that no claim supports can be offered as PROPOSED claims.
 *
 * Model calls: start = 1 (first question); each answered turn = at most 2 (evaluate, next question); end = 1 (debrief).
 * The budget is checked before every call. No provider => the session cannot start (nothing is persisted).
 */
import {
  type AdapterOptions,
  getOperationContract,
  type InterviewDebriefOutput,
  type InterviewEvaluateOutput,
  type InterviewQuestionOutput,
  ProviderError,
} from '@resume-studio/ai';
import { claimSupports, type Db, evidenceClaims, interviewSessions, interviewTurns } from '@resume-studio/db';
import { listBlocks } from '@resume-studio/documents';
import {
  DomainError,
  isModelTaskPending,
  pendingTaskIds as pendingTaskIds_,
  untrustedBlock,
} from '@resume-studio/domain';
import {
  INTERVIEW_LENGTH,
  type InterviewFocus,
  type InterviewPlan,
  type PlannerClaim,
  type ProbeTarget,
  planInterview,
} from '@resume-studio/intelligence';
import { redactSecrets } from '@resume-studio/security';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { type Actor, requireWrite, requireWriteOrScope } from './actor';
import {
  type AdvisorClaim,
  type AdvisorContext,
  type AdvisorQuestion,
  buildAdvisorContext,
} from './advisor-context';
import { audit } from './audit';
import type { CopilotService } from './copilot';
import type { DocumentService } from './documents';
import type { EvidenceService } from './evidence';
import { slugKey } from './evidence-extract';
import {
  aggregateDebrief,
  type DebriefAggregate,
  fallbackPractice,
  type GuardClaim,
  guardEvaluation,
  type QuestionStatus,
  type StoredEvaluation,
} from './interview-guards';
import type { JobService } from './jobs';
import { operationKey } from './model-tasks';
import type { ProviderService } from './providers';
import { assemblePrompt } from './run-plan';

export const INTERVIEW_LANGUAGES = ['en', 'fr'] as const;
export type InterviewLanguage = (typeof INTERVIEW_LANGUAGES)[number];

const LANGUAGE_NAME: Record<InterviewLanguage, string> = {
  en: 'English',
  fr: 'French (Français)',
};

export const InterviewStartInput = z.object({
  language: z.enum(INTERVIEW_LANGUAGES),
  length: z.number().int().min(INTERVIEW_LENGTH.min).max(INTERVIEW_LENGTH.max).optional(),
  focus: z.enum(['mixed', 'weak_points', 'technical', 'behavioural']).optional(),
  providerId: z.uuid().optional(),
});

export const InterviewAnswerInput = z.object({
  answer: z.string().trim().min(1).max(6_000),
  providerId: z.uuid().optional(),
});

export const InterviewEndInput = z.object({
  abandon: z.boolean().optional(),
  providerId: z.uuid().optional(),
});

export const InterviewProposeFactsInput = z.object({
  items: z
    .array(z.object({ position: z.number().int().min(1).max(12), index: z.number().int().min(0).max(20) }))
    .min(1)
    .max(20),
});

type SessionRow = typeof interviewSessions.$inferSelect;
type TurnRow = typeof interviewTurns.$inferSelect;

export interface InterviewTurnView {
  id: string;
  position: number;
  targetType: string;
  targetLabel: string;
  question: string;
  answer: string | null;
  evaluation: StoredEvaluation | null;
  status: QuestionStatus | null;
  answeredAt: string | null;
}

export interface InterviewDebrief extends DebriefAggregate {
  generatedAt: string;
  summary: string | null;
  recurringGaps: string[];
  practice: Array<{ position: number; suggestion: string }>;
  /** Why the written part is missing or generic (budget, provider). */
  note: string | null;
}

export interface InterviewSessionView {
  id: string;
  applicationId: string;
  candidateId: string;
  language: InterviewLanguage;
  focus: InterviewFocus;
  plannedLength: number;
  status: 'active' | 'completed' | 'abandoned';
  provider: string | null;
  createdAt: string;
  endedAt: string | null;
  /** Sensitive topics the simulator did not practise ("answer this yourself"). */
  skipped: Array<{ id: string; kind: string; note: string }>;
  turns: InterviewTurnView[];
  /** The question waiting for an answer, if any. */
  pending: InterviewTurnView | null;
  /** True when every planned question has been answered. */
  allAnswered: boolean;
  debrief:
    | (InterviewDebrief & {
        /** Things the candidate said that no claim supports: they can be proposed (never auto-confirmed). */
        factsToAdd: Array<{
          position: number;
          index: number;
          statement: string;
          proposedClaimId: string | null;
        }>;
      })
    | null;
}

export interface InterviewDeps {
  db: Db;
  jobs: JobService;
  evidence: EvidenceService;
  documents: DocumentService;
  copilot: CopilotService;
  providers: Pick<ProviderService, 'resolveForTask' | 'modelAdapterFor' | 'taskStore'>;
  /** Test seam: supplies the language model instead of the vendor SDK. */
  adapterOptions?: AdapterOptions;
  now?: () => Date;
}

const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

const limitText = (q: {
  limits?: { maxChars?: number | null; maxWords?: number | null; minChars?: number | null } | null;
}) => {
  const l = q.limits;
  if (!l) return null;
  const s = [
    l.maxChars ? `at most ${l.maxChars} characters` : '',
    l.maxWords ? `at most ${l.maxWords} words` : '',
    l.minChars ? `at least ${l.minChars} characters` : '',
  ]
    .filter(Boolean)
    .join(', ');
  return s || null;
};

export function createInterviewSessionService(deps: InterviewDeps) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const inFlight = new Set<string>();

  // ───────────── data gathering (candidate- and application-scoped through the existing services) ─────────────

  async function gather(actor: Actor, applicationId: string) {
    const app = await deps.jobs.getApplication(actor, applicationId);
    const view = await deps.jobs.get(
      actor,
      app.jobId,
      app.jobSnapshotId ? { snapshotId: app.jobSnapshotId } : {},
    );
    let matches = await deps.jobs.getMatches(actor, applicationId);
    if (!matches.ran && matches.items.length > 0) {
      await deps.jobs.matchApplication(actor, applicationId);
      matches = await deps.jobs.getMatches(actor, applicationId);
    }
    const usable = (await deps.jobs.candidateContext(actor, applicationId, { limit: 300 })).claims;
    const usableIds = new Set(usable.map((c) => c.id));
    const [confirmedRows, proposedRows] = await Promise.all([
      deps.evidence.listClaims(actor, app.candidateId, { status: 'confirmed', limit: 500 }),
      deps.evidence.listClaims(actor, app.candidateId, { status: 'proposed', limit: 60 }),
    ]);
    const rowById = new Map([...confirmedRows.items, ...proposedRows.items].map((c) => [c.id, c]));
    const supportOf = (id: string) => {
      const s = rowById.get(id)?.supports.find((x) => x.sourceKind) ?? rowById.get(id)?.supports[0];
      return {
        sourceKind: s?.sourceKind ?? null,
        sourceTitle: s?.sourceTitle ?? null,
        excerpt: s?.excerpt ?? null,
      };
    };
    const claims: AdvisorClaim[] = [
      ...usable.map((c) => ({
        id: c.id,
        entityLabel: c.entityLabel,
        predicate: c.predicate,
        valueText: c.valueText,
        confirmed: true,
        ...supportOf(c.id),
      })),
      ...proposedRows.items
        .filter((c) => !usableIds.has(c.id))
        .map((c) => ({
          id: c.id,
          entityLabel: c.entityLabel,
          predicate: c.predicate,
          valueText: c.valueText,
          confirmed: false,
          ...supportOf(c.id),
        })),
    ];

    const questionViews = await deps.copilot.questions.list(actor, applicationId);
    const questions: AdvisorQuestion[] = questionViews.map((q) => ({
      id: q.id,
      position: q.order,
      text: q.originalText,
      type: q.type,
      required: q.required,
      limit: limitText(q),
      sensitive: !q.modelDraftable,
      answerStatus: q.answer?.status ?? 'unanswered',
      answerPreview: null,
    }));

    // Application resume when present, else the master resume: read-only context, no edits offered here.
    const docs = await deps.documents.list(actor, { applicationId });
    let resumeRef = docs.find((d) => d.kind === 'resume');
    if (!resumeRef) {
      const all = await deps.documents.list(actor, { candidateId: app.candidateId });
      resumeRef = all.find((d) => d.kind === 'resume' && d.isMaster);
    }
    const resume = resumeRef ? await deps.documents.get(actor, resumeRef.id) : null;
    const resumeBlocks =
      resume && resume.content.kind === 'resume'
        ? listBlocks(resume.content)
            .filter((b) => b.block.text.trim())
            .map((b, i) => ({ ref: `b${i + 1}`, kind: b.block.kind, text: b.block.text, locked: true }))
        : [];

    const context: AdvisorContext = buildAdvisorContext({
      job: { title: view.job.title, company: view.job.company, postingText: view.snapshot.normalizedText },
      requirements: matches.items.map(({ requirement, match }) => ({
        id: requirement.id,
        phrase: requirement.phrase,
        priority: requirement.priority,
        weight: requirement.weight,
        grade: match?.grade ?? 'unknown',
        rationale: match?.rationale ?? '',
      })),
      matchesRan: matches.ran,
      claims,
      research: view.companyResearch.map(
        (r) => `${r.sourceType}: ${r.pageTitle ? `${r.pageTitle}. ` : ''}${r.excerpt}`,
      ),
      questions,
      resume: resume ? { title: resume.title, editable: false, blocks: resumeBlocks } : null,
      letterText: null,
      history: '',
    });

    const plannerClaims: PlannerClaim[] = confirmedRows.items.map((c) => ({
      id: c.id,
      entityKey: c.entityKey,
      entityLabel: c.entityLabel,
      predicate: c.predicate,
      value: (c.value ?? {}) as Record<string, unknown>,
      valueText: c.valueText,
      conflictWith: c.conflictWith,
    }));
    const t = now();
    const plan = (opts: { length?: number; focus?: InterviewFocus }): InterviewPlan =>
      planInterview({
        jobTitle: view.job.title,
        company: view.job.company,
        requirements: matches.items.map(({ requirement, match }) => ({
          id: requirement.id,
          phrase: requirement.phrase,
          priority: requirement.priority as 'must' | 'preferred' | 'other',
          type: requirement.type,
          grade: match?.grade ?? 'unknown',
          evidenceClaimIds: (match?.evidence ?? []).map((e) => e.claimId),
        })),
        claims: plannerClaims,
        questions: questionViews.map((q) => ({
          id: q.id,
          text: q.originalText,
          sensitive: !q.modelDraftable,
        })),
        length: opts.length,
        focus: opts.focus,
        asOf: { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1 },
      });
    return {
      app,
      job: view.job,
      context,
      plan,
      /** Confirmed, usable claims of THIS candidate: the only ids an evaluation may cite. */
      usable: new Map<string, GuardClaim>(
        usable.map((c) => [c.id, { id: c.id, entityLabel: c.entityLabel, valueText: c.valueText }]),
      ),
    };
  }
  type Gathered = Awaited<ReturnType<typeof gather>>;

  const sections = (ctx: AdvisorContext, names: string[]) =>
    ctx.blocks.filter((_, i) => names.includes(ctx.sections[i]!));
  /** Internal requirement ids are stripped from the interviewer's context so it cannot echo them. */
  const stripIds = (blocks: string[]) => blocks.map((b) => b.replace(/\[[0-9a-f]{8}-[0-9a-f-]{27}\] /g, ''));

  // ───────────── provider and model calls ─────────────

  async function resolveProvider(actor: Actor, providerId?: string) {
    const provider = await deps.providers
      .resolveForTask(actor.workspaceId, 'interview', providerId)
      .catch((e) => {
        if (e instanceof DomainError && e.code === 'unavailable')
          throw new DomainError(
            'unavailable',
            'No AI provider is configured, so the interview simulator cannot run. Add a provider in Settings first.',
          );
        throw e;
      });
    if (!provider.enabled)
      throw new DomainError('policy_blocked', 'The default AI provider is disabled. Enable it in Settings.');
    if (!provider.dataConsent)
      throw new DomainError(
        'policy_blocked',
        'Data sharing is not enabled for the AI provider. Turn it on in Settings so the interviewer can read your confirmed facts and this job.',
      );
    return provider;
  }
  type Provider = Awaited<ReturnType<typeof resolveProvider>>;

  async function callModel<T>(
    actor: Actor,
    provider: Provider,
    operation: string,
    request: string,
    blocks: string[],
  ): Promise<{ value: T; label: string }> {
    const contract = getOperationContract(operation);
    if (!contract) throw new DomainError('internal', `Unknown operation ${operation}.`);
    const prompt = assemblePrompt({ contract, request, skills: [] });
    const adapter = deps.providers.modelAdapterFor(provider, {
      workspaceId: actor.workspaceId,
      source: 'interview',
      adapterOptions: deps.adapterOptions,
    });
    try {
      const r = await adapter.generateStructured(
        {
          system: prompt.system,
          prompt: [prompt.prompt, ...blocks].join('\n\n'),
          task: { contract: `${contract.operation}@${contract.version}`, purpose: contract.title },
        },
        contract.outputSchema as z.ZodType<T>,
      );
      const label = provider.kind === 'api' ? `${provider.label} · ${adapter.model}` : provider.label;
      return { value: r.value, label };
    } catch (e) {
      if (e instanceof ProviderError)
        throw new DomainError('provider_error', `The provider could not answer: ${e.message}`);
      throw e;
    }
  }

  const languageLine = (lang: InterviewLanguage) =>
    `Interview language: ${LANGUAGE_NAME[lang]}. Write every user-facing field in this language.`;

  async function askQuestion(
    actor: Actor,
    provider: Provider,
    g: Gathered,
    lang: InterviewLanguage,
    target: ProbeTarget,
    index: number,
    total: number,
    asked: string[],
  ) {
    const request = [
      languageLine(lang),
      `Question ${index + 1} of ${total}.${index === 0 ? ' This is the first question: you may open with a one-line greeting.' : ''}`,
      `Probe target type: ${target.type}`,
      `Topic: ${target.label}`,
      `Facts for you: ${target.detail}`,
      asked.length
        ? `Questions already asked (do not repeat):\n${asked.map((q, i) => `${i + 1}. ${clip(q, 200)}`).join('\n')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n');
    const r = await callModel<InterviewQuestionOutput>(
      actor,
      provider,
      'interview_question',
      request,
      stripIds(sections(g.context, ['job_posting', 'company_research'])),
    );
    return { question: redactSecrets(r.value.question.trim()), label: r.label };
  }

  // ───────────── views ─────────────

  const toTurnView = (t: TurnRow): InterviewTurnView => {
    const evaluation = (t.evaluation ?? null) as StoredEvaluation | null;
    return {
      id: t.id,
      position: t.position,
      targetType: t.targetType,
      targetLabel: t.targetLabel,
      question: t.question,
      answer: t.answer,
      evaluation,
      status: evaluation
        ? aggregateDebrief([
            { position: t.position, targetType: t.targetType, targetLabel: t.targetLabel, evaluation },
          ]).questions[0]!.status
        : null,
      answeredAt: t.answeredAt?.toISOString() ?? null,
    };
  };

  async function loadSession(actor: Actor, id: string): Promise<SessionRow> {
    const [row] = await db
      .select()
      .from(interviewSessions)
      .where(and(eq(interviewSessions.id, id), eq(interviewSessions.workspaceId, actor.workspaceId)));
    if (!row) throw new DomainError('not_found', 'Interview session not found.');
    // Scope check through the application: out-of-scope candidates are indistinguishable from missing.
    await deps.jobs.getApplication(actor, row.applicationId);
    return row;
  }

  const turnsOf = (sessionId: string) =>
    db
      .select()
      .from(interviewTurns)
      .where(eq(interviewTurns.sessionId, sessionId))
      .orderBy(asc(interviewTurns.position));

  async function view(row: SessionRow, turns?: TurnRow[]): Promise<InterviewSessionView> {
    const rows = turns ?? (await turnsOf(row.id));
    const plan = row.plan as InterviewPlan;
    const views = rows.map(toTurnView);
    const pending = views.find((t) => t.answer === null) ?? null;
    const debrief = row.debrief as InterviewDebrief | null;
    const factsToAdd = debrief
      ? rows.flatMap((t) =>
          ((t.evaluation as StoredEvaluation | null)?.unsupported ?? []).flatMap((u, index) =>
            u.issue === 'not_in_evidence'
              ? [
                  {
                    position: t.position,
                    index,
                    statement: u.statement,
                    proposedClaimId: u.proposedClaimId ?? null,
                  },
                ]
              : [],
          ),
        )
      : [];
    return {
      id: row.id,
      applicationId: row.applicationId,
      candidateId: row.candidateId,
      language: row.language,
      focus: row.focus,
      plannedLength: row.plannedLength,
      status: row.status,
      provider: row.provider,
      createdAt: row.createdAt.toISOString(),
      endedAt: row.endedAt?.toISOString() ?? null,
      skipped: plan.skipped.map((s) => ({ id: s.id, kind: s.kind, note: s.note })),
      turns: views,
      pending,
      allAnswered: !pending && views.length >= plan.targets.length,
      debrief: debrief ? { ...debrief, factsToAdd } : null,
    };
  }

  async function guardBusy<T>(key: string, fn: () => Promise<T>): Promise<T> {
    if (inFlight.has(key))
      throw new DomainError('conflict', 'Wait for the interviewer to finish before sending another request.');
    inFlight.add(key);
    try {
      return await fn();
    } finally {
      inFlight.delete(key);
    }
  }

  /** Asks the next planned question and stores it. Returns null when the plan is exhausted. */
  async function appendNext(actor: Actor, row: SessionRow, provider: Provider, g: Gathered) {
    const plan = row.plan as InterviewPlan;
    const existing = await turnsOf(row.id);
    const next = plan.targets[existing.length];
    if (!next) return null;
    return deps.providers.taskStore.runOperation(
      {
        actor,
        candidateId: row.candidateId,
        key: `interview.next:${row.id}:${existing.length + 1}`,
        feature: 'interview.next',
        origin: { kind: 'operation', name: 'interview.next', args: { sessionId: row.id } },
      },
      async () => {
        const asked = await askQuestion(
          actor,
          provider,
          g,
          row.language,
          next,
          existing.length,
          plan.targets.length,
          existing.map((t) => t.question),
        );
        const [turn] = await db
          .insert(interviewTurns)
          .values({
            workspaceId: row.workspaceId,
            candidateId: row.candidateId,
            sessionId: row.id,
            position: existing.length + 1,
            targetKey: next.key,
            targetType: next.type,
            targetLabel: next.label,
            question: asked.question,
          })
          .returning();
        return toTurnView(turn!);
      },
    );
  }

  const errorText = (e: unknown) =>
    e instanceof DomainError ? e.message : 'The next question could not be created.';

  return {
    /** Sessions for one application plus whether a provider is ready (the UI disables Start otherwise). */
    async list(actor: Actor, applicationId: string) {
      const app = await deps.jobs.getApplication(actor, applicationId);
      const rows = await db
        .select()
        .from(interviewSessions)
        .where(
          and(
            eq(interviewSessions.applicationId, applicationId),
            eq(interviewSessions.workspaceId, actor.workspaceId),
          ),
        )
        .orderBy(desc(interviewSessions.createdAt));
      const turns = rows.length
        ? await db
            .select({ sessionId: interviewTurns.sessionId, answer: interviewTurns.answer })
            .from(interviewTurns)
            .where(
              inArray(
                interviewTurns.sessionId,
                rows.map((r) => r.id),
              ),
            )
        : [];
      const provider = await deps.providers.resolveForTask(actor.workspaceId, 'interview').then(
        (p) => ({ ready: p.enabled && p.dataConsent, label: p.label as string | null, kind: p.kind }),
        () => ({ ready: false, label: null as string | null, kind: 'api' as 'api' | 'external_agent' }),
      );
      return {
        candidateId: app.candidateId,
        provider,
        items: rows.map((r) => ({
          id: r.id,
          language: r.language,
          focus: r.focus,
          status: r.status,
          plannedLength: r.plannedLength,
          answered: turns.filter((t) => t.sessionId === r.id && t.answer !== null).length,
          createdAt: r.createdAt.toISOString(),
          endedAt: r.endedAt?.toISOString() ?? null,
        })),
      };
    },

    async get(actor: Actor, sessionId: string): Promise<InterviewSessionView> {
      return view(await loadSession(actor, sessionId));
    },

    /** Plans the interview, asks the first question and stores the session. Fails (nothing stored) without a provider. */
    async start(actor: Actor, applicationId: string, input: z.input<typeof InterviewStartInput>) {
      requireWrite(actor);
      const data = InterviewStartInput.parse(input);
      const app = await deps.jobs.getApplication(actor, applicationId);
      const provider = await resolveProvider(actor, data.providerId);
      return deps.providers.taskStore.runOperation(
        {
          actor,
          candidateId: app.candidateId,
          key: operationKey('interview.start', [applicationId], data),
          feature: 'interview.start',
          origin: { kind: 'operation', name: 'interview.start', args: { applicationId, input: data } },
        },
        () =>
          guardBusy(`app:${applicationId}`, async () => {
            const g = await gather(actor, applicationId);
            if (g.usable.size === 0)
              throw new DomainError(
                'policy_blocked',
                'There are no confirmed facts for this candidate yet. Confirm some evidence first so answers can be checked against it.',
              );
            const plan = g.plan({ length: data.length, focus: data.focus });
            const first = plan.targets[0]!;
            const asked = await askQuestion(
              actor,
              provider,
              g,
              data.language,
              first,
              0,
              plan.targets.length,
              [],
            );
            const row = await db.transaction(async (tx) => {
              // A new practice session replaces any unfinished one; the old one stays readable as abandoned.
              await tx
                .update(interviewSessions)
                .set({ status: 'abandoned', endedAt: now(), updatedAt: now() })
                .where(
                  and(
                    eq(interviewSessions.applicationId, applicationId),
                    eq(interviewSessions.status, 'active'),
                  ),
                );
              const [s] = await tx
                .insert(interviewSessions)
                .values({
                  workspaceId: actor.workspaceId,
                  candidateId: app.candidateId,
                  applicationId,
                  language: data.language,
                  focus: data.focus ?? 'mixed',
                  plannedLength: plan.targets.length,
                  plan,
                  provider: asked.label,
                })
                .returning();
              await tx.insert(interviewTurns).values({
                workspaceId: actor.workspaceId,
                candidateId: app.candidateId,
                sessionId: s!.id,
                position: 1,
                targetKey: first.key,
                targetType: first.type,
                targetLabel: first.label,
                question: asked.question,
              });
              await audit(tx, actor, 'interview.start', { type: 'interview_session', id: s!.id }, 'ok', {
                language: data.language,
                length: plan.targets.length,
              });
              return s!;
            });
            return view(row);
          }),
      );
    },

    /** Evaluates the answer to the pending question, then asks the next one. Evaluation failure stores nothing. */
    async answer(actor: Actor, sessionId: string, input: z.input<typeof InterviewAnswerInput>) {
      requireWrite(actor);
      const data = InterviewAnswerInput.parse(input);
      const row = await loadSession(actor, sessionId);
      if (row.status !== 'active')
        throw new DomainError(
          'conflict',
          'This interview session has ended. Start a new one to practise again.',
        );
      return guardBusy(`session:${sessionId}`, async () => {
        const turns = await turnsOf(sessionId);
        const current = turns.find((t) => t.answer === null);
        if (!current) throw new DomainError('conflict', 'No question is waiting for an answer.');
        const provider = await resolveProvider(actor, data.providerId);
        // Evaluation is one replayable operation; the next question is another (see appendNext).
        return deps.providers.taskStore.runOperation(
          {
            actor,
            candidateId: row.candidateId,
            key: operationKey('interview.answer', [sessionId, current.position], data),
            feature: 'interview.answer',
            origin: { kind: 'operation', name: 'interview.answer', args: { sessionId, input: data } },
          },
          async () => {
            const g = await gather(actor, row.applicationId);
            const request = [
              languageLine(row.language),
              `Question ${current.position} of ${(row.plan as InterviewPlan).targets.length} asked by the interviewer: ${current.question}`,
              `Why it was asked: ${current.targetLabel}`,
              'Evaluate the candidate answer in the "candidate answer" block against the confirmed claims.',
            ].join('\n');
            const r = await callModel<InterviewEvaluateOutput>(
              actor,
              provider,
              'interview_evaluate',
              request,
              [
                ...sections(g.context, ['confirmed_claims', 'proposed_claims', 'job_posting', 'resume']),
                untrustedBlock('candidate answer', data.answer),
              ],
            );
            const evaluation = guardEvaluation(
              {
                ...r.value,
                tips: r.value.tips.map((t) => redactSecrets(t)),
              },
              data.answer,
              g.usable,
              [g.job.title, g.job.company].filter((x): x is string => !!x),
            );
            const [saved] = await db
              .update(interviewTurns)
              .set({ answer: data.answer, evaluation, answeredAt: now() })
              .where(eq(interviewTurns.id, current.id))
              .returning();
            await db
              .update(interviewSessions)
              .set({ updatedAt: now() })
              .where(eq(interviewSessions.id, sessionId));
            await audit(db, actor, 'interview.answer', { type: 'interview_session', id: sessionId }, 'ok', {
              position: current.position,
              rewriteDropped: evaluation.rewriteDropped,
            });
            let next: InterviewTurnView | null = null;
            let notice: string | null = null;
            let pendingTaskIds: string[] = [];
            try {
              next = await appendNext(actor, row, provider, g);
            } catch (e) {
              if (isModelTaskPending(e)) {
                // The answer is evaluated and saved; the next question waits for the external agent.
                pendingTaskIds = pendingTaskIds_(e);
                notice = 'Your answer is saved. The next question is waiting for your external agent.';
              } else
                notice = `The next question could not be created: ${errorText(e)} Your answer is saved. Try again.`;
            }
            const plan = row.plan as InterviewPlan;
            return {
              turn: toTurnView(saved!),
              next,
              notice,
              ...(pendingTaskIds.length > 0 && { pendingTaskIds }),
              done: !next && !notice && turns.length >= plan.targets.length,
            };
          },
        );
      });
    },

    /** Retry after a failed next-question call (no pending question, plan not exhausted). */
    async next(actor: Actor, sessionId: string, input: { providerId?: string } = {}) {
      requireWrite(actor);
      const row = await loadSession(actor, sessionId);
      if (row.status !== 'active') throw new DomainError('conflict', 'This interview session has ended.');
      return guardBusy(`session:${sessionId}`, async () => {
        const turns = await turnsOf(sessionId);
        if (turns.some((t) => t.answer === null))
          throw new DomainError('conflict', 'Answer the current question first.');
        const provider = await resolveProvider(actor, input.providerId);
        const g = await gather(actor, row.applicationId);
        const next = await appendNext(actor, row, provider, g);
        return { next, done: !next };
      });
    },

    /** Ends the session. Abandon (or nothing answered) stores no debrief and makes no model call. */
    async end(actor: Actor, sessionId: string, input: z.input<typeof InterviewEndInput> = {}) {
      requireWrite(actor);
      const data = InterviewEndInput.parse(input);
      const row = await loadSession(actor, sessionId);
      if (row.status !== 'active') return view(row);
      return guardBusy(`session:${sessionId}`, async () => {
        const turns = await turnsOf(sessionId);
        const answered = turns.filter((t) => t.evaluation);
        const finish = async (status: 'completed' | 'abandoned', debrief: InterviewDebrief | null) => {
          const [s] = await db
            .update(interviewSessions)
            .set({ status, debrief, endedAt: now(), updatedAt: now() })
            .where(eq(interviewSessions.id, sessionId))
            .returning();
          await audit(db, actor, `interview.${status === 'completed' ? 'end' : 'abandon'}`, {
            type: 'interview_session',
            id: sessionId,
          });
          return view(s!, turns);
        };
        if (data.abandon || answered.length === 0) return finish('abandoned', null);
        return deps.providers.taskStore.runOperation(
          {
            actor,
            candidateId: row.candidateId,
            key: `interview.end:${sessionId}`,
            feature: 'interview.end',
            origin: { kind: 'operation', name: 'interview.end', args: { sessionId, input: data } },
          },
          async () => {
            const agg = aggregateDebrief(
              turns.map((t) => ({
                position: t.position,
                targetType: t.targetType,
                targetLabel: t.targetLabel,
                evaluation: (t.evaluation ?? null) as StoredEvaluation | null,
              })),
            );
            let summary: string | null = null;
            let recurringGaps: string[] = [];
            let practice: Array<{ position: number; suggestion: string }> = [];
            let note: string | null = null;
            try {
              const provider = await resolveProvider(actor, data.providerId);
              const lines = agg.questions.map(
                (q) =>
                  `Question ${q.position} (${q.targetType}): ${clip(q.topic, 160)} - status ${q.status}; supported statements ${q.supported}; unsupported statements ${q.unsupported}; missing STAR parts: ${q.missing.join(', ') || 'none'}`,
              );
              const request = [
                languageLine(row.language),
                `Debrief of a practice interview with ${agg.questions.length} answered question${agg.questions.length === 1 ? '' : 's'} (${agg.counts.unanswered} unanswered). Questions are listed worst first.`,
                ...lines,
                agg.recurring.missingParts.length
                  ? `Repeated missing STAR parts: ${agg.recurring.missingParts.map((p) => `${p.part} (${p.count}x)`).join(', ')}`
                  : '',
              ]
                .filter(Boolean)
                .join('\n');
              const r = await callModel<InterviewDebriefOutput>(
                actor,
                provider,
                'interview_debrief',
                request,
                [],
              );
              const known = new Set(agg.questions.map((q) => q.position));
              summary = redactSecrets(r.value.summary);
              recurringGaps = r.value.recurringGaps.map((x) => redactSecrets(x));
              practice = r.value.practice
                .filter((p) => known.has(p.questionNumber))
                .map((p) => ({ position: p.questionNumber, suggestion: redactSecrets(p.suggestion) }));
            } catch (e) {
              if (!(e instanceof DomainError) || isModelTaskPending(e)) throw e;
              note = `The written debrief could not be produced (${e.message}) The statuses below are computed without a model.`;
              practice = fallbackPractice(agg);
            }
            return finish('completed', {
              ...agg,
              generatedAt: now().toISOString(),
              summary,
              recurringGaps,
              practice,
              note,
            });
          },
        );
      });
    },

    /**
     * Turns statements the candidate made that no claim supports into PROPOSED claims (never confirmed here). The
     * candidate confirms or rejects them in Evidence. Idempotent per statement.
     */
    async proposeFacts(actor: Actor, sessionId: string, input: z.input<typeof InterviewProposeFactsInput>) {
      requireWriteOrScope(actor, 'evidence:write');
      const data = InterviewProposeFactsInput.parse(input);
      const row = await loadSession(actor, sessionId);
      const turns = await turnsOf(sessionId);
      const created: Array<{ position: number; index: number; claimId: string }> = [];
      for (const item of data.items) {
        const turn = turns.find((t) => t.position === item.position);
        const ev = (turn?.evaluation ?? null) as StoredEvaluation | null;
        const u = ev?.unsupported[item.index];
        if (!turn || !ev || !u)
          throw new DomainError('not_found', 'That statement is not part of this session.');
        if (u.issue !== 'not_in_evidence')
          throw new DomainError(
            'policy_blocked',
            'Only statements that are simply missing from your profile can be proposed. Exaggerated or contradicting statements need a correction in Evidence.',
          );
        if (u.proposedClaimId) {
          created.push({ position: item.position, index: item.index, claimId: u.proposedClaimId });
          continue;
        }
        const text = clip(u.statement, 1_000);
        const claimId = await db.transaction(async (tx) => {
          const [dup] = await tx
            .select({ id: evidenceClaims.id })
            .from(evidenceClaims)
            .where(
              and(
                eq(evidenceClaims.candidateId, row.candidateId),
                eq(evidenceClaims.predicate, 'other'),
                eq(evidenceClaims.valueText, text),
                inArray(evidenceClaims.assertionStatus, ['proposed', 'confirmed']),
              ),
            );
          if (dup) return dup.id;
          const [c] = await tx
            .insert(evidenceClaims)
            .values({
              workspaceId: row.workspaceId,
              candidateId: row.candidateId,
              entityKey: `interview:${slugKey(text.slice(0, 60))}`,
              entityLabel: 'Said in practice interview',
              predicate: 'other',
              value: { text, origin: 'interview_practice', sessionId, position: item.position },
              valueText: text,
              assertionStatus: 'proposed',
              verification: 'unknown',
            })
            .returning({ id: evidenceClaims.id });
          await tx.insert(claimSupports).values({
            workspaceId: row.workspaceId,
            candidateId: row.candidateId,
            claimId: c!.id,
            spanId: null,
            relation: 'supports',
            excerpt: clip(turn.answer ?? text, 500),
            extractor: 'interview',
            extractorVersion: '1',
          });
          await audit(tx, actor, 'interview.propose_fact', { type: 'evidence_claim', id: c!.id }, 'ok', {
            sessionId,
          });
          return c!.id;
        });
        const nextEval: StoredEvaluation = {
          ...ev,
          unsupported: ev.unsupported.map((x, i) =>
            i === item.index ? { ...x, proposedClaimId: claimId } : x,
          ),
        };
        await db.update(interviewTurns).set({ evaluation: nextEval }).where(eq(interviewTurns.id, turn.id));
        turn.evaluation = nextEval;
        created.push({ position: item.position, index: item.index, claimId });
      }
      return { created };
    },
  };
}

export type InterviewSessionService = ReturnType<typeof createInterviewSessionService>;
