import { createTestDb } from '@resume-studio/db/testing';
import { DomainError } from '@resume-studio/domain';
import { createRouteLimiters } from '@resume-studio/security';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAuthService } from './auth';

let close: () => Promise<void>;
let auth: ReturnType<typeof createAuthService>;
let userId: string;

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
    { limiters: createRouteLimiters() },
  );
  const r = await auth.setupOwner({
    email: EMAIL,
    displayName: 'Owner',
    password: PASSWORD,
    workspaceName: 'Test',
  });
  userId = r.userId;
}, 60_000);

afterAll(async () => {
  await close?.();
});

describe('operator password reset', () => {
  it('sets a new password, revokes existing sessions, and the new password signs in', async () => {
    const before = await auth.login({ email: EMAIL, password: PASSWORD });
    expect(await auth.resolveSession(before.token)).not.toBeNull();

    await auth.resetPassword({ email: 'Owner@Example.test', password: 'a brand new passphrase' });

    expect(await auth.resolveSession(before.token)).toBeNull();
    expect(await code(auth.login({ email: EMAIL, password: PASSWORD }))).toBe('unauthenticated');
    const after = await auth.login({ email: EMAIL, password: 'a brand new passphrase' });
    expect(after.token).toBeTruthy();
  });

  it('refuses short passwords and unknown accounts', async () => {
    expect(await code(auth.resetPassword({ email: EMAIL, password: 'short' }))).toBe('validation_failed');
    expect(
      await code(auth.resetPassword({ email: 'nobody@example.test', password: 'long enough passphrase' })),
    ).toBe('not_found');
  });
});

describe('change password while signed in', () => {
  it('requires the current password and keeps only the current session', async () => {
    const a = await auth.login({ email: EMAIL, password: 'a brand new passphrase' });
    const b = await auth.login({ email: EMAIL, password: 'a brand new passphrase' });

    expect(
      await code(
        auth.changePassword(userId, b.token, {
          currentPassword: 'wrong one',
          newPassword: 'another passphrase 2',
        }),
      ),
    ).toBe('unauthenticated');

    await auth.changePassword(userId, b.token, {
      currentPassword: 'a brand new passphrase',
      newPassword: 'another passphrase 2',
    });
    expect(await auth.resolveSession(a.token)).toBeNull();
    expect(await auth.resolveSession(b.token)).not.toBeNull();
    expect((await auth.login({ email: EMAIL, password: 'another passphrase 2' })).token).toBeTruthy();
  });
});

describe('create an account from the sign-in page', () => {
  it('creates a separate private workspace for a new account', async () => {
    const r = await auth.register({
      email: 'second@example.test',
      displayName: 'Second',
      password: 'second account passphrase',
    });
    expect(r.workspaceId).toBeTruthy();
    const s = await auth.login({ email: 'second@example.test', password: 'second account passphrase' });
    const actor = await auth.resolveSession(s.token);
    expect(actor?.id).toBe(r.userId);
    expect(actor?.workspaceId).toBe(r.workspaceId);
    expect(actor?.role).toBe('owner');
    const owner = await auth.login({ email: EMAIL, password: 'another passphrase 2' });
    expect((await auth.resolveSession(owner.token))?.workspaceId).not.toBe(r.workspaceId);
  });

  it('refuses an email that already has an account', async () => {
    expect(
      await code(
        auth.register({ email: 'OWNER@example.test', displayName: 'X', password: 'long enough passphrase' }),
      ),
    ).toBe('conflict');
  });

  it('is refused when sign-up is turned off', async () => {
    const h = await createTestDb();
    const closed = createAuthService(
      h.db,
      { demoMode: false, allowSignup: false },
      { limiters: createRouteLimiters() },
    );
    await closed.setupOwner({ email: EMAIL, displayName: 'O', password: PASSWORD, workspaceName: 'T' });
    expect(
      await code(
        closed.register({ email: 'x@example.test', displayName: 'X', password: 'long enough passphrase' }),
      ),
    ).toBe('forbidden');
    await h.close();
  }, 60_000);
});
