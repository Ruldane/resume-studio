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
  createModelAdapter,
  getOperationContract,
  ProviderError,
  SkillEvaluateOutput,
  SkillGenerateOutput,
} from '@resume-studio/ai';
import { DomainError, untrustedBlock } from '@resume-studio/domain';
import { type Actor, requireWrite } from './actor';
import type { ProviderService } from './providers';
import { assemblePrompt } from './run-plan';
import type { SkillEvaluationHook, SkillService } from './skills';

export interface SkillAiDeps {
  providers: Pick<
    ProviderService,
    'resolveRuntime' | 'adapterOptions' | 'assertModelBudget' | 'recordModelUsage'
  >;
  /** Test seam: supplies the language model instead of the vendor SDK. */
  adapterOptions?: AdapterOptions;
}

export function createSkillAi(deps: SkillAiDeps) {
  async function adapterFor(actor: Actor) {
    const provider = await deps.providers.resolveRuntime(actor.workspaceId); // 'unavailable' without a default
    if (!provider.enabled) throw new DomainError('policy_blocked', 'The default AI provider is disabled.');
    await deps.providers.assertModelBudget(actor.workspaceId);
    return createModelAdapter(provider.config, {
      ...deps.providers.adapterOptions(),
      ...deps.adapterOptions,
    });
  }
  const recordUsage = (
    actor: Actor,
    adapter: Awaited<ReturnType<typeof adapterFor>>,
    r: { calls: number; usage: { inputTokens?: number; outputTokens?: number } },
  ) =>
    deps.providers.recordModelUsage(actor.workspaceId, {
      source: 'skill_ai',
      provider: adapter.providerType,
      model: adapter.model,
      calls: r.calls,
      inputTokens: r.usage.inputTokens,
      outputTokens: r.usage.outputTokens,
    });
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
    let adapter: Awaited<ReturnType<typeof adapterFor>>;
    try {
      adapter = await adapterFor(actor);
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
    try {
      const r = await adapter.generateStructured(
        {
          system: prompt.system,
          prompt: [
            prompt.prompt,
            untrustedBlock('skill instructions', input.instructions.slice(0, 12_000)),
            untrustedBlock('skill test cases', JSON.stringify(input.cases).slice(0, 4_000)),
          ].join('\n\n'),
        },
        SkillEvaluateOutput,
      );
      await recordUsage(actor, adapter, r);
      const v = r.value;
      const blockers = v.findings.filter((f) => f.severity === 'blocker');
      const failed = blockers.length > 0 || v.scores.safety <= 2 || v.scores.evidencePolicy <= 2;
      return {
        status: failed ? 'failed' : 'passed',
        summary: v.summary,
        details: { scores: v.scores, findings: v.findings, testResults: v.testResults, model: adapter.model },
      };
    } catch (e) {
      return {
        status: 'unavailable',
        summary: e instanceof ProviderError ? e.message : 'The AI evaluation could not run.',
      };
    }
  };

  return {
    evaluate,

    async generate(actor: Actor, description: string) {
      const contract = getOperationContract('skill_generate');
      if (!contract) throw new DomainError('internal', 'The skill_generate contract is missing.');
      const adapter = await adapterFor(actor);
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
          },
          SkillGenerateOutput,
        );
        await recordUsage(actor, adapter, r);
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
  };
}

export type SkillBuilder = ReturnType<typeof createSkillBuilder>;
