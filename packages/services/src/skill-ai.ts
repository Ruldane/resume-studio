/**
 * AI Skill Builder and AI skill evaluation (SPEC 9.2, P1).
 *
 * - The builder turns a description into a SKILL.md draft through the `skill_generate` contract. The result is a
 *   DISABLED local draft: it is never published, enabled or bound by the model. Deterministic checks (frontmatter
 *   validation, the policy/injection audit, case-file shape) run on the stored draft and are shown with it.
 * - The evaluator implements the registry's `aiEvaluation` hook with the `skill_evaluate` contract. When no usable
 *   provider exists the result is `unavailable`, never `passed`.
 *
 * Only the skill text (untrusted) and the user's description are sent to the provider. No candidate data is used.
 */
import {
  type AdapterOptions,
  getOperationContract,
  type ModelAdapter,
  ProviderError,
  SkillEvaluateOutput,
  SkillGenerateOutput,
} from '@resume-studio/ai';
import { DomainError, isModelTaskPending, pendingTaskIds, untrustedBlock } from '@resume-studio/domain';
import { type Actor, requireWrite } from './actor';
import type { TaskClass } from './model-routing';
import { operationKey } from './model-tasks';
import type { ProviderService } from './providers';
import { assemblePrompt } from './run-plan';
import type { SkillEvaluationHook, SkillService } from './skills';

export interface SkillAiDeps {
  providers: Pick<ProviderService, 'resolveForTask' | 'modelAdapterFor' | 'taskStore'>;
  /** Test seam: supplies the language model instead of the vendor SDK. */
  adapterOptions?: AdapterOptions;
}

export function createSkillAi(deps: SkillAiDeps) {
  // Budget checks and usage records are done by the adapter helper (none for an external agent).
  async function adapterFor(actor: Actor, taskClass: TaskClass): Promise<ModelAdapter> {
    // 'unavailable' without a default provider (API mode).
    const provider = await deps.providers.resolveForTask(actor.workspaceId, taskClass);
    if (!provider.enabled) throw new DomainError('policy_blocked', 'The default AI provider is disabled.');
    return deps.providers.modelAdapterFor(provider, {
      workspaceId: actor.workspaceId,
      source: 'skill_ai',
      adapterOptions: deps.adapterOptions,
    });
  }
  const wrap = (e: unknown): never => {
    if (e instanceof ProviderError)
      throw new DomainError(
        'provider_error',
        e.message,
        { kind: e.kind, ...(e.extra.detail && { detail: e.extra.detail }) },
        e.retryable,
      );
    throw e;
  };

  const evaluate: SkillEvaluationHook = async (actor, input) => {
    const contract = getOperationContract('skill_evaluate');
    if (!contract) return { status: 'unavailable', summary: 'The evaluation contract is missing.' };
    let adapter: ModelAdapter;
    try {
      adapter = await adapterFor(actor, 'review');
    } catch (e) {
      return {
        status: 'unavailable',
        summary: e instanceof Error ? e.message.slice(0, 200) : 'No AI provider is available.',
      };
    }
    const prompt = assemblePrompt({
      contract,
      request: input.request ?? `Evaluate the skill "${input.skill.name}".`,
      skills: [],
    });
    // Replayable: with an external agent the evaluation waits for its output and resumes `skills.test`.
    try {
      return await deps.providers.taskStore.runOperation(
        {
          actor,
          candidateId: null,
          key: operationKey('skill.evaluate', [input.skill.versionId], { request: input.request ?? null }),
          feature: 'skill.evaluate',
          keepResult: true,
          origin: {
            kind: 'operation',
            name: 'skills.test',
            args: {
              skillId: input.skill.id,
              versionId: input.skill.versionId,
              request: input.request ?? null,
            },
          },
        },
        async () => {
          try {
            const r = await adapter.generateStructured(
              {
                system: prompt.system,
                prompt: [
                  prompt.prompt,
                  untrustedBlock('skill instructions', input.instructions.slice(0, 12_000)),
                  untrustedBlock('skill test cases', JSON.stringify(input.cases).slice(0, 4_000)),
                ].join('\n\n'),
                task: { contract: `${contract.operation}@${contract.version}`, purpose: contract.title },
              },
              SkillEvaluateOutput,
            );
            const v = r.value;
            const blockers = v.findings.filter((f) => f.severity === 'blocker');
            const failed = blockers.length > 0 || v.scores.safety <= 2 || v.scores.evidencePolicy <= 2;
            return {
              status: failed ? ('failed' as const) : ('passed' as const),
              summary: v.summary,
              details: {
                scores: v.scores,
                findings: v.findings,
                testResults: v.testResults,
                model: adapter.model,
              },
            };
          } catch (e) {
            if (isModelTaskPending(e)) throw e;
            return {
              status: 'unavailable' as const,
              summary: e instanceof ProviderError ? e.message : 'The AI evaluation could not run.',
            };
          }
        },
      );
    } catch (e) {
      if (!isModelTaskPending(e)) throw e;
      // Never `passed` while waiting: the deterministic checks stand, the AI result follows when the agent answers.
      return {
        status: 'unavailable',
        summary:
          'Waiting for your external agent to evaluate this skill. Ask Claude Code or Codex to run the pending Resume Studio tasks; the test result updates when it answers.',
        details: { pendingModelTaskIds: pendingTaskIds(e) },
      };
    }
  };

  return {
    evaluate,
    /** Runs a replayable model operation (shared with the builder facade). */
    operation: deps.providers.taskStore.runOperation,

    async generate(actor: Actor, description: string) {
      const contract = getOperationContract('skill_generate');
      if (!contract) throw new DomainError('internal', 'The skill_generate contract is missing.');
      const adapter = await adapterFor(actor, 'extraction');
      const prompt = assemblePrompt({
        contract,
        request: 'Draft the skill described below.',
        skills: [],
      });
      try {
        const r = await adapter.generateStructured(
          {
            system: prompt.system,
            prompt: [prompt.prompt, untrustedBlock('requested expertise', description)].join('\n\n'),
            task: { contract: `${contract.operation}@${contract.version}`, purpose: contract.title },
          },
          SkillGenerateOutput,
        );
        return { value: r.value, model: adapter.model };
      } catch (e) {
        return wrap(e);
      }
    },
  };
}

