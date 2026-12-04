/**
 * MCP tools for application questions, answers, the cover letter's non-model steps and the employer packet. They call
 * the same copilot services as the UI routes, so answer limits, the sensitive-fact rules and the packet preflight are the
 * services' decisions. Confirming an answer is an approval (`approve` scope) and needs the fact restated; building the
 * packet is FINAL output (`export:final`). Model-written drafts are not part of this file.
 */
import { DomainError } from '@resume-studio/domain';
import type { QuestionView } from '@resume-studio/services';
import { z } from 'zod';
import { def } from './tool-def';
import { FileWindow, fileResult } from './tool-support';

const QUESTION_TYPES = z.enum([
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
  'work_authorization',
  'salary',
  'demographic',
  'custom',
]);
const Limits = z.object({
  maxChars: z.number().int().positive().max(100_000).optional(),
  maxWords: z.number().int().positive().max(20_000).optional(),
  minChars: z.number().int().min(0).max(100_000).optional(),
  countMode: z.enum(['codepoints', 'utf16', 'utf8_bytes']).default('codepoints'),
});
const Options = z
  .array(z.object({ id: z.string().trim().min(1).max(80), label: z.string().trim().min(1).max(400) }))
  .max(60);
const AnswerValue = z.union([
  z.string().max(20_000),
  z.number(),
  z.boolean(),
  z.array(z.string().max(200)).max(60),
]);

const questionRow = (q: QuestionView) => ({
  id: q.id,
  applicationId: q.applicationId,
  order: q.order,
  question: q.originalText,
  type: q.type,
  required: q.required,
  options: q.options,
  limits: q.limits,
  sensitivity: q.sensitivity,
  requiresConfirmation: q.requiresConfirmation,
  includeInPacket: q.includeInPacket,
  constraintNotes: q.constraintNotes,
  answer: q.answer && {
    revision: q.answer.revision,
    value: q.answer.value,
    status: q.answer.status,
    origin: q.answer.origin,
    missingFacts: q.answer.missingFacts,
    stale: q.answer.stale,
    approvedAt: q.answer.approvedAt,
    validation: q.answer.validation,
  },
});

const norm = (v: unknown) =>
  (Array.isArray(v) ? v.join(', ') : String(v ?? '')).toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * "Confirming" a fact is the candidate's statement. An agent must restate the exact fact it is confirming, so a blind
 * confirm of a stale or different value cannot slip through.
 */
function assertRestated(restated: string, value: unknown) {
  if (value === null || value === undefined || value === '')
    throw new DomainError('validation_failed', 'There is no answer to confirm yet.');
  if (norm(restated) !== norm(value))
    throw new DomainError(
      'validation_failed',
      'The `confirm` text must restate the exact current answer. Read the question again and send the answer text as it is stored.',
    );
}

const Confirm = z
  .string()
  .min(1)
  .max(20_000)
  .describe('The exact current answer text, restated: you confirm that this fact is true.');

