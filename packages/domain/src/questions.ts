import { z } from 'zod';
import { Id } from './common';

export const QuestionType = z.enum([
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
export type QuestionType = z.infer<typeof QuestionType>;

export const CountMode = z.enum(['codepoints', 'utf16', 'utf8_bytes']);
export type CountMode = z.infer<typeof CountMode>;

export const AnswerLimits = z.object({
  maxWords: z.number().int().positive().optional(),
  maxChars: z.number().int().positive().optional(),
  minChars: z.number().int().min(0).optional(),
  countMode: CountMode.default('codepoints'),
});
export type AnswerLimits = z.infer<typeof AnswerLimits>;

export const QuestionSensitivity = z.enum(['normal', 'personal', 'sensitive']);

export const ApplicationQuestion = z.object({
  id: Id,
  applicationId: Id,
  originalText: z.string().min(1).max(4000),
  type: QuestionType,
  required: z.boolean(),
  options: z.array(z.object({ id: z.string().min(1).max(80), label: z.string().max(400) })).optional(),
  limits: AnswerLimits.optional(),
  sensitivity: QuestionSensitivity,
  order: z.number().int().min(0),
  sourceSpanId: Id.optional(),
});
export type ApplicationQuestion = z.infer<typeof ApplicationQuestion>;

export const AnswerStatus = z.enum(['draft', 'needs_confirmation', 'invalid', 'ready', 'approved']);
export type AnswerStatus = z.infer<typeof AnswerStatus>;

export const AnswerValue = z.union([z.string(), z.array(z.string()), z.number(), z.boolean(), z.null()]);

export const AnswerProposal = z.object({
  questionId: Id,
  value: AnswerValue,
  claimIds: z.array(Id).default([]),
  companySourceIds: z.array(Id).default([]),
  rationale: z.string().max(2000),
  missingFacts: z.array(z.string().max(400)).default([]),
  status: AnswerStatus,
  contextHash: z.string(),
});
export type AnswerProposal = z.infer<typeof AnswerProposal>;
