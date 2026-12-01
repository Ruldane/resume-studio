/**
 * Per-workspace model budget (SPEC §18.1 "Model budgets"). Caps are stored in `workspaces.settings.budget` and
 * enforced by the services that call a provider (runs, copilot, career, question import, skill AI) BEFORE the
 * call is made. Usage is the append-only `model.usage` audit trail, so it needs no extra table and survives restarts.
 *
 * Windows are UTC calendar days and months. The check is a soft cap: calls already in flight when the cap is crossed
 * still finish, so concurrent work can overshoot by at most the worker/run concurrency. `null` means "no cap".
 */
import { auditEvents, type Db, workspaces } from '@resume-studio/db';
import { DomainError } from '@resume-studio/domain';
import { and, eq, gte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type Actor, requireWrite, systemActor } from './actor';
import { audit } from './audit';

export const MODEL_USAGE_ACTION = 'model.usage';
/** Usage source of model calls fulfilled by an external agent over MCP: counted, never charged to the API budget. */
export const EXTERNAL_AGENT_USAGE_SOURCE = 'external_agent';

const cap = z.number().int().min(0).max(100_000_000).nullable();

export const BudgetLimits = z.object({
  dailyModelCalls: cap.default(300),
  monthlyModelCalls: cap.default(3000),
  dailyTokens: cap.default(null),
  monthlyTokens: cap.default(null),
});
export type BudgetLimits = z.infer<typeof BudgetLimits>;

export const BudgetLimitsPatch = BudgetLimits.partial();

export interface BudgetUsage {
  day: { calls: number; tokens: number };
  month: { calls: number; tokens: number };
  /** Model tasks fulfilled by an external agent (not charged to the caps above). */
  externalAgent: { dayCalls: number; monthCalls: number };
}

export interface UsageEntry {
  /** Which feature spent it: run, copilot, career, question_import, skill_ai. */
  source: string;
  provider?: string;
  model?: string;
  calls?: number;
  inputTokens?: number;
  outputTokens?: number;
}

const startOfUtcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const startOfUtcMonth = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));

