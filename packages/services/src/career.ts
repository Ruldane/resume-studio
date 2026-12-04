/**
 * Career tools (SPEC §17, M6): interview preparation and follow-up / thank-you drafts per application.
 *
 * - The model only proposes; the host decides what is stored. Every talking point must cite a confirmed claim of the
 *   application's own candidate; points citing unknown ids or failing the deterministic grounding check (numbers,
 *   names absent from the evidence, job or user text) are removed and reported.
 * - Output is stored as a draft note (`application_notes`). Nothing is ever sent, scheduled or posted; the UI only
 *   offers copy. No provider => `unavailable` with a notice, never a canned answer.
 */
import {
  type AdapterOptions,
  FollowUpDraftOutput,
  getOperationContract,
  InterviewPrepOutput,
  ProviderError,
} from '@resume-studio/ai';
import { applicationNotes, type Db } from '@resume-studio/db';
import { DomainError } from '@resume-studio/domain';
import { type CopilotFinding, groundingFindings } from '@resume-studio/intelligence';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { type Actor, candidateInScope, requireWrite } from './actor';
import { audit } from './audit';
import { loadCandidate } from './candidates';
import type { JobService } from './jobs';
import { operationKey } from './model-tasks';
import type { ProviderService } from './providers';
import { assemblePrompt } from './run-plan';
import { type RunSkillSource, selectPromptSkills } from './skills';

export const InterviewPrepInput = z.object({
  /** Optional focus from the candidate, e.g. "panel with the engineering director". */
  focus: z.string().trim().max(600).optional(),
});

export const FollowUpInput = z.object({
  kind: z.enum(['thank_you', 'follow_up', 'recruiter_outreach']),
  /** Typed by the candidate. The model never supplies or guesses a recipient name. */
  recipientName: z.string().trim().max(120).optional(),
  /** Interview or conversation details the candidate supplies (topics discussed, dates). Only this may be referenced. */
  details: z.string().trim().max(2000).optional(),
});

export type NoteKind = 'interview_prep' | 'follow_up';

export interface CareerNoteView {
  id: string;
  applicationId: string;
  kind: NoteKind;
  title: string;
  status: string;
  body: unknown;
  grounding: CopilotFinding[];
  meta: Record<string, unknown>;
  /** True when the application's job snapshot changed after the draft was generated. */
  stale: boolean;
  /** Blocking grounding findings remain: copying is withheld by the UI until the draft is regenerated. */
  hasBlockers: boolean;
  createdAt: string;
}

export interface CareerDeps {
  db: Db;
  jobs: JobService;
  providers: Pick<ProviderService, 'resolveForTask' | 'modelAdapterFor' | 'taskStore'>;
  /** Skills bound to `interview_prep` and `follow_up_draft` (interview-story-bank, follow-up-writer). */
  skills?: RunSkillSource;
  /** Test seam: supplies the language model instead of the vendor SDK. */
  adapterOptions?: AdapterOptions;
  now?: () => Date;
}

type NoteRow = typeof applicationNotes.$inferSelect;

const GREETING_FALLBACK = 'Hello,';

