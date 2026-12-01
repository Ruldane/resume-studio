/**
 * Provider configuration per workspace (SPEC §8.1, F06). API keys are sealed with the SecretBox (AES-256-GCM,
 * AAD = provider config id) and never leave this service in plaintext except through `resolveRuntime`, which only
 * the run engine uses. Every API view carries a masked hint, never the key or ciphertext.
 */
import {
  type AdapterOptions,
  type CapabilityReport,
  createModelAdapter,
  type ModelAdapter,
  type ModelEvent,
  type ModelRequest,
  PROVIDER_TYPES,
  type ProviderConfig,
  ProviderError,
  type ProviderType,
  resolveEndpoint,
  testCapabilities,
} from '@resume-studio/ai';
import { type Db, type DbOrTx, providerConfigs } from '@resume-studio/db';
import { DomainError } from '@resume-studio/domain';
import { createRateLimiter, maskSecret, type SecretBox, secretBoxFromEnv } from '@resume-studio/security';
import { and, asc, count, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Actor } from './actor';
import { audit } from './audit';
import { createBudgetService, type UsageEntry } from './budget';
import { createModelRoutingService, decideRoute, type TaskClass } from './model-routing';
import { createExternalAgentAdapter, createModelTaskStore, type ModelTaskStore } from './model-tasks';
import { createGuardedProviderFetch } from './provider-fetch';

export const MAX_PROVIDERS_PER_WORKSPACE = 20;

export const ProviderSettings = z
  .object({
    timeoutMs: z.number().int().min(1_000).max(600_000).optional(),
    maxOutputTokens: z.number().int().min(16).max(200_000).optional(),
    temperature: z.number().min(0).max(2).optional(),
    supportsStructuredOutputs: z.boolean().optional(),
    /** Declared by the administrator, not verified by the capability test. */
    supportsVision: z.boolean().optional(),
    contextLimit: z.number().int().min(1_024).max(10_000_000).optional(),
  })
  .strict();
export type ProviderSettings = z.infer<typeof ProviderSettings>;

const baseFields = {
  label: z.string().trim().min(1).max(80),
  providerType: z.enum(PROVIDER_TYPES),
  baseUrl: z.string().trim().max(500).nullish(),
  model: z.string().trim().min(1).max(200),
  settings: ProviderSettings.default({}),
  dataConsent: z.boolean().default(false),
  enabled: z.boolean().default(true),
};

export const ProviderInput = z.object({
  ...baseFields,
  /** Plain key, accepted only on write. Local allow-listed endpoints (e.g. Ollama) may omit it. */
  apiKey: z.string().trim().min(8).max(600).optional(),
});

export const ProviderPatch = z.object({
  label: baseFields.label.optional(),
  providerType: baseFields.providerType.optional(),
  baseUrl: baseFields.baseUrl,
  model: baseFields.model.optional(),
  settings: ProviderSettings.optional(),
  dataConsent: z.boolean().optional(),
  enabled: z.boolean().optional(),
  /** Replace the stored key. */
  apiKey: z.string().trim().min(8).max(600).optional(),
  clearKey: z.boolean().optional(),
});

type Row = typeof providerConfigs.$inferSelect;

