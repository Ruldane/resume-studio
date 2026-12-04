import { getOperationContract, OPERATION_CONTRACTS } from '@resume-studio/ai';
import {
  type Db,
  providerConfigs,
  skills,
  skillVersions,
  workflows,
  workflowVersions,
} from '@resume-studio/db';
import { DomainError, RUN_LIMITS, type SafeCondition, WorkflowNode } from '@resume-studio/domain';
import { HOST_PERMISSIONS } from '@resume-studio/skills';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { type Actor, requireUserOrScope, requireWriteOrScope } from './actor';
import { audit } from './audit';
import { DETERMINISTIC_OPERATIONS, isDeterministicNode } from './run-deterministic';
import { HOST_TOOLS } from './run-tools';
import type { SkillService } from './skills';
import { slugify } from './skills-text';

// ───────────────────────────── definition model ─────────────────────────────

export const WORKFLOW_LIMITS = {
  maxSteps: 30,
  maxConditionNodes: 40,
  maxConditionDepth: 5,
  maxSkillsPerStep: 8,
} as const;

/** Roots a condition path may read from; everything else is rejected so conditions stay declarative and safe. */
export const CONDITION_ROOTS = [
  'run',
  'job',
  'candidate',
  'profile',
  'application',
  'document',
  'steps',
  'policy',
];

/**
 * Mandatory policy gates (SPEC §10.1): fixed, always executed, and enforced by the service layer in addition to
 * this graph. They are matched by `operation` and cannot be removed, made optional, conditioned or disabled.
 */
export const MANDATORY_GATES = [
  { operation: 'fact_review', kind: 'review', label: 'Factual verification' },
  { operation: 'policy_check', kind: 'deterministic', label: 'Policy and export checks' },
  { operation: 'user_approval', kind: 'human', label: 'Your approval' },
] as const;
export type MandatoryGateOperation = (typeof MANDATORY_GATES)[number]['operation'];

export const WorkflowPolicy = z.object({
  /** Optional steps the user switched off. Mandatory gates and non-optional steps cannot be listed. */
  disabledSteps: z.array(z.string()).max(WORKFLOW_LIMITS.maxSteps).default([]),
  maxConcurrency: z.number().int().min(1).max(4).default(2),
});
export type WorkflowPolicy = z.infer<typeof WorkflowPolicy>;

export interface WorkflowIssue {
  code: string;
  message: string;
  stepId?: string;
}

export interface WorkflowValidation {
  errors: WorkflowIssue[];
  warnings: WorkflowIssue[];
  /** A valid execution order (empty when the graph has a cycle). */
  order: string[];
}

function conditionStats(c: SafeCondition, depth = 1): { nodes: number; depth: number; paths: string[] } {
  if ('all' in c || 'any' in c) {
    const kids = 'all' in c ? c.all : c.any;
    const parts = kids.map((k) => conditionStats(k, depth + 1));
    return {
      nodes: 1 + parts.reduce((s, p) => s + p.nodes, 0),
      depth: Math.max(depth, ...parts.map((p) => p.depth)),
      paths: parts.flatMap((p) => p.paths),
    };
  }
  if ('not' in c) {
    const p = conditionStats(c.not, depth + 1);
    return { nodes: 1 + p.nodes, depth: p.depth, paths: p.paths };
  }
  return { nodes: 1, depth, paths: [c.path] };
}

