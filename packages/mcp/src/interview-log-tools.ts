/**
 * Interview log over MCP (ADR-0012 parity, ADR-0015): the same list, create, update, delete and insights as the
 * Interview tab of an application and the Results page. The log is the candidate's own account: record only what
 * they tell you, never invent feedback, ratings or outcomes.
 */
import {
  InterviewFormat,
  InterviewKind,
  InterviewOutcome,
  InterviewPerson,
  InterviewQuestion,
  InterviewStatus,
} from '@resume-studio/domain';
import { z } from 'zod';
import { def } from './tool-def';

const OWN_WORDS =
  'Record only what the candidate told you: their notes, ratings, strengths, things to improve and the outcome are theirs.';

const rating = z.number().int().min(1).max(5).nullable();

/** Every field optional: a create fills the rest with defaults, an update changes only what it names. */
const FIELDS = {
  kind: InterviewKind.optional().describe(
    'recruiter_screen, hiring_manager, technical, live_coding, take_home, system_design, behavioral, case_study, presentation, team_fit, founder, executive, reference_check, final or other.',
  ),
  title: z.string().trim().max(160).optional().describe('Free label, e.g. "Pair programming with the CTO".'),
  round: z.number().int().min(1).max(20).nullable().optional(),
  format: InterviewFormat.optional().describe('video, phone, onsite, async or other.'),
  status: InterviewStatus.optional().describe('planned, done, cancelled, rescheduled or no_show.'),
  scheduledAt: z.iso
    .datetime({ offset: true })
    .nullable()
    .optional()
    .describe('ISO 8601 with the offset, e.g. 2026-12-11T14:00:00+01:00 for 14:00 in Paris in winter.'),
  durationMinutes: z.number().int().min(5).max(600).nullable().optional(),
  location: z.string().trim().max(500).optional().describe('A place, or a meeting link.'),
  interviewers: z.array(InterviewPerson).max(20).optional(),
  prepNotes: z.string().trim().max(10_000).optional().describe('What to prepare, before the interview.'),
  notes: z.string().trim().max(20_000).optional().describe('How it went, in the candidate’s words.'),
  questions: z
    .array(InterviewQuestion)
    .max(60)
    .optional()
    .describe('Questions asked, with the answer given and how it went (well, ok, poorly).'),
  strengths: z.array(z.string().trim().min(1).max(300)).max(30).optional(),
  improvements: z.array(z.string().trim().min(1).max(300)).max(30).optional(),
  selfRating: rating.optional().describe('How the candidate felt it went, 1 (badly) to 5 (very well).'),
  difficulty: rating.optional().describe('How hard it was, 1 (easy) to 5 (very hard).'),
  outcome: InterviewOutcome.optional().describe('pending, passed, not_passed, unknown or withdrew.'),
  feedback: z.string().trim().max(10_000).optional().describe('Feedback the employer gave.'),
  nextSteps: z.string().trim().max(4000).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
};

export const INTERVIEW_LOG_TOOLS = [
  def({
    name: 'list_application_interviews',
    title: 'List the interviews of an application',
    description:
      'The interviews logged for one application, by date: type, format, time, people, prep, notes, questions, strengths, things to improve, ratings and outcome.',
    scope: 'jobs:read',
    readOnly: true,
    input: { applicationId: z.uuid() },
    async run({ actor, services }, a) {
      return { items: await services.interviews.list(actor, a.applicationId) };
    },
  }),
  def({
    name: 'list_candidate_interviews',
    title: 'List every interview of a candidate',
    description:
      'All interviews logged across the applications of one candidate, by date, with job and company.',
    scope: 'jobs:read',
    readOnly: true,
    input: { candidateId: z.uuid() },
    async run({ actor, services }, a) {
      return { items: await services.interviews.listForCandidate(actor, a.candidateId) };
    },
  }),
  def({
    name: 'get_application_interview',
    title: 'Read one logged interview',
    description: 'One logged interview with every detail.',
    scope: 'jobs:read',
    readOnly: true,
    input: { interviewId: z.uuid() },
    async run({ actor, services }, a) {
      return services.interviews.get(actor, a.interviewId);
    },
  }),
  def({
    name: 'log_application_interview',
    title: 'Log an interview',
    description: `Adds an interview to an application, planned or already held. Unless moveStatus is false, an application not yet at the interview stage moves to "interviewing" so Results counts it. ${OWN_WORDS}`,
    scope: 'applications:write',
    readOnly: false,
    input: {
      applicationId: z.uuid(),
      ...FIELDS,
      moveStatus: z.boolean().default(true),
    },
    async run({ actor, services }, a) {
      const { applicationId, moveStatus, ...fields } = a;
      return services.interviews.create(actor, applicationId, fields, { moveStatus });
    },
  }),
  def({
    name: 'update_application_interview',
    title: 'Update a logged interview',
    description: `Changes only the fields given (null clears a date, round or rating). Lists such as questions or strengths are replaced whole: read the interview first and send the full list. ${OWN_WORDS}`,
    scope: 'applications:write',
    readOnly: false,
    input: { interviewId: z.uuid(), ...FIELDS },
    async run({ actor, services }, a) {
      const { interviewId, ...patch } = a;
      return services.interviews.update(actor, interviewId, patch);
    },
  }),
  def({
    name: 'delete_application_interview',
    title: 'Delete a logged interview',
    description: 'Deletes one logged interview, like the delete button in the Interview tab.',
    scope: 'applications:write',
    readOnly: false,
    input: { interviewId: z.uuid() },
    async run({ actor, services }, a) {
      return services.interviews.remove(actor, a.interviewId);
    },
  }),
  def({
    name: 'get_interview_insights',
    title: 'Read what the interview log shows',
    description:
      'Across a candidate’s interviews: the next ones, past ones still waiting for notes, counts and outcomes by type, average ratings, the strengths and things to improve that come back, tags, and the questions that went poorly. Counts only, no prediction.',
    scope: 'jobs:read',
    readOnly: true,
    input: { candidateId: z.uuid() },
    async run({ actor, services }, a) {
      return services.interviews.insights(actor, a.candidateId);
    },
  }),
];
