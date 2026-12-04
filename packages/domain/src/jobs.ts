import { z } from 'zod';
import { Id } from './common';

export const RequirementPriority = z.enum(['must', 'preferred', 'other']);
export type RequirementPriority = z.infer<typeof RequirementPriority>;

export const RequirementType = z.enum(['skill', 'experience', 'credential', 'logistics', 'responsibility']);
export type RequirementType = z.infer<typeof RequirementType>;

export const Requirement = z.object({
  id: Id,
  jobSnapshotId: Id,
  phrase: z.string().min(1).max(500),
  canonical: z.string().min(1).max(200),
  priority: RequirementPriority,
  type: RequirementType,
  weight: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  sourceSpanId: Id.nullable(),
  overrideReason: z.string().max(500).optional(),
});
export type Requirement = z.infer<typeof Requirement>;

export const MatchGrade = z.enum(['direct', 'transferable', 'partial', 'unknown', 'missing', 'conflicting']);
export type MatchGrade = z.infer<typeof MatchGrade>;

export const KeywordState = z.enum(['exact', 'alias', 'semantic', 'absent']);
export type KeywordState = z.infer<typeof KeywordState>;

export const DEFAULT_PRIORITY_WEIGHT: Record<RequirementPriority, 1 | 2 | 3> = {
  must: 3,
  preferred: 2,
  other: 1,
};

export const ApplicationStatus = z.enum([
  'saved',
  'analyzing',
  'drafting',
  'ready',
  'applied',
  /** A recruiter or the employer got in touch (call, email or message) before any interview. */
  'contacted',
  'interviewing',
  'offer',
  'rejected',
  'withdrawn',
  'archived',
]);
export type ApplicationStatus = z.infer<typeof ApplicationStatus>;
