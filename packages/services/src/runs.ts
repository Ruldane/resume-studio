/**
 * Durable run engine (SPEC §10, A13). A run is a pinned workflow (or one ad-hoc step) executed one step per queue
 * task. Guarantees:
 *  - state lives in PostgreSQL (runs, run_steps, run_events, tasks); no in-memory progress;
 *  - one commit per step: step output, proposals, events, usage, the next task and the finished task are written in a
 *    single transaction that also proves the worker still holds the lease, so a dead or superseded worker leaves no
 *    partial or duplicate writes and completed steps never re-run;
 *  - cancel is race-safe (row lock) and propagates an AbortSignal to the provider call;
 *  - human steps persist as `awaiting_input` with no open provider request;
 *  - outputs that change documents are proposals only, created through the tool broker after deterministic checks.
 */
import {
  type AdapterOptions,
  type DraftOperation,
  getOperationContract,
  type OperationContract,
  PROVIDER_LABELS,
  ProviderError,
  type ProviderType,
  retryDelayMs,
} from '@resume-studio/ai';
import {
  type Db,
  type DbOrTx,
  modelTasks,
  proposals,
  runEvents,
  runSteps,
  runs,
  tasks,
  workflowVersions,
} from '@resume-studio/db';
import {
  DomainError,
  isModelTaskPending,
  POLICY_VERSION,
  pendingTaskIds,
  RUN_LIMITS,
  type RunEventType,
  type RunState,
  type SafeCondition,
  WorkflowNode,
} from '@resume-studio/domain';
import { paginate, renderPdf, verifyArtifact } from '@resume-studio/renderer';
import { redactObject, safeErrorMessage } from '@resume-studio/security';
import {
  effectivePermissions,
  HOST_PERMISSIONS,
  type HostPermission,
  isHostPermission,
} from '@resume-studio/skills';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type Actor, candidateInScope, requireWrite } from './actor';
import { audit } from './audit';
import { loadCandidate } from './candidates';
import { MCP_READ_PERMISSION } from './mcp-connections';
import type { TaskClass } from './model-routing';
import { EXTERNAL_AGENT_LABEL, type ModelTarget, type ProviderService } from './providers';
import {
  extractRequirementsOutput,
  factReview,
  isDeterministicNode,
  matchEvidenceOutput,
  policyCheck,
  previewProposals,
} from './run-deterministic';
import {
  assemblePrompt,
  evaluateCondition,
  hashOf,
  type PromptInputs,
  parallelGroups,
  planOrder,
} from './run-plan';
import { type ClaimResult, createTaskQueue, LeaseLostError } from './run-queue';
import {
  type BrokerTool,
  buildDraftOperations,
  type ClaimLite,
  createToolBroker,
  HOST_TOOLS,
  type JobLite,
  type ModelEdit,
  type ProposalWriter,
  type RunDataSources,
  type ToolContext,
  ToolDeniedError,
} from './run-tools';
import type { RunSkill, RunSkillSource } from './skills';

// ───────────────────────────── public contracts ─────────────────────────────

/** Default skill source: no skills are injected into prompts. */
export const noRunSkills: RunSkillSource = { select: async () => [] };

/** Test seam: a thrown SimulatedCrash behaves like a killed process (no cleanup, lease left to expire). */
export class SimulatedCrash extends Error {
  override readonly name = 'SimulatedCrash';
}

export interface RunHooks {
  /** Called after the provider work and before the step commit transaction. */
  beforeCommit?: (info: {
    runId: string;
    nodeId: string;
    attempt: number;
    workerId: string;
  }) => void | Promise<void>;
}

export interface RunServiceDeps {
  providers: ProviderService;
  data: RunDataSources;
  proposals: ProposalWriter;
  skillSource?: RunSkillSource;
  /** Host grants (workspace administrator). Effective step permissions never exceed these. */
  grantedPermissions?: readonly HostPermission[];
  adapterOptions?: AdapterOptions;
  now?: () => Date;
  random?: () => number;
  /** Lease length for claimed tasks. */
  leaseMs?: number;
  /** Heartbeat / cancel-poll interval while a step is executing. */
  heartbeatMs?: number;
  hooks?: RunHooks;
  /**
   * External MCP read tools for a candidate (enabled + consented connections only). Only `tool` steps whose operation
   * is an `ext_*` broker tool can call them, and only when the workspace grants `mcp:external`.
   */
  mcpTools?: (actor: Actor, candidateId: string) => Promise<ReadonlyArray<BrokerTool>>;
}

/** Workspace ceiling for skill permissions. `script:execute` is always denied by `effectivePermissions`. */
export const DEFAULT_GRANTS: readonly HostPermission[] = HOST_PERMISSIONS;
export const MAX_ACTIVE_RUNS_PER_WORKSPACE = 25;
const TASK_KIND = 'run.step';
const TERMINAL: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled']);

export const CreateRunInput = z.object({
  candidateId: z.uuid(),
  /** Ad-hoc single step; ignored when a workflow version is given. Defaults to `free_text`. */
  operation: z
    .string()
    .regex(/^[a-z0-9_]{1,80}$/)
    .optional(),
  workflowVersionId: z.uuid().optional(),
  request: z.string().trim().min(1).max(8_000),
  applicationId: z.uuid().optional(),
  documentId: z.uuid().optional(),
  profileId: z.uuid().optional(),
  providerId: z.uuid().optional(),
  /** `thorough` also runs the optional model review steps of a workflow (condition `run.input.reviewDepth`). */
  reviewDepth: z.enum(['standard', 'thorough']).optional(),
  /** Hard page limit for resume drafts: drafting re-asks the model, and the policy gate blocks a longer draft. */
  maxPages: z.number().int().min(1).max(8).optional(),
});

export const AnswerInput = z.object({
  nodeId: z.string().min(1).max(64),
  answer: z.string().trim().max(8_000).optional(),
  skip: z.boolean().optional(),
});

const Snapshot = z.object({
  nodes: z.array(WorkflowNode),
  plan: z.array(z.string()),
  provider: z
    .object({ id: z.string(), label: z.string(), providerType: z.string(), model: z.string() })
    .nullable(),
  policyVersion: z.string(),
  candidateRevision: z.number(),
  documentRevision: z.number().nullable(),
  workflowVersionId: z.string().nullable(),
  /** Bounded concurrency for independent model/review steps (workflow policy). 1 = strictly sequential. */
  maxConcurrency: z.number().int().min(1).max(4).default(1),
  /**
   * Model routing frozen at creation (ADR-0011): which task classes run through the external agent, and the API
   * provider for review steps when it differs from `provider` (drafting). Older runs default to API only.
   */
  external: z
    .object({ drafting: z.boolean(), review: z.boolean() })
    .default({ drafting: false, review: false }),
  reviewProvider: z
    .object({ id: z.string(), label: z.string(), providerType: z.string(), model: z.string() })
    .nullable()
    .default(null),
});
type Snapshot = z.infer<typeof Snapshot>;

const RunInput = z.object({
  request: z.string(),
  applicationId: z.string().nullable(),
  documentId: z.string().nullable(),
  profileId: z.string().nullable(),
  operation: z.string().nullable(),
  reviewDepth: z.string().nullable().default(null),
  maxPages: z.number().nullable().default(null),
});
type RunInput = z.infer<typeof RunInput>;

/** How many times a resume draft over the hard page limit is sent back to the model before the gate decides. */
const MAX_FIT_PASSES = 2;

function fitFeedback(pages: number, limit: number, previous: unknown): string {
  const prior = JSON.stringify(previous).slice(0, 60_000);
  return [
    `Page check by the host: the resume with your previous operations applied lays out to ${pages} pages; the hard limit is ${limit}.`,
    `Return the complete revised set of operations. It replaces the previous set, so the resume with it applied must fit in ${limit} page${limit === 1 ? '' : 's'}.`,
    'Condense in this order: tighter wording and merged duplicates, then de-emphasized items, then roles older than about ten years or unrelated to the job (one line each), then skills without job relevance. Keep the evidence for every must-have requirement and every rule above.',
    `Your previous answer, for reference: ${prior}`,
  ].join('\n');
}

const Usage = z.object({
  modelCalls: z.number().default(0),
  toolCalls: z.number().default(0),
  repairCycles: z.number().default(0),
  inputTokens: z.number().default(0),
  outputTokens: z.number().default(0),
  activeMs: z.number().default(0),
});
type Usage = z.infer<typeof Usage>;

const Budget = z.object({
  maxModelCalls: z.number().default(RUN_LIMITS.maxModelCalls),
  maxToolCalls: z.number().default(RUN_LIMITS.maxToolCalls),
  maxRepairCycles: z.number().default(RUN_LIMITS.maxRepairCycles),
  activeRunTimeoutMs: z.number().default(RUN_LIMITS.activeRunTimeoutMs),
});

const TaskPayload = z.object({ runId: z.uuid(), nodeId: z.string(), attempt: z.number().int().min(1) });

type RunRow = typeof runs.$inferSelect;
type StepRow = typeof runSteps.$inferSelect;

/** A failure of a step with a stable code the UI can show. Messages are safe for display. */
class StepFailure extends Error {
  override readonly name = 'StepFailure';
  constructor(
    readonly code: string,
    message: string,
    readonly retryable = false,
    readonly retryAfterMs?: number,
    readonly detail?: string,
  ) {
    super(message);
  }
}

interface BufferedEvent {
  type: RunEventType;
  payload: Record<string, unknown>;
}

interface StepOutcome {
  output: unknown;
  model?: string;
  usage: Partial<Usage>;
  events: BufferedEvent[];
  proposal?: {
    documentId: string;
    baseRevision: number;
    summary: string;
    edits: ModelEdit[];
    operations: DraftOperation[];
    prefetch: NonNullable<ToolContext['prefetched']>;
  };
  metrics: Record<string, unknown>;
}

export type ProcessOutcome =
  | {
      status:
        | 'completed'
        | 'awaiting_input'
        | 'awaiting_model'
        | 'retry_scheduled'
        | 'step_failed'
        | 'cancelled'
        | 'replayed';
      runId: string;
      nodeId: string;
      attempt: number;
    }
  | { status: 'noop' | 'lease_lost' | 'worker_lost'; runId?: string; nodeId?: string; attempt?: number };

// ───────────────────────────── data-source adapter ─────────────────────────────

