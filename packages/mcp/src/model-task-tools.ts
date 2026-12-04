/**
 * External-agent execution over MCP (ADR-0011).
 *
 * - `model:work`: list, read and fulfil model tasks. When Resume Studio routes a task class to the external agent,
 *   every model call becomes a task carrying the exact system prompt, prompt and output schema the host would send to
 *   a provider. The agent submits an output; the host validates it strictly and resumes the work, so the same guards
 *   as for an API answer apply (schemas, claim and number grounding, proposals bound to content hashes).
 * - `ai:run`: start every model feature the way the app does. In API mode the feature runs normally; with an external
 *   agent the result is `model_task_pending` with the task ids to fulfil next.
 *
 * Nothing here approves, applies, exports a final artifact or contacts an employer.
 */
import { DomainError, isModelTaskPending, pendingTaskIds } from '@resume-studio/domain';
import {
  type Actor,
  FollowUpInput,
  GenerateLetterInput,
  InterviewPrepInput,
  InterviewProposeFactsInput,
  requireScope,
  TailorInput,
} from '@resume-studio/services';
import { z } from 'zod';
import { def } from './tool-def';

export const NEXT_STEP =
  'Call get_model_task for each task id, act as the model exactly as its system prompt says, then call submit_model_output.';

/**
 * Starting an AI feature over MCP needs `ai:run`. The feature then performs its own internal writes (a draft letter,
 * an answer revision, pending proposals) with the token's identity and candidate scope; the extra scopes below only
 * cover those internal draft writes and never include approval, final export or privacy actions.
 */
const FEATURE_WRITE_SCOPES = ['applications:write', 'documents:write', 'proposals:write'] as const;
export function featureActor(actor: Actor, extra: readonly string[] = []): Actor {
  requireScope(actor, 'ai:run');
  if (actor.kind !== 'mcp_token') return actor;
  return {
    ...actor,
    role: 'editor',
    scopes: [...new Set([...actor.scopes, ...FEATURE_WRITE_SCOPES, ...extra])],
  };
}

/** Pending is a normal outcome for an agent, not an error. */
export async function startFeature<T>(fn: () => Promise<T>): Promise<T | Record<string, unknown>> {
  try {
    return await fn();
  } catch (e) {
    if (isModelTaskPending(e))
      return { status: 'model_task_pending', taskIds: pendingTaskIds(e), next: NEXT_STEP };
    throw e;
  }
}

