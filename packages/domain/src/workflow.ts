import { z } from 'zod';

export const StepKind = z.enum(['deterministic', 'model', 'tool', 'review', 'human']);
export type StepKind = z.infer<typeof StepKind>;

/** Safe declarative condition DSL — no arbitrary eval (§10.1). */
export type SafeCondition =
  | { all: SafeCondition[] }
  | { any: SafeCondition[] }
  | { not: SafeCondition }
  | { path: string; op: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'exists' | 'in'; value?: unknown };

export const SafeCondition: z.ZodType<SafeCondition> = z.lazy(() =>
  z.union([
    z.object({ all: z.array(SafeCondition).min(1).max(20) }),
    z.object({ any: z.array(SafeCondition).min(1).max(20) }),
    z.object({ not: SafeCondition }),
    z.object({
      path: z.string().regex(/^[A-Za-z0-9_.]{1,120}$/),
      op: z.enum(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'exists', 'in']),
      value: z.unknown().optional(),
    }),
  ]),
);

export const WorkflowNode = z.object({
  id: z.string().regex(/^[a-z0-9_-]{1,64}$/),
  kind: StepKind,
  operation: z.string().min(1).max(80),
  label: z.string().max(120).optional(),
  skillVersionIds: z.array(z.string()).default([]),
  dependsOn: z.array(z.string()).default([]),
  inputMapping: z.record(z.string(), z.string()).default({}),
  timeoutMs: z.number().int().min(1000).max(600_000).default(120_000),
  maxAttempts: z.number().int().min(1).max(5).default(2),
  optional: z.boolean().default(false),
  condition: SafeCondition.optional(),
  onFailure: z.enum(['stop', 'review', 'skip_optional']).default('stop'),
  /** Optional per-step AI provider override (model/review steps only). Never a silent fallback. */
  providerId: z.uuid().optional(),
});
export type WorkflowNode = z.infer<typeof WorkflowNode>;

export const RunState = z.enum([
  'queued',
  'running',
  'awaiting_input',
  'awaiting_approval',
  /** A model step waits for an external agent to submit its output over MCP (no lease held, no retry spent). */
  'awaiting_model',
  'cancel_requested',
  'cancelled',
  'failed',
  'completed',
]);
export type RunState = z.infer<typeof RunState>;

export const RUN_LIMITS = {
  maxModelCalls: 20,
  maxToolCalls: 40,
  maxRepairCycles: 2,
  modelCallTimeoutMs: 120_000,
  activeRunTimeoutMs: 600_000,
} as const;

export const RunEventType = z.enum([
  'run.started',
  'step.started',
  'step.completed',
  'step.failed',
  'assistant.delta',
  'tool.started',
  'tool.completed',
  'proposal.created',
  'input.required',
  'approval.required',
  'budget.warning',
  'model.waiting',
  'run.completed',
  'run.failed',
  'run.cancelled',
]);
export type RunEventType = z.infer<typeof RunEventType>;
