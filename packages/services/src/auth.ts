import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { type Db, memberships, sessions, users, workspaces } from '@resume-studio/db';
import { DomainError } from '@resume-studio/domain';
import { and, count, eq, gt } from 'drizzle-orm';
import { z } from 'zod';
import type { Actor, Role } from './actor';
import { hashPassword, verifyPassword } from './password';

export const SESSION_COOKIE = 'rs_session';
const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export const SetupInput = z.object({
  email: z.email().max(254),
  displayName: z.string().trim().min(1).max(120),
  password: z.string().min(12, 'Use at least 12 characters.').max(256),
  workspaceName: z.string().trim().min(1).max(120).default('Private workspace'),
  bootstrapToken: z.string().optional(),
});

export const LoginInput = z.object({ email: z.email(), password: z.string().min(1).max(256) });

/** Argon2id with library defaults (memory-hard). */
export { hashPassword } from './password';

function tokensEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function createAuthService(db: Db, env: { bootstrapToken?: string; demoMode: boolean }) {
  async function issueSession(userId: string, workspaceId: string) {
    const token = randomBytes(32).toString('base64url');
    await db.insert(sessions).values({
      tokenHash: sha256(token),
      userId,
      workspaceId,
      expiresAt: new Date(Date.now() + SESSION_TTL_MS),
    });
    return { token, maxAgeSeconds: SESSION_TTL_MS / 1000 };
  }

  return {
    async needsSetup() {
      const [row] = await db
        .select({ n: count() })
        .from(memberships)
        .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
        .where(and(eq(workspaces.isDemo, false), eq(memberships.role, 'owner')));
      return (row?.n ?? 0) === 0;
    },

    /** First-run owner creation. Only allowed while no private owner exists; optional bootstrap token. */
    async setupOwner(input: z.input<typeof SetupInput>) {
      const data = SetupInput.parse(input);
      if (!(await this.needsSetup())) throw new DomainError('forbidden', 'Setup has already been completed.');
      if (env.bootstrapToken && !tokensEqual(data.bootstrapToken ?? '', env.bootstrapToken)) {
        throw new DomainError('forbidden', 'The bootstrap token is not valid.');
      }
      const passwordHash = await hashPassword(data.password);
      return db.transaction(async (tx) => {
        const [user] = await tx
          .insert(users)
          .values({ email: data.email.toLowerCase(), displayName: data.displayName, passwordHash })
          .returning();
        const [w] = await tx
          .insert(workspaces)
          .values({ slug: `private-${randomBytes(4).toString('hex')}`, name: data.workspaceName })
          .returning();
        await tx.insert(memberships).values({ workspaceId: w!.id, userId: user!.id, role: 'owner' });
        return { userId: user!.id, workspaceId: w!.id };
      });
    },

    async login(input: z.input<typeof LoginInput>) {
      const data = LoginInput.parse(input);
      const [user] = await db.select().from(users).where(eq(users.email, data.email.toLowerCase()));
      // Verify against a dummy hash when the user is unknown to keep timing similar.
      let ok = false;
      if (user?.passwordHash) ok = await verifyPassword(user.passwordHash, data.password);
      else await verifyPassword(await dummyHash(), data.password);
      if (!user || !ok) throw new DomainError('unauthenticated', 'Email or password is incorrect.');
      const [m] = await db
        .select()
        .from(memberships)
        .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
        .where(and(eq(memberships.userId, user.id), eq(workspaces.isDemo, false)));
      if (!m) throw new DomainError('forbidden', 'This account has no workspace.');
      return issueSession(user.id, m.memberships.workspaceId);
    },

    /** Enter the synthetic demo workspace. Only when DEMO_MODE is enabled; demo data is fictional. */
    async enterDemo() {
      if (!env.demoMode) throw new DomainError('forbidden', 'Demo mode is disabled on this server.');
      const [row] = await db
        .select()
        .from(memberships)
        .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
        .where(eq(workspaces.isDemo, true));
      if (!row)
        throw new DomainError('unavailable', 'The demo workspace has not been seeded. Run pnpm seed:demo.');
      return issueSession(row.memberships.userId, row.memberships.workspaceId);
    },

    async resolveSession(
      token: string | undefined,
    ): Promise<(Actor & { displayName: string; isDemo: boolean }) | null> {
      if (!token || token.length > 200) return null;
      const [row] = await db
        .select()
        .from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .innerJoin(workspaces, eq(workspaces.id, sessions.workspaceId))
        .innerJoin(
          memberships,
          and(eq(memberships.userId, sessions.userId), eq(memberships.workspaceId, sessions.workspaceId)),
        )
        .where(and(eq(sessions.tokenHash, sha256(token)), gt(sessions.expiresAt, new Date())));
      if (!row) return null;
      return {
        kind: 'user',
        id: row.users.id,
        workspaceId: row.workspaces.id,
        role: row.memberships.role as Role,
        candidateScope: null,
        scopes: ['*'],
        displayName: row.users.displayName,
        isDemo: row.workspaces.isDemo,
      };
    },

    async logout(token: string | undefined) {
      if (token) await db.delete(sessions).where(eq(sessions.tokenHash, sha256(token)));
    },
  };
}

// Hash of a random throwaway secret — used only to equalize timing for unknown emails.
let dummy: Promise<string> | undefined;
const dummyHash = () => (dummy ??= hashPassword(randomBytes(16).toString('hex')));

export type AuthService = ReturnType<typeof createAuthService>;
