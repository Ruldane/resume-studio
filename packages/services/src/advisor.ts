/**
 * Offer advisor (SPEC §8, §12): a persistent chat bound to one application. Each turn is one `application_advice`
 * model call whose context the host assembles from ONLY that candidate's evidence and that application's job.
 *
 * The model proposes, the host decides:
 *  - answer drafts for sensitive or material personal questions are dropped (the user answers them personally);
 *    other drafts are stored as `needs_confirmation` answer versions, never approved; over-limit drafts are kept and
 *    flagged invalid, never truncated; an answer the user already confirmed is never overwritten;
 *  - wording edits become pending proposals (origin `copilot`) after the same claim and number guards as every other
 *    proposal; unknown or foreign claim ids are rejected;
 *  - a missing or unusable provider produces a notice message and leaves the history readable.
 */
import {
  type AdapterOptions,
  type ApplicationAdviceOutput,
  getOperationContract,
  ProviderError,
} from '@resume-studio/ai';
import type { Db } from '@resume-studio/db';
import { listBlocks } from '@resume-studio/documents';
import { DomainError } from '@resume-studio/domain';
import { renderPlainText } from '@resume-studio/renderer';
import { redactSecrets } from '@resume-studio/security';
import { z } from 'zod';
import { type Actor, requireWrite } from './actor';
import {
  type AdvisorClaim,
  type AdvisorContext,
  type AdvisorQuestion,
  buildAdvisorContext,
} from './advisor-context';
import type { ConversationService, MessageContent, MessageView } from './conversations';
import { MAX_MESSAGE_CHARS } from './conversations';
import type { CopilotService, QuestionView } from './copilot';
import type { DocumentService } from './documents';
import type { EvidenceService } from './evidence';
import type { JobService } from './jobs';
import type { ModelTarget, ProviderService } from './providers';
import { assemblePrompt } from './run-plan';
import { buildEditOperations, type ClaimLite, type ModelEdit, type RejectedEdit } from './run-tools';
import { type RunSkillSource, selectPromptSkills } from './skills';

export const AdviceInput = z.object({
  content: z.string().trim().min(1).max(MAX_MESSAGE_CHARS),
  providerId: z.uuid().optional(),
});

export interface AdvisorDeps {
  db: Db;
  conversations: ConversationService;
  jobs: JobService;
  evidence: EvidenceService;
  documents: DocumentService;
  copilot: CopilotService;
  providers: Pick<ProviderService, 'resolveForTask' | 'modelAdapterFor' | 'taskStore'>;
  /** Built-in and custom skills bound to `application_advice` (for example offer-triage). */
  skills?: RunSkillSource;
  /** Test seam: supplies the language model instead of the vendor SDK. */
  adapterOptions?: AdapterOptions;
}

const REJECT_TEXT: Record<RejectedEdit['reason'], string> = {
  block_not_found: 'refers to a resume line that does not exist',
  block_locked: 'targets a locked resume line',
  no_change: 'would not change the text',
  duplicate_block: 'repeats an edit for the same line',
  no_supporting_claim: 'cites no confirmed evidence',
  unknown_claim: 'cites evidence that is not a confirmed fact of this candidate',
  unsupported_number: 'contains a number that the cited evidence does not support',
  target_not_found: 'refers to a resume line that does not exist',
  target_locked: 'targets a locked resume line',
  invalid_operation: 'is not a valid edit',
};

const limitText = (q: QuestionView) => {
  const l = q.limits;
  if (!l) return null;
  return [
    l.maxChars ? `at most ${l.maxChars} characters` : '',
    l.maxWords ? `at most ${l.maxWords} words` : '',
    l.minChars ? `at least ${l.minChars} characters` : '',
  ]
    .filter(Boolean)
    .join(', ');
};

const answerPreview = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : null;