/** Pure structural validation of a workflow graph. Skills are checked separately against the database. */
export function validateWorkflowDefinition(
  nodes: readonly WorkflowNode[],
  policyInput: Partial<WorkflowPolicy> = {},
): WorkflowValidation {
  const errors: WorkflowIssue[] = [];
  const warnings: WorkflowIssue[] = [];
  const policy = WorkflowPolicy.parse(policyInput);
  const disabled = new Set(policy.disabledSteps);
  const err = (code: string, message: string, stepId?: string) =>
    errors.push({ code, message, ...(stepId ? { stepId } : {}) });

  if (nodes.length === 0) err('empty', 'A workflow needs at least one step.');
  if (nodes.length > WORKFLOW_LIMITS.maxSteps)
    err('limit_exceeded', `A workflow can have at most ${WORKFLOW_LIMITS.maxSteps} steps.`);

  const byId = new Map<string, WorkflowNode>();
  for (const n of nodes) {
    if (byId.has(n.id)) err('duplicate_step', `Step id "${n.id}" is used more than once.`, n.id);
    byId.set(n.id, n);
  }
  for (const n of nodes) {
    for (const d of n.dependsOn) {
      if (d === n.id) err('self_dependency', `Step "${n.id}" cannot depend on itself.`, n.id);
      else if (!byId.has(d)) err('unknown_step', `Step "${n.id}" depends on unknown step "${d}".`, n.id);
    }
    if (n.skillVersionIds.length > WORKFLOW_LIMITS.maxSkillsPerStep)
      err(
        'limit_exceeded',
        `Step "${n.id}" can use at most ${WORKFLOW_LIMITS.maxSkillsPerStep} skills.`,
        n.id,
      );
    if (n.condition) {
      const stats = conditionStats(n.condition);
      if (stats.nodes > WORKFLOW_LIMITS.maxConditionNodes || stats.depth > WORKFLOW_LIMITS.maxConditionDepth)
        err('bad_condition', `The condition on step "${n.id}" is too complex.`, n.id);
      for (const p of stats.paths) {
        const root = p.split('.')[0] ?? '';
        if (!CONDITION_ROOTS.includes(root))
          err(
            'bad_condition',
            `Condition path "${p}" on step "${n.id}" must start with one of: ${CONDITION_ROOTS.join(', ')}.`,
            n.id,
          );
      }
    }
  }
  for (const d of disabled) if (!byId.has(d)) err('unknown_step', `Disabled step "${d}" does not exist.`, d);

  // Cycle detection (Kahn) over known edges.
  const indegree = new Map<string, number>();
  const children = new Map<string, string[]>();
  for (const n of nodes) {
    const deps = [...new Set(n.dependsOn.filter((d) => byId.has(d) && d !== n.id))];
    indegree.set(n.id, deps.length);
    for (const d of deps) children.set(d, [...(children.get(d) ?? []), n.id]);
  }
  const queue = nodes.filter((n) => indegree.get(n.id) === 0).map((n) => n.id);
  const order: string[] = [];
  while (queue.length > 0) {
    const id = queue.shift() as string;
    order.push(id);
    for (const c of children.get(id) ?? []) {
      const left = (indegree.get(c) ?? 0) - 1;
      indegree.set(c, left);
      if (left === 0) queue.push(c);
    }
  }
  const acyclic = order.length === byId.size;
  if (!acyclic) {
    const stuck = [...byId.keys()].filter((id) => !order.includes(id));
    err('cycle', `The steps form a cycle: ${stuck.join(', ')}. Workflows must be acyclic.`, stuck[0]);
  }

  // Mandatory gates are fixed.
  for (const gate of MANDATORY_GATES) {
    const found = nodes.filter((n) => n.operation === gate.operation);
    if (found.length === 0) {
      err(
        'mandatory_gate_missing',
        `The mandatory "${gate.label}" gate (${gate.operation}) cannot be removed.`,
      );
      continue;
    }
    for (const n of found) {
      const problems: string[] = [];
      if (n.kind !== gate.kind) problems.push(`must be a ${gate.kind} step`);
      if (n.optional) problems.push('cannot be optional');
      if (n.condition) problems.push('cannot be conditional');
      if (n.onFailure === 'skip_optional') problems.push('cannot be skipped on failure');
      if (disabled.has(n.id)) problems.push('cannot be disabled');
      if (problems.length > 0)
        err('mandatory_gate_locked', `The "${gate.label}" gate ${problems.join(', ')}.`, n.id);
    }
  }
  for (const id of disabled) {
    const n = byId.get(id);
    if (n && !n.optional && !MANDATORY_GATES.some((g) => g.operation === n.operation))
      err('step_not_optional', `Only optional steps can be disabled ("${id}" is required).`, id);
  }

  if (acyclic) {
    const parents = new Map<string, string[]>(
      nodes.map((n) => [n.id, n.dependsOn.filter((d) => byId.has(d) && d !== n.id)]),
    );
    const ancestorsOf = (id: string): Set<string> => {
      const seen = new Set<string>();
      const stack = [...(parents.get(id) ?? [])];
      while (stack.length > 0) {
        const cur = stack.pop() as string;
        if (seen.has(cur)) continue;
        seen.add(cur);
        stack.push(...(parents.get(cur) ?? []));
      }
      return seen;
    };
    const gateOps = new Set<string>(MANDATORY_GATES.map((g) => g.operation));
    const producers = nodes.filter((n) => n.kind === 'model' && !gateOps.has(n.operation));
    const factGates = nodes.filter((n) => n.operation === 'fact_review');
    const policyGates = nodes.filter((n) => n.operation === 'policy_check');
    const approvals = nodes.filter((n) => n.operation === 'user_approval');
    for (const g of [...factGates, ...policyGates, ...approvals]) {
      const anc = ancestorsOf(g.id);
      for (const p of producers)
        if (!anc.has(p.id))
          err(
            'gate_bypass',
            `Step "${p.id}" can produce content without passing the "${g.operation}" gate.`,
            p.id,
          );
    }
    for (const a of approvals) {
      const anc = ancestorsOf(a.id);
      for (const g of [...factGates, ...policyGates])
        if (!anc.has(g.id)) err('gate_bypass', `Approval must come after the "${g.operation}" gate.`, a.id);
      for (const n of nodes)
        if (n.id !== a.id && !anc.has(n.id) && !approvals.some((x) => x.id === n.id))
          err(
            'dangling_step',
            `Step "${n.id}" is not reachable before approval; the workflow must end at approval.`,
            n.id,
          );
    }
    for (const n of nodes) {
      if (n.dependsOn.some((d) => disabled.has(d)))
        warnings.push({
          code: 'depends_on_disabled',
          message: `Step "${n.id}" depends on a disabled step; it will be treated as satisfied.`,
          stepId: n.id,
        });
    }

    // Budgets: calls are bounded by attempts; wall-clock by the longest chain of non-human steps.
    const active = nodes.filter((n) => !disabled.has(n.id));
    const sum = (pred: (n: WorkflowNode) => boolean) =>
      active.filter(pred).reduce((s, n) => s + n.maxAttempts, 0);
    const modelCalls = sum((n) => n.kind === 'model' || n.kind === 'review');
    const toolCalls = sum((n) => n.kind === 'tool');
    if (modelCalls > RUN_LIMITS.maxModelCalls)
      err(
        'limit_exceeded',
        `Worst case ${modelCalls} model calls exceeds the limit of ${RUN_LIMITS.maxModelCalls}.`,
      );
    if (toolCalls > RUN_LIMITS.maxToolCalls)
      err(
        'limit_exceeded',
        `Worst case ${toolCalls} tool calls exceeds the limit of ${RUN_LIMITS.maxToolCalls}.`,
      );
    const finish = new Map<string, number>();
    for (const id of order) {
      const n = byId.get(id) as WorkflowNode;
      const start = Math.max(0, ...(parents.get(id) ?? []).map((p) => finish.get(p) ?? 0));
      finish.set(id, start + (disabled.has(id) || n.kind === 'human' ? 0 : n.timeoutMs));
    }
    const path = Math.max(0, ...finish.values());
    if (path > RUN_LIMITS.activeRunTimeoutMs)
      err(
        'limit_exceeded',
        `The longest chain of steps can take ${Math.round(path / 1000)}s, above the ${RUN_LIMITS.activeRunTimeoutMs / 1000}s active-run limit. Lower step timeouts or run steps in parallel.`,
      );
  }
  return { errors, warnings, order: acyclic ? order : [] };
}

