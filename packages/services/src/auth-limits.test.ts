import { createTestDb } from '@resume-studio/db/testing';
import { DomainError } from '@resume-studio/domain';
import { createRouteLimiters, ROUTE_LIMIT_POLICIES } from '@resume-studio/security';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAuthService } from './auth';

let close: () => Promise<void>;
let auth: ReturnType<typeof createAuthService>;
let now = 0;

const EMAIL = 'owner@example.test';
const PASSWORD = 'correct horse battery staple';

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
  auth = createAuthService(
    h.db,
    { demoMode: false, bootstrapToken: undefined },
    { limiters: createRouteLimiters(() => now) },
  );
  await auth.setupOwner({ email: EMAIL, displayName: 'Owner', password: PASSWORD, workspaceName: 'Test' });
}, 60_000);

afterAll(async () => {
  await close?.();
});

describe('login brute-force protection', () => {
  it('throttles wrong passwords per account with rate_limited and a retry hint', async () => {
    const cap = ROUTE_LIMIT_POLICIES.login_account.capacity;
    for (let i = 0; i < cap; i++) {
      expect(await code(auth.login({ email: EMAIL, password: 'wrong-password' }))).toBe('unauthenticated');
    }
    const e = await auth.login({ email: EMAIL, password: PASSWORD }).then(
      () => null,
      (err: unknown) => err as DomainError,
    );
    expect(e?.code).toBe('rate_limited');
    expect((e!.details as { retryAfterMs: number }).retryAfterMs).toBeGreaterThan(0);
    expect(e?.retryable).toBe(true);
  });

  it('recovers after the refill window, and a successful login resets the account bucket', async () => {
    now += 60_000; // 4 tokens
    await expect(auth.login({ email: EMAIL, password: PASSWORD })).resolves.toMatchObject({
      token: expect.any(String),
    });
    // bucket was reset: a full burst of failures is available again
    const cap = ROUTE_LIMIT_POLICIES.login_account.capacity;
    for (let i = 0; i < cap; i++) {
      expect(await code(auth.login({ email: EMAIL, password: 'nope-nope-nope' }))).toBe('unauthenticated');
    }
    expect(await code(auth.login({ email: EMAIL, password: PASSWORD }))).toBe('rate_limited');
  });

  it('does not leak whether an email exists through throttling, and isolates accounts', async () => {
    const cap = ROUTE_LIMIT_POLICIES.login_account.capacity;
    for (let i = 0; i < cap; i++) {
      expect(await code(auth.login({ email: 'nobody@example.test', password: 'whatever-pass' }))).toBe(
        'unauthenticated',
      );
    }
    expect(await code(auth.login({ email: 'nobody@example.test', password: 'whatever-pass' }))).toBe(
      'rate_limited',
    );
  });
});

describe('first-run setup race', () => {
  it('lets exactly one of several concurrent setup requests create an owner', async () => {
    const h = await createTestDb();
    try {
      const a = createAuthService(h.db, { demoMode: false, bootstrapToken: undefined });
      const attempt = (n: number) =>
        a.setupOwner({
          email: `racer${n}@example.test`,
          displayName: `Racer ${n}`,
          password: 'correct horse battery staple',
        });
      const results = await Promise.allSettled([attempt(1), attempt(2), attempt(3)]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      for (const r of results) {
        if (r.status === 'rejected') expect((r.reason as DomainError).code).toBe('forbidden');
      }
      expect(await a.needsSetup()).toBe(false);
    } finally {
      await h.close();
    }
  });
});
