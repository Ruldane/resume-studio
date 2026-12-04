import { z } from 'zod';

/**
 * Interview log (ADR-0015): the interviews of one application as the candidate records them, before and after each
 * one. Everything here is the candidate's own account; nothing is sent and nothing is scored by a model.
 */
export const InterviewKind = z.enum([
  'recruiter_screen',
  'hiring_manager',
  'technical',
  'live_coding',
  'take_home',
  'system_design',
  'behavioral',
  'case_study',
  'presentation',
  'team_fit',
  'founder',
  'executive',
  'reference_check',
  'final',
  'other',
]);
export type InterviewKind = z.infer<typeof InterviewKind>;

export const InterviewFormat = z.enum(['video', 'phone', 'onsite', 'async', 'other']);
export type InterviewFormat = z.infer<typeof InterviewFormat>;

/** Where the interview stands: planned, done, or did not take place as planned. */
export const InterviewStatus = z.enum(['planned', 'done', 'cancelled', 'rescheduled', 'no_show']);
export type InterviewStatus = z.infer<typeof InterviewStatus>;

/** What came of it, as far as the candidate knows. */
export const InterviewOutcome = z.enum(['pending', 'passed', 'not_passed', 'unknown', 'withdrew']);
export type InterviewOutcome = z.infer<typeof InterviewOutcome>;

export const InterviewPerson = z.object({
  name: z.string().trim().max(120).default(''),
  role: z.string().trim().max(120).default(''),
});
export type InterviewPerson = z.infer<typeof InterviewPerson>;

/** A question they asked, what the candidate answered and how it went. */
export const InterviewQuestion = z.object({
  question: z.string().trim().min(1).max(1000),
  answer: z.string().trim().max(4000).default(''),
  went: z.enum(['well', 'ok', 'poorly']).nullable().default(null),
});
export type InterviewQuestion = z.infer<typeof InterviewQuestion>;

const item = z.string().trim().min(1).max(300);
const rating = z.number().int().min(1).max(5).nullable();

/**
 * Every field, none with a default: a create fills the gaps from INTERVIEW_DEFAULTS, a patch changes only what it
 * names (zod 4 would apply defaults inside `.partial()` and reset untouched fields).
 */
export const InterviewFields = z.object({
  kind: InterviewKind,
  /** Free label, e.g. "Pair programming with the CTO"; required in practice when kind is "other". */
  title: z.string().trim().max(160),
  round: z.number().int().min(1).max(20).nullable(),
  format: InterviewFormat,
  status: InterviewStatus,
  /** ISO 8601 with an offset, e.g. 2026-12-11T14:00:00+01:00. */
  scheduledAt: z.iso.datetime({ offset: true }).nullable(),
  durationMinutes: z.number().int().min(5).max(600).nullable(),
  /** A place, or a meeting link. */
  location: z.string().trim().max(500),
  interviewers: z.array(InterviewPerson).max(20),
  /** What to prepare, before the interview. */
  prepNotes: z.string().trim().max(10_000),
  /** How it went, in the candidate's words. */
  notes: z.string().trim().max(20_000),
  questions: z.array(InterviewQuestion).max(60),
  strengths: z.array(item).max(30),
  improvements: z.array(item).max(30),
  /** How the candidate felt it went, 1 (badly) to 5 (very well). */
  selfRating: rating,
  /** How hard it was, 1 (easy) to 5 (very hard). */
  difficulty: rating,
  outcome: InterviewOutcome,
  /** Feedback the employer gave, if any. */
  feedback: z.string().trim().max(10_000),
  nextSteps: z.string().trim().max(4000),
  tags: z.array(z.string().trim().min(1).max(40)).max(20),
});
export type InterviewFields = z.infer<typeof InterviewFields>;

export const InterviewPatch = InterviewFields.partial();
export type InterviewPatch = z.infer<typeof InterviewPatch>;

export const INTERVIEW_DEFAULTS: InterviewFields = {
  kind: 'other',
  title: '',
  round: null,
  format: 'video',
  status: 'planned',
  scheduledAt: null,
  durationMinutes: null,
  location: '',
  interviewers: [],
  prepNotes: '',
  notes: '',
  questions: [],
  strengths: [],
  improvements: [],
  selfRating: null,
  difficulty: null,
  outcome: 'pending',
  feedback: '',
  nextSteps: '',
  tags: [],
};

export const INTERVIEW_KIND_LABEL: Record<InterviewKind, string> = {
  recruiter_screen: 'Recruiter screen',
  hiring_manager: 'Hiring manager',
  technical: 'Technical',
  live_coding: 'Live coding',
  take_home: 'Take-home',
  system_design: 'System design',
  behavioral: 'Behavioral',
  case_study: 'Case study',
  presentation: 'Presentation',
  team_fit: 'Team fit',
  founder: 'Founder',
  executive: 'Executive',
  reference_check: 'Reference check',
  final: 'Final round',
  other: 'Other',
};
