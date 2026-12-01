/**
 * Model routing (ADR-0011): which engine does the reasoning for each class of model task.
 *
 * - `api`: every task goes to a configured provider (per-class provider, or the workspace default).
 * - `external_agent`: every task becomes a model task that an external agent (Claude Code, Codex) fulfils over MCP.
 *   Resume Studio makes no provider call and spends no API budget.
 * - `hybrid`: each class follows its own target, which may be a provider, `default` or `external_agent`.
 *
 * Settings live in `workspaces.settings.modelRouting` (validated on read, owner-only writes, audited). Defaults
 * reproduce the behaviour before routing existed: API mode, every class on the workspace default provider.
 */
import { type Db, providerConfigs, workspaces } from '@resume-studio/db';
import { DomainError } from '@resume-studio/domain';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { Actor } from './actor';
import { audit } from './audit';

export const TASK_CLASSES = ['drafting', 'review', 'advisor', 'interview', 'extraction', 'bulk'] as const;
export type TaskClass = (typeof TASK_CLASSES)[number];

export const TASK_CLASS_LABELS: Record<TaskClass, { title: string; covers: string }> = {
  drafting: {
    title: 'Drafting',
    covers: 'Resume tailoring steps, cover letters, application answers, interview prep and follow-up drafts',
  },
  review: { title: 'Review', covers: 'Recruiter, technical and completeness reviews; AI skill evaluation' },
  advisor: { title: 'Advisor', covers: 'The offer advisor chat' },
  interview: { title: 'Interview', covers: 'Interview simulator questions, answer evaluation and debrief' },
  extraction: {
    title: 'Extraction',
    covers: 'Facts from spoken interviews, questions from screenshots, the skill builder',
  },
  bulk: { title: 'Bulk and cheap work', covers: 'Reserved for high-volume, low-stakes tasks' },
};

export const ROUTING_MODES = ['api', 'external_agent', 'hybrid'] as const;
export type RoutingMode = (typeof ROUTING_MODES)[number];

/** `default` = the workspace default provider; `external_agent`; or a provider config id. */
export const RouteTarget = z.union([z.literal('default'), z.literal('external_agent'), z.uuid()]);
export type RouteTarget = z.infer<typeof RouteTarget>;

const classShape = Object.fromEntries(TASK_CLASSES.map((c) => [c, RouteTarget.default('default')])) as {
  [K in TaskClass]: z.ZodDefault<typeof RouteTarget>;
};

export const ModelRouting = z.object({
  mode: z.enum(ROUTING_MODES).default('api'),
  classes: z.object(classShape).default(Object.fromEntries(TASK_CLASSES.map((c) => [c, 'default'])) as never),
});
export type ModelRouting = z.infer<typeof ModelRouting>;

export const ModelRoutingPatch = z
  .object({
    mode: z.enum(ROUTING_MODES).optional(),
    classes: z.object(Object.fromEntries(TASK_CLASSES.map((c) => [c, RouteTarget.optional()]))).optional(),
  })
  .strict();

export const DEFAULT_ROUTING: ModelRouting = ModelRouting.parse({});

/** Where one task class goes, after applying the mode. Explicit request provider ids are handled by the caller. */
export type RouteDecision = { kind: 'external_agent' } | { kind: 'api'; providerId: string | null };

export function decideRoute(
  routing: ModelRouting,
  taskClass: TaskClass,
  explicitProviderId?: string | null,
): RouteDecision {
  // External mode is a promise to the user: no provider call at all, even when a request names a provider.
  if (routing.mode === 'external_agent') return { kind: 'external_agent' };
  if (explicitProviderId) return { kind: 'api', providerId: explicitProviderId };
  const target = routing.classes[taskClass] ?? 'default';
  if (target === 'external_agent')
    return routing.mode === 'hybrid' ? { kind: 'external_agent' } : { kind: 'api', providerId: null };
  return { kind: 'api', providerId: target === 'default' ? null : target };
}

export function createModelRoutingService(db: Db) {
  async function load(workspaceId: string): Promise<ModelRouting> {
    const [w] = await db
      .select({ settings: workspaces.settings })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId));
    const raw = (w?.settings as { modelRouting?: unknown } | undefined)?.modelRouting ?? {};
    const parsed = ModelRouting.safeParse(raw);
    return parsed.success ? parsed.data : DEFAULT_ROUTING;
  }

  return {
    load,

    /** Any member may read the routing (no secrets involved). */
    async get(actor: Actor) {
      return load(actor.workspaceId);
    },

    /** Owner-only. Provider targets must be providers of this workspace. */
    async update(actor: Actor, input: z.input<typeof ModelRoutingPatch>): Promise<ModelRouting> {
      if (actor.kind !== 'user' || actor.role !== 'owner')
        throw new DomainError('forbidden', 'Only a workspace owner can change the AI routing.');
      const patch = ModelRoutingPatch.parse(input);
      const cur = await load(actor.workspaceId);
      const classes = { ...cur.classes };
      for (const [k, v] of Object.entries(patch.classes ?? {})) if (v) classes[k as TaskClass] = v;
      const next = ModelRouting.parse({ mode: patch.mode ?? cur.mode, classes });
      const ids = [...new Set(Object.values(next.classes).filter((v) => z.uuid().safeParse(v).success))];
      if (ids.length) {
        const rows = await db
          .select({ id: providerConfigs.id })
          .from(providerConfigs)
          .where(and(eq(providerConfigs.workspaceId, actor.workspaceId), inArray(providerConfigs.id, ids)));
        const known = new Set(rows.map((r) => r.id));
        const missing = ids.filter((i) => !known.has(i));
        if (missing.length)
          throw new DomainError('validation_failed', 'A selected provider does not exist in this workspace.');
      }
      await db.transaction(async (tx) => {
        const [w] = await tx
          .select({ settings: workspaces.settings })
          .from(workspaces)
          .where(eq(workspaces.id, actor.workspaceId))
          .for('update');
        await tx
          .update(workspaces)
          .set({ settings: { ...((w?.settings as object | undefined) ?? {}), modelRouting: next } })
          .where(eq(workspaces.id, actor.workspaceId));
        await audit(tx, actor, 'model_routing.update', { type: 'workspace', id: actor.workspaceId }, 'ok', {
          mode: next.mode,
          classes: next.classes,
        });
      });
      return next;
    },
  };
}

export type ModelRoutingService = ReturnType<typeof createModelRoutingService>;
