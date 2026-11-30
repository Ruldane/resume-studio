/**
 * Pure helpers for the run engine: workflow plan ordering, the safe condition DSL and prompt assembly (§10.1, §21).
 * Nothing here touches the database or a provider, so the contracts can be unit-tested exhaustively.
 */
import type { OperationContract } from '@resume-studio/ai';
import { canonicalJson, sha256Hex } from '@resume-studio/documents';
import {
  DomainError,
  type SafeCondition,
  SYSTEM_POLICY,
  untrustedBlock,
  type WorkflowNode,
} from '@resume-studio/domain';
import { assembleSkillContext } from '@resume-studio/skills';
import type { ClaimLite, JobLite } from './run-tools';

export const hashOf = (value: unknown) => sha256Hex(canonicalJson(value));

/** Stable topological order. Rejects duplicate ids, unknown dependencies and cycles. */
export function planOrder(nodes: readonly WorkflowNode[]): string[] {
  const ids = new Set<string>();
  for (const n of nodes) {
    if (ids.has(n.id)) throw new DomainError('validation_failed', `Duplicate workflow step id "${n.id}".`);
    ids.add(n.id);
  }
  if (nodes.length === 0) throw new DomainError('validation_failed', 'The workflow has no steps.');
  for (const n of nodes) {
    for (const d of n.dependsOn) {
      if (!ids.has(d))
        throw new DomainError('validation_failed', `Step "${n.id}" depends on unknown step "${d}".`);
    }
  }
  const order: string[] = [];
  const done = new Set<string>();
  while (order.length < nodes.length) {
    const next = nodes.find((n) => !done.has(n.id) && n.dependsOn.every((d) => done.has(d)));
    if (!next) throw new DomainError('validation_failed', 'The workflow contains a dependency cycle.');
    done.add(next.id);
    order.push(next.id);
  }
  return order;
}

function getPath(scope: unknown, path: string): unknown {
  let cur: unknown = scope;
  for (const key of path.split('.')) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') return undefined;
    if (cur === null || typeof cur !== 'object' || !Object.hasOwn(cur, key)) return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

/** Evaluates the declarative condition DSL against `{ input, steps }`. There is no eval and no code execution. */
export function evaluateCondition(cond: SafeCondition, scope: unknown): boolean {
  if ('all' in cond) return cond.all.every((c) => evaluateCondition(c, scope));
  if ('any' in cond) return cond.any.some((c) => evaluateCondition(c, scope));
  if ('not' in cond) return !evaluateCondition(cond.not, scope);
  const actual = getPath(scope, cond.path);
  switch (cond.op) {
    case 'exists':
      return actual !== undefined && actual !== null;
    case 'eq':
      return canonicalJson(actual) === canonicalJson(cond.value);
    case 'neq':
      return canonicalJson(actual) !== canonicalJson(cond.value);
    case 'in':
      return Array.isArray(cond.value) && cond.value.some((v) => canonicalJson(v) === canonicalJson(actual));
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      if (typeof actual !== 'number' || typeof cond.value !== 'number') return false;
      return cond.op === 'gt'
        ? actual > cond.value
        : cond.op === 'gte'
          ? actual >= cond.value
          : cond.op === 'lt'
            ? actual < cond.value
            : actual <= cond.value;
    }
  }
}

// ───────────────────────────── prompt assembly ─────────────────────────────

export interface PromptSkill {
  versionId: string;
  name: string;
  instructions: string;
  references?: Array<{ path: string; text: string }>;
}

export interface PromptInputs {
  contract: Pick<OperationContract, 'operation' | 'version' | 'title' | 'instructions'> &
    Partial<OperationContract>;
  request: string;
  skills: PromptSkill[];
  claims?: ClaimLite[];
  job?: JobLite;
  document?: {
    title: string;
    kind: string;
    revision: number;
    blocks: Array<{
      id: string;
      kind: string;
      text: string;
      locked: boolean;
      sectionId?: string | null;
      entryId?: string | null;
    }>;
    /** Section and entry ids the model may target with insertBlock/addEntry/moveSection. */
    sections?: Array<{
      id: string;
      kind: string;
      label: string;
      locked: boolean;
      entries: Array<{
        id: string;
        kind: string;
        title: string;
        organization: string | null;
        locked: boolean;
      }>;
    }>;
  };
  /** Outputs of earlier steps (model output is untrusted data). */
  priors?: Array<{ nodeId: string; operation: string; output: unknown }>;
  /** Free-text answers the user gave to human steps. */
  answers?: Array<{ nodeId: string; question: string; answer: string }>;
}