export function createBudgetService(db: Db, deps: { now?: () => Date } = {}) {
  const now = deps.now ?? (() => new Date());

  async function limitsFor(workspaceId: string): Promise<BudgetLimits> {
    const [w] = await db
      .select({ settings: workspaces.settings })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId));
    const raw = (w?.settings as { budget?: unknown } | undefined)?.budget ?? {};
    const parsed = BudgetLimits.safeParse(raw);
    return parsed.success ? parsed.data : BudgetLimits.parse({});
  }

  async function sumSince(workspaceId: string, since: Date) {
    const [row] = await db
      .select({
        calls: sql<string>`coalesce(sum((${auditEvents.meta}->>'calls')::bigint), 0)`,
        tokens: sql<string>`coalesce(sum(coalesce((${auditEvents.meta}->>'inputTokens')::bigint, 0) + coalesce((${auditEvents.meta}->>'outputTokens')::bigint, 0)), 0)`,
      })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.workspaceId, workspaceId),
          eq(auditEvents.action, MODEL_USAGE_ACTION),
          gte(auditEvents.at, since),
          // External-agent calls (ADR-0011) are recorded for transparency but never spend the API budget.
          sql`coalesce(${auditEvents.meta}->>'source', '') <> ${EXTERNAL_AGENT_USAGE_SOURCE}`,
        ),
      );
    return { calls: Number(row?.calls ?? 0), tokens: Number(row?.tokens ?? 0) };
  }

  async function externalSince(workspaceId: string, since: Date) {
    const [row] = await db
      .select({ calls: sql<string>`coalesce(sum((${auditEvents.meta}->>'calls')::bigint), 0)` })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.workspaceId, workspaceId),
          eq(auditEvents.action, MODEL_USAGE_ACTION),
          gte(auditEvents.at, since),
          sql`${auditEvents.meta}->>'source' = ${EXTERNAL_AGENT_USAGE_SOURCE}`,
        ),
      );
    return Number(row?.calls ?? 0);
  }

  async function usage(workspaceId: string): Promise<BudgetUsage> {
    const t = now();
    const [day, month, extDay, extMonth] = await Promise.all([
      sumSince(workspaceId, startOfUtcDay(t)),
      sumSince(workspaceId, startOfUtcMonth(t)),
      externalSince(workspaceId, startOfUtcDay(t)),
      externalSince(workspaceId, startOfUtcMonth(t)),
    ]);
    return { day, month, externalAgent: { dayCalls: extDay, monthCalls: extMonth } };
  }

  return {
    limits: limitsFor,
    usage,

    /** Current caps and consumption (any member may read; secrets are never involved). */
    async get(actor: Actor) {
      const [limits, used] = await Promise.all([limitsFor(actor.workspaceId), usage(actor.workspaceId)]);
      return { limits, usage: used };
    },

    /** Owners set the caps. `null` disables a cap explicitly; omitted fields keep their current value. */
    async update(actor: Actor, input: z.input<typeof BudgetLimitsPatch>) {
      requireWrite(actor);
      if (actor.kind !== 'user' || actor.role !== 'owner') {
        throw new DomainError('forbidden', 'Only a workspace owner can change the model budget.');
      }
      const patch = BudgetLimitsPatch.parse(input);
      const next = BudgetLimits.parse({ ...(await limitsFor(actor.workspaceId)), ...patch });
      const [w] = await db
        .select({ settings: workspaces.settings })
        .from(workspaces)
        .where(eq(workspaces.id, actor.workspaceId));
      await db
        .update(workspaces)
        .set({ settings: { ...((w?.settings as object | undefined) ?? {}), budget: next } })
        .where(eq(workspaces.id, actor.workspaceId));
      await audit(db, actor, 'budget.update', { type: 'workspace', id: actor.workspaceId }, 'ok', {
        ...next,
      });
      return next;
    },

    /** Throws `budget_exceeded` (HTTP 402) with the window and cap when another model call is not allowed. */
    async assertAvailable(workspaceId: string, plannedCalls = 1): Promise<void> {
      const [limits, used] = await Promise.all([limitsFor(workspaceId), usage(workspaceId)]);
      const over = (
        label: string,
        window: 'daily' | 'monthly',
        value: number,
        max: number | null,
        unit: string,
        planned: number,
      ) => {
        if (max === null || value + planned <= max) return;
        const resets = window === 'daily' ? '00:00 UTC' : 'the first day of next month (UTC)';
        throw new DomainError(
          'budget_exceeded',
          `The ${label} model ${unit} budget (${max}) for this workspace is used up (${value} used). It resets at ${resets}; an owner can raise it in Settings.`,
          { window, unit, limit: max, used: value },
        );
      };
      over('daily', 'daily', used.day.calls, limits.dailyModelCalls, 'call', plannedCalls);
      over('monthly', 'monthly', used.month.calls, limits.monthlyModelCalls, 'call', plannedCalls);
      // Token caps cannot be known in advance: they block once already reached (planned = 0).
      over('daily', 'daily', used.day.tokens, limits.dailyTokens, 'token', 0);
      over('monthly', 'monthly', used.month.tokens, limits.monthlyTokens, 'token', 0);
    },

    /** Appends one usage row. Never throws: accounting must not break a completed provider call. */
    async record(workspaceId: string, entry: UsageEntry, actor?: Actor): Promise<void> {
      try {
        const who = actor ?? systemActor(workspaceId);
        await db.insert(auditEvents).values({
          workspaceId,
          actorType: who.kind === 'mcp_token' ? 'mcp_token' : who.kind === 'system' ? 'system' : 'user',
          actorId: who.id,
          action: MODEL_USAGE_ACTION,
          targetType: 'workspace',
          targetId: workspaceId,
          result: 'ok',
          at: now(),
          meta: {
            source: entry.source,
            provider: entry.provider ?? null,
            model: entry.model ?? null,
            calls: Math.max(1, Math.trunc(entry.calls ?? 1)),
            inputTokens: Math.max(0, Math.trunc(entry.inputTokens ?? 0)),
            outputTokens: Math.max(0, Math.trunc(entry.outputTokens ?? 0)),
          },
        });
      } catch {
        // Best effort by design.
      }
    },
  };
}

export type BudgetService = ReturnType<typeof createBudgetService>;