/** Builds the engine's read interface from the existing services (kept separate so tests can fake it). */
export function createRunDataSources(s: {
  evidence: {
    listClaims(
      actor: Actor,
      candidateId: string,
      q: { status: 'confirmed'; limit: number; offset: number },
    ): Promise<{
      items: Array<ClaimLite & { verification: string; assertionStatus: string; twinIds: string[] }>;
    }>;
  };
  jobs: {
    getApplication(
      actor: Actor,
      id: string,
    ): Promise<{ id: string; candidateId: string; jobId: string; jobSnapshotId: string | null }>;
    get(
      actor: Actor,
      jobId: string,
      opts?: { snapshotId?: string },
    ): Promise<{
      job: { title: string; company: string };
      snapshot: { normalizedText: string };
      requirements: Array<{ id: string; phrase: string; priority: string; weight: number }>;
    }>;
  };
  documents: {
    get(
      actor: Actor,
      id: string,
    ): Promise<{
      id: string;
      candidateId: string;
      applicationId: string | null;
      kind: string;
      title: string;
      draftRevision: number;
      content: unknown;
    }>;
  };
}): RunDataSources {
  return {
    async listConfirmedClaims(actor, candidateId) {
      // Every confirmed claim must stay citable: a single page silently dropped the claims past the first 300.
      // A page is empty only when no row is left (twin folding keeps one claim per group of each page).
      const PAGE = 500;
      const items: Awaited<ReturnType<typeof s.evidence.listClaims>>['items'] = [];
      const seen = new Set<string>();
      for (let offset = 0; ; offset += PAGE) {
        const page = await s.evidence.listClaims(actor, candidateId, {
          status: 'confirmed',
          limit: PAGE,
          offset,
        });
        if (page.items.length === 0) break;
        for (const c of page.items) {
          if (seen.has(c.id) || c.twinIds.some((t) => seen.has(t))) continue;
          seen.add(c.id);
          items.push(c);
        }
      }
      return items
        .filter((c) => c.verification !== 'inferred' && c.verification !== 'unknown')
        .map((c) => ({
          id: c.id,
          entityLabel: c.entityLabel,
          predicate: c.predicate,
          valueText: c.valueText,
        }));
    },
    async getApplication(actor, id) {
      const a = await s.jobs.getApplication(actor, id);
      return { id: a.id, candidateId: a.candidateId, jobId: a.jobId, jobSnapshotId: a.jobSnapshotId };
    },
    async getJob(actor, jobId, snapshotId) {
      const v = await s.jobs.get(actor, jobId, snapshotId ? { snapshotId } : {});
      return {
        title: v.job.title,
        company: v.job.company,
        postingText: v.snapshot.normalizedText,
        requirements: v.requirements.map((r) => ({
          id: r.id,
          phrase: r.phrase,
          priority: r.priority,
          weight: r.weight,
        })),
      } satisfies JobLite;
    },
    async getDocument(actor, id) {
      const d = await s.documents.get(actor, id);
      return { ...d, content: d.content as never };
    },
  };
}

// ───────────────────────────── service ─────────────────────────────

const clock0 = () => new Date();