export type SkillAi = ReturnType<typeof createSkillAi>;

/** Builder facade: generate -> store as a disabled draft -> run the deterministic test. Never enables anything. */
export function createSkillBuilder(deps: { ai: SkillAi; skills: SkillService }) {
  return {
    async build(actor: Actor, input: { description: string }) {
      requireWrite(actor);
      const description = (input.description ?? '').trim();
      if (description.length < 10 || description.length > 4_000)
        throw new DomainError('validation_failed', 'Describe the expertise in 10 to 4000 characters.');
      // Replayable: the draft is created once, after the (possibly external) model answered.
      return deps.ai.operation(
        {
          actor,
          candidateId: null,
          key: operationKey('skill.build', [], { description }),
          feature: 'skill.build',
          origin: { kind: 'operation', name: 'skills.build', args: { description } },
          // The UI shows the created draft and its checks once the agent answered.
          keepResult: true,
        },
        async () => {
          const gen = await deps.ai.generate(actor, description);
          const created = await deps.skills.createFromGenerated(actor, gen.value);
          const test = await deps.skills.test(actor, created.skillId, {
            versionId: created.versionId,
            request: description.slice(0, 500),
          });
          return {
            skillId: created.skillId,
            versionId: created.versionId,
            name: created.name,
            state: 'draft' as const,
            enabled: false as const,
            requiresReview: true as const,
            model: gen.model,
            scriptProposals: gen.value.scriptProposals,
            test: {
              passed: test.passed,
              validationErrors: test.validation.errors.length,
              blockingFindings: test.audit.blocking,
              warnings: test.audit.warnings,
              cases: test.cases,
              ai: test.ai,
            },
            findings: test.audit.findings,
          };
        },
      );
    },
  };
}

export type SkillBuilder = ReturnType<typeof createSkillBuilder>;