// ───────────────────────────── default workflow ─────────────────────────────

export const DEFAULT_WORKFLOW_SLUG = 'tailor-resume';
export const DEFAULT_WORKFLOW_NAME = 'Tailor resume for application';

function defaultNodes(skillIds: (slug: string) => string | undefined): WorkflowNode[] {
  const ids = (...slugs: string[]) => slugs.map(skillIds).filter((v): v is string => Boolean(v));
  const n = (raw: z.input<typeof WorkflowNode>) => WorkflowNode.parse(raw);
  const thorough = { path: 'run.input.reviewDepth', op: 'eq' as const, value: 'thorough' };
  const optionalReview = (id: string, operation: string, label: string, skills: string[] = []) =>
    n({
      id,
      kind: 'review',
      operation,
      label,
      skillVersionIds: ids(...skills),
      dependsOn: ['draft'],
      optional: true,
      onFailure: 'skip_optional',
      timeoutMs: 75_000,
      condition: thorough,
    });
  // Deterministic steps need no model: extraction is read from the stored job analysis, matching uses the
  // intelligence package, and the mandatory gates re-verify the exact proposals this run created.
  return [
    n({
      id: 'snapshot',
      kind: 'deterministic',
      operation: 'freeze_context',
      label: 'Freeze candidate, job and evidence snapshot',
      timeoutMs: 30_000,
      maxAttempts: 1,
    }),
    n({
      id: 'analyze_job',
      kind: 'deterministic',
      operation: 'extract_job_requirements',
      label: 'Read the job requirements and keywords',
      dependsOn: ['snapshot'],
      timeoutMs: 30_000,
      maxAttempts: 1,
    }),
    n({
      id: 'match_evidence',
      kind: 'deterministic',
      operation: 'match_evidence',
      label: 'Match requirements to confirmed evidence',
      dependsOn: ['analyze_job'],
      timeoutMs: 30_000,
      maxAttempts: 1,
    }),
    n({
      id: 'strategy',
      kind: 'model',
      operation: 'resume_strategy',
      label: 'Choose positioning and emphasis',
      skillVersionIds: ids(
        'career-narrative-strategist',
        'keyword-intelligence',
        'candidate-evidence-matcher',
      ),
      dependsOn: ['match_evidence'],
      timeoutMs: 75_000,
    }),
    n({
      id: 'draft',
      kind: 'model',
      operation: 'resume_draft',
      label: 'Draft the tailored resume',
      skillVersionIds: ids(
        'comprehensive-resume-writer',
        'achievement-optimizer',
        'keyword-intelligence',
        'professional-english-editor',
      ),
      dependsOn: ['strategy'],
      timeoutMs: 75_000,
    }),
    optionalReview('hr_review', 'hr_review', 'Recruiter review (thorough mode only)', [
      'senior-hr-expert',
      'critical-resume-reviewer',
    ]),
    optionalReview('technical_review', 'technical_review', 'Technical review (thorough mode only)', [
      'senior-technical-recruiter',
      'critical-resume-reviewer',
    ]),
    optionalReview('completeness_review', 'completeness_review', 'Completeness review (thorough mode only)', [
      'resume-completeness-auditor',
    ]),
    n({
      id: 'ats_audit',
      kind: 'deterministic',
      operation: 'ats_audit',
      label: 'Check parsing and structure',
      dependsOn: ['draft'],
      optional: true,
      onFailure: 'skip_optional',
      timeoutMs: 60_000,
      maxAttempts: 1,
    }),
    n({
      id: 'fact_check',
      kind: 'review',
      operation: 'fact_review',
      label: 'Factual verification (mandatory)',
      dependsOn: ['draft', 'hr_review', 'technical_review', 'completeness_review'],
      onFailure: 'review',
      timeoutMs: 30_000,
      maxAttempts: 1,
    }),
    n({
      id: 'policy_check',
      kind: 'deterministic',
      operation: 'policy_check',
      label: 'Policy and export checks (mandatory)',
      dependsOn: ['fact_check', 'ats_audit'],
      onFailure: 'review',
      timeoutMs: 30_000,
      maxAttempts: 1,
    }),
    n({
      id: 'user_approval',
      kind: 'human',
      operation: 'user_approval',
      label: 'Review and approve',
      dependsOn: ['policy_check'],
      timeoutMs: 600_000,
      maxAttempts: 1,
    }),
  ];
}