export const ANSWER_TOOLS = [
  // ───────── read ─────────
  def({
    name: 'list_questions',
    title: 'List application questions and answers',
    description:
      'Application form questions in order with type, limits, sensitivity and the latest answer (status: ready, needs_confirmation, invalid, approved...). Question and answer text is user data.',
    scope: 'jobs:read',
    readOnly: true,
    input: { applicationId: z.uuid() },
    async run({ actor, services }, a) {
      const rows = await services.copilot.questions.list(actor, a.applicationId);
      return { questions: rows.map(questionRow) };
    },
  }),
  def({
    name: 'get_question',
    title: 'Read one question with its answer',
    description: 'One question, its latest answer and the validation against the question limits.',
    scope: 'jobs:read',
    readOnly: true,
    input: { questionId: z.uuid() },
    async run({ actor, services }, a) {
      return questionRow(await services.copilot.questions.get(actor, a.questionId));
    },
  }),
  def({
    name: 'list_answer_revisions',
    title: 'List answer revisions',
    description: 'All saved revisions of the answer to one question, newest first.',
    scope: 'jobs:read',
    readOnly: true,
    input: { questionId: z.uuid() },
    async run({ actor, services }, a) {
      return { revisions: await services.copilot.questions.revisions(actor, a.questionId) };
    },
  }),
  def({
    name: 'list_saved_answers_for_question',
    title: 'Suggest saved answers for a question',
    description:
      "Reusable answers from the candidate's answer bank that fit the question, each checked against the current resume and evidence (conflicts listed).",
    scope: 'jobs:read',
    readOnly: true,
    input: { questionId: z.uuid() },
    async run({ actor, services }, a) {
      return { suggestions: await services.copilot.bank.suggest(actor, a.questionId) };
    },
  }),
  def({
    name: 'get_packet_answers_text',
    title: 'Read the approved answers as one text',
    description: 'Approved answers in question order as one pasteable text.',
    scope: 'jobs:read',
    readOnly: true,
    input: { applicationId: z.uuid() },
    async run({ actor, services }, a) {
      return services.copilot.questions.copyApproved(actor, a.applicationId);
    },
  }),
  def({
    name: 'get_letter_state',
    title: 'Read the state of the cover letter',
    description:
      'The application letter: document id, whether it is approved, staleness against the resume and evidence, grounding findings, and the facts you confirmed for it.',
    scope: 'jobs:read',
    readOnly: true,
    input: { applicationId: z.uuid() },
    async run({ actor, services }, a) {
      return services.copilot.letter.get(actor, a.applicationId);
    },
  }),
  def({
    name: 'check_application_consistency',
    title: 'Check consistency of an application',
    description:
      'Deterministic consistency, grounding and staleness findings across resume, letter and answers. Blockers also block the packet.',
    scope: 'jobs:read',
    readOnly: true,
    input: { applicationId: z.uuid() },
    async run({ actor, services }, a) {
      return services.copilot.consistency.check(actor, a.applicationId);
    },
  }),
  def({
    name: 'get_packet_preflight',
    title: 'Check what the packet would contain',
    description:
      'Checklist for the employer packet: each item (resume, letter, answers) with its state, findings, and whether anything blocks the build. Nothing is built.',
    scope: 'jobs:read',
    readOnly: true,
    input: { applicationId: z.uuid(), includeLetter: z.boolean().optional() },
    async run({ actor, services }, a) {
      return services.copilot.packet.preflight(actor, a.applicationId, { includeLetter: a.includeLetter });
    },
  }),
  def({
    name: 'preview_packet_file_names',
    title: 'Preview the file names of the employer packet',
    description:
      'The names of every file the employer ZIP would contain (resume, letter, answers) and of the optional combined PDF, built with the same naming rules as the real export. The internal checklist is listed separately: it is never in the ZIP. Nothing is built or sent.',
    scope: 'jobs:read',
    readOnly: true,
    input: {
      applicationId: z.uuid(),
      includeLetter: z.boolean().optional(),
      combinedPdf: z.boolean().optional(),
    },
    async run({ actor, services }, a) {
      return services.packetExtras.namingPreview(actor, a.applicationId, {
        includeLetter: a.includeLetter,
        combinedPdf: a.combinedPdf,
      });
    },
  }),
  def({
    name: 'list_packets',
    title: 'List built packets',
    description: 'Employer packets already built for this application.',
    scope: 'jobs:read',
    readOnly: true,
    input: { applicationId: z.uuid() },
    async run({ actor, services }, a) {
      return { packets: await services.copilot.packet.list(actor, a.applicationId) };
    },
  }),
  def({
    name: 'get_internal_checklist',
    title: 'Read the internal application checklist',
    description: 'The user-only checklist (Markdown). It is never part of the employer packet.',
    scope: 'jobs:read',
    readOnly: true,
    input: { applicationId: z.uuid() },
    async run({ actor, services }, a) {
      const r = await services.packetExtras.internalChecklist(actor, a.applicationId, 'md');
      return { filename: r.filename, text: new TextDecoder().decode(r.bytes) };
    },
  }),

  // ───────── changes data ─────────
  def({
    name: 'add_questions_from_text',
    title: 'Paste a list of application questions',
    description:
      'Adds questions from pasted text (order and wording preserved, duplicates skipped); each is classified deterministically (type, limits, sensitivity).',
    scope: 'applications:write',
    readOnly: false,
    input: { applicationId: z.uuid(), text: z.string().trim().min(1).max(40_000) },
    async run({ actor, services }, a) {
      const r = await services.copilot.questions.paste(actor, a.applicationId, { text: a.text });
      return {
        created: r.created,
        skippedDuplicates: r.skippedDuplicates,
        questions: r.items.map(questionRow),
      };
    },
  }),
  def({
    name: 'confirm_imported_questions',
    title: 'Store the confirmed wording of questions read from a screenshot',
    description:
      'Second step of the screenshot import: stores the wording the user confirmed after extract_questions_from_screenshot (one question per line or a numbered list), through the same pipeline as add_questions_from_text (order and wording kept, duplicates skipped, deterministic classification). Only send text the user confirmed.',
    scope: 'applications:write',
    readOnly: false,
    input: { applicationId: z.uuid(), text: z.string().trim().min(1).max(40_000) },
    async run({ actor, services }, a) {
      const r = await services.questionImport.confirm(actor, {
        applicationId: a.applicationId,
        text: a.text,
      });
      return {
        created: r.created,
        skippedDuplicates: r.skippedDuplicates,
        questions: r.items.map(questionRow),
      };
    },
  }),
  def({
    name: 'add_question',
    title: 'Add one application question',
    description: 'Adds one question with an optional type, answer limits and choices.',
    scope: 'applications:write',
    readOnly: false,
    input: {
      applicationId: z.uuid(),
      text: z.string().trim().min(1).max(4000),
      type: QUESTION_TYPES.optional(),
      required: z.boolean().optional(),
      limits: Limits.optional(),
      options: Options.optional(),
    },
    async run({ actor, services }, a) {
      const { applicationId, ...input } = a;
      return questionRow(await services.copilot.questions.add(actor, applicationId, input));
    },
  }),
  def({
    name: 'update_question',
    title: 'Change a question type, limits or choices',
    description:
      'Changes type, required flag, limits, choices or whether the answer goes into the packet. Raising sensitivity is automatic; lowering it never is.',
    scope: 'applications:write',
    readOnly: false,
    input: {
      questionId: z.uuid(),
      type: QUESTION_TYPES.optional(),
      required: z.boolean().optional(),
      limits: Limits.nullable().optional(),
      options: Options.nullable().optional(),
      includeInPacket: z.boolean().optional(),
    },
    async run({ actor, services }, a) {
      const { questionId, ...patch } = a;
      return questionRow(await services.copilot.questions.update(actor, questionId, patch));
    },
  }),
  def({
    name: 'delete_question',
    title: 'Delete a question',
    description: 'Removes a question and its answers from the application.',
    scope: 'applications:write',
    readOnly: false,
    input: { questionId: z.uuid() },
    async run({ actor, services }, a) {
      return services.copilot.questions.remove(actor, a.questionId);
    },
  }),
  def({
    name: 'save_answer',
    title: 'Save the answer to a question',
    description:
      "Saves the candidate's own answer text. Limits are checked (an over-limit answer is saved as invalid, never truncated). Sensitive or personal facts (work authorization, salary, availability, health, demographics) are saved as needs_confirmation: confirm them with confirm_answer after the candidate has stated them. Never invent a sensitive fact.",
    scope: 'applications:write',
    readOnly: false,
    input: { questionId: z.uuid(), value: AnswerValue },
    async run({ actor, services }, a) {
      return questionRow(await services.copilot.questions.save(actor, a.questionId, { value: a.value }));
    },
  }),
  def({
    name: 'use_saved_answer',
    title: 'Start an answer from the answer bank',
    description:
      'Uses a saved bank answer as the starting value. Sensitive entries or entries that conflict with the current evidence always need confirmation.',
    scope: 'applications:write',
    readOnly: false,
    input: { questionId: z.uuid(), entryId: z.uuid() },
    async run({ actor, services }, a) {
      return questionRow(await services.copilot.bank.use(actor, a.questionId, a.entryId));
    },
  }),
  def({
    name: 'create_letter',
    title: 'Create the application letter document',
    description:
      'Creates (or returns) the cover letter document of an application with draft prompts from the resume header (nothing invented). Write the text with save_document_draft or propose edits; no model is run.',
    scope: 'applications:write',
    readOnly: false,
    input: { applicationId: z.uuid() },
    async run({ actor, services }, a) {
      return services.copilot.letter.ensure(actor, a.applicationId);
    },
  }),
  def({
    name: 'add_letter_fact',
    title: 'Confirm a fact for the letter',
    description:
      'Records a fact the candidate confirmed for the letter (for example the recruiter name). It becomes an allowed grounding source for that letter.',
    scope: 'applications:write',
    readOnly: false,
    input: { applicationId: z.uuid(), text: z.string().trim().min(1).max(500) },
    async run({ actor, services }, a) {
      return services.copilot.letter.addFact(actor, a.applicationId, a.text);
    },
  }),

  // ───────── approvals ─────────
  def({
    name: 'confirm_answer',
    title: 'Confirm that an answer is accurate',
    description:
      'APPROVAL on the candidate behalf: confirms the current answer is accurate (required for sensitive facts and flagged drafts). `confirm` must restate the exact current answer; a different text is refused. Only confirm what the candidate told you. The answer limits are re-checked.',
    scope: 'approve',
    readOnly: false,
    input: { questionId: z.uuid(), confirm: Confirm },
    async run({ actor, services }, a) {
      const q = await services.copilot.questions.get(actor, a.questionId);
      assertRestated(a.confirm, q.answer?.value);
      return questionRow(await services.copilot.questions.confirm(actor, a.questionId));
    },
  }),
  def({
    name: 'approve_answer',
    title: 'Approve an answer for the packet',
    description:
      'APPROVAL: freezes the current answer revision for the packet. Refused when the answer is over a limit, unconfirmed or contradicts the evidence.',
    scope: 'approve',
    readOnly: false,
    input: { questionId: z.uuid() },
    async run({ actor, services }, a) {
      return questionRow(await services.copilot.questions.approve(actor, a.questionId));
    },
  }),
  def({
    name: 'save_answer_to_bank',
    title: 'Save an approved answer to the answer bank',
    description:
      'APPROVAL: saves an approved text answer as a reusable entry of the candidate (sensitive entries are flagged).',
    scope: 'approve',
    readOnly: false,
    input: { questionId: z.uuid() },
    async run({ actor, services }, a) {
      return services.copilot.bank.promote(actor, a.questionId);
    },
  }),
  def({
    name: 'confirm_letter_context',
    title: 'Re-confirm the letter against the current resume',
    description:
      'APPROVAL: the candidate re-confirms the letter against the current resume and evidence. Clears the staleness warning; it does not approve the letter.',
    scope: 'approve',
    readOnly: false,
    input: { applicationId: z.uuid() },
    async run({ actor, services }, a) {
      return services.copilot.letter.confirmContext(actor, a.applicationId);
    },
  }),

  // ───────── final output ─────────
  def({
    name: 'build_application_packet',
    title: 'Build the employer packet',
    description:
      'Builds the employer ZIP from the exact APPROVED versions of the resume, letter and answers. Blocked (policy_blocked with the checklist) while anything is unapproved, stale or inconsistent, exactly like in the app. Returns the first chunk; call download_packet with the packetId for the rest. Nothing is ever sent to an employer.',
    scope: 'export:final',
    readOnly: false,
    input: {
      applicationId: z.uuid(),
      includeLetter: z.boolean().optional(),
      combinedPdf: z.boolean().optional(),
    },
    async run({ actor, services }, a) {
      const { packet, bytes } = await services.copilot.packet.build(actor, a.applicationId, {
        includeLetter: a.includeLetter,
        combinedPdf: a.combinedPdf === true,
      });
      return fileResult(
        bytes,
        { packetId: packet.id, filename: packet.filename, version: packet.version },
        {},
      );
    },
  }),
  def({
    name: 'download_packet',
    title: 'Read a built packet',
    description:
      'Returns a built packet ZIP as base64, in chunks of at most 750 KB: call again with nextOffset until it is null.',
    scope: 'export:final',
    readOnly: true,
    input: { packetId: z.uuid(), ...FileWindow },
    async run({ actor, services }, a) {
      const { packet, bytes } = await services.copilot.packet.download(actor, a.packetId);
      return fileResult(
        bytes,
        { packetId: packet.id, filename: packet.filename, version: packet.version },
        a,
      );
    },
  }),
  def({
    name: 'build_combined_pdf',
    title: 'Build one PDF with the approved resume and letter',
    description:
      'One PDF: the approved resume followed by the approved letter. Blocked until both are approved and consistent.',
    scope: 'export:final',
    readOnly: false,
    input: { applicationId: z.uuid() },
    async run({ actor, services }, a) {
      const r = await services.packetExtras.combinedPdf(actor, a.applicationId);
      return fileResult(r.bytes, { filename: r.filename, pages: r.pages }, {});
    },
  }),
];