export interface ProviderView {
  id: string;
  label: string;
  providerType: ProviderType;
  baseUrl: string | null;
  model: string;
  settings: ProviderSettings;
  hasKey: boolean;
  /** Masked hint such as "••••abcd". */
  keyHint: string | null;
  enabled: boolean;
  isDefault: boolean;
  dataConsent: boolean;
  lastTest: CapabilityReport | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProviderDeps {
  /** Resolved lazily so the app can start (and demo mode can run) without an ENCRYPTION_KEY. */
  secretBox?: () => SecretBox;
  adapterOptions?: AdapterOptions;
  /** `host:port` allowlist for local providers; defaults to ALLOW_LOCAL_PROVIDER_HOSTS. */
  allowLocalHosts?: string;
  /** Test clock for budget windows. */
  now?: () => Date;
}

export const providerAad = (id: string) => `provider:${id}`;

export const EXTERNAL_AGENT_LABEL = 'External agent (MCP)';

/**
 * Where one model task goes (ADR-0011). Both kinds expose the same readiness fields so call sites keep one check:
 * an external agent is always enabled, needs no provider consent (the user's own agent reads the data over a scoped
 * MCP token) and can read images.
 */
export type ModelTarget =
  | {
      kind: 'api';
      taskClass: TaskClass;
      id: string;
      label: string;
      config: ProviderConfig;
      enabled: boolean;
      dataConsent: boolean;
      supportsVision: boolean;
    }
  | {
      kind: 'external_agent';
      taskClass: TaskClass;
      id: null;
      label: string;
      enabled: true;
      dataConsent: true;
      supportsVision: true;
    };

export interface ModelAdapterOptions {
  workspaceId: string;
  /** Usage label (`advisor`, `copilot`...). External tasks use it as their feature. */
  source: string;
  adapterOptions?: AdapterOptions;
  /** Per-call config overrides for API targets (e.g. a step timeout). */
  configOverride?: Partial<ProviderConfig>;
  /**
   * `wrapped` (default): the adapter checks the workspace budget before and records usage after every API call.
   * `caller`: the caller does its own accounting (the run engine maps budget errors to step failures).
   */
  accounting?: 'wrapped' | 'caller';
}

export function createProviderService(db: Db, deps: ProviderDeps = {}) {
  let box: SecretBox | undefined;
  const getBox = () => {
    box ??= deps.secretBox ? deps.secretBox() : secretBoxFromEnv();
    return box;
  };
  const allowLocal = () => deps.allowLocalHosts ?? process.env.ALLOW_LOCAL_PROVIDER_HOSTS;
  const testLimiter = createRateLimiter({ capacity: 5, refillPerSec: 1 / 6 });
  const budget = createBudgetService(db, { now: deps.now });
  const routing = createModelRoutingService(db);
  const taskStore: ModelTaskStore = createModelTaskStore(db, {
    now: deps.now,
    recordUsage: (ws, entry) => budget.record(ws, entry),
  });
  // Real provider traffic re-resolves the host on every request and never follows redirects (tests inject fetch).
  const guardedFetch = createGuardedProviderFetch({ allowLocalHosts: allowLocal });
  const runtimeOptions = (): AdapterOptions => ({
    ...deps.adapterOptions,
    fetch: deps.adapterOptions?.fetch ?? guardedFetch,
    allowLocalHosts: allowLocal(),
  });

  function requireAdmin(actor: Actor) {
    if (actor.kind !== 'user' || actor.role !== 'owner') {
      throw new DomainError('forbidden', 'Only a workspace owner can manage AI providers.');
    }
  }

  function toView(r: Row): ProviderView {
    const settings = ProviderSettings.safeParse(r.settings);
    return {
      id: r.id,
      label: r.label,
      providerType: r.providerType as ProviderType,
      baseUrl: r.baseUrl,
      model: r.model,
      settings: settings.success ? settings.data : {},
      hasKey: !!r.secretCiphertext,
      keyHint: r.secretCiphertext ? r.secretHint : null,
      enabled: r.enabled,
      isDefault: r.isDefault,
      dataConsent: r.dataConsent,
      lastTest: (r.lastTest as CapabilityReport | null) ?? null,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }

  async function load(actor: Actor, id: string, q: DbOrTx = db): Promise<Row> {
    if (!z.uuid().safeParse(id).success) throw new DomainError('not_found', 'Provider not found.');
    const [row] = await q
      .select()
      .from(providerConfigs)
      .where(and(eq(providerConfigs.id, id), eq(providerConfigs.workspaceId, actor.workspaceId)));
    if (!row) throw new DomainError('not_found', 'Provider not found.');
    return row;
  }

  /** Endpoint + key requirements, enforced before anything is stored. */
  function validateShape(cfg: {
    providerType: ProviderType;
    baseUrl?: string | null;
    model: string;
    hasKey: boolean;
  }) {
    try {
      const ep = resolveEndpoint(
        { providerType: cfg.providerType, baseUrl: cfg.baseUrl, model: cfg.model },
        allowLocal(),
      );
      if (!cfg.hasKey && !ep.local) {
        throw new DomainError('validation_failed', 'An API key is required for this endpoint.');
      }
      return ep;
    } catch (e) {
      if (e instanceof ProviderError) throw new DomainError('validation_failed', e.message);
      throw e;
    }
  }

  function decryptKey(row: Row): string | undefined {
    if (!row.secretCiphertext) return undefined;
    try {
      return getBox().decrypt(row.secretCiphertext, providerAad(row.id));
    } catch {
      throw new DomainError(
        'unavailable',
        'The stored API key cannot be decrypted (changed encryption key?). Enter the key again.',
      );
    }
  }

  function toConfig(row: Row, apiKey: string | undefined): ProviderConfig {
    const s = ProviderSettings.safeParse(row.settings);
    return {
      providerType: row.providerType as ProviderType,
      baseUrl: row.baseUrl,
      model: row.model,
      apiKey,
      ...(s.success ? s.data : {}),
    };
  }

  const service = {
    async list(actor: Actor): Promise<ProviderView[]> {
      const rows = await db
        .select()
        .from(providerConfigs)
        .where(eq(providerConfigs.workspaceId, actor.workspaceId))
        .orderBy(asc(providerConfigs.createdAt));
      return rows.map(toView);
    },

    async get(actor: Actor, id: string): Promise<ProviderView> {
      return toView(await load(actor, id));
    },

    async create(actor: Actor, input: z.input<typeof ProviderInput>): Promise<ProviderView> {
      requireAdmin(actor);
      const data = ProviderInput.parse(input);
      validateShape({ ...data, hasKey: !!data.apiKey });
      const id = crypto.randomUUID();
      return db.transaction(async (tx) => {
        const [{ n } = { n: 0 }] = await tx
          .select({ n: count() })
          .from(providerConfigs)
          .where(eq(providerConfigs.workspaceId, actor.workspaceId));
        if (n >= MAX_PROVIDERS_PER_WORKSPACE) {
          throw new DomainError(
            'conflict',
            `At most ${MAX_PROVIDERS_PER_WORKSPACE} providers per workspace.`,
          );
        }
        const hasDefault = (
          await tx
            .select({ id: providerConfigs.id })
            .from(providerConfigs)
            .where(
              and(eq(providerConfigs.workspaceId, actor.workspaceId), eq(providerConfigs.isDefault, true)),
            )
        )[0];
        const sealed = data.apiKey ? getBox().encrypt(data.apiKey, providerAad(id)) : null;
        const [row] = await tx
          .insert(providerConfigs)
          .values({
            id,
            workspaceId: actor.workspaceId,
            label: data.label,
            providerType: data.providerType,
            baseUrl: data.baseUrl?.trim() || null,
            model: data.model,
            settings: data.settings,
            secretCiphertext: sealed,
            secretKeyId: sealed ? getBox().activeKeyId : null,
            secretHint: data.apiKey ? maskSecret(data.apiKey) : null,
            enabled: data.enabled,
            isDefault: !hasDefault && data.enabled,
            dataConsent: data.dataConsent,
          })
          .returning();
        await audit(tx, actor, 'provider.create', { type: 'provider', id }, 'ok', {
          providerType: data.providerType,
          hasKey: !!data.apiKey,
        });
        return toView(row!);
      });
    },

    async update(actor: Actor, id: string, input: z.input<typeof ProviderPatch>): Promise<ProviderView> {
      requireAdmin(actor);
      const data = ProviderPatch.parse(input);
      const cur = await load(actor, id);
      const providerType = data.providerType ?? (cur.providerType as ProviderType);
      const baseUrl = data.baseUrl === undefined ? cur.baseUrl : data.baseUrl?.trim() || null;
      const model = data.model ?? cur.model;
      const keepsKey = !!cur.secretCiphertext && !data.clearKey;
      const hasKey = data.apiKey ? true : keepsKey;
      const endpoint = validateShape({ providerType, baseUrl, model, hasKey });

      // A stored key must never be sent to a different host without the administrator re-entering it.
      const curHost = (() => {
        try {
          return resolveEndpoint(
            { providerType: cur.providerType as ProviderType, baseUrl: cur.baseUrl, model: cur.model },
            allowLocal(),
          ).host;
        } catch {
          return null;
        }
      })();
      if (!data.apiKey && keepsKey && curHost !== endpoint.host) {
        throw new DomainError(
          'validation_failed',
          'Enter the API key again when changing the endpoint host, so a stored key is never sent to a new destination.',
        );
      }

      const sealed = data.apiKey ? getBox().encrypt(data.apiKey, providerAad(id)) : undefined;
      const credentialsChanged =
        !!data.apiKey ||
        !!data.clearKey ||
        baseUrl !== cur.baseUrl ||
        model !== cur.model ||
        providerType !== cur.providerType;
      const [row] = await db
        .update(providerConfigs)
        .set({
          ...(data.label !== undefined && { label: data.label }),
          providerType,
          baseUrl,
          model,
          ...(data.settings !== undefined && { settings: data.settings }),
          ...(data.dataConsent !== undefined && { dataConsent: data.dataConsent }),
          ...(data.enabled !== undefined && {
            enabled: data.enabled,
            ...(data.enabled ? {} : { isDefault: false }),
          }),
          ...(sealed && {
            secretCiphertext: sealed,
            secretKeyId: getBox().activeKeyId,
            secretHint: maskSecret(data.apiKey),
          }),
          ...(data.clearKey &&
            !data.apiKey && { secretCiphertext: null, secretKeyId: null, secretHint: null }),
          ...(credentialsChanged && { lastTest: null }),
          updatedAt: new Date(),
        })
        .where(and(eq(providerConfigs.id, id), eq(providerConfigs.workspaceId, actor.workspaceId)))
        .returning();
      await audit(db, actor, 'provider.update', { type: 'provider', id }, 'ok', {
        keyReplaced: !!data.apiKey,
        keyCleared: !!data.clearKey,
      });
      return toView(row!);
    },

    async remove(actor: Actor, id: string) {
      requireAdmin(actor);
      await load(actor, id);
      await db
        .delete(providerConfigs)
        .where(and(eq(providerConfigs.id, id), eq(providerConfigs.workspaceId, actor.workspaceId)));
      await audit(db, actor, 'provider.delete', { type: 'provider', id });
      return { ok: true as const };
    },

    /** Marks one provider as the workspace default. Never changes silently: runs also freeze the provider they use. */
    async setDefault(actor: Actor, id: string): Promise<ProviderView> {
      requireAdmin(actor);
      return db.transaction(async (tx) => {
        const cur = await load(actor, id, tx);
        if (!cur.enabled)
          throw new DomainError('conflict', 'Enable the provider before making it the default.');
        await tx
          .update(providerConfigs)
          .set({ isDefault: false })
          .where(
            and(eq(providerConfigs.workspaceId, actor.workspaceId), eq(providerConfigs.isDefault, true)),
          );
        const [row] = await tx
          .update(providerConfigs)
          .set({ isDefault: true, updatedAt: new Date() })
          .where(eq(providerConfigs.id, id))
          .returning();
        await audit(tx, actor, 'provider.set_default', { type: 'provider', id });
        return toView(row!);
      });
    },

    /**
     * Runs the real capability probes against the configured endpoint and stores the report. Only harmless synthetic
     * text is sent. The key is decrypted in memory for the duration of the call.
     */
    async test(actor: Actor, id: string, opts: { signal?: AbortSignal } = {}): Promise<CapabilityReport> {
      requireAdmin(actor);
      const row = await load(actor, id);
      const limit = testLimiter.take(id);
      if (!limit.allowed) {
        throw new DomainError(
          'rate_limited',
          'Provider tests are limited. Wait a few seconds and try again.',
          { retryAfterMs: limit.retryAfterMs },
          true,
        );
      }
      const config = toConfig(row, decryptKey(row));
      const report = await testCapabilities(config, runtimeOptions(), opts.signal);
      await db
        .update(providerConfigs)
        .set({ lastTest: report, updatedAt: new Date() })
        .where(eq(providerConfigs.id, id));
      await audit(db, actor, 'provider.test', { type: 'provider', id }, report.ok ? 'ok' : 'error', {
        text: report.text,
        streaming: report.streaming,
        structured: report.structuredOutput,
        error: report.error?.kind,
      });
      return report;
    },

    /**
     * Internal: the decrypted runtime configuration for the run engine (explicit id, or the workspace default). The
     * result contains the plaintext key: never return it from an API route or write it to logs.
     */
    async resolveRuntime(
      workspaceId: string,
      id?: string | null,
    ): Promise<{
      id: string;
      label: string;
      config: ProviderConfig;
      dataConsent: boolean;
      enabled: boolean;
    }> {
      const where = id
        ? and(eq(providerConfigs.id, id), eq(providerConfigs.workspaceId, workspaceId))
        : and(eq(providerConfigs.workspaceId, workspaceId), eq(providerConfigs.isDefault, true));
      const [row] = await db.select().from(providerConfigs).where(where);
      if (!row) {
        throw new DomainError(
          'unavailable',
          id ? 'The provider for this run no longer exists.' : 'No default AI provider is configured.',
        );
      }
      return {
        id: row.id,
        label: row.label,
        config: toConfig(row, decryptKey(row)),
        dataConsent: row.dataConsent,
        enabled: row.enabled,
      };
    },

    /** Every model-calling service checks this BEFORE creating an adapter (throws `budget_exceeded`). */
    assertModelBudget: (workspaceId: string, plannedCalls = 1) =>
      budget.assertAvailable(workspaceId, plannedCalls),

    /** Records spent calls/tokens after a provider call (best effort, never throws). */
    recordModelUsage: (workspaceId: string, entry: UsageEntry) => budget.record(workspaceId, entry),

    /** Workspace model routing (mode and per-class targets). Owner-only writes. */
    routing,

    /** Shared external-agent task store (operation contexts, replay). */
    taskStore,

    /**
     * The one resolver every model-calling feature uses. An explicit provider id from a request wins except in
     * `external_agent` mode, which never calls a provider. Throws `unavailable` when an API target does not exist.
     */
    async resolveForTask(
      workspaceId: string,
      taskClass: TaskClass,
      explicitProviderId?: string | null,
    ): Promise<ModelTarget> {
      const decision = decideRoute(await routing.load(workspaceId), taskClass, explicitProviderId);
      if (decision.kind === 'external_agent') {
        return {
          kind: 'external_agent',
          taskClass,
          id: null,
          label: EXTERNAL_AGENT_LABEL,
          enabled: true,
          dataConsent: true,
          supportsVision: true,
        };
      }
      const p = await service.resolveRuntime(workspaceId, decision.providerId).catch((e: unknown) => {
        if (
          decision.providerId &&
          !explicitProviderId &&
          e instanceof DomainError &&
          e.code === 'unavailable'
        )
          throw new DomainError(
            'unavailable',
            `The provider chosen for ${taskClass} tasks no longer exists. Update Settings > AI routing.`,
          );
        throw e;
      });
      return {
        kind: 'api',
        taskClass,
        id: p.id,
        label: p.label,
        config: p.config,
        enabled: p.enabled,
        dataConsent: p.dataConsent,
        supportsVision: p.config.supportsVision === true,
      };
    },

    /**
     * The adapter for a resolved target. API targets get a provider adapter that (by default) checks the workspace
     * budget before and records usage after every call; external targets get the external-agent adapter, which
     * spends no API budget and must run inside a resumable operation (see model-tasks.ts).
     */
    modelAdapterFor(target: ModelTarget, opts: ModelAdapterOptions): ModelAdapter {
      if (target.kind === 'external_agent')
        return createExternalAgentAdapter(taskStore, { taskClass: target.taskClass, feature: opts.source });
      const inner = createModelAdapter(
        { ...target.config, ...opts.configOverride },
        { ...runtimeOptions(), ...opts.adapterOptions },
      );
      if (opts.accounting === 'caller') return inner;
      const ws = opts.workspaceId;
      const record = (calls: number, usage: { inputTokens?: number; outputTokens?: number }) =>
        budget.record(ws, {
          source: opts.source,
          provider: inner.providerType,
          model: inner.model,
          calls,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
        });
      return {
        providerType: inner.providerType,
        model: inner.model,
        test: (signal) => inner.test(signal),
        async generateText(request: ModelRequest, signal?: AbortSignal) {
          await budget.assertAvailable(ws);
          const r = await inner.generateText(request, signal);
          await record(1, r.usage);
          return r;
        },
        async generateStructured(request, schema, signal) {
          await budget.assertAvailable(ws);
          const r = await inner.generateStructured(request, schema, signal);
          await record(r.calls, r.usage);
          return r;
        },
        async *stream(request: ModelRequest, signal?: AbortSignal): AsyncGenerator<ModelEvent, void, void> {
          await budget.assertAvailable(ws);
          for await (const ev of inner.stream(request, signal)) {
            if (ev.type === 'finish') await record(1, ev.usage);
            yield ev;
          }
        },
      };
    },

    /** Adapter options shared with the run engine (fetch overrides in tests, local-host allowlist). */
    adapterOptions(): AdapterOptions {
      return runtimeOptions();
    },
  };
  return service;
}

export type ProviderService = ReturnType<typeof createProviderService>;
// Re-exported so web code can build selectors without importing the ai package directly.
export { PROVIDER_LABELS, PROVIDER_TYPES } from '@resume-studio/ai';