export function createRunService(db: Db, deps: RunServiceDeps) {
  const now = deps.now ?? clock0;
  const random = deps.random ?? Math.random;
  const leaseMs = deps.leaseMs ?? 60_000;
  const heartbeatMs = deps.heartbeatMs ?? Math.max(1_000, Math.floor(leaseMs / 3));
  const granted = deps.grantedPermissions ?? DEFAULT_GRANTS;
  const skillSource = deps.skillSource ?? noRunSkills;
  const queue = createTaskQueue(db, now);

  /** The identity the engine acts as: system role, but only for the run's own candidate. */
  const workerActor = (run: Pick<RunRow, 'workspaceId' | 'candidateId'>): Actor => ({
    kind: 'system',
    id: 'worker',
    workspaceId: run.workspaceId,
    role: 'owner',
    candidateScope: [run.candidateId],
    scopes: ['*'],
  });

  // ── persistence helpers ──

  async function lockRun(tx: DbOrTx, runId: string): Promise<RunRow | undefined> {
    const [row] = await tx.select().from(runs).where(eq(runs.id, runId)).for('update');
    return row;
  }

  async function appendEvent(
    tx: DbOrTx,
    run: Pick<RunRow, 'id' | 'workspaceId' | 'candidateId'>,
    type: RunEventType,
    stepId: string | null,
    payload: Record<string, unknown> = {},
  ) {
    const [r] = await tx
      .update(runs)
      .set({ nextSeq: sql`${runs.nextSeq} + 1` })
      .where(eq(runs.id, run.id))
      .returning({ next: runs.nextSeq });
    await tx.insert(runEvents).values({
      workspaceId: run.workspaceId,
      candidateId: run.candidateId,
      runId: run.id,
      seq: r!.next - 1,
      type,
      stepId,
      payload: redactObject(payload) as Record<string, unknown>,
      at: now(),
    });
  }

  async function stepRows(tx: DbOrTx, runId: string): Promise<StepRow[]> {
    return tx
      .select()
      .from(runSteps)
      .where(eq(runSteps.runId, runId))
      .orderBy(asc(runSteps.startedAt), asc(runSteps.attempt));
  }

  function snapshotOf(run: RunRow): Snapshot {
    return Snapshot.parse(run.contextSnapshot);
  }
  const inputOf = (run: RunRow): RunInput => RunInput.parse(run.input);
  const usageOf = (run: RunRow): Usage => Usage.parse(run.usage ?? {});
  const budgetOf = (run: RunRow) => Budget.parse(run.budget ?? {});

  const doneSet = (rows: StepRow[]) =>
    new Set(rows.filter((r) => r.state === 'completed' || r.state === 'skipped').map((r) => r.nodeId));

  async function enqueueStep(
    tx: DbOrTx,
    run: Pick<RunRow, 'id' | 'workspaceId'>,
    nodeId: string,
    attempt: number,
    runAt?: Date,
    keySuffix = '',
  ) {
    return queue.enqueue(tx, {
      workspaceId: run.workspaceId,
      kind: TASK_KIND,
      payload: { runId: run.id, nodeId, attempt },
      idempotencyKey: `run:${run.id}:${nodeId}:${attempt}${keySuffix}`,
      runAt,
      maxAttempts: 3,
    });
  }

  async function cancelOpenTasks(tx: DbOrTx, runId: string) {
    await tx
      .update(tasks)
      .set({ state: 'cancelled', lockedUntil: null, updatedAt: now() })
      .where(
        and(
          eq(tasks.kind, TASK_KIND),
          inArray(tasks.state, ['queued']),
          sql`${tasks.payload}->>'runId' = ${runId}`,
        ),
      );
  }

  /**
   * Picks the next node (skipping nodes whose condition is false) and enqueues it, or completes the run.
   * Runs inside the caller's transaction with the run row locked.
   */
  async function scheduleNext(tx: DbOrTx, run: RunRow): Promise<'scheduled' | 'completed'> {
    const snap = snapshotOf(run);
    const byId = new Map(snap.nodes.map((n) => [n.id, n]));
    for (let guard = 0; guard < snap.nodes.length + 1; guard++) {
      const rows = await stepRows(tx, run.id);
      const done = doneSet(rows);
      const nextId = snap.plan.find((id) => !done.has(id));
      if (!nextId) {
        await tx.update(runs).set({ state: 'completed', finishedAt: now() }).where(eq(runs.id, run.id));
        await appendEvent(tx, run, 'run.completed', null, {
          steps: rows.filter((r) => r.state === 'completed').length,
          usage: usageOf((await lockRun(tx, run.id)) ?? run),
        });
        return 'completed';
      }
      const node = byId.get(nextId)!;
      if (node.condition) {
        const input = inputOf(run);
        const scope = {
          input,
          run: { input },
          steps: Object.fromEntries(
            rows.filter((r) => r.state === 'completed').map((r) => [r.nodeId, r.output]),
          ),
        };
        if (!evaluateCondition(node.condition as SafeCondition, scope)) {
          await tx.insert(runSteps).values({
            workspaceId: run.workspaceId,
            candidateId: run.candidateId,
            runId: run.id,
            nodeId: nextId,
            attempt: 1,
            state: 'skipped',
            inputHash: 'condition-false',
            startedAt: now(),
            finishedAt: now(),
          } as typeof runSteps.$inferInsert);
          await appendEvent(tx, run, 'step.completed', nextId, { skipped: true, reason: 'condition_false' });
          continue;
        }
      }
      const attempt = 1 + Math.max(0, ...rows.filter((r) => r.nodeId === nextId).map((r) => r.attempt));
      await enqueueStep(tx, run, nextId, attempt);
      await tx.update(runs).set({ state: 'queued' }).where(eq(runs.id, run.id));
      return 'scheduled';
    }
    throw new Error('scheduleNext did not converge');
  }

  /** Waiting external-agent tasks of a run are cancelled with it (an agent can no longer answer them). */
  async function cancelModelTasks(tx: DbOrTx, runId: string, message: string) {
    await tx
      .update(modelTasks)
      .set({
        status: 'cancelled',
        settledAt: now(),
        outcome: { ok: false, code: 'cancelled', message },
        updatedAt: now(),
      })
      .where(
        and(
          isNull(modelTasks.settledAt),
          inArray(modelTasks.status, ['pending', 'submitted']),
          sql`${modelTasks.origin}->>'runId' = ${runId}`,
        ),
      );
  }

  async function finalizeCancel(tx: DbOrTx, run: RunRow, taskId?: string, reason = 'user') {
    await cancelModelTasks(tx, run.id, 'The run was cancelled.');
    await tx
      .update(runSteps)
      .set({ state: 'cancelled', finishedAt: now() })
      .where(
        and(
          eq(runSteps.runId, run.id),
          inArray(runSteps.state, ['running', 'awaiting_input', 'awaiting_model']),
        ),
      );
    await tx.update(runs).set({ state: 'cancelled', finishedAt: now() }).where(eq(runs.id, run.id));
    await cancelOpenTasks(tx, run.id);
    await appendEvent(tx, run, 'run.cancelled', null, { reason });
    if (taskId) await queue.complete(tx, taskId, { cancelled: true });
  }

  async function failRun(
    tx: DbOrTx,
    run: RunRow,
    nodeId: string | null,
    failure: { code: string; message: string },
    taskId?: string,
  ) {
    await tx
      .update(runs)
      .set({ state: 'failed', finishedAt: now(), error: { ...failure, nodeId } })
      .where(eq(runs.id, run.id));
    await cancelOpenTasks(tx, run.id);
    await appendEvent(tx, run, 'run.failed', nodeId, { code: failure.code, message: failure.message });
    if (taskId) await queue.complete(tx, taskId, { failed: failure.code });
  }

  // ── view helpers ──

  function toView(run: RunRow) {
    const snap = Snapshot.safeParse(run.contextSnapshot);
    const input = RunInput.safeParse(run.input);
    return {
      id: run.id,
      candidateId: run.candidateId,
      applicationId: run.applicationId,
      kind: run.kind,
      state: run.state as RunState,
      request: input.success ? input.data.request : '',
      documentId: input.success ? input.data.documentId : null,
      provider:
        snap.success && snap.data.provider
          ? {
              id: snap.data.provider.id,
              label: snap.data.provider.label,
              providerType: snap.data.provider.providerType,
              model: snap.data.provider.model,
            }
          : null,
      nodes: snap.success
        ? snap.data.plan.map((id) => {
            const n = snap.data.nodes.find((x) => x.id === id)!;
            return { id: n.id, kind: n.kind, operation: n.operation, label: n.label ?? n.operation };
          })
        : [],
      usage: usageOf(run),
      budget: budgetOf(run),
      error: run.error as { code: string; message: string; nodeId?: string | null } | null,
      createdAt: run.createdAt,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
    };
  }
  type RunView = ReturnType<typeof toView>;

  async function loadForActor(tx: DbOrTx, actor: Actor, id: string): Promise<RunRow> {
    if (!z.uuid().safeParse(id).success) throw new DomainError('not_found', 'Run not found.');
    const [row] = await tx
      .select()
      .from(runs)
      .where(and(eq(runs.id, id), eq(runs.workspaceId, actor.workspaceId)));
    if (!row || !candidateInScope(actor, row.candidateId))
      throw new DomainError('not_found', 'Run not found.');
    return row;
  }

  // ── step execution ──

  function stepPermissions(contract: OperationContract | undefined, skills: RunSkill[]) {
    const base = new Set<string>();
    if (contract) {
      for (const r of contract.reads) base.add(r === 'job' ? 'job:read' : 'candidate:read');
      if (contract.producesProposal) base.add('proposal:write');
    } else {
      base.add('candidate:read');
      base.add('job:read');
      base.add('proposal:write');
    }
    const grantedSet = new Set<string>(granted);
    const effective = new Set([...base].filter((p) => grantedSet.has(p)));
    const denied: Array<{ permission: string; reason: string }> = [];
    for (const s of skills) {
      const requested = s.permissions.filter(isHostPermission);
      const r = effectivePermissions(requested, granted);
      for (const p of r.effective) effective.add(p);
      for (const d of r.denied) denied.push({ permission: d.permission, reason: d.reason });
      for (const unknown of s.permissions.filter((p) => !isHostPermission(p))) {
        denied.push({ permission: unknown, reason: 'Unknown permission.' });
      }
    }
    return { effective, denied };
  }

  function toFailure(e: unknown): StepFailure {
    if (e instanceof StepFailure) return e;
    if (e instanceof ProviderError) {
      return new StepFailure(e.kind, e.message, e.retryable, e.retryAfterMs, e.extra.detail);
    }
    if (e instanceof ToolDeniedError) {
      const code = e.code === 'stale_document' ? 'document_changed' : e.code;
      return new StepFailure(code, e.message, false);
    }
    if (e instanceof DomainError) {
      return new StepFailure('data_unavailable', e.message, false);
    }
    return new StepFailure(
      'step_error',
      'The step failed unexpectedly.',
      false,
      undefined,
      safeErrorMessage(e, 200),
    );
  }

  interface StepCtx {
    run: RunRow;
    snap: Snapshot;
    input: RunInput;
    node: WorkflowNode;
    attempt: number;
    skills: RunSkill[];
    signal: AbortSignal;
    rows: StepRow[];
  }

  async function executeModelStep(c: StepCtx): Promise<StepOutcome> {
    const contract = getOperationContract(c.node.operation);
    if (!contract) {
      throw new StepFailure(
        'operation_unavailable',
        `No prompt contract is registered for operation "${c.node.operation}" in this release.`,
      );
    }
    const usage = usageOf(c.run);
    const budget = budgetOf(c.run);
    if (usage.modelCalls + 1 > budget.maxModelCalls) {
      throw new StepFailure(
        'budget_exceeded',
        `The model-call budget (${budget.maxModelCalls}) for this run is used up.`,
      );
    }
    // A step may name its own provider (explicit workflow configuration, validated at save time); otherwise the
    // run's frozen routing is used: the external agent, or the pinned provider of the step's task class. There is
    // never an automatic fallback to another provider.
    const overrideId = c.node.providerId;
    const taskClass: TaskClass = c.node.kind === 'review' ? 'review' : 'drafting';
    const external = !overrideId && c.snap.external[taskClass];
    const pinned = taskClass === 'review' ? (c.snap.reviewProvider ?? c.snap.provider) : c.snap.provider;
    let target: ModelTarget;
    if (external) {
      target = {
        kind: 'external_agent',
        taskClass,
        id: null,
        label: EXTERNAL_AGENT_LABEL,
        enabled: true,
        dataConsent: true,
        supportsVision: true,
      };
    } else {
      // Workspace-level cap (daily/monthly), checked before every provider call; the per-run cap above is separate.
      await deps.providers.assertModelBudget(c.run.workspaceId).catch((e: unknown) => {
        throw new StepFailure(
          'budget_exceeded',
          e instanceof Error ? e.message : 'The model budget is used up.',
        );
      });
      if (!overrideId && !pinned)
        throw new StepFailure('provider_unavailable', 'This run has no AI provider.');
      const provider = await deps.providers
        .resolveRuntime(c.run.workspaceId, overrideId ?? pinned!.id)
        .catch(() => {
          throw new StepFailure(
            'provider_changed',
            overrideId
              ? 'The provider chosen for this step no longer exists. Edit the workflow step.'
              : 'The provider used by this run no longer exists. Start a new run with the current provider.',
          );
        });
      if (!provider.enabled)
        throw new StepFailure('provider_changed', 'The provider for this run is disabled.');
      if (!provider.dataConsent) {
        throw new StepFailure('consent_required', 'Data sharing is not enabled for this provider.');
      }
      if (
        !overrideId &&
        pinned &&
        (provider.config.model !== pinned.model || provider.config.providerType !== pinned.providerType)
      ) {
        throw new StepFailure(
          'provider_changed',
          'The provider model changed after this run started. Start a new run to use the new configuration.',
        );
      }
      target = {
        kind: 'api',
        taskClass,
        id: provider.id,
        label: provider.label,
        config: provider.config,
        enabled: provider.enabled,
        dataConsent: provider.dataConsent,
        supportsVision: provider.config.supportsVision === true,
      };
    }

    const events: BufferedEvent[] = [];
    const { effective } = stepPermissions(contract, c.skills);
    const ctx: ToolContext = {
      actor: workerActor(c.run),
      runId: c.run.id,
      candidateId: c.run.candidateId,
      applicationId: c.input.applicationId,
      documentId: c.input.documentId,
      data: deps.data,
    };
    const broker = createToolBroker({
      ctx,
      permissions: effective,
      maxCalls: budget.maxToolCalls,
      usedCalls: usage.toolCalls,
      emit: (e) => events.push({ type: e.type, payload: e.payload }),
      now: () => now().getTime(),
    });

    // Planned, host-brokered reads (models never call tools directly).
    const claims = contract.reads.includes('claims')
      ? await broker.call<ClaimLite[]>('read_candidate_claims', {})
      : undefined;
    const job =
      contract.reads.includes('job') && c.input.applicationId
        ? await broker.call<JobLite>('read_job_requirements', {})
        : undefined;
    const document =
      contract.reads.includes('document') && c.input.documentId
        ? await broker.call<NonNullable<PromptInputs['document']> & { id: string }>('read_document', {})
        : undefined;

    const priors = c.rows
      .filter((r) => r.state === 'completed' && r.nodeId !== c.node.id && r.output !== null)
      .map((r) => ({
        nodeId: r.nodeId,
        operation: c.snap.nodes.find((n) => n.id === r.nodeId)?.operation ?? '',
        output: r.output,
      }))
      .filter((p) => !(p.output && typeof p.output === 'object' && 'answer' in (p.output as object)));
    const answers = c.rows
      .filter(
        (r) =>
          r.state === 'completed' &&
          r.output &&
          typeof r.output === 'object' &&
          'answer' in (r.output as object),
      )
      .map((r) => {
        const o = r.output as { answer?: string; question?: string; skipped?: boolean };
        return {
          nodeId: r.nodeId,
          question: o.question ?? '',
          answer: o.skipped ? '(the user skipped this question)' : (o.answer ?? ''),
        };
      });

    const prompt = assemblePrompt({
      contract,
      request: c.input.request,
      skills: c.skills.map((s) => ({
        versionId: s.versionId,
        name: s.name,
        instructions: s.instructions,
        references: s.references,
      })),
      claims,
      job,
      document,
      priors,
      answers,
    });

    // The run engine does its own accounting (budget errors become step failures; usage goes into the run).
    const adapter = deps.providers.modelAdapterFor(target, {
      workspaceId: c.run.workspaceId,
      source: 'run',
      accounting: 'caller',
      adapterOptions: { ...deps.adapterOptions, now: () => now().getTime() },
      ...(target.kind === 'api' && {
        configOverride: {
          timeoutMs: Math.min(target.config.timeoutMs ?? RUN_LIMITS.modelCallTimeoutMs, c.node.timeoutMs),
        },
      }),
    });
    const req = {
      system: prompt.system,
      prompt: prompt.prompt,
      task: {
        contract: `${contract.operation}@${contract.version}`,
        purpose: `${contract.title} (run step "${c.node.label ?? c.node.id}")`,
      },
    };
    // External agent: the call is one replayable operation keyed by run, step and attempt. A missing output throws
    // `model_task_pending`, which parks the step in `awaiting_model` (see processClaimed) until the agent submits.
    const call = <T>(fn: () => Promise<T>, suffix?: string): Promise<T> =>
      external
        ? deps.providers.taskStore.runOperation(
            {
              actor: workerActor(c.run),
              candidateId: c.run.candidateId,
              key: `run:${c.run.id}:${c.node.id}:${c.attempt}${suffix ? `:${suffix}` : ''}`,
              feature: 'run',
              origin: { kind: 'run', runId: c.run.id, nodeId: c.node.id, attempt: c.attempt },
            },
            fn,
          )
        : fn();
    let output: unknown;
    let tokens: { inputTokens?: number; outputTokens?: number };
    let calls = 1;
    let repairs = 0;
    let latencyMs: number;
    let proposal: StepOutcome['proposal'];
    if (contract.outputMode === 'text') {
      const r = await call(() => adapter.generateText(req, c.signal));
      output = { text: r.text };
      tokens = r.usage;
      latencyMs = r.latencyMs;
    } else {
      let r = await call(() => adapter.generateStructured(req, contract.outputSchema, c.signal));
      tokens = { ...r.usage };
      calls = r.calls;
      repairs = r.repairs;
      latencyMs = r.latencyMs;
      // Hard page limit: measure the draft as it would lay out and ask again with the measured count.
      const limit = c.input.maxPages;
      if (limit && contract.proposalKind === 'draft_ops' && document) {
        const base = (await deps.data.getDocument(ctx.actor, document.id)).content;
        const allowed = new Map((claims ?? []).map((x) => [x.id, x]));
        const requirementIds = new Set(job?.requirements.map((q) => q.id) ?? []);
        for (let pass = 1; base.kind === 'resume' && pass <= MAX_FIT_PASSES; pass++) {
          // Measure exactly what would be stored: the host-verified operations, applied to the current draft.
          const draft = buildDraftOperations(
            base,
            allowed,
            (r.value as { operations?: DraftOperation[] }).operations ?? [],
            { requirementIds },
          );
          const preview = previewProposals(base, [{ id: 'draft', operations: draft.operations }]).doc;
          const pages = (await paginate(preview)).pages;
          if (pages <= limit || usage.modelCalls + calls + 1 > budget.maxModelCalls) break;
          const fitReq = {
            ...req,
            prompt: `${req.prompt}\n\n${fitFeedback(pages, limit, r.value)}`,
            task: { ...req.task, purpose: `${req.task.purpose}, fit to ${limit} pages (pass ${pass})` },
          };
          const again = await call(
            () => adapter.generateStructured(fitReq, contract.outputSchema, c.signal),
            `fit${pass}`,
          );
          r = again;
          tokens = {
            inputTokens: (tokens.inputTokens ?? 0) + (again.usage.inputTokens ?? 0),
            outputTokens: (tokens.outputTokens ?? 0) + (again.usage.outputTokens ?? 0),
          };
          calls += again.calls;
          repairs += again.repairs;
          latencyMs += again.latencyMs;
        }
      }
      output = r.value;
      if (contract.producesProposal) {
        if (!document) throw new StepFailure('invalid_input', 'This operation needs a document.');
        const draftOps = contract.proposalKind === 'draft_ops';
        const v = r.value as { summary: string; edits?: ModelEdit[]; operations?: DraftOperation[] };
        const fullDocument = await deps.data.getDocument(ctx.actor, document.id);
        proposal = {
          documentId: document.id,
          baseRevision: document.revision,
          summary: v.summary,
          edits: draftOps ? [] : (v.edits ?? []),
          operations: draftOps ? (v.operations ?? []) : [],
          prefetch: {
            document: fullDocument,
            claims: claims ?? [],
            requirementIds: new Set(job?.requirements.map((q) => q.id) ?? []),
          },
        };
      }
    }
    // External-agent calls are recorded (calls only, no API budget) when their output is consumed.
    if (!external)
      await deps.providers.recordModelUsage(c.run.workspaceId, {
        source: 'run',
        provider: adapter.providerType,
        model: adapter.model,
        calls,
        inputTokens: tokens.inputTokens,
        outputTokens: tokens.outputTokens,
      });
    return {
      output,
      model: adapter.model,
      usage: {
        modelCalls: calls,
        toolCalls: broker.callsMade(),
        repairCycles: repairs,
        inputTokens: tokens.inputTokens ?? 0,
        outputTokens: tokens.outputTokens ?? 0,
        activeMs: latencyMs,
      },
      events,
      proposal,
      metrics: {
        provider: adapter.providerType,
        providerLabel: target.label,
        model: adapter.model,
        latencyMs,
        calls,
        repairs,
        tokens: { input: tokens.inputTokens ?? null, output: tokens.outputTokens ?? null },
        promptChars: req.prompt.length + req.system.length,
        skills: prompt.skills,
      },
    };
  }

  async function executeToolStep(c: StepCtx): Promise<StepOutcome> {
    const usage = usageOf(c.run);
    const budget = budgetOf(c.run);
    const events: BufferedEvent[] = [];
    const { effective } = stepPermissions(undefined, c.skills);
    const actor = workerActor(c.run);
    // External MCP read tools: built per step so enablement/consent changes apply immediately, and consent is
    // re-checked again on every call inside the tool. `mcp:read` is derived from the `mcp:external` grant.
    const external =
      c.node.operation.startsWith('ext_') && deps.mcpTools
        ? await deps.mcpTools(actor, c.run.candidateId)
        : [];
    const permissions = new Set(effective);
    if (external.length > 0 && granted.includes('mcp:external')) permissions.add(MCP_READ_PERMISSION);
    const broker = createToolBroker({
      ctx: {
        actor,
        runId: c.run.id,
        candidateId: c.run.candidateId,
        applicationId: c.input.applicationId,
        documentId: c.input.documentId,
        data: deps.data,
      },
      permissions,
      tools: [...HOST_TOOLS, ...external],
      maxCalls: budget.maxToolCalls,
      usedCalls: usage.toolCalls,
      emit: (e) => events.push({ type: e.type, payload: e.payload }),
      now: () => now().getTime(),
    });
    const started = now().getTime();
    // Tool steps are read-only here; the mapping can only supply literal strings, never candidate ids.
    const args: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(c.node.inputMapping)) args[k] = v;
    if (c.node.operation === 'propose_document_edit') {
      throw new StepFailure(
        'operation_unavailable',
        'Proposals are created by model steps, not by tool steps.',
      );
    }
    const result = await broker.call(c.node.operation, args);
    return {
      output: result,
      usage: { toolCalls: broker.callsMade(), activeMs: now().getTime() - started },
      events,
      metrics: { tool: c.node.operation },
    };
  }

  /** Pending proposals this run created (the gates re-verify exactly what the user is about to review). */
  async function pendingRunProposals(runId: string) {
    return db
      .select({ id: proposals.id, operations: proposals.operations })
      .from(proposals)
      .where(and(eq(proposals.runId, runId), eq(proposals.status, 'pending')))
      .orderBy(asc(proposals.createdAt));
  }

  async function executeDeterministicStep(c: StepCtx): Promise<StepOutcome> {
    const started = now().getTime();
    const events: BufferedEvent[] = [];
    const usage = usageOf(c.run);
    const budget = budgetOf(c.run);
    const { effective } = stepPermissions(undefined, c.skills);
    const actor = workerActor(c.run);
    const broker = createToolBroker({
      ctx: {
        actor,
        runId: c.run.id,
        candidateId: c.run.candidateId,
        applicationId: c.input.applicationId,
        documentId: c.input.documentId,
        data: deps.data,
      },
      permissions: effective,
      maxCalls: budget.maxToolCalls,
      usedCalls: usage.toolCalls,
      emit: (e) => events.push({ type: e.type, payload: e.payload }),
      now: () => now().getTime(),
    });
    const done = (output: unknown, metrics: Record<string, unknown> = {}): StepOutcome => ({
      output,
      usage: { toolCalls: broker.callsMade(), activeMs: now().getTime() - started },
      events,
      metrics: { deterministic: c.node.operation, ...metrics },
    });
    const needApplication = () => {
      if (!c.input.applicationId) throw new StepFailure('invalid_input', 'This step needs an application.');
    };
    const loadDocument = async () => {
      if (!c.input.documentId) throw new StepFailure('invalid_input', 'This step needs a document.');
      const d = await deps.data.getDocument(actor, c.input.documentId);
      if (d.candidateId !== c.run.candidateId)
        throw new StepFailure('out_of_scope', 'The document does not belong to the run candidate.');
      return d;
    };

    switch (c.node.operation) {
      case 'freeze_context':
        return done({
          candidateId: c.run.candidateId,
          policyVersion: c.snap.policyVersion,
          documentRevision: c.snap.documentRevision,
        });
      case 'extract_job_requirements': {
        needApplication();
        const out = extractRequirementsOutput(await broker.call<JobLite>('read_job_requirements', {}));
        return done(out, { requirements: out.counts.total });
      }
      case 'match_evidence': {
        needApplication();
        const job = await broker.call<JobLite>('read_job_requirements', {});
        const claims = await broker.call<ClaimLite[]>('read_candidate_claims', {});
        const out = matchEvidenceOutput(job, claims);
        return done(out, { grades: out.grades });
      }
      case 'fact_review': {
        const doc = await loadDocument();
        const claims = await broker.call<ClaimLite[]>('read_candidate_claims', {});
        const out = factReview({ doc: doc.content, claims, proposals: await pendingRunProposals(c.run.id) });
        if (out.violations.length > 0) {
          throw new StepFailure(
            'fact_review_failed',
            `${out.violations.length} proposed change(s) are not supported by confirmed evidence. Review them before approving.`,
            false,
            undefined,
            JSON.stringify(out.violations.slice(0, 5)),
          );
        }
        return done({ gate: 'fact_review', passed: true, checked: out.checked }, { checked: out.checked });
      }
      case 'policy_check': {
        const doc = await loadDocument();
        const out = policyCheck({
          doc: doc.content,
          proposals: await pendingRunProposals(c.run.id),
          policyVersion: c.snap.policyVersion,
        });
        if (out.blocked) {
          throw new StepFailure(
            'policy_blocked',
            'The draft has blocking checks. Resolve them before approval.',
            false,
            undefined,
            JSON.stringify(out.blockers.slice(0, 5)),
          );
        }
        const limit = c.input.maxPages;
        if (limit && doc.content.kind === 'resume') {
          const preview = previewProposals(doc.content, await pendingRunProposals(c.run.id)).doc;
          const pages = (await paginate(preview)).pages;
          if (pages > limit) {
            throw new StepFailure(
              'policy_blocked',
              `The draft lays out to ${pages} pages; the limit is ${limit}. Condense it before approval.`,
              false,
              undefined,
              JSON.stringify([{ code: 'page_limit', pages, limit }]),
            );
          }
        }
        return done({ gate: 'policy_check', passed: true, ...out }, { conflicts: out.conflicts.length });
      }
      case 'ats_audit': {
        const doc = await loadDocument();
        const preview = previewProposals(doc.content, await pendingRunProposals(c.run.id)).doc;
        if (preview.kind !== 'resume') return done({ skipped: 'not_a_resume' });
        const pdf = await renderPdf(preview);
        const report = await verifyArtifact(preview, { kind: 'pdf', bytes: pdf.bytes, layout: pdf });
        return done(
          {
            status: report.status,
            recall: report.recall,
            pages: report.pageCount,
            failures: report.failures,
            warnings: report.warnings,
            orderWarnings: report.orderWarnings,
          },
          { status: report.status },
        );
      }
      default:
        throw new StepFailure(
          'operation_unavailable',
          `No deterministic operation "${c.node.operation}" in this release.`,
        );
    }
  }

  async function executeStep(c: StepCtx): Promise<StepOutcome> {
    if (isDeterministicNode(c.node)) return executeDeterministicStep(c);
    switch (c.node.kind) {
      case 'model':
      case 'review':
        return executeModelStep(c);
      case 'tool':
        return executeToolStep(c);
      default:
        throw new StepFailure('operation_unavailable', `Unsupported step kind "${c.node.kind}".`);
    }
  }

  // ── commit paths (single transaction each) ──

  async function commitSuccess(
    claimed: ClaimResult,
    workerId: string,
    run0: RunRow,
    node: WorkflowNode,
    attempt: number,
    skills: RunSkill[],
    out: StepOutcome,
  ): Promise<ProcessOutcome> {
    return db.transaction(async (tx) => {
      await queue.assertLease(tx, claimed.task.id, workerId);
      const run = await lockRun(tx, run0.id);
      if (!run) throw new LeaseLostError();
      if (run.state === 'cancel_requested' || run.state === 'cancelled') {
        if (run.state === 'cancel_requested') await finalizeCancel(tx, run, claimed.task.id);
        else await queue.complete(tx, claimed.task.id, { cancelled: true });
        return { status: 'cancelled', runId: run.id, nodeId: node.id, attempt };
      }
      if (TERMINAL.has(run.state)) {
        await queue.complete(tx, claimed.task.id, { noop: run.state });
        return { status: 'noop', runId: run.id, nodeId: node.id, attempt };
      }
      const [existing] = await tx
        .select()
        .from(runSteps)
        .where(and(eq(runSteps.runId, run.id), eq(runSteps.nodeId, node.id), eq(runSteps.attempt, attempt)));
      if (existing && existing.state === 'completed') {
        // Already committed by a previous owner: never write twice.
        await queue.complete(tx, claimed.task.id, { replayed: true });
        return { status: 'replayed', runId: run.id, nodeId: node.id, attempt };
      }

      // Tool-brokered writes join this transaction (proposal + its event commit or roll back with the step).
      const events = [...out.events];
      let output = out.output;
      let toolCalls = out.usage.toolCalls ?? 0;
      if (out.proposal) {
        const budget = budgetOf(run);
        const usage = usageOf(run);
        const { effective } = stepPermissions(getOperationContract(node.operation), skills);
        const broker = createToolBroker({
          ctx: {
            actor: workerActor(run),
            runId: run.id,
            candidateId: run.candidateId,
            applicationId: inputOf(run).applicationId,
            documentId: inputOf(run).documentId,
            data: deps.data,
            proposals: deps.proposals,
            tx,
            prefetched: out.proposal.prefetch,
          },
          permissions: effective,
          maxCalls: budget.maxToolCalls,
          usedCalls: usage.toolCalls + toolCalls,
          emit: (e) => events.push({ type: e.type, payload: e.payload }),
          now: () => now().getTime(),
        });
        const res = await broker.call<{
          proposalId: string | null;
          accepted: number;
          rejected: Array<{ blockId: string; reason: string }>;
        }>('propose_document_edit', {
          documentId: out.proposal.documentId,
          baseRevision: out.proposal.baseRevision,
          summary: out.proposal.summary,
          edits: out.proposal.edits,
          operations: out.proposal.operations,
        });
        toolCalls += broker.callsMade();
        output = {
          summary: out.proposal.summary,
          proposalId: res.proposalId,
          accepted: res.accepted,
          rejected: res.rejected,
        };
        if (res.proposalId) {
          events.push({
            type: 'proposal.created',
            payload: {
              proposalId: res.proposalId,
              documentId: out.proposal.documentId,
              operations: res.accepted,
              rejected: res.rejected.length,
            },
          });
        }
      }

      const finishedAt = now();
      await tx
        .update(runSteps)
        .set({
          state: 'completed',
          output: output as never,
          error: null,
          model: out.model ?? null,
          skillVersionIds: skills.map((s) => s.versionId).filter((v) => z.uuid().safeParse(v).success),
          finishedAt,
        })
        .where(and(eq(runSteps.runId, run.id), eq(runSteps.nodeId, node.id), eq(runSteps.attempt, attempt)));
      for (const e of events) await appendEvent(tx, run, e.type, node.id, { ...e.payload, attempt });
      await appendEvent(tx, run, 'step.completed', node.id, { attempt, ...out.metrics });

      const u = usageOf(run);
      const next: Usage = {
        modelCalls: u.modelCalls + (out.usage.modelCalls ?? 0),
        toolCalls: u.toolCalls + toolCalls,
        repairCycles: u.repairCycles + (out.usage.repairCycles ?? 0),
        inputTokens: u.inputTokens + (out.usage.inputTokens ?? 0),
        outputTokens: u.outputTokens + (out.usage.outputTokens ?? 0),
        activeMs: u.activeMs + (out.usage.activeMs ?? 0),
      };
      await tx.update(runs).set({ usage: next }).where(eq(runs.id, run.id));
      const fresh = (await lockRun(tx, run.id))!;
      await scheduleNext(tx, fresh);
      await queue.complete(tx, claimed.task.id, { completed: node.id });
      return { status: 'completed', runId: run.id, nodeId: node.id, attempt };
    });
  }

  async function commitFailure(
    claimed: ClaimResult,
    workerId: string,
    run0: RunRow,
    node: WorkflowNode,
    attempt: number,
    failure: StepFailure,
    bufferedEvents: BufferedEvent[],
    skills: RunSkill[],
  ): Promise<ProcessOutcome> {
    return db.transaction(async (tx) => {
      await queue.assertLease(tx, claimed.task.id, workerId);
      const run = await lockRun(tx, run0.id);
      if (!run) throw new LeaseLostError();
      if (run.state === 'cancel_requested') {
        await finalizeCancel(tx, run, claimed.task.id);
        return { status: 'cancelled', runId: run.id, nodeId: node.id, attempt };
      }
      if (TERMINAL.has(run.state)) {
        await queue.complete(tx, claimed.task.id, { noop: run.state });
        return { status: 'noop', runId: run.id, nodeId: node.id, attempt };
      }
      const error = {
        code: failure.code,
        message: failure.message,
        ...(failure.detail && { detail: failure.detail }),
      };
      for (const e of bufferedEvents) await appendEvent(tx, run, e.type, node.id, { ...e.payload, attempt });
      const canRetry = failure.retryable && attempt < node.maxAttempts;
      await tx
        .update(runSteps)
        .set({
          state: 'failed',
          error,
          skillVersionIds: skills.map((s) => s.versionId).filter((v) => z.uuid().safeParse(v).success),
          finishedAt: now(),
        })
        .where(and(eq(runSteps.runId, run.id), eq(runSteps.nodeId, node.id), eq(runSteps.attempt, attempt)));

      if (canRetry) {
        const delay = retryDelayMs(
          new ProviderError(failure.code === 'rate_limited' ? 'rate_limited' : 'network', undefined, {
            retryAfterMs: failure.retryAfterMs,
          }),
          attempt,
          undefined,
          random,
        );
        const retryAt = new Date(now().getTime() + delay);
        await appendEvent(tx, run, 'step.failed', node.id, {
          attempt,
          error,
          willRetry: true,
          retryAt: retryAt.toISOString(),
        });
        await enqueueStep(tx, run, node.id, attempt + 1, retryAt);
        await tx.update(runs).set({ state: 'queued' }).where(eq(runs.id, run.id));
        await queue.complete(tx, claimed.task.id, { retry: attempt + 1 });
        return { status: 'retry_scheduled', runId: run.id, nodeId: node.id, attempt };
      }

      await appendEvent(tx, run, 'step.failed', node.id, { attempt, error, willRetry: false });
      if (node.optional && node.onFailure === 'skip_optional') {
        await tx
          .update(runSteps)
          .set({ state: 'skipped' })
          .where(
            and(eq(runSteps.runId, run.id), eq(runSteps.nodeId, node.id), eq(runSteps.attempt, attempt)),
          );
        await scheduleNext(tx, (await lockRun(tx, run.id))!);
        await queue.complete(tx, claimed.task.id, { skipped: node.id });
        return { status: 'step_failed', runId: run.id, nodeId: node.id, attempt };
      }
      if (node.onFailure === 'review') {
        await tx
          .update(runs)
          .set({ state: 'awaiting_approval', error: { ...error, nodeId: node.id } })
          .where(eq(runs.id, run.id));
        await appendEvent(tx, run, 'approval.required', node.id, {
          reason: 'step_failed',
          code: failure.code,
        });
        await queue.complete(tx, claimed.task.id, { review: node.id });
        return { status: 'step_failed', runId: run.id, nodeId: node.id, attempt };
      }
      await failRun(tx, run, node.id, error, claimed.task.id);
      return { status: 'step_failed', runId: run.id, nodeId: node.id, attempt };
    });
  }

  /**
   * A model step waits for an external agent: no failure, no retry attempt spent, lease released. The step row and
   * the run move to `awaiting_model`; submitting the task re-queues the same attempt (continueAfterModelTask).
   */
  async function commitAwaitingModel(
    claimed: ClaimResult,
    workerId: string,
    run0: RunRow,
    node: WorkflowNode,
    attempt: number,
    taskIds: string[],
  ): Promise<ProcessOutcome> {
    return db.transaction(async (tx) => {
      await queue.assertLease(tx, claimed.task.id, workerId);
      const run = await lockRun(tx, run0.id);
      if (!run) throw new LeaseLostError();
      if (run.state === 'cancel_requested') {
        await finalizeCancel(tx, run, claimed.task.id);
        return { status: 'cancelled', runId: run.id, nodeId: node.id, attempt };
      }
      if (TERMINAL.has(run.state)) {
        await queue.complete(tx, claimed.task.id, { noop: run.state });
        return { status: 'noop', runId: run.id, nodeId: node.id, attempt };
      }
      const changed = await tx
        .update(runSteps)
        .set({ state: 'awaiting_model' })
        .where(
          and(
            eq(runSteps.runId, run.id),
            eq(runSteps.nodeId, node.id),
            eq(runSteps.attempt, attempt),
            eq(runSteps.state, 'running'),
          ),
        )
        .returning({ id: runSteps.id });
      await tx.update(runs).set({ state: 'awaiting_model' }).where(eq(runs.id, run.id));
      if (changed.length > 0)
        await appendEvent(tx, run, 'model.waiting', node.id, {
          attempt,
          taskIds,
          message:
            'Waiting for your external agent: ask Claude Code or Codex to run the pending Resume Studio tasks.',
        });
      await queue.complete(tx, claimed.task.id, { awaiting_model: node.id });
      return { status: 'awaiting_model', runId: run.id, nodeId: node.id, attempt };
    });
  }

  // ── the worker entry point ──

  // Bounded parallel execution of independent model/review steps.
  //
  // Steps in the same static group (see parallelGroups) do not depend on each other. While one member runs, the
  // provider calls of its not-yet-started peers are started too (bounded by the group size). Outcomes are NOT
  // committed here: each member still commits in its own task in plan order, so run events, usage and step rows are
  // appended deterministically. The cache is an optimisation only: after a restart a peer simply runs normally.
  interface Prefetch {
    ctl: AbortController;
    promise: Promise<StepOutcome>;
  }
  const prefetched = new Map<string, Prefetch>();
  const prefetchKey = (runId: string, nodeId: string, attempt: number) => `${runId}:${nodeId}:${attempt}`;

  function groupPeers(snap: Snapshot, nodeId: string): string[] {
    const group = parallelGroups(snap.nodes, snap.plan, snap.maxConcurrency).find((g) => g.includes(nodeId));
    return group && group.length > 1 ? group.filter((id) => id !== nodeId) : [];
  }

  async function processClaimed(
    claimed: ClaimResult,
    workerId: string,
    outer?: AbortSignal,
  ): Promise<ProcessOutcome> {
    const task = claimed.task;
    const parsed = TaskPayload.safeParse(task.payload);
    if (!parsed.success) {
      await db.transaction(async (tx) => {
        await queue.assertLease(tx, task.id, workerId);
        await queue.failTask(tx, task.id, 'invalid payload');
      });
      return { status: 'noop' };
    }
    const { runId, nodeId, attempt } = parsed.data;

    if (claimed.exhausted) {
      // The task was claimed and abandoned too many times: stop the crash loop instead of retrying forever.
      return db.transaction(async (tx) => {
        await queue.assertLease(tx, task.id, workerId);
        const run = await lockRun(tx, runId);
        if (run && !TERMINAL.has(run.state)) {
          await failRun(
            tx,
            run,
            nodeId,
            { code: 'worker_lost', message: 'The worker stopped repeatedly while running this step.' },
            task.id,
          );
        } else {
          await queue.failTask(tx, task.id, 'exhausted');
        }
        return { status: 'worker_lost', runId, nodeId, attempt } as ProcessOutcome;
      });
    }

    // Phase 0: read state without locks, decide whether there is anything to do.
    const run0 = (await db.select().from(runs).where(eq(runs.id, runId)))[0];
    if (!run0) {
      await db.transaction(async (tx) => {
        await queue.assertLease(tx, task.id, workerId);
        await queue.complete(tx, task.id, { noop: 'run_missing' });
      });
      return { status: 'noop', runId };
    }
    if (
      TERMINAL.has(run0.state) ||
      run0.state === 'awaiting_input' ||
      run0.state === 'awaiting_approval' ||
      run0.state === 'awaiting_model' ||
      run0.state === 'cancel_requested'
    ) {
      return db.transaction(async (tx) => {
        await queue.assertLease(tx, task.id, workerId);
        const run = (await lockRun(tx, runId))!;
        if (run.state === 'cancel_requested') {
          await finalizeCancel(tx, run, task.id);
          return { status: 'cancelled', runId, nodeId, attempt } as ProcessOutcome;
        }
        await queue.complete(tx, task.id, { noop: run.state });
        return { status: 'noop', runId, nodeId, attempt } as ProcessOutcome;
      });
    }

    const snap = snapshotOf(run0);
    const node = snap.nodes.find((n) => n.id === nodeId);
    if (!node) {
      return db.transaction(async (tx) => {
        await queue.assertLease(tx, task.id, workerId);
        const run = (await lockRun(tx, runId))!;
        await failRun(
          tx,
          run,
          nodeId,
          { code: 'invalid_state', message: `Step "${nodeId}" is not part of this run.` },
          task.id,
        );
        return { status: 'step_failed', runId, nodeId, attempt } as ProcessOutcome;
      });
    }
    const rows = await stepRows(db, runId);
    const existing = rows.find((r) => r.nodeId === nodeId && r.attempt === attempt);
    if (existing && (existing.state === 'completed' || existing.state === 'skipped')) {
      // Completed steps never re-run; make sure the follow-up is scheduled (idempotent) and finish the task.
      return db.transaction(async (tx) => {
        await queue.assertLease(tx, task.id, workerId);
        await queue.complete(tx, task.id, { replayed: true });
        return { status: 'replayed', runId, nodeId, attempt } as ProcessOutcome;
      });
    }

    const input = inputOf(run0);
    const usage0 = usageOf(run0);
    const budget0 = budgetOf(run0);

    // Human step: persist the wait; no provider request stays open.
    if (node.kind === 'human') {
      const question = node.label ?? `Input needed for "${node.operation}"`;
      return db.transaction(async (tx) => {
        await queue.assertLease(tx, task.id, workerId);
        const run = (await lockRun(tx, runId))!;
        if (TERMINAL.has(run.state) || run.state === 'cancel_requested') {
          if (run.state === 'cancel_requested') await finalizeCancel(tx, run, task.id);
          else await queue.complete(tx, task.id, { noop: run.state });
          return { status: 'noop', runId, nodeId, attempt } as ProcessOutcome;
        }
        const ins = await tx
          .insert(runSteps)
          .values({
            workspaceId: run.workspaceId,
            candidateId: run.candidateId,
            runId,
            nodeId,
            attempt,
            state: 'awaiting_input',
            inputHash: hashOf({ node: node.id, question }),
            output: { question },
            startedAt: now(),
          })
          .onConflictDoNothing()
          .returning({ id: runSteps.id });
        if (run.startedAt === null) await appendEvent(tx, run, 'run.started', null, { operation: run.kind });
        await tx
          .update(runs)
          .set({ state: 'awaiting_input', startedAt: run.startedAt ?? now() })
          .where(eq(runs.id, runId));
        if (ins.length > 0) {
          await appendEvent(tx, run, 'step.started', nodeId, {
            attempt,
            kind: node.kind,
            operation: node.operation,
          });
          await appendEvent(tx, run, 'input.required', nodeId, { question });
        }
        await queue.complete(tx, task.id, { awaiting_input: nodeId });
        return { status: 'awaiting_input', runId, nodeId, attempt } as ProcessOutcome;
      });
    }

    // Guard rails before spending anything.
    const precheck: StepFailure | null =
      usage0.activeMs >= budget0.activeRunTimeoutMs
        ? new StepFailure('run_timeout', 'The run exceeded its active time limit.')
        : null;

    // Skill selection (host-validated; permissions are intersected with grants inside the step).
    let skills: RunSkill[] = [];
    let skillError: StepFailure | null = null;
    if (!precheck) {
      try {
        skills = await skillSource.select(workerActor(run0), {
          candidateId: run0.candidateId,
          profileId: input.profileId ?? undefined,
          operation: node.operation,
          request: input.request,
          workflowStepId: node.id,
        });
      } catch {
        skillError = new StepFailure('skill_error', 'Skills could not be selected for this step.');
      }
    }
    const denied = stepPermissions(getOperationContract(node.operation), skills).denied;
    // Steps of the same parallel group never see each other's outputs, whichever order they actually ran in.
    const peers = groupPeers(snap, node.id);
    const nodeRows = rows.filter((r) => !peers.includes(r.nodeId));
    const done = doneSet(rows);
    const inputHash = hashOf({
      node,
      input,
      policy: snap.policyVersion,
      provider: snap.provider?.model ?? null,
      documentRevision: snap.documentRevision,
      skills: skills.map((s) => s.versionId),
      priors: nodeRows.filter((r) => r.state === 'completed').map((r) => [r.nodeId, r.attempt]),
    });

    // Phase A: record that this attempt started (once), proving we hold the lease.
    const startedOk = await db.transaction(async (tx) => {
      await queue.assertLease(tx, task.id, workerId);
      const run = (await lockRun(tx, runId))!;
      if (TERMINAL.has(run.state) || run.state === 'cancel_requested') return run.state;
      const ins = await tx
        .insert(runSteps)
        .values({
          workspaceId: run.workspaceId,
          candidateId: run.candidateId,
          runId,
          nodeId,
          attempt,
          state: 'running',
          inputHash,
          model: snap.provider?.model ?? null,
          startedAt: now(),
        })
        .onConflictDoNothing()
        .returning({ id: runSteps.id });
      if (run.startedAt === null)
        await appendEvent(tx, run, 'run.started', null, {
          operation: run.kind,
          provider: snap.provider?.label ?? null,
        });
      await tx
        .update(runs)
        .set({ state: 'running', startedAt: run.startedAt ?? now() })
        .where(eq(runs.id, runId));
      if (ins.length > 0) {
        await appendEvent(tx, run, 'step.started', nodeId, {
          attempt,
          kind: node.kind,
          operation: node.operation,
          provider: snap.provider
            ? (PROVIDER_LABELS[snap.provider.providerType as ProviderType] ?? snap.provider.providerType)
            : null,
          model: snap.provider?.model ?? null,
          skills: skills.map((s) => ({ name: s.name, versionId: s.versionId })),
          ...(denied.length > 0 && { deniedPermissions: denied }),
        });
      }
      return 'ok';
    });
    if (startedOk !== 'ok') {
      return db.transaction(async (tx) => {
        await queue.assertLease(tx, task.id, workerId);
        const run = (await lockRun(tx, runId))!;
        if (run.state === 'cancel_requested') await finalizeCancel(tx, run, task.id);
        else await queue.complete(tx, task.id, { noop: run.state });
        return {
          status: run.state === 'cancel_requested' ? 'cancelled' : 'noop',
          runId,
          nodeId,
          attempt,
        } as ProcessOutcome;
      });
    }

    // Phase B: the actual work (no database transaction open), with heartbeat + cancel propagation.
    const ctl = new AbortController();
    let leaseLost = false;
    const onOuterAbort = () => ctl.abort();
    outer?.addEventListener('abort', onOuterAbort, { once: true });
    const timer = setInterval(() => {
      void (async () => {
        try {
          if (!(await queue.heartbeat(task.id, workerId, leaseMs))) {
            leaseLost = true;
            ctl.abort();
            return;
          }
          const [r] = await db.select({ state: runs.state }).from(runs).where(eq(runs.id, runId));
          if (!r || r.state === 'cancel_requested' || r.state === 'cancelled') ctl.abort();
        } catch {
          /* transient DB error: the next beat retries; the commit re-checks the lease */
        }
      })();
    }, heartbeatMs);
    timer.unref?.();

    let out: StepOutcome | null = null;
    let waitingFor: string[] | null = null;
    let failure: StepFailure | null = precheck ?? skillError;
    const bufferedEvents: BufferedEvent[] = [];
    try {
      if (!failure) {
        const mine = prefetched.get(prefetchKey(runId, nodeId, attempt));
        prefetched.delete(prefetchKey(runId, nodeId, attempt));
        const exec = () =>
          executeStep({ run: run0, snap, input, node, attempt, skills, signal: ctl.signal, rows: nodeRows });
        if (mine) {
          // Cancelling this task cancels the shared in-flight call.
          ctl.signal.addEventListener('abort', () => mine.ctl.abort(), { once: true });
          out = await mine.promise.catch((e) => {
            if (e instanceof SimulatedCrash) throw e;
            return ctl.signal.aborted ? Promise.reject(e) : exec();
          });
        } else {
          for (const peerId of peers) {
            const peer = snap.nodes.find((n) => n.id === peerId);
            const key = prefetchKey(
              runId,
              peerId,
              1 + Math.max(0, ...rows.filter((r) => r.nodeId === peerId).map((r) => r.attempt)),
            );
            if (!peer || peer.kind === 'human' || done.has(peerId) || prefetched.has(key)) continue;
            if (peer.condition) {
              const scope = {
                input,
                run: { input },
                steps: Object.fromEntries(
                  rows.filter((r) => r.state === 'completed').map((r) => [r.nodeId, r.output]),
                ),
              };
              if (!evaluateCondition(peer.condition as SafeCondition, scope)) continue;
            }
            const peerAttempt =
              1 + Math.max(0, ...rows.filter((r) => r.nodeId === peerId).map((r) => r.attempt));
            const peerSkills = await skillSource
              .select(workerActor(run0), {
                candidateId: run0.candidateId,
                profileId: input.profileId ?? undefined,
                operation: peer.operation,
                request: input.request,
                workflowStepId: peer.id,
              })
              .catch(() => null);
            if (!peerSkills) continue; // the peer's own task reports the skill error
            const entry: Prefetch = { ctl: new AbortController(), promise: undefined as never };
            ctl.signal.addEventListener('abort', () => entry.ctl.abort(), { once: true });
            entry.promise = executeStep({
              run: run0,
              snap,
              input,
              node: peer,
              attempt: peerAttempt,
              skills: peerSkills,
              signal: entry.ctl.signal,
              rows: rows.filter((r) => !peers.includes(r.nodeId)),
            });
            entry.promise.catch(() => {}); // a never-consumed rejection must not crash the worker
            prefetched.set(prefetchKey(runId, peerId, peerAttempt), entry);
            setTimeout(() => prefetched.delete(prefetchKey(runId, peerId, peerAttempt)), 600_000).unref?.();
          }
          out = await exec();
        }
        await deps.hooks?.beforeCommit?.({ runId, nodeId, attempt, workerId });
      }
    } catch (e) {
      if (e instanceof SimulatedCrash) throw e;
      if (isModelTaskPending(e)) waitingFor = pendingTaskIds(e);
      else failure = toFailure(e);
      if (e instanceof ToolDeniedError)
        bufferedEvents.push({ type: 'tool.completed', payload: { tool: 'broker', ok: false, code: e.code } });
    } finally {
      clearInterval(timer);
      outer?.removeEventListener('abort', onOuterAbort);
    }

    if (leaseLost) return { status: 'lease_lost', runId, nodeId, attempt };
    try {
      if (waitingFor) return await commitAwaitingModel(claimed, workerId, run0, node, attempt, waitingFor);
      if (failure) {
        if (failure.code === 'budget_exceeded') {
          bufferedEvents.push({
            type: 'budget.warning',
            payload: { code: failure.code, message: failure.message },
          });
        }
        if (failure.code === 'aborted' && outer?.aborted) {
          // Graceful shutdown: hand the task back untouched; the step row stays `running` and is resumed by the next owner.
          await queue.release(task.id, workerId);
          return { status: 'noop', runId, nodeId, attempt };
        }
        // A provider call aborted because the user cancelled surfaces as `aborted`; commitFailure turns it into a cancel.
        return await commitFailure(claimed, workerId, run0, node, attempt, failure, bufferedEvents, skills);
      }
      return await commitSuccess(claimed, workerId, run0, node, attempt, skills, out!);
    } catch (e) {
      if (e instanceof LeaseLostError) return { status: 'lease_lost', runId, nodeId, attempt };
      if (e instanceof ToolDeniedError || e instanceof StepFailure || e instanceof DomainError) {
        // e.g. the proposal tool refused (stale document): record as a failed step, not a crash.
        try {
          return await commitFailure(claimed, workerId, run0, node, attempt, toFailure(e), [], skills);
        } catch (e2) {
          if (e2 instanceof LeaseLostError) return { status: 'lease_lost', runId, nodeId, attempt };
          throw e2;
        }
      }
      throw e;
    }
  }

  // ── public API ──

  const service = {
    /** Creates a run for one candidate and queues its first step. Candidate scope is checked before anything else. */
    async create(actor: Actor, input: z.input<typeof CreateRunInput>) {
      requireWrite(actor);
      const data = CreateRunInput.parse(input);
      const candidate = await loadCandidate(db, actor, data.candidateId);

      // Nodes: a pinned workflow version, or one ad-hoc step.
      let nodes: WorkflowNode[];
      let kind: string;
      let maxConcurrency = 1;
      if (data.workflowVersionId) {
        const [v] = await db
          .select()
          .from(workflowVersions)
          .where(
            and(
              eq(workflowVersions.id, data.workflowVersionId),
              eq(workflowVersions.workspaceId, actor.workspaceId),
            ),
          );
        if (!v) throw new DomainError('not_found', 'Workflow version not found.');
        const parsedNodes = z.array(WorkflowNode).safeParse(v.nodes);
        if (!parsedNodes.success)
          throw new DomainError('validation_failed', 'The workflow version is not valid.');
        nodes = parsedNodes.data;
        kind = `workflow:${v.id}`;
        const mc = Number((v.policy as { maxConcurrency?: unknown } | null)?.maxConcurrency);
        maxConcurrency = Number.isInteger(mc) && mc >= 1 && mc <= 4 ? mc : 1;
      } else {
        const operation = data.operation ?? 'free_text';
        const contract = getOperationContract(operation);
        if (!contract) {
          throw new DomainError('validation_failed', `Unknown operation "${operation}".`);
        }
        nodes = [
          WorkflowNode.parse({
            id: 'step-1',
            kind: 'model',
            operation,
            label: contract.title,
            maxAttempts: 3,
          }),
        ];
        kind = operation;
      }
      const plan = planOrder(nodes);

      // Every model step must have a prompt contract; fail now rather than after spending tokens.
      for (const n of nodes) {
        if ((n.kind === 'model' || n.kind === 'review') && !isDeterministicNode(n)) {
          const contract = getOperationContract(n.operation);
          if (!contract) {
            throw new DomainError(
              'validation_failed',
              `Step "${n.id}" uses operation "${n.operation}", which has no prompt contract in this release.`,
            );
          }
          if (contract.needsApplication && !data.applicationId) {
            throw new DomainError('validation_failed', `Operation "${n.operation}" needs an application.`);
          }
          if (contract.needsDocument && !data.documentId) {
            throw new DomainError('validation_failed', `Operation "${n.operation}" needs a document.`);
          }
        }
      }

      // Scope checks: application and document must belong to this candidate.
      const scoped = workerActorFor(actor, candidate.id);
      if (data.applicationId) {
        const a = await deps.data.getApplication(scoped, data.applicationId).catch(() => null);
        if (!a || a.candidateId !== candidate.id)
          throw new DomainError('not_found', 'Application not found.');
      }
      let documentRevision: number | null = null;
      if (data.documentId) {
        const d = await deps.data.getDocument(scoped, data.documentId).catch(() => null);
        if (!d || d.candidateId !== candidate.id) throw new DomainError('not_found', 'Document not found.');
        documentRevision = d.draftRevision;
      }

      // Routing (ADR-0011): per task class (drafting for model steps, review for review steps) the external agent
      // or an API provider (explicit, the class's provider, or the workspace default), frozen into the run.
      let provider: Snapshot['provider'] = null;
      let reviewProvider: Snapshot['reviewProvider'] = null;
      const external = { drafting: false, review: false };
      const classes = new Set<'drafting' | 'review'>(
        nodes
          .filter(
            (n) => (n.kind === 'model' || n.kind === 'review') && !isDeterministicNode(n) && !n.providerId,
          )
          .map((n) => (n.kind === 'review' ? 'review' : 'drafting')),
      );
      let budgetChecked = false;
      for (const cls of ['drafting', 'review'] as const) {
        if (!classes.has(cls)) continue;
        const t = await deps.providers.resolveForTask(actor.workspaceId, cls, data.providerId ?? null);
        if (t.kind === 'external_agent') {
          external[cls] = true;
          continue;
        }
        if (!budgetChecked) {
          await deps.providers.assertModelBudget(actor.workspaceId);
          budgetChecked = true;
        }
        if (!t.enabled) throw new DomainError('policy_blocked', 'This provider is disabled.');
        if (!t.dataConsent) {
          throw new DomainError(
            'policy_blocked',
            'Enable data sharing for this provider before sending candidate data to it.',
          );
        }
        const pinned = {
          id: t.id,
          label: t.label,
          providerType: t.config.providerType,
          model: t.config.model,
        };
        if (cls === 'drafting') provider = pinned;
        else if (!provider || provider.id !== pinned.id) reviewProvider = pinned;
      }
      if (reviewProvider && provider && reviewProvider.id === provider.id) reviewProvider = null;
      if (!provider && reviewProvider) {
        // Only review steps use the API: keep them on `provider` so older readers still find it.
        provider = reviewProvider;
        reviewProvider = null;
      }

      const [{ n: active } = { n: 0 }] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(runs)
        .where(
          and(
            eq(runs.workspaceId, actor.workspaceId),
            inArray(runs.state, [
              'queued',
              'running',
              'awaiting_input',
              'awaiting_approval',
              'awaiting_model',
              'cancel_requested',
            ]),
          ),
        );
      if (active >= MAX_ACTIVE_RUNS_PER_WORKSPACE) {
        throw new DomainError(
          'rate_limited',
          'Too many active runs. Finish or cancel some first.',
          undefined,
          true,
        );
      }

      const snapshot: Snapshot = {
        nodes,
        plan,
        provider,
        policyVersion: POLICY_VERSION,
        candidateRevision: candidate.revision,
        documentRevision,
        workflowVersionId: data.workflowVersionId ?? null,
        maxConcurrency,
        external,
        reviewProvider,
      };
      const runInput: RunInput = {
        request: data.request,
        applicationId: data.applicationId ?? null,
        documentId: data.documentId ?? null,
        profileId: data.profileId ?? null,
        operation: data.workflowVersionId ? null : (data.operation ?? 'free_text'),
        reviewDepth: data.reviewDepth ?? null,
        maxPages: data.maxPages ?? null,
      };
      const row = await db.transaction(async (tx) => {
        const [r] = await tx
          .insert(runs)
          .values({
            workspaceId: actor.workspaceId,
            candidateId: candidate.id,
            applicationId: data.applicationId ?? null,
            workflowVersionId: data.workflowVersionId ?? null,
            kind,
            state: 'queued',
            contextSnapshot: snapshot,
            input: runInput,
            budget: Budget.parse({}),
            usage: Usage.parse({}),
          })
          .returning();
        // First schedulable node (conditions are evaluated by scheduleNext).
        const locked = (await lockRun(tx, r!.id))!;
        await scheduleNext(tx, locked);
        await audit(tx, actor, 'run.create', { type: 'run', id: r!.id }, 'ok', { kind });
        return (await lockRun(tx, r!.id))!;
      });
      return toView(row);
    },

    async get(actor: Actor, id: string, opts: { afterSeq?: number; limit?: number } = {}) {
      const run = await loadForActor(db, actor, id);
      const [steps, events] = await Promise.all([
        stepRows(db, id),
        db
          .select()
          .from(runEvents)
          .where(and(eq(runEvents.runId, id), sql`${runEvents.seq} > ${opts.afterSeq ?? 0}`))
          .orderBy(asc(runEvents.seq))
          .limit(Math.min(opts.limit ?? 500, 1000)),
      ]);
      const planIndex = new Map(snapshotOf(run).plan.map((nid, i) => [nid, i] as const));
      steps.sort(
        (a, b) => (planIndex.get(a.nodeId) ?? 0) - (planIndex.get(b.nodeId) ?? 0) || a.attempt - b.attempt,
      );
      return {
        run: toView(run),
        steps: steps.map((s) => ({
          nodeId: s.nodeId,
          attempt: s.attempt,
          state: s.state,
          model: s.model,
          output: s.output,
          error: s.error as { code: string; message: string } | null,
          startedAt: s.startedAt,
          finishedAt: s.finishedAt,
        })),
        events: events.map((e) => ({
          seq: e.seq,
          type: e.type,
          stepId: e.stepId,
          payload: e.payload,
          at: e.at,
        })),
      };
    },

    async list(actor: Actor, opts: { candidateId?: string; limit?: number } = {}): Promise<RunView[]> {
      if (opts.candidateId) await loadCandidate(db, actor, opts.candidateId);
      const rows = await db
        .select()
        .from(runs)
        .where(
          and(
            eq(runs.workspaceId, actor.workspaceId),
            ...(opts.candidateId ? [eq(runs.candidateId, opts.candidateId)] : []),
          ),
        )
        .orderBy(desc(runs.createdAt))
        .limit(Math.min(opts.limit ?? 50, 200));
      return rows.filter((r) => candidateInScope(actor, r.candidateId)).map(toView);
    },

    /**
     * Race-safe cancel. Queued/waiting runs cancel immediately; a running step is signalled through
     * `cancel_requested` (the worker aborts the provider call and finalises). Completed steps are preserved.
     */
    async cancel(actor: Actor, id: string): Promise<RunView> {
      requireWrite(actor);
      await loadForActor(db, actor, id);
      return db.transaction(async (tx) => {
        const run = (await lockRun(tx, id))!;
        if (TERMINAL.has(run.state) || run.state === 'cancel_requested') return toView(run);
        const [live] = await tx
          .select({ id: tasks.id })
          .from(tasks)
          .where(
            and(
              eq(tasks.kind, TASK_KIND),
              eq(tasks.state, 'running'),
              sql`${tasks.payload}->>'runId' = ${id}`,
            ),
          )
          .limit(1);
        if (run.state === 'running' && live) {
          await tx.update(runs).set({ state: 'cancel_requested' }).where(eq(runs.id, id));
        } else {
          await finalizeCancel(tx, run, undefined, 'user');
        }
        await audit(tx, actor, 'run.cancel', { type: 'run', id });
        return toView((await lockRun(tx, id))!);
      });
    },

    /**
     * Retry a failed or review-held step as a new attempt, or re-queue a stuck run. Completed steps are never
     * repeated; an awaiting_input run needs `answer` instead.
     */
    async resume(actor: Actor, id: string): Promise<RunView> {
      requireWrite(actor);
      await loadForActor(db, actor, id);
      return db.transaction(async (tx) => {
        const run = (await lockRun(tx, id))!;
        if (run.state === 'awaiting_input')
          throw new DomainError('conflict', 'This run is waiting for your answer.');
        if (run.state === 'awaiting_model')
          throw new DomainError(
            'conflict',
            'This run is waiting for your external agent. Ask Claude Code or Codex to run the pending Resume Studio tasks, or cancel the run.',
          );
        if (run.state === 'completed' || run.state === 'cancelled' || run.state === 'cancel_requested') {
          throw new DomainError('conflict', `A ${run.state.replace('_', ' ')} run cannot be resumed.`);
        }
        const rows = await stepRows(tx, id);
        const snap = snapshotOf(run);
        const done = doneSet(rows);
        const nextId = snap.plan.find((nid) => !done.has(nid));
        if (!nextId) throw new DomainError('conflict', 'There is nothing left to run.');
        if (run.state === 'failed' || run.state === 'awaiting_approval') {
          const attempts = rows.filter((r) => r.nodeId === nextId).map((r) => r.attempt);
          const attempt = 1 + Math.max(0, ...attempts);
          if (attempt > 10) throw new DomainError('conflict', 'This step was retried too many times.');
          await tx
            .update(runs)
            .set({ state: 'queued', error: null, finishedAt: null })
            .where(eq(runs.id, id));
          await enqueueStep(tx, run, nextId, attempt);
          await audit(tx, actor, 'run.resume', { type: 'run', id }, 'ok', { nodeId: nextId, attempt });
        } else {
          // queued/running: only act when no live task exists (e.g. the queue row was lost).
          const [live] = await tx
            .select({ id: tasks.id })
            .from(tasks)
            .where(
              and(
                eq(tasks.kind, TASK_KIND),
                inArray(tasks.state, ['queued', 'running']),
                sql`${tasks.payload}->>'runId' = ${id}`,
              ),
            )
            .limit(1);
          if (!live) {
            const attempt = 1 + Math.max(0, ...rows.filter((r) => r.nodeId === nextId).map((r) => r.attempt));
            await enqueueStep(tx, run, nextId, attempt, undefined, `:resume:${now().getTime()}`);
          }
        }
        return toView((await lockRun(tx, id))!);
      });
    },

    /** Supplies the user's answer (or skips) for a waiting human step and re-queues the run. */
    async answer(actor: Actor, id: string, input: z.input<typeof AnswerInput>): Promise<RunView> {
      requireWrite(actor);
      const data = AnswerInput.parse(input);
      if (!data.skip && !data.answer)
        throw new DomainError('validation_failed', 'Write an answer or skip the question.');
      await loadForActor(db, actor, id);
      return db.transaction(async (tx) => {
        const run = (await lockRun(tx, id))!;
        if (run.state !== 'awaiting_input')
          throw new DomainError('conflict', 'This run is not waiting for an answer.');
        const [step] = await tx
          .select()
          .from(runSteps)
          .where(
            and(
              eq(runSteps.runId, id),
              eq(runSteps.nodeId, data.nodeId),
              eq(runSteps.state, 'awaiting_input'),
            ),
          );
        if (!step) throw new DomainError('conflict', 'That question is not waiting for an answer.');
        const question = (step.output as { question?: string } | null)?.question ?? '';
        await tx
          .update(runSteps)
          .set({
            state: 'completed',
            output: data.skip ? { question, skipped: true, answer: '' } : { question, answer: data.answer },
            finishedAt: now(),
          })
          .where(eq(runSteps.id, step.id));
        await appendEvent(tx, run, 'step.completed', data.nodeId, {
          attempt: step.attempt,
          answered: !data.skip,
          skipped: !!data.skip,
        });
        await scheduleNext(tx, (await lockRun(tx, id))!);
        await audit(tx, actor, 'run.answer', { type: 'run', id }, 'ok', {
          nodeId: data.nodeId,
          skipped: !!data.skip,
        });
        return toView((await lockRun(tx, id))!);
      });
    },

    // ── worker side ──

    /** Claims and executes at most one task. Returns null when nothing is ready. */
    async processOne(workerId: string, opts: { signal?: AbortSignal } = {}): Promise<ProcessOutcome | null> {
      const claimed = await queue.claim(workerId, { leaseMs, kinds: [TASK_KIND] });
      if (!claimed) return null;
      try {
        return await processClaimed(claimed, workerId, opts.signal);
      } catch (e) {
        if (e instanceof SimulatedCrash) throw e;
        if (e instanceof LeaseLostError) return { status: 'lease_lost' };
        throw e;
      }
    },

    /**
     * Model-task hook: an external agent submitted the output a waiting step needs. Re-queues the same attempt (no
     * retry spent). Returns `resumed: false` when that step is not the one waiting (its output is used later).
     */
    async continueAfterModelTask(
      runId: string,
      nodeId: string,
      attempt: number,
    ): Promise<{ resumed: boolean }> {
      return db.transaction(async (tx) => {
        const run = await lockRun(tx, runId);
        if (run?.state !== 'awaiting_model') return { resumed: false };
        const back = await tx
          .update(runSteps)
          .set({ state: 'running' })
          .where(
            and(
              eq(runSteps.runId, runId),
              eq(runSteps.nodeId, nodeId),
              eq(runSteps.attempt, attempt),
              eq(runSteps.state, 'awaiting_model'),
            ),
          )
          .returning({ id: runSteps.id });
        if (back.length === 0) return { resumed: false };
        await tx.update(runs).set({ state: 'queued' }).where(eq(runs.id, runId));
        await enqueueStep(tx, run, nodeId, attempt, undefined, `:model:${now().getTime()}`);
        return { resumed: true };
      });
    },

    /** Model-task hook: the task a run waited for was cancelled (or rejected too often). The run fails visibly. */
    async stopForModelTask(runId: string, reason: string): Promise<void> {
      await db.transaction(async (tx) => {
        const run = await lockRun(tx, runId);
        if (run?.state !== 'awaiting_model') return;
        await tx
          .update(runSteps)
          .set({
            state: 'failed',
            error: { code: 'model_task_cancelled', message: reason },
            finishedAt: now(),
          })
          .where(and(eq(runSteps.runId, runId), eq(runSteps.state, 'awaiting_model')));
        await cancelModelTasks(tx, runId, reason);
        await failRun(tx, run, null, { code: 'model_task_cancelled', message: reason });
      });
    },

    /** Gives a claimed-but-unstarted task back during shutdown. */
    releaseTask: (taskId: string, workerId: string) => queue.release(taskId, workerId),

    /** Number of ready tasks (observability: queue depth). */
    async queueDepth(): Promise<number> {
      const [r] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(tasks)
        .where(and(eq(tasks.kind, TASK_KIND), eq(tasks.state, 'queued')));
      return r?.n ?? 0;
    },
  };

  function workerActorFor(actor: Actor, candidateId: string): Actor {
    return workerActor({ workspaceId: actor.workspaceId, candidateId });
  }

  return service;
}

export type RunService = ReturnType<typeof createRunService>;
