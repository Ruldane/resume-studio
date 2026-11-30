import { createTestDb } from '@resume-studio/db/testing';
import { DomainError } from '@resume-studio/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from './actor';
import { createBudgetService } from './budget';
import { createServices, type Services } from './index';
import { seedDemo } from './seed';
import { createMemoryStorage } from './storage';

let close: () => Promise<void>;
let svc: Services;
let owner: Actor;
let clock = new Date('2026-11-30T10:00:00Z');
let budget: ReturnType<typeof createBudgetService>;

async function code(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(DomainError);
  return (e as DomainError).code;
}

beforeAll(async () => {
  const h = await createTestDb();
  close = h.close;
  svc = createServices(h.db, { demoMode: true, storagePath: '' }, createMemoryStorage());
  await seedDemo(h.db, { extras: false });
  const s = await svc.auth.enterDemo();
  owner = (await svc.auth.resolveSession(s.token))!;
  budget = createBudgetService(h.db, { now: () => clock });
}, 60_000);

afterAll(async () => {
  await close?.();
});

describe('workspace model budget', () => {
  it('has bounded defaults and reports zero usage', async () => {
    const b = await budget.get(owner);
    expect(b.limits.dailyModelCalls).toBe(300);
    expect(b.limits.monthlyModelCalls).toBe(3000);
    expect(b.usage.day.calls).toBe(0);
    await expect(budget.assertAvailable(owner.workspaceId)).resolves.toBeUndefined();
  });

  it('blocks the next call with budget_exceeded once the daily cap is reached', async () => {
    await budget.update(owner, { dailyModelCalls: 3 });
    await budget.record(owner.workspaceId, { source: 'run', calls: 2, inputTokens: 100, outputTokens: 20 });
    await expect(budget.assertAvailable(owner.workspaceId)).resolves.toBeUndefined();
    await budget.record(owner.workspaceId, { source: 'copilot', calls: 1 });
    expect(await code(budget.assertAvailable(owner.workspaceId))).toBe('budget_exceeded');
    const usage = await budget.usage(owner.workspaceId);
    expect(usage.day).toEqual({ calls: 3, tokens: 120 });
  });

  it('resets on the next UTC day but still counts toward the month', async () => {
    clock = new Date('2026-12-01T00:00:01Z');
    await expect(budget.assertAvailable(owner.workspaceId)).resolves.toBeUndefined();
    await budget.update(owner, { monthlyModelCalls: 3 });
    // December 1st: nothing used yet this month.
    expect((await budget.usage(owner.workspaceId)).month.calls).toBe(0);
    clock = new Date('2026-11-30T23:00:00Z');
    expect(await code(budget.assertAvailable(owner.workspaceId))).toBe('budget_exceeded');
  });

  it('enforces token caps and allows explicit null to lift a cap', async () => {
    clock = new Date('2026-11-30T12:00:00Z');
    await budget.update(owner, { dailyModelCalls: null, monthlyModelCalls: null, dailyTokens: 100 });
    expect(await code(budget.assertAvailable(owner.workspaceId))).toBe('budget_exceeded');
    await budget.update(owner, { dailyTokens: null });
    await expect(budget.assertAvailable(owner.workspaceId)).resolves.toBeUndefined();
  });

  it('refuses to be changed by a non-owner and rejects invalid caps', async () => {
    expect(await code(budget.update({ ...owner, role: 'editor' }, { dailyModelCalls: 5 }))).toBe('forbidden');
    expect(await code(budget.update({ ...owner, kind: 'mcp_token', role: 'viewer' }, {}))).toBe('forbidden');
    await expect(budget.update(owner, { dailyModelCalls: -1 })).rejects.toThrow();
  });

  it('is isolated per workspace', async () => {
    await budget.update(owner, { dailyModelCalls: 1 });
    await budget.record(owner.workspaceId, { source: 'run', calls: 1 });
    const other = '00000000-0000-4000-8000-000000000001';
    expect((await budget.usage(other)).day.calls).toBe(0);
  });
});