/**
 * The first seeded definition referenced model operations that have no prompt contract (job extraction and
 * evidence matching as model steps, `critical_review`), so it could never run. Unedited installs of it are replaced
 * by a new version; the old version stays in the history.
 */
function isLegacyDefault(nodes: readonly WorkflowNode[]): boolean {
  return nodes.some(
    (x) =>
      (x.kind === 'model' &&
        (x.operation === 'extract_job_requirements' || x.operation === 'match_evidence')) ||
      x.operation === 'critical_review',
  );
}

/**
 * An unedited default from an earlier release: the same steps as today's default once skill pins are set
 * aside, and only built-in skills pinned. Its pins go stale when a release adds skills to a step or updates a
 * built-in skill, so it is upgraded to a new version. Any user edit (a label, a step, a custom skill) keeps the
 * workflow as the user left it.
 */
function isStaleUneditedDefault(
  current: readonly WorkflowNode[],
  fresh: readonly WorkflowNode[],
  builtinVersionIds: ReadonlySet<string>,
): boolean {
  // Stored nodes come back from jsonb with their keys reordered: compare parsed nodes with sorted keys.
  const canon = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(canon)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.entries(value as Record<string, unknown>)
              .filter(([, v]) => v !== undefined)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, v]) => [k, canon(v)]),
          )
        : value;
  const text = (nodes: readonly WorkflowNode[], pins: boolean) =>
    JSON.stringify(
      canon(nodes.map((x) => ({ ...WorkflowNode.parse(x), ...(pins ? {} : { skillVersionIds: [] }) }))),
    );
  if (text(current, false) !== text(fresh, false)) return false;
  if (!current.every((x) => x.skillVersionIds.every((id) => builtinVersionIds.has(id)))) return false;
  return text(current, true) !== text(fresh, true);
}

// ───────────────────────────── service ─────────────────────────────

export interface WorkflowVersionView {
  id: string;
  workflowId: string;
  version: number;
  nodes: WorkflowNode[];
  policy: WorkflowPolicy;
  createdAt: Date;
}

export interface WorkflowSaveInput {
  nodes: unknown[];
  policy?: Partial<WorkflowPolicy>;
  /** Make the new version the active one. Defaults to false: review first, then activate. */
  activate?: boolean;
}

type VersionRow = typeof workflowVersions.$inferSelect;