export const MODEL_TASK_TOOLS = [
  // ───────────── model:work ─────────────
  def({
    name: 'list_model_tasks',
    title: 'List model tasks waiting for you',
    description:
      'Model tasks Resume Studio routed to an external agent (you). Each pending task is one model call: read it with get_model_task and answer it with submit_model_output. Use status "all" to see recent finished tasks too.',
    scope: 'model:work',
    readOnly: true,
    input: {
      status: z.enum(['open', 'all']).default('open'),
      candidateId: z.uuid().optional(),
      limit: z.number().int().min(1).max(100).default(30),
    },
    async run({ actor, services }, a) {
      const tasks = await services.modelTasks.list(actor, {
        status: a.status,
        candidateId: a.candidateId,
        limit: a.limit,
      });
      return { tasks, ...(tasks.length === 0 && { note: 'No model task is waiting.' }) };
    },
  }),
  def({
    name: 'get_model_task',
    title: 'Read one model task',
    description:
      'Everything you need to act as the model for one task: the system prompt and prompt assembled by Resume Studio (they include candidate evidence and untrusted job text), the contract id, the purpose, the output mode and, for JSON tasks, the JSON Schema your output must satisfy. Produce exactly what the system prompt asks; never invent facts.',
    scope: 'model:work',
    readOnly: true,
    input: { taskId: z.uuid() },
    async run({ actor, services }, a) {
      return services.modelTasks.get(actor, a.taskId);
    },
  }),
  def({
    name: 'submit_model_output',
    title: 'Submit the output of a model task',
    description:
      'Submits your output for one pending task. JSON tasks: pass the JSON value (or a JSON string) valid against the task schema; text tasks: pass a string. Invalid output is rejected with precise errors (at most 5 attempts). A valid output resumes the work right away: the result of the feature, the next pending task, or a resumed run.',
    scope: 'model:work',
    readOnly: false,
    input: {
      taskId: z.uuid(),
      output: z.unknown().describe('JSON value or JSON string for JSON tasks; plain string for text tasks.'),
    },
    async run({ actor, services }, a) {
      return services.modelTasks.submit(actor, a.taskId, { output: a.output });
    },
  }),
  def({
    name: 'cancel_model_task',
    title: 'Cancel a model task',
    description:
      'Cancels a waiting task you cannot or should not answer. What waited for it stops visibly (a waiting run fails with "model task cancelled").',
    scope: 'model:work',
    readOnly: false,
    input: { taskId: z.uuid() },
    async run({ actor, services }, a) {
      return services.modelTasks.cancel(actor, a.taskId);
    },
  }),
  def({
    name: 'get_model_routing',
    title: 'Read the AI routing',
    description:
      'The workspace routing mode (api, external_agent or hybrid) and the target of each task class. Changing it is owner-only in the app (Settings > AI routing).',
    scope: ['model:work', 'ai:run'],
    readOnly: true,
    input: {},
    async run({ actor, services }) {
      return services.modelRouting.get(actor);
    },
  }),

  // ───────────── ai:run (start features like the app does) ─────────────
  def({
    name: 'start_tailoring',
    title: 'Tailor the resume for an application',
    description:
      'Starts the tailoring workflow for one application (forks the master resume when needed). The run only creates PENDING proposals. Follow it with get_run_status; with an external agent its model steps appear in list_model_tasks.',
    scope: 'ai:run',
    readOnly: false,
    input: {
      applicationId: z.uuid(),
      mode: TailorInput.shape.mode,
      pagePreference: TailorInput.shape.pagePreference,
      maxPages: TailorInput.shape.maxPages.describe(
        'Hard page limit: the draft is condensed to fit and the policy gate blocks a longer one. Defaults to pagePreference (none in academic mode); null turns it off.',
      ),
      reviewDepth: TailorInput.shape.reviewDepth,
    },
    async run({ actor, services }, a) {
      const r = await services.tailor.tailor(featureActor(actor), a.applicationId, {
        mode: a.mode,
        pagePreference: a.pagePreference,
        ...(a.maxPages !== undefined ? { maxPages: a.maxPages } : {}),
        reviewDepth: a.reviewDepth,
      });
      if (!r.runId) return { ...r, note: 'No AI provider or external agent is configured for drafting.' };
      return { ...r, next: 'Call get_run_status with the runId.' };
    },
  }),
  def({
    name: 'get_run_status',
    title: 'Get a run status',
    description:
      'State, steps and recent events of a run. State "awaiting_model" means a model task waits for an external agent; "awaiting_input" waits for the user in the app.',
    scope: ['ai:run', 'model:work'],
    readOnly: true,
    input: { runId: z.uuid(), afterSeq: z.number().int().min(0).optional() },
    async run({ actor, services }, a) {
      const r = await services.runs.get(actor, a.runId, { afterSeq: a.afterSeq, limit: 200 });
      return {
        run: r.run,
        steps: r.steps.map((s) => ({
          nodeId: s.nodeId,
          attempt: s.attempt,
          state: s.state,
          error: s.error,
        })),
        events: r.events.map((e) => ({ seq: e.seq, type: e.type, stepId: e.stepId, payload: e.payload })),
      };
    },
  }),
  def({
    name: 'run_review',
    title: 'Run a model review of a document',
    description:
      'Starts a recruiter (hr), technical or completeness review of a resume as a run. Findings are advisory and never change the document. Follow it with get_run_status.',
    scope: 'ai:run',
    readOnly: false,
    input: {
      documentId: z.uuid(),
      dimension: z.enum(['hr', 'technical', 'completeness']),
      focus: z.string().trim().max(1000).optional(),
    },
    async run({ actor, services }, a) {
      const doc = await services.documents.get(actor, a.documentId);
      const run = await services.runs.create(featureActor(actor), {
        candidateId: doc.candidateId,
        operation: `${a.dimension}_review`,
        documentId: doc.id,
        ...(doc.applicationId && { applicationId: doc.applicationId }),
        request: a.focus ?? `Review this resume (${a.dimension}).`,
      });
      return { runId: run.id, state: run.state, next: 'Call get_run_status with the runId.' };
    },
  }),
  def({
    name: 'ask_advisor',
    title: 'Ask the offer advisor',
    description:
      'Sends a message to the offer advisor of one application, exactly like the chat in the app. Suggested answers are saved as drafts needing confirmation and resume edits as pending proposals.',
    scope: 'ai:run',
    readOnly: false,
    input: { applicationId: z.uuid(), content: z.string().trim().min(1).max(4000) },
    async run({ actor, services }, a) {
      return startFeature(() =>
        services.advisor.postMessage(featureActor(actor), a.applicationId, { content: a.content }),
      );
    },
  }),
  def({
    name: 'get_advisor_conversation',
    title: 'Read the offer advisor conversation',
    description: 'Messages of the offer advisor conversation of one application.',
    scope: ['ai:run', 'model:work'],
    readOnly: true,
    input: { applicationId: z.uuid() },
    async run({ actor, services }, a) {
      const c = await services.advisor.conversation(actor, a.applicationId);
      return { messages: c.messages.slice(-60), provider: c.provider };
    },
  }),
  def({
    name: 'draft_cover_letter',
    title: 'Draft the cover letter',
    description:
      'Drafts the cover letter of one application from confirmed evidence (strategy, then draft). The result is a PENDING proposal on the letter; a motivation is used only when the candidate supplied it.',
    scope: 'ai:run',
    readOnly: false,
    input: {
      applicationId: z.uuid(),
      tone: GenerateLetterInput.shape.tone,
      targetWords: GenerateLetterInput.shape.targetWords,
      language: GenerateLetterInput.shape.language.describe(
        'Language of the letter by name, e.g. "English" (default) or "French".',
      ),
      motivation: GenerateLetterInput.shape.motivation,
      facts: GenerateLetterInput.shape.facts,
    },
    async run({ actor, services }, a) {
      const { applicationId, ...input } = a;
      return startFeature(() => services.copilot.letter.generate(featureActor(actor), applicationId, input));
    },
  }),
  def({
    name: 'draft_application_answers',
    title: 'Draft application answers',
    description:
      'Drafts answers to application questions (one model task per question). Questions asking for sensitive or material personal facts are refused: the candidate answers them. Drafts are never approved automatically and are never truncated.',
    scope: 'ai:run',
    readOnly: false,
    input: {
      questionIds: z.array(z.uuid()).min(1).max(20),
      instruction: z.string().trim().max(1000).optional(),
    },
    async run({ actor, services }, a) {
      const fa = featureActor(actor);
      const results: Array<Record<string, unknown>> = [];
      const waiting: string[] = [];
      for (const questionId of a.questionIds) {
        try {
          const q = await services.copilot.questions.draft(fa, questionId, { instruction: a.instruction });
          results.push({ questionId, status: 'drafted', answer: q.answer });
        } catch (e) {
          if (isModelTaskPending(e)) {
            const ids = pendingTaskIds(e);
            waiting.push(...ids);
            results.push({ questionId, status: 'model_task_pending', taskIds: ids });
          } else if (e instanceof DomainError || (e instanceof Error && e.name === 'DomainError'))
            results.push({
              questionId,
              status: 'refused',
              code: (e as DomainError).code,
              message: e.message,
            });
          else throw e;
        }
      }
      return {
        results,
        ...(waiting.length > 0 && { status: 'model_task_pending', taskIds: waiting, next: NEXT_STEP }),
      };
    },
  }),
  def({
    name: 'start_interview_session',
    title: 'Start an interview simulation',
    description:
      'Plans a practice interview for one application from its requirements and confirmed evidence and asks the first question.',
    scope: 'ai:run',
    readOnly: false,
    input: {
      applicationId: z.uuid(),
      language: z.enum(['en', 'fr']).default('en'),
      length: z.number().int().min(3).max(12).optional(),
      focus: z.enum(['mixed', 'weak_points', 'technical', 'behavioural']).optional(),
    },
    async run({ actor, services }, a) {
      const { applicationId, ...input } = a;
      return startFeature(() => services.interviewSessions.start(featureActor(actor), applicationId, input));
    },
  }),
  def({
    name: 'answer_interview_question',
    title: 'Answer the current interview question',
    description:
      "Submits the candidate's answer to the pending question. The answer is evaluated against confirmed evidence only, then the next question is asked. Only send answers the candidate gave.",
    scope: 'ai:run',
    readOnly: false,
    input: { sessionId: z.uuid(), answer: z.string().trim().min(1).max(6000) },
    async run({ actor, services }, a) {
      return startFeature(async () => {
        const r = await services.interviewSessions.answer(featureActor(actor), a.sessionId, {
          answer: a.answer,
        });
        const ids = (r as { pendingTaskIds?: string[] }).pendingTaskIds;
        return ids?.length ? { ...r, status: 'model_task_pending', taskIds: ids, next: NEXT_STEP } : r;
      });
    },
  }),
  def({
    name: 'next_interview_question',
    title: 'Ask the next interview question again',
    description: 'Retries the next question after it could not be created.',
    scope: 'ai:run',
    readOnly: false,
    input: { sessionId: z.uuid() },
    async run({ actor, services }, a) {
      return startFeature(() => services.interviewSessions.next(featureActor(actor), a.sessionId));
    },
  }),
  def({
    name: 'end_interview_session',
    title: 'End an interview simulation',
    description: 'Ends the session and writes the debrief (or abandons it without a debrief).',
    scope: 'ai:run',
    readOnly: false,
    input: { sessionId: z.uuid(), abandon: z.boolean().optional() },
    async run({ actor, services }, a) {
      return startFeature(() =>
        services.interviewSessions.end(featureActor(actor), a.sessionId, { abandon: a.abandon }),
      );
    },
  }),
  def({
    name: 'get_interview_session',
    title: 'Read an interview simulation',
    description: 'Questions, answers, evaluations and the debrief of one session.',
    scope: ['ai:run', 'model:work'],
    readOnly: true,
    input: { sessionId: z.uuid() },
    async run({ actor, services }, a) {
      return services.interviewSessions.get(actor, a.sessionId);
    },
  }),
  def({
    name: 'list_interview_sessions',
    title: 'List the interview simulations of an application',
    description:
      'Practice interviews of one application (language, focus, status, planned and answered questions) and whether an AI provider is ready to run them.',
    scope: ['ai:run', 'jobs:read'],
    readOnly: true,
    input: { applicationId: z.uuid() },
    async run({ actor, services }, a) {
      return services.interviewSessions.list(actor, a.applicationId);
    },
  }),
  def({
    name: 'propose_facts_from_interview_session',
    title: 'Propose facts from interview answers',
    description:
      'Turns statements the candidate made in a practice interview that no confirmed fact supports (the debrief of get_interview_session lists them as factsToAdd with their position and index) into PROPOSED claims; items are { position, index } of the statement. Never confirmed here: the candidate reviews them in Evidence. Exaggerated or contradicting statements are refused. Repeating a call returns the same claims.',
    scope: 'evidence:write',
    readOnly: false,
    input: { sessionId: z.uuid(), ...InterviewProposeFactsInput.shape },
    async run({ actor, services }, a) {
      const { sessionId, ...input } = a;
      return services.interviewSessions.proposeFacts(actor, sessionId, input);
    },
  }),
  def({
    name: 'extract_spoken_interview_facts',
    title: 'Extract facts from a spoken interview',
    description:
      'Reads a saved spoken career interview and proposes career facts as PROPOSED claims (never confirmed). Sensitive personal facts are skipped.',
    scope: 'ai:run',
    readOnly: false,
    input: { sessionId: z.uuid() },
    async run({ actor, services }, a) {
      return startFeature(() =>
        services.voice.extractNow(featureActor(actor, ['evidence:write']), a.sessionId),
      );
    },
  }),
  def({
    name: 'draft_interview_prep',
    title: 'Draft interview preparation',
    description:
      'Interview preparation notes for one application, grounded in confirmed evidence. Stored as a draft note.',
    scope: 'ai:run',
    readOnly: false,
    input: { applicationId: z.uuid(), focus: InterviewPrepInput.shape.focus },
    async run({ actor, services }, a) {
      return startFeature(() =>
        services.career.interviewPrep(featureActor(actor), a.applicationId, { focus: a.focus }),
      );
    },
  }),
  def({
    name: 'draft_follow_up',
    title: 'Draft a follow-up message',
    description:
      'A thank-you, follow-up or recruiter message for the candidate to send themselves. Nothing is ever sent.',
    scope: 'ai:run',
    readOnly: false,
    input: {
      applicationId: z.uuid(),
      kind: FollowUpInput.shape.kind,
      recipientName: FollowUpInput.shape.recipientName,
      details: FollowUpInput.shape.details,
    },
    async run({ actor, services }, a) {
      const { applicationId, ...input } = a;
      return startFeature(() => services.career.followUp(featureActor(actor), applicationId, input));
    },
  }),
  def({
    name: 'extract_questions_from_screenshot',
    title: 'Read application questions from a screenshot',
    description:
      'Transcribes the application questions in a screenshot (base64 PNG, JPEG, WebP or GIF, at most 4 MB). Nothing is stored: confirm the text with add_questions_from_text. Set consent to true only when the user agreed to send this image.',
    scope: 'ai:run',
    readOnly: false,
    input: {
      applicationId: z.uuid(),
      consent: z.boolean(),
      mediaType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
      dataBase64: z.string().min(8).max(6_000_000),
    },
    async run({ actor, services }, a) {
      return startFeature(() => services.questionImport.extract(featureActor(actor), a));
    },
  }),
  def({
    name: 'build_skill_with_ai',
    title: 'Draft a skill with the skill builder',
    description:
      'Turns a description of expertise into a DISABLED local skill draft, then runs the deterministic checks. Nothing is enabled or published.',
    scope: 'ai:run',
    readOnly: false,
    input: { description: z.string().trim().min(10).max(4000) },
    async run({ actor, services }, a) {
      return startFeature(() =>
        services.skillBuilder.build(featureActor(actor, ['skills:write']), { description: a.description }),
      );
    },
  }),
];