export function createAdvisorService(deps: AdvisorDeps) {
  /** Replies are produced synchronously; a second message while one is in flight is refused. */
  const inFlight = new Set<string>();

  /** Everything the model may see, loaded through scoped services and passed to the pure builder. */
  async function gather(actor: Actor, applicationId: string, history: string) {
    const app = await deps.jobs.getApplication(actor, applicationId);
    const view = await deps.jobs.get(
      actor,
      app.jobId,
      app.jobSnapshotId ? { snapshotId: app.jobSnapshotId } : {},
    );
    // Matching is deterministic host work (no model). Run it once so the grades the advisor reads exist.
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
    const supportOf = (id: string) => {
      const row = [...confirmedRows.items, ...proposedRows.items].find((c) => c.id === id);
      const s = row?.supports.find((x) => x.sourceKind) ?? row?.supports[0];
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
      answerPreview: answerPreview(q.answer?.value),
    }));

    // Application resume when there is one; otherwise the master resume as read-only context.
    const docs = await deps.documents.list(actor, { applicationId });
    let resumeRef = docs.find((d) => d.kind === 'resume');
    let editable = true;
    if (!resumeRef) {
      const all = await deps.documents.list(actor, { candidateId: app.candidateId });
      resumeRef = all.find((d) => d.kind === 'resume' && d.isMaster);
      editable = false;
    }
    const resume = resumeRef ? await deps.documents.get(actor, resumeRef.id) : null;
    const blockRefs = new Map<string, string>();
    const resumeBlocks =
      resume && resume.content.kind === 'resume'
        ? listBlocks(resume.content)
            .filter((b) => b.block.text.trim())
            .map((b, i) => {
              const ref = `b${i + 1}`;
              blockRefs.set(ref, b.block.id);
              return { ref, kind: b.block.kind, text: b.block.text, locked: b.effectiveLocked };
            })
        : [];
    const letterRef = docs.find((d) => d.kind === 'letter');
    const letter = letterRef ? await deps.documents.get(actor, letterRef.id) : null;
    const letterText = letter && letter.content.kind === 'letter' ? renderPlainText(letter.content) : null;

    const input = {
      job: {
        title: view.job.title,
        company: view.job.company,
        postingText: view.snapshot.normalizedText,
      },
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
      resume: resume
        ? {
            title: resume.title,
            editable: editable && resume.content.kind === 'resume',
            blocks: resumeBlocks,
          }
        : null,
      letterText,
      history,
    };
    return {
      app,
      view,
      usable: new Map<string, ClaimLite>(
        usable.map((c) => [
          c.id,
          { id: c.id, entityLabel: c.entityLabel, predicate: c.predicate, valueText: c.valueText },
        ]),
      ),
      questionIds: new Set(questionViews.map((q) => q.id)),
      resume: editable ? resume : null,
      blockRefs,
      context: buildAdvisorContext(input) as AdvisorContext,
    };
  }
  type Gathered = Awaited<ReturnType<typeof gather>>;

  async function callModel(
    actor: Actor,
    target: ModelTarget,
    request: string,
    context: AdvisorContext,
    scope: { candidateId: string; applicationId: string },
  ) {
    const contract = getOperationContract('application_advice');
    if (!contract) throw new DomainError('internal', 'The advisor contract is not registered.');
    const skills = await selectPromptSkills(deps.skills, actor, {
      ...scope,
      operation: contract.operation,
      request,
    });
    const prompt = assemblePrompt({ contract, request, skills });
    const adapter = deps.providers.modelAdapterFor(target, {
      workspaceId: actor.workspaceId,
      source: 'advisor',
      adapterOptions: deps.adapterOptions,
    });
    const r = await adapter.generateStructured(
      {
        system: prompt.system,
        prompt: [prompt.prompt, ...context.blocks].join('\n\n'),
        task: { contract: `${contract.operation}@${contract.version}`, purpose: 'Offer advisor reply' },
      },
      contract.outputSchema as z.ZodType<ApplicationAdviceOutput>,
    );
    const label = target.kind === 'api' ? `${target.label} · ${adapter.model}` : target.label;
    return { value: r.value, model: adapter.model, label };
  }

  /** Applies the model's structured suggestions under the host rules. Returns the stored-reply fields. */
  async function applySuggestions(actor: Actor, g: Gathered, out: ApplicationAdviceOutput) {
    const notes: string[] = [];
    const answerDrafts: NonNullable<MessageContent['answerDrafts']> = [];
    const seen = new Set<string>();
    for (const d of out.answerDrafts) {
      if (seen.has(d.questionId)) continue;
      seen.add(d.questionId);
      if (!g.questionIds.has(d.questionId)) {
        notes.push(
          'A suggested answer referred to a question that is not part of this application and was ignored.',
        );
        continue;
      }
      const r = await deps.copilot.questions.saveAdvisorDraft(actor, g.app.id, d.questionId, {
        value: d.text.trim(),
        claimIds: d.claimIds,
      });
      const n = r.position + 1;
      if (r.outcome === 'sensitive') {
        notes.push(
          `I did not draft an answer for question ${n}: it asks for a personal or material fact (such as work authorization, sponsorship, salary, availability, health or demographics). Please answer it yourself in the Questions tab.`,
        );
        answerDrafts.push({ questionId: r.questionId, position: r.position, outcome: 'sensitive' });
      } else if (r.outcome === 'kept_existing') {
        notes.push(
          `Question ${n} already has an answer you confirmed, so I left it unchanged. Ask me to review it if you want feedback.`,
        );
        answerDrafts.push({ questionId: r.questionId, position: r.position, outcome: 'kept_existing' });
      } else {
        if (!r.valid)
          notes.push(
            `The draft for question ${n} breaks the stated limits (${r.errors.join(' ')}). It is saved as an invalid draft and was not shortened; edit it in the Questions tab.`,
          );
        else
          notes.push(
            `A draft for question ${n} is saved in the Questions tab. It needs your confirmation before you can approve it.`,
          );
        answerDrafts.push({
          questionId: r.questionId,
          position: r.position,
          outcome: 'saved',
          status: r.status,
          valid: r.valid,
          errors: r.errors,
        });
      }
    }

    const proposalIds: string[] = [];
    if (out.documentEdits.length > 0) {
      if (!g.resume) {
        notes.push(
          'I cannot propose resume edits here because this application has no tailored resume yet. Create one from the Resume tab first.',
        );
      } else {
        const edits: ModelEdit[] = [];
        for (const e of out.documentEdits) {
          const blockId = g.blockRefs.get(e.blockRef.trim());
          if (!blockId) {
            notes.push('A suggested resume edit referred to a line that does not exist and was dropped.');
            continue;
          }
          edits.push({ blockId, text: e.text, rationale: e.rationale, claimIds: e.claimIds });
        }
        const { operations, rejected } = buildEditOperations(g.resume.content, g.usable, edits);
        for (const r of rejected)
          notes.push(`A suggested resume edit was dropped because it ${REJECT_TEXT[r.reason]}.`);
        if (operations.length > 0) {
          const p = await deps.documents.createProposal(actor, g.resume.id, {
            baseRevision: g.resume.draftRevision,
            origin: 'copilot',
            summary: `Offer advisor: ${operations.length} suggested wording change${operations.length === 1 ? '' : 's'}`,
            operations,
          });
          proposalIds.push(p.id);
          notes.push(
            `${operations.length} suggested resume change${operations.length === 1 ? ' is' : 's are'} waiting for your review in the Resume tab. Nothing was applied.`,
          );
        }
      }
    }
    return {
      notes,
      answerDrafts,
      proposalIds,
      documentId: proposalIds.length > 0 ? (g.resume?.id ?? null) : null,
    };
  }

  /** Produces (or returns the already stored) reply to one user message. */
  async function respond(
    actor: Actor,
    applicationId: string,
    convId: string,
    message: MessageView,
    providerId?: string,
  ) {
    // A reply already stored for this message (e.g. a replay after it completed) is returned, never duplicated.
    const prior = await deps.conversations.replyAfter(actor, convId, message.seq);
    if (prior)
      return {
        message,
        notice: prior.role === 'assistant' ? null : prior,
        reply: prior.role === 'assistant' ? prior : null,
      };
    const content = message.content.text ?? '';
    const notice = async (code: string, text: string, kind: 'notice' | 'run_error' = 'notice') => ({
      message,
      notice: await deps.conversations.appendMessage(actor, convId, 'system', { kind, code, text }),
      reply: null,
    });

    let target: ModelTarget;
    try {
      target = await deps.providers.resolveForTask(actor.workspaceId, 'advisor', providerId);
    } catch (e) {
      if (e instanceof DomainError && e.code === 'unavailable')
        return notice(
          'no_provider',
          'No AI provider is configured, so the advisor cannot reply. You can still read this history; add a provider in Settings, or route the advisor to an external agent in Settings > AI routing.',
        );
      throw e;
    }
    if (!target.enabled)
      return notice('provider_disabled', 'The default AI provider is disabled. Enable it in Settings.');
    if (!target.dataConsent)
      return notice(
        'consent_required',
        'Data sharing is not enabled for the AI provider. Turn it on in Settings so the advisor can read your profile and this job.',
      );

    const app = await deps.jobs.getApplication(actor, applicationId);
    try {
      return await deps.providers.taskStore.runOperation(
        {
          actor,
          candidateId: app.candidateId,
          key: `advisor:${message.id}`,
          feature: 'advisor',
          origin: {
            kind: 'operation',
            name: 'advisor.reply',
            args: { applicationId, messageId: message.id, ...(providerId && { providerId }) },
          },
        },
        async () => {
          // The history as it was when the message was sent, so a replay sees the same context.
          const history = await deps.conversations.recentTurns(actor, convId, { beforeSeq: message.seq });
          const g = await gather(actor, applicationId, history);
          const result = await callModel(actor, target, content, g.context, {
            candidateId: app.candidateId,
            applicationId,
          });
          const applied = await applySuggestions(actor, g, result.value);
          const text = [redactSecrets(result.value.reply.trim()), ...applied.notes.map((n) => `Note: ${n}`)]
            .join('\n\n')
            .slice(0, 20_000);
          const reply = await deps.conversations.appendMessage(
            actor,
            convId,
            'assistant',
            {
              kind: 'reply',
              operation: 'application_advice',
              text,
              ...(applied.answerDrafts.length > 0 && { answerDrafts: applied.answerDrafts }),
              ...(applied.proposalIds.length > 0 && {
                proposalIds: applied.proposalIds,
                ...(applied.documentId && { documentId: applied.documentId }),
              }),
              ...(result.value.followUpQuestions.length > 0 && {
                followUpQuestions: result.value.followUpQuestions,
              }),
            },
            { provider: result.label },
          );
          return { message, notice: null, reply };
        },
      );
    } catch (e) {
      if (e instanceof ProviderError)
        return notice(e.kind, `The provider could not answer: ${e.message}`, 'run_error');
      if (
        e instanceof DomainError &&
        ['budget_exceeded', 'policy_blocked', 'provider_error'].includes(e.code)
      )
        return notice(e.code, e.message, 'run_error');
      if (e instanceof DomainError && e.code === 'unavailable') return notice('unavailable', e.message);
      throw e;
    }
  }

  return {
    /** The application's advisor conversation with its messages (created on first use). */
    async conversation(actor: Actor, applicationId: string) {
      await deps.jobs.getApplication(actor, applicationId);
      const conv = await deps.conversations.forApplication(actor, applicationId);
      const full = await deps.conversations.get(actor, conv.id);
      const provider = await deps.providers.resolveForTask(actor.workspaceId, 'advisor').then(
        (p) => ({ ready: p.enabled && p.dataConsent, label: p.label as string | null, kind: p.kind }),
        () => ({ ready: false, label: null as string | null, kind: 'api' as 'api' | 'external_agent' }),
      );
      return { ...full, provider, busy: inFlight.has(conv.id) };
    },

    /** Sends a user message and stores the advisor's reply (or a notice when no reply can be produced). */
    async postMessage(actor: Actor, applicationId: string, input: z.input<typeof AdviceInput>) {
      requireWrite(actor);
      const data = AdviceInput.parse(input);
      await deps.jobs.getApplication(actor, applicationId);
      const conv = await deps.conversations.forApplication(actor, applicationId);
      if (inFlight.has(conv.id))
        throw new DomainError('conflict', 'Wait for the current reply before sending another message.');
      inFlight.add(conv.id);
      try {
        // The user message is stored once; the reply is a separate, replayable operation keyed by this message.
        const message = await deps.conversations.appendMessage(actor, conv.id, 'user', {
          text: data.content,
        });
        return await respond(actor, applicationId, conv.id, message, data.providerId);
      } finally {
        inFlight.delete(conv.id);
      }
    },

    /** Resumes a reply that waited for an external agent (registered as `advisor.reply`). Idempotent. */
    async resumeReply(actor: Actor, args: { applicationId: string; messageId: string; providerId?: string }) {
      requireWrite(actor);
      const conv = await deps.conversations.forApplication(actor, args.applicationId);
      const message = await deps.conversations.message(actor, conv.id, args.messageId);
      if (message?.role !== 'user') throw new DomainError('not_found', 'Message not found.');
      return respond(actor, args.applicationId, conv.id, message, args.providerId);
    },
  };
}

export type AdvisorService = ReturnType<typeof createAdvisorService>;