function toView(row: VersionRow): WorkflowVersionView {
  return {
    id: row.id,
    workflowId: row.workflowId,
    version: row.version,
    nodes: row.nodes as WorkflowNode[],
    policy: WorkflowPolicy.parse(row.policy ?? {}),
    createdAt: row.createdAt,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface WorkflowServiceOptions {
  /** Workspace ceiling for host permissions (same value the run engine uses). Defaults to every permission. */
  grantedPermissions?: readonly string[];
  /** Names of the external MCP read tools currently available to runs (enabled + consented connections only). */
  externalTools?: (actor: Actor) => Promise<ReadonlyArray<{ name: string }>>;
}

export function createWorkflowService(
  db: Db,
  skillService?: Pick<SkillService, 'registerBuiltins'>,
  options: WorkflowServiceOptions = {},
) {
  const granted = new Set<string>(options.grantedPermissions ?? HOST_PERMISSIONS);
  const HOST_TOOL_BY_NAME = new Map(HOST_TOOLS.map((t) => [t.name, t]));
  async function loadWorkflow(actor: Actor, id: string) {
    if (!UUID.test(id)) throw new DomainError('not_found', 'Workflow not found.');
    const [row] = await db
      .select()
      .from(workflows)
      .where(and(eq(workflows.id, id), eq(workflows.workspaceId, actor.workspaceId)));
    if (!row) throw new DomainError('not_found', 'Workflow not found.');
    return row;
  }

  function parseDefinition(input: WorkflowSaveInput): { nodes: WorkflowNode[]; policy: WorkflowPolicy } {
    const parsed = z
      .array(WorkflowNode)
      .max(WORKFLOW_LIMITS.maxSteps + 10)
      .safeParse(input.nodes);
    if (!parsed.success)
      throw new DomainError(
        'validation_failed',
        'Some steps are not valid.',
        parsed.error.issues.map((i) => ({ code: 'bad_step', message: `${i.path.join('.')}: ${i.message}` })),
      );
    const policy = WorkflowPolicy.safeParse(input.policy ?? {});
    if (!policy.success)
      throw new DomainError(
        'validation_failed',
        'The workflow policy is not valid.',
        policy.error.issues.map((i) => ({ code: 'bad_policy', message: i.message })),
      );
    return { nodes: parsed.data, policy: policy.data };
  }

  /**
   * Operation, permission and provider checks that depend on the host (not on graph shape): every step must name an
   * operation the engine can execute, tool steps need granted permissions, and a provider override must be usable.
   */
  async function operationChecks(actor: Actor, nodes: WorkflowNode[], result: WorkflowValidation) {
    const err = (code: string, message: string, stepId: string) =>
      result.errors.push({ code, message, stepId });
    const external = nodes.some((n) => n.kind === 'tool' && n.operation.startsWith('ext_'))
      ? new Set((await options.externalTools?.(actor))?.map((t) => t.name) ?? [])
      : new Set<string>();
    const providerIds = [...new Set(nodes.map((n) => n.providerId).filter((v): v is string => !!v))];
    const providers = providerIds.length
      ? await db
          .select({
            id: providerConfigs.id,
            enabled: providerConfigs.enabled,
            dataConsent: providerConfigs.dataConsent,
            label: providerConfigs.label,
          })
          .from(providerConfigs)
          .where(
            and(inArray(providerConfigs.id, providerIds), eq(providerConfigs.workspaceId, actor.workspaceId)),
          )
      : [];
    for (const n of nodes) {
      if (n.kind === 'deterministic') {
        if (!(DETERMINISTIC_OPERATIONS as readonly string[]).includes(n.operation))
          err(
            'unknown_operation',
            `Step "${n.id}" uses "${n.operation}", which the engine cannot run.`,
            n.id,
          );
      } else if ((n.kind === 'model' || n.kind === 'review') && !isDeterministicNode(n)) {
        if (!getOperationContract(n.operation))
          err(
            'unknown_operation',
            `Step "${n.id}" uses "${n.operation}", which has no prompt contract in this release.`,
            n.id,
          );
      } else if (n.kind === 'tool') {
        if (n.operation.startsWith('ext_')) {
          if (!granted.has('mcp:external'))
            err(
              'tool_permission',
              `Step "${n.id}" calls an external MCP tool but "mcp:external" is not granted for this workspace.`,
              n.id,
            );
          else if (!external.has(n.operation))
            err(
              'unknown_operation',
              `Step "${n.id}" names an external tool that is not available: it must be a read tool of an enabled connection with private-data consent.`,
              n.id,
            );
        } else {
          const tool = HOST_TOOL_BY_NAME.get(n.operation);
          if (!tool || tool.name === 'propose_document_edit')
            err('unknown_operation', `Step "${n.id}" uses an unknown tool "${n.operation}".`, n.id);
          else if (!granted.has(tool.permission))
            err(
              'tool_permission',
              `Step "${n.id}" needs the "${tool.permission}" permission, which is not granted.`,
              n.id,
            );
        }
      }
      if (n.providerId) {
        const usesModel = (n.kind === 'model' || n.kind === 'review') && !isDeterministicNode(n);
        const p = providers.find((x) => x.id === n.providerId);
        if (!usesModel)
          err(
            'provider_not_applicable',
            `Step "${n.id}" does not call a model, so it cannot name a provider.`,
            n.id,
          );
        else if (!p) err('unknown_provider', `Step "${n.id}" names a provider that does not exist.`, n.id);
        else if (!p.enabled) err('provider_disabled', `Provider "${p.label}" is disabled.`, n.id);
        else if (!p.dataConsent)
          err('provider_no_consent', `Data sharing is not enabled for provider "${p.label}".`, n.id);
      }
    }
  }

  /** Structure plus skill checks against the database. */
  async function fullValidation(
    actor: Actor,
    nodes: WorkflowNode[],
    policy: WorkflowPolicy,
  ): Promise<WorkflowValidation> {
    const result = validateWorkflowDefinition(nodes, policy);
    const versionIds = [...new Set(nodes.flatMap((n) => n.skillVersionIds))];
    const bad = versionIds.filter((v) => !UUID.test(v));
    for (const v of bad)
      result.errors.push({ code: 'unknown_skill', message: `Skill version "${v}" does not exist.` });
    const good = versionIds.filter((v) => UUID.test(v));
    const rows = good.length
      ? await db
          .select({
            id: skillVersions.id,
            name: skillVersions.name,
            host: skillVersions.host,
            status: skills.status,
          })
          .from(skillVersions)
          .innerJoin(skills, eq(skills.id, skillVersions.skillId))
          .where(and(inArray(skillVersions.id, good), eq(skillVersions.workspaceId, actor.workspaceId)))
      : [];
    await operationChecks(actor, nodes, result);
    for (const n of nodes) {
      for (const v of n.skillVersionIds) {
        if (!UUID.test(v)) continue;
        const row = rows.find((r) => r.id === v);
        if (!row) {
          result.errors.push({
            code: 'unknown_skill',
            message: `Step "${n.id}" uses a skill version that does not exist in this workspace.`,
            stepId: n.id,
          });
          continue;
        }
        const state = (row.host as { state?: string } | null)?.state;
        if (state === 'draft')
          result.errors.push({
            code: 'skill_unpublished',
            message: `"${row.name}" is an unpublished draft and cannot be used in a step.`,
            stepId: n.id,
          });
        else if (row.status === 'quarantined' || row.status === 'archived')
          result.errors.push({
            code: 'skill_unavailable',
            message: `"${row.name}" is ${row.status} and cannot be used in a step.`,
            stepId: n.id,
          });
        else if (row.status === 'disabled')
          result.warnings.push({
            code: 'skill_disabled',
            message: `"${row.name}" is disabled; it will be skipped until you enable it.`,
            stepId: n.id,
          });
      }
    }
    return result;
  }

  async function assertValid(actor: Actor, nodes: WorkflowNode[], policy: WorkflowPolicy) {
    const v = await fullValidation(actor, nodes, policy);
    if (v.errors.length > 0)
      throw new DomainError(
        'validation_failed',
        `The workflow is not valid: ${v.errors[0]?.message ?? ''}`,
        v.errors,
      );
    return v;
  }

  async function ensureDefaultWorkflow(workspaceId: string) {
    const [existing] = await db
      .select()
      .from(workflows)
      .where(and(eq(workflows.workspaceId, workspaceId), eq(workflows.slug, DEFAULT_WORKFLOW_SLUG)));
    if (existing) {
      const [current] = existing.currentVersionId
        ? await db.select().from(workflowVersions).where(eq(workflowVersions.id, existing.currentVersionId))
        : [];
      if (!current) return { workflowId: existing.id, versionId: existing.currentVersionId, created: false };
      await skillService?.registerBuiltins(workspaceId);
      const rows = await db
        .select({ slug: skills.slug, current: skills.currentVersionId })
        .from(skills)
        .where(and(eq(skills.workspaceId, workspaceId), eq(skills.origin, 'builtin')));
      const nodes = defaultNodes((slug) => rows.find((r) => r.slug === slug)?.current ?? undefined);
      const currentNodes = current.nodes as WorkflowNode[];
      if (!isLegacyDefault(currentNodes)) {
        const builtinVersions = await db
          .select({ id: skillVersions.id })
          .from(skillVersions)
          .innerJoin(skills, eq(skills.id, skillVersions.skillId))
          .where(and(eq(skills.workspaceId, workspaceId), eq(skills.origin, 'builtin')));
        const builtinIds = new Set(builtinVersions.map((r) => r.id));
        if (!isStaleUneditedDefault(currentNodes, nodes, builtinIds))
          return { workflowId: existing.id, versionId: existing.currentVersionId, created: false };
      }
      const check = validateWorkflowDefinition(nodes, {});
      if (check.errors.length > 0)
        throw new Error(`Default workflow is invalid: ${check.errors[0]?.message}`);
      return db.transaction(async (tx) => {
        const [latest] = await tx
          .select({ version: workflowVersions.version })
          .from(workflowVersions)
          .where(eq(workflowVersions.workflowId, existing.id))
          .orderBy(desc(workflowVersions.version))
          .limit(1);
        const [v] = await tx
          .insert(workflowVersions)
          .values({
            workspaceId,
            workflowId: existing.id,
            version: (latest?.version ?? 0) + 1,
            nodes,
            policy: WorkflowPolicy.parse(current.policy ?? {}),
          })
          .returning();
        await tx.update(workflows).set({ currentVersionId: v!.id }).where(eq(workflows.id, existing.id));
        return { workflowId: existing.id, versionId: v!.id, created: false };
      });
    }
    await skillService?.registerBuiltins(workspaceId);
    const rows = await db
      .select({ slug: skills.slug, current: skills.currentVersionId })
      .from(skills)
      .where(and(eq(skills.workspaceId, workspaceId), eq(skills.origin, 'builtin')));
    const nodes = defaultNodes((slug) => rows.find((r) => r.slug === slug)?.current ?? undefined);
    const check = validateWorkflowDefinition(nodes, {});
    if (check.errors.length > 0) throw new Error(`Default workflow is invalid: ${check.errors[0]?.message}`);
    return db.transaction(async (tx) => {
      const [wf] = await tx
        .insert(workflows)
        .values({
          workspaceId,
          slug: DEFAULT_WORKFLOW_SLUG,
          name: DEFAULT_WORKFLOW_NAME,
          description:
            'Freeze the context, analyse the job, match confirmed evidence, draft the resume, then run the mandatory factual and policy gates before your approval.',
          builtin: true,
        })
        .onConflictDoNothing()
        .returning();
      if (!wf) {
        const [again] = await tx
          .select()
          .from(workflows)
          .where(and(eq(workflows.workspaceId, workspaceId), eq(workflows.slug, DEFAULT_WORKFLOW_SLUG)));
        return { workflowId: again!.id, versionId: again!.currentVersionId, created: false };
      }
      const [v] = await tx
        .insert(workflowVersions)
        .values({ workspaceId, workflowId: wf.id, version: 1, nodes, policy: WorkflowPolicy.parse({}) })
        .returning();
      await tx.update(workflows).set({ currentVersionId: v!.id }).where(eq(workflows.id, wf.id));
      return { workflowId: wf.id, versionId: v!.id, created: true };
    });
  }

  const ensured = new Map<string, Promise<unknown>>();
  function ensureOnce(workspaceId: string) {
    let p = ensured.get(workspaceId);
    if (!p) {
      p = ensureDefaultWorkflow(workspaceId).catch((e) => {
        ensured.delete(workspaceId);
        throw e;
      });
      ensured.set(workspaceId, p);
    }
    return p;
  }

  return {
    ensureDefaultWorkflow,

    async list(actor: Actor) {
      await ensureOnce(actor.workspaceId);
      const rows = await db
        .select({ w: workflows, v: workflowVersions })
        .from(workflows)
        .leftJoin(workflowVersions, eq(workflowVersions.id, workflows.currentVersionId))
        .where(eq(workflows.workspaceId, actor.workspaceId))
        .orderBy(desc(workflows.builtin), workflows.name);
      const counts = await db
        .select({ workflowId: workflowVersions.workflowId })
        .from(workflowVersions)
        .where(eq(workflowVersions.workspaceId, actor.workspaceId));
      return rows.map(({ w, v }) => ({
        id: w.id,
        slug: w.slug,
        name: w.name,
        description: w.description,
        builtin: w.builtin,
        activeVersion: v?.version ?? null,
        stepCount: Array.isArray(v?.nodes) ? (v.nodes as unknown[]).length : 0,
        versionCount: counts.filter((c) => c.workflowId === w.id).length,
        createdAt: w.createdAt,
      }));
    },

    async get(actor: Actor, id: string) {
      const w = await loadWorkflow(actor, id);
      const versions = (
        await db
          .select()
          .from(workflowVersions)
          .where(eq(workflowVersions.workflowId, w.id))
          .orderBy(desc(workflowVersions.version))
      ).map(toView);
      return {
        id: w.id,
        slug: w.slug,
        name: w.name,
        description: w.description,
        builtin: w.builtin,
        active: versions.find((v) => v.id === w.currentVersionId) ?? null,
        versions,
        mandatoryGates: MANDATORY_GATES,
      };
    },

    /** Resolves one saved version (used by the run engine to pin exactly what executes). */
    async getVersion(actor: Actor, versionId: string): Promise<WorkflowVersionView> {
      if (!UUID.test(versionId)) throw new DomainError('not_found', 'Workflow version not found.');
      const [row] = await db
        .select()
        .from(workflowVersions)
        .where(and(eq(workflowVersions.id, versionId), eq(workflowVersions.workspaceId, actor.workspaceId)));
      if (!row) throw new DomainError('not_found', 'Workflow version not found.');
      return toView(row);
    },

    /** Skill versions a step can use: current published versions of skills that are not quarantined or archived. */
    async skillOptions(actor: Actor) {
      const rows = await db
        .select({ skill: skills, v: skillVersions })
        .from(skills)
        .innerJoin(skillVersions, eq(skillVersions.id, skills.currentVersionId))
        .where(eq(skills.workspaceId, actor.workspaceId));
      return rows
        .filter((r) => r.skill.status === 'enabled' || r.skill.status === 'disabled')
        .map((r) => ({
          versionId: r.v.id,
          skillId: r.skill.id,
          name: r.v.name,
          version: r.v.version,
          status: r.skill.status,
          origin: r.skill.origin,
        }))
        .sort((a, b) => (a.name < b.name ? -1 : 1));
    },

    /** Operations a step can use, per kind, so the graph editor only offers what the engine can run. */
    async operationCatalog(actor: Actor) {
      const external = (await options.externalTools?.(actor)) ?? [];
      return {
        deterministic: [...DETERMINISTIC_OPERATIONS].filter((o) => o !== 'fact_review'),
        model: Object.values(OPERATION_CONTRACTS)
          .filter((c) => c.outputMode === 'structured' || c.outputMode === 'text')
          .map((c) => ({ operation: c.operation, title: c.title }))
          .sort((a, b) => (a.operation < b.operation ? -1 : 1)),
        tool: [
          ...HOST_TOOLS.filter((t) => t.name !== 'propose_document_edit' && granted.has(t.permission)).map(
            (t) => ({ operation: t.name, title: t.description.slice(0, 80) }),
          ),
          ...(granted.has('mcp:external')
            ? external.map((t) => ({ operation: t.name, title: 'External read tool (untrusted)' }))
            : []),
        ],
      };
    },

    async validate(actor: Actor, input: WorkflowSaveInput) {
      const { nodes, policy } = parseDefinition(input);
      return fullValidation(actor, nodes, policy);
    },

    async create(
      actor: Actor,
      input: WorkflowSaveInput & { name: string; description?: string; slug?: string },
    ) {
      requireWriteOrScope(actor, 'workflows:write');
      const name = input.name.trim();
      if (!name || name.length > 120)
        throw new DomainError('validation_failed', 'Give the workflow a name (up to 120 characters).');
      const { nodes, policy } = parseDefinition(input);
      await assertValid(actor, nodes, policy);
      const base = slugify(input.slug ?? name, 60) || 'workflow';
      return db.transaction(async (tx) => {
        let slug = base;
        for (let i = 2; i < 100; i++) {
          const [dup] = await tx
            .select({ id: workflows.id })
            .from(workflows)
            .where(and(eq(workflows.workspaceId, actor.workspaceId), eq(workflows.slug, slug)));
          if (!dup) break;
          slug = `${base}-${i}`;
        }
        const [wf] = await tx
          .insert(workflows)
          .values({
            workspaceId: actor.workspaceId,
            slug,
            name,
            description: (input.description ?? '').slice(0, 500),
            builtin: false,
          })
          .returning();
        const [v] = await tx
          .insert(workflowVersions)
          .values({ workspaceId: actor.workspaceId, workflowId: wf!.id, version: 1, nodes, policy })
          .returning();
        await tx.update(workflows).set({ currentVersionId: v!.id }).where(eq(workflows.id, wf!.id));
        await audit(tx, actor, 'workflows.create', { type: 'workflow', id: wf!.id }, 'ok', {
          versionId: v!.id,
        });
        return { workflowId: wf!.id, id: v!.id, version: 1 };
      });
    },

    /** Saves a new immutable version. Earlier versions are never modified, so pinned runs stay reproducible. */
    async saveVersion(actor: Actor, workflowId: string, input: WorkflowSaveInput) {
      requireWriteOrScope(actor, 'workflows:write');
      // Activating decides what runs: for a token that is the same approval as `activate`.
      if (input.activate) requireUserOrScope(actor, 'approve');
      const w = await loadWorkflow(actor, workflowId);
      const { nodes, policy } = parseDefinition(input);
      await assertValid(actor, nodes, policy);
      return db.transaction(async (tx) => {
        const [latest] = await tx
          .select({ version: workflowVersions.version })
          .from(workflowVersions)
          .where(eq(workflowVersions.workflowId, w.id))
          .orderBy(desc(workflowVersions.version))
          .limit(1);
        const version = (latest?.version ?? 0) + 1;
        const [v] = await tx
          .insert(workflowVersions)
          .values({ workspaceId: actor.workspaceId, workflowId: w.id, version, nodes, policy })
          .returning();
        if (input.activate)
          await tx.update(workflows).set({ currentVersionId: v!.id }).where(eq(workflows.id, w.id));
        await audit(tx, actor, 'workflows.save_version', { type: 'workflow', id: w.id }, 'ok', {
          versionId: v!.id,
          version,
          activated: Boolean(input.activate),
        });
        return { id: v!.id, workflowId: w.id, version, activated: Boolean(input.activate) };
      });
    },

    async activate(actor: Actor, workflowId: string, versionId: string) {
      requireUserOrScope(actor, 'approve');
      const w = await loadWorkflow(actor, workflowId);
      if (!UUID.test(versionId)) throw new DomainError('not_found', 'Workflow version not found.');
      const [v] = await db
        .select()
        .from(workflowVersions)
        .where(and(eq(workflowVersions.id, versionId), eq(workflowVersions.workflowId, w.id)));
      if (!v) throw new DomainError('not_found', 'Workflow version not found.');
      // Re-validate: a skill used by an old version may have been quarantined since.
      const view = toView(v);
      await assertValid(actor, view.nodes, view.policy);
      await db.update(workflows).set({ currentVersionId: v.id }).where(eq(workflows.id, w.id));
      await audit(db, actor, 'workflows.activate', { type: 'workflow', id: w.id }, 'ok', {
        versionId: v.id,
        version: v.version,
      });
      return { workflowId: w.id, versionId: v.id, version: v.version };
    },
  };
}

export type WorkflowService = ReturnType<typeof createWorkflowService>;