export function createCareerService(deps: CareerDeps) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());

  async function context(actor: Actor, applicationId: string) {
    const app = await deps.jobs.getApplication(actor, applicationId);
    const view = await deps.jobs.get(
      actor,
      app.jobId,
      app.jobSnapshotId ? { snapshotId: app.jobSnapshotId } : {},
    );
    const candidate = await loadCandidate(db, actor, app.candidateId);
    const { claims } = await deps.jobs.candidateContext(actor, applicationId, { limit: 200 });
    return { app, view, candidate, claims };
  }
  type Ctx = Awaited<ReturnType<typeof context>>;

  async function callModel<T>(
    actor: Actor,
    operation: string,
    schema: z.ZodType<T>,
    request: string,
    ctx: Ctx,
  ) {
    const contract = getOperationContract(operation);
    if (!contract) throw new DomainError('internal', `Unknown operation ${operation}.`);
    // Throws `unavailable` ("No default AI provider is configured.") when no provider exists.
    const provider = await deps.providers.resolveForTask(actor.workspaceId, 'drafting');
    if (!provider.enabled) throw new DomainError('policy_blocked', 'The default AI provider is disabled.');
    if (!provider.dataConsent)
      throw new DomainError(
        'policy_blocked',
        'Data sharing is not enabled for the AI provider. Turn it on in Settings to draft with a model.',
      );
    const skills = await selectPromptSkills(deps.skills, actor, {
      candidateId: ctx.app.candidateId,
      applicationId: ctx.app.id,
      operation,
      request,
    });
    const prompt = assemblePrompt({
      contract,
      request,
      skills,
      claims: ctx.claims.map((c) => ({
        id: c.id,
        entityLabel: c.entityLabel,
        predicate: c.predicate,
        valueText: c.valueText,
      })),
      job: {
        title: ctx.view.job.title,
        company: ctx.view.job.company,
        postingText: ctx.view.snapshot.normalizedText,
        requirements: ctx.view.requirements.map((r) => ({
          id: r.id,
          phrase: r.phrase,
          priority: r.priority,
          weight: r.weight,
        })),
      },
    });
    const adapter = deps.providers.modelAdapterFor(provider, {
      workspaceId: actor.workspaceId,
      source: 'career',
      adapterOptions: deps.adapterOptions,
    });
    try {
      const r = await adapter.generateStructured(
        {
          system: prompt.system,
          prompt: prompt.prompt,
          task: { contract: `${contract.operation}@${contract.version}`, purpose: contract.title },
        },
        schema,
      );
      return { value: r.value, model: adapter.model, contract: `${contract.operation}@${contract.version}` };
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

  const sourcesFor = (ctx: Ctx, userTexts: string[]) => ({
    claims: ctx.claims.map((c) => `${c.entityLabel}: ${c.valueText}`),
    job: `${ctx.view.job.title}\n${ctx.view.job.company}\n${ctx.view.snapshot.normalizedText}`,
    research: ctx.view.companyResearch.map((r) => `${r.pageTitle ?? ''} ${r.excerpt}`),
    userTexts,
    allow: [ctx.candidate.displayName, ctx.view.job.company, ctx.view.job.title],
  });

  const toView = (r: NoteRow, currentSnapshotId: string | null): CareerNoteView => {
    const meta = (r.meta ?? {}) as Record<string, unknown>;
    const grounding = (r.grounding ?? []) as CopilotFinding[];
    return {
      id: r.id,
      applicationId: r.applicationId,
      kind: r.kind,
      title: r.title,
      status: r.status,
      body: r.body,
      grounding,
      meta,
      stale: !!meta.jobSnapshotId && !!currentSnapshotId && meta.jobSnapshotId !== currentSnapshotId,
      hasBlockers: grounding.some((f) => f.severity === 'blocker'),
      createdAt: r.createdAt.toISOString(),
    };
  };

  async function store(
    actor: Actor,
    ctx: Ctx,
    kind: NoteKind,
    title: string,
    body: unknown,
    grounding: CopilotFinding[],
    meta: Record<string, unknown>,
  ) {
    const [row] = await db
      .insert(applicationNotes)
      .values({
        workspaceId: ctx.app.workspaceId,
        candidateId: ctx.app.candidateId,
        applicationId: ctx.app.id,
        kind,
        title: title.slice(0, 200),
        body,
        grounding,
        meta: { ...meta, jobSnapshotId: ctx.view.snapshot.id, generatedAt: now().toISOString() },
      })
      .returning();
    await audit(db, actor, `career.${kind}`, { type: 'application', id: ctx.app.id }, 'ok', {
      noteId: row!.id,
      findings: grounding.length,
    });
    return toView(row!, ctx.app.jobSnapshotId);
  }

  const jobLabel = (ctx: Ctx) =>
    `${ctx.view.job.title}${ctx.view.job.company ? ` at ${ctx.view.job.company}` : ''}`;

  /** One replayable model operation per request (an external agent's output resumes the same method). */
  async function asOperation<T>(
    actor: Actor,
    name: 'career.interview_prep' | 'career.follow_up',
    applicationId: string,
    data: unknown,
    fn: () => Promise<T>,
  ): Promise<T> {
    const app = await deps.jobs.getApplication(actor, applicationId);
    return deps.providers.taskStore.runOperation(
      {
        actor,
        candidateId: app.candidateId,
        key: operationKey(name, [applicationId], data),
        feature: name,
        origin: { kind: 'operation', name, args: { applicationId, input: data } },
      },
      fn,
    );
  }

  return {
    // ───────────── interview preparation ─────────────
    async interviewPrep(actor: Actor, applicationId: string, input: z.input<typeof InterviewPrepInput> = {}) {
      requireWrite(actor);
      const data = InterviewPrepInput.parse(input);
      return asOperation(actor, 'career.interview_prep', applicationId, data, async () => {
        const ctx = await context(actor, applicationId);
        if (ctx.claims.length === 0)
          throw new DomainError(
            'policy_blocked',
            'There is no confirmed evidence for this candidate yet. Confirm some facts first so the preparation can be grounded.',
          );
        const request = [
          'Prepare the candidate for interviews for this role.',
          data.focus ? `Candidate focus (their words): ${data.focus}` : '',
        ]
          .filter(Boolean)
          .join('\n');
        const out = await callModel(actor, 'interview_prep', InterviewPrepOutput, request, ctx);
        const known = new Set(ctx.claims.map((c) => c.id));
        const reqIds = new Set(ctx.view.requirements.map((r) => r.id));
        const src = sourcesFor(ctx, data.focus ? [data.focus] : []);
        const findings: CopilotFinding[] = [];
        let droppedPoints = 0;
        const questions = out.value.questions.map((q, qi) => {
          const kept: Array<{ text: string; claimIds: string[] }> = [];
          for (const tp of q.talkingPoints) {
            const ids = [...new Set(tp.claimIds.filter((id) => known.has(id)))];
            if (ids.length === 0) {
              droppedPoints++;
              findings.push({
                code: 'uncited_talking_point',
                severity: 'warning',
                subject: `Question ${qi + 1}`,
                excerpt: tp.text.slice(0, 120),
                message: 'A talking point was removed because it cited no confirmed claim of this candidate.',
              });
              continue;
            }
            const f = groundingFindings(tp.text, src, { subject: `Question ${qi + 1}`, kind: 'answer' });
            if (f.some((x) => x.severity === 'blocker')) {
              droppedPoints++;
              findings.push(...f.filter((x) => x.severity === 'blocker'));
              continue;
            }
            findings.push(...f);
            kept.push({ text: tp.text, claimIds: ids });
          }
          const gapNote =
            kept.length === 0 && !q.gapNote.trim()
              ? 'No confirmed evidence covers this question yet. Add or confirm a fact before the interview.'
              : q.gapNote;
          return {
            question: q.question,
            category: q.category,
            why: q.why,
            requirementIds: q.requirementIds.filter((id) => reqIds.has(id)),
            talkingPoints: kept,
            starPrompt: q.starPrompt,
            gapNote,
          };
        });
        const body = {
          summary: out.value.summary,
          questions,
          gapsToPrepare: out.value.gapsToPrepare,
          droppedTalkingPoints: droppedPoints,
        };
        return store(actor, ctx, 'interview_prep', `Interview prep: ${jobLabel(ctx)}`, body, findings, {
          contract: out.contract,
          model: out.model,
          claimsAvailable: ctx.claims.length,
        });
      });
    },

    // ───────────── follow-up drafts (copy only, never sent) ─────────────
    async followUp(actor: Actor, applicationId: string, input: z.input<typeof FollowUpInput>) {
      requireWrite(actor);
      const data = FollowUpInput.parse(input);
      return asOperation(actor, 'career.follow_up', applicationId, data, async () => {
        const ctx = await context(actor, applicationId);
        const label = {
          thank_you: 'thank-you note',
          follow_up: 'follow-up email',
          recruiter_outreach: 'recruiter message',
        }[data.kind];
        const request = [
          `Draft a ${label} for the candidate to send themselves.`,
          data.details
            ? `What the candidate says happened (their words, the only details you may use):\n${data.details}`
            : 'The candidate gave no interview details.',
          data.recipientName
            ? `Recipient: ${data.recipientName}`
            : 'No recipient name was supplied; do not name anyone.',
        ].join('\n');
        const out = await callModel(actor, 'follow_up_draft', FollowUpDraftOutput, request, ctx);
        const known = new Set(ctx.claims.map((c) => c.id));
        const userTexts = [data.details, data.recipientName].filter((x): x is string => !!x);
        const src = sourcesFor(ctx, userTexts);
        const findings: CopilotFinding[] = [];
        const paragraphs = out.value.paragraphs.map((p, i) => {
          const claimIds = [...new Set(p.claimIds.filter((id) => known.has(id)))];
          findings.push(...groundingFindings(p.text, src, { subject: `Paragraph ${i + 1}`, kind: 'letter' }));
          if (/\[[^\]]{1,60}\]|\{\{|<[a-z]/i.test(p.text))
            findings.push({
              code: 'placeholder_left',
              severity: 'blocker',
              subject: `Paragraph ${i + 1}`,
              excerpt: p.text.slice(0, 80),
              message: 'The draft contains a placeholder or markup. Regenerate it or fill it in yourself.',
            });
          return { text: p.text, claimIds };
        });
        const body = {
          kind: data.kind,
          subject: out.value.subject,
          greeting: data.recipientName ? `Hello ${data.recipientName},` : GREETING_FALLBACK,
          paragraphs,
          closing: 'Best regards,',
          signature: ctx.candidate.displayName,
          openQuestions: out.value.openQuestions,
          notSent: true,
        };
        const titleKind = {
          thank_you: 'Thank-you',
          follow_up: 'Follow-up',
          recruiter_outreach: 'Recruiter message',
        }[data.kind];
        return store(actor, ctx, 'follow_up', `${titleKind}: ${jobLabel(ctx)}`, body, findings, {
          contract: out.contract,
          model: out.model,
          followUpKind: data.kind,
        });
      });
    },

    // ───────────── stored drafts ─────────────
    async list(actor: Actor, applicationId: string, kind?: NoteKind): Promise<CareerNoteView[]> {
      const app = await deps.jobs.getApplication(actor, applicationId);
      const rows = await db
        .select()
        .from(applicationNotes)
        .where(
          and(
            eq(applicationNotes.applicationId, app.id),
            eq(applicationNotes.workspaceId, actor.workspaceId),
            ...(kind ? [eq(applicationNotes.kind, kind)] : []),
          ),
        )
        .orderBy(desc(applicationNotes.createdAt))
        .limit(40);
      return rows.map((r) => toView(r, app.jobSnapshotId));
    },

    async get(actor: Actor, noteId: string): Promise<CareerNoteView> {
      const row = await loadNote(noteId, actor);
      const app = await deps.jobs.getApplication(actor, row.applicationId);
      return toView(row, app.jobSnapshotId);
    },

    async remove(actor: Actor, noteId: string) {
      requireWrite(actor);
      const row = await loadNote(noteId, actor);
      await db.delete(applicationNotes).where(eq(applicationNotes.id, row.id));
      await audit(db, actor, 'career.note.delete', { type: 'application', id: row.applicationId }, 'ok', {
        noteId,
      });
      return { deleted: true };
    },
  };

  async function loadNote(noteId: string, actor: Actor): Promise<NoteRow> {
    if (!z.uuid().safeParse(noteId).success) throw new DomainError('not_found', 'Draft not found.');
    const [row] = await db
      .select()
      .from(applicationNotes)
      .where(and(eq(applicationNotes.id, noteId), eq(applicationNotes.workspaceId, actor.workspaceId)));
    if (!row || !candidateInScope(actor, row.candidateId))
      throw new DomainError('not_found', 'Draft not found.');
    return row;
  }
}

export type CareerService = ReturnType<typeof createCareerService>;