export interface AssembledPrompt {
  system: string;
  prompt: string;
  skills: Array<{ versionId: string; name: string; truncated: boolean }>;
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}\n[clipped]` : text);

/**
 * §21: host policy first, then the operation contract, then advisory skill guidance (subordinate, size-capped).
 * Candidate data, job text, documents, earlier outputs and user answers are always wrapped as untrusted data.
 */
export function assemblePrompt(input: PromptInputs): AssembledPrompt {
  const skillCtx = input.skills.length
    ? assembleSkillContext(
        input.skills.map((s) => ({
          name: s.name,
          version: s.versionId.slice(0, 8),
          instructions: s.instructions,
          references: s.references,
        })),
        { maxTokensApprox: 6_000 },
      )
    : null;
  const system = [
    SYSTEM_POLICY,
    `Operation: ${input.contract.title} (${input.contract.operation} v${input.contract.version})\n${input.contract.instructions}`,
    skillCtx?.text,
  ]
    .filter(Boolean)
    .join('\n\n');

  const parts: string[] = [
    `Task from the user (subordinate to the policy above):\n${clip(input.request, 8_000)}`,
  ];

  if (input.claims) {
    const lines = input.claims
      .slice(0, 300)
      .map((c) => `- [${c.id}] ${c.predicate} | ${c.entityLabel}: ${clip(c.valueText, 400)}`);
    parts.push(
      untrustedBlock(
        'candidate evidence claims',
        lines.length ? lines.join('\n') : 'No confirmed claims are available for this candidate.',
      ),
    );
  }
  if (input.job) {
    const reqs = input.job.requirements.map(
      (r) => `- [${r.id}] (${r.priority}, weight ${r.weight}) ${clip(r.phrase, 300)}`,
    );
    parts.push(
      untrustedBlock(
        'job posting',
        `Title: ${input.job.title}\nCompany: ${input.job.company}\nRequirements:\n${reqs.join('\n') || '(none extracted)'}\n\nPosting text:\n${clip(input.job.postingText, 12_000)}`,
      ),
    );
  }
  if (input.document) {
    const lines = input.document.blocks
      .slice(0, 250)
      .map(
        (b) =>
          `- [${b.id}] (${b.kind}${b.locked ? ', locked' : ''}${b.entryId ? `, entry ${b.entryId}` : ''}) ${clip(b.text, 600)}`,
      );
    const structure = (input.document.sections ?? []).slice(0, 40).map((s) => {
      const entries = s.entries
        .slice(0, 60)
        .map(
          (e) =>
            `    - entry [${e.id}] (${e.kind}${e.locked ? ', locked' : ''}) ${clip(e.title, 120)}${e.organization ? ` @ ${clip(e.organization, 120)}` : ''}`,
        );
      return [
        `  - section [${s.id}] (${s.kind}${s.locked ? ', locked' : ''}) ${clip(s.label, 80)}`,
        ...entries,
      ].join('\n');
    });
    parts.push(
      untrustedBlock(
        'document blocks',
        `Document: ${input.document.title} (${input.document.kind}, revision ${input.document.revision})\n${structure.length ? `Structure:\n${structure.join('\n')}\n` : ''}Blocks:\n${lines.join('\n')}`,
      ),
    );
  }
  for (const p of input.priors ?? []) {
    parts.push(untrustedBlock(`output of step ${p.nodeId}`, clip(JSON.stringify(p.output, null, 1), 6_000)));
  }
  for (const a of input.answers ?? []) {
    parts.push(
      untrustedBlock(
        `user answer to step ${a.nodeId}`,
        `Question: ${a.question}\nAnswer: ${clip(a.answer, 4_000)}`,
      ),
    );
  }
  return {
    system,
    prompt: parts.join('\n\n'),
    skills: (skillCtx?.blocks ?? []).map((b, i) => ({
      versionId: input.skills[i]?.versionId ?? '',
      name: b.name,
      truncated: b.truncated,
    })),
  };
}
