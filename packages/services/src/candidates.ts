import { candidates, careerProfiles, type Db, type DbOrTx } from '@resume-studio/db';
import { ContactFields, DomainError, Locale } from '@resume-studio/domain';
import { and, asc, desc, eq, inArray, ne } from 'drizzle-orm';
import { z } from 'zod';
import { type Actor, candidateInScope, requireWriteOrScope } from './actor';
import { audit } from './audit';

export const CandidateInput = z.object({
  displayName: z.string().trim().min(1).max(160),
  headline: z.string().trim().max(240).optional(),
  contact: ContactFields.partial({ fullName: true }).default({ links: [] }),
  locale: Locale.default('en-GB'),
});

export const CandidatePatch = CandidateInput.partial().extend({ revision: z.number().int().positive() });

const profileFields = {
  title: z.string().trim().min(1).max(120),
  positioning: z.string().trim().max(2000),
  targetRoles: z.array(z.string().trim().min(1).max(120)).max(20),
  targetIndustries: z.array(z.string().trim().min(1).max(120)).max(20),
  targetRegions: z.array(z.string().trim().min(1).max(120)).max(20),
  emphasizedSkills: z.array(z.string().trim().min(1).max(80)).max(60),
  isDefault: z.boolean(),
};
export const ProfileInput = z.object({
  ...profileFields,
  positioning: profileFields.positioning.default(''),
  targetRoles: profileFields.targetRoles.default([]),
  targetIndustries: profileFields.targetIndustries.default([]),
  targetRegions: profileFields.targetRegions.default([]),
  emphasizedSkills: profileFields.emphasizedSkills.default([]),
  isDefault: profileFields.isDefault.default(false),
});
/** A patch changes only the fields it names: the defaults of ProfileInput must not reset the others. */
export const ProfilePatch = z
  .object(profileFields)
  .partial()
  .extend({ revision: z.number().int().positive() });

export type CandidateRow = typeof candidates.$inferSelect;
export type ProfileRow = typeof careerProfiles.$inferSelect;

/**
 * Loads a candidate only if it belongs to the actor's workspace and scope. The single choke point for
 * candidate-level authorization; returns not_found (not forbidden) to avoid confirming existence.
 */
export async function loadCandidate(db: DbOrTx, actor: Actor, candidateId: string): Promise<CandidateRow> {
  if (!z.uuid().safeParse(candidateId).success || !candidateInScope(actor, candidateId)) {
    throw new DomainError('not_found', 'Candidate not found.');
  }
  const [row] = await db
    .select()
    .from(candidates)
    .where(and(eq(candidates.id, candidateId), eq(candidates.workspaceId, actor.workspaceId)));
  if (!row || row.status === 'pending_deletion') throw new DomainError('not_found', 'Candidate not found.');
  return row;
}

export function createCandidateService(db: Db) {
  return {
    async list(actor: Actor) {
      const rows = await db
        .select()
        .from(candidates)
        .where(and(eq(candidates.workspaceId, actor.workspaceId), ne(candidates.status, 'pending_deletion')))
        .orderBy(asc(candidates.displayName));
      return rows.filter((r) => candidateInScope(actor, r.id));
    },

    get: (actor: Actor, id: string) => loadCandidate(db, actor, id),

    async create(actor: Actor, input: z.input<typeof CandidateInput>) {
      requireWriteOrScope(actor, 'candidates:write');
      // A token limited to a fixed candidate list could never reach the new candidate, so it may not create one.
      if (actor.candidateScope !== null) {
        throw new DomainError(
          'forbidden',
          'This token is limited to specific candidates and cannot create new ones. Create a token for all candidates in the workspace.',
        );
      }
      const data = CandidateInput.parse(input);
      return db.transaction(async (tx) => {
        const [row] = await tx
          .insert(candidates)
          .values({
            workspaceId: actor.workspaceId,
            displayName: data.displayName,
            headline: data.headline ?? null,
            contact: { fullName: data.displayName, ...data.contact, links: data.contact?.links ?? [] },
            locale: data.locale,
          })
          .returning();
        await tx.insert(careerProfiles).values({
          workspaceId: actor.workspaceId,
          candidateId: row!.id,
          title: 'General profile',
          positioning: '',
          isDefault: true,
        });
        await audit(tx, actor, 'candidate.create', { type: 'candidate', id: row!.id });
        return row!;
      });
    },

    async update(actor: Actor, id: string, input: z.input<typeof CandidatePatch>) {
      requireWriteOrScope(actor, 'candidates:write');
      const data = CandidatePatch.parse(input);
      const cur = await loadCandidate(db, actor, id);
      const [row] = await db
        .update(candidates)
        .set({
          ...(data.displayName !== undefined && { displayName: data.displayName }),
          ...(data.headline !== undefined && { headline: data.headline }),
          ...(data.contact !== undefined && { contact: { ...(cur.contact as object), ...data.contact } }),
          ...(data.locale !== undefined && { locale: data.locale }),
          revision: cur.revision + 1,
          updatedAt: new Date(),
        })
        .where(and(eq(candidates.id, id), eq(candidates.revision, data.revision)))
        .returning();
      if (!row)
        throw new DomainError('stale_revision', 'This candidate was changed elsewhere. Reload and retry.');
      return row;
    },

    // ── career profiles (lenses over shared facts, §5.3) ──
    async listProfiles(actor: Actor, candidateId: string) {
      await loadCandidate(db, actor, candidateId);
      return db
        .select()
        .from(careerProfiles)
        .where(and(eq(careerProfiles.candidateId, candidateId), eq(careerProfiles.archived, false)))
        .orderBy(desc(careerProfiles.isDefault), asc(careerProfiles.title));
    },

    async createProfile(actor: Actor, candidateId: string, input: z.input<typeof ProfileInput>) {
      requireWriteOrScope(actor, 'profile:write');
      await loadCandidate(db, actor, candidateId);
      const data = ProfileInput.parse(input);
      return db.transaction(async (tx) => {
        if (data.isDefault) {
          await tx
            .update(careerProfiles)
            .set({ isDefault: false })
            .where(eq(careerProfiles.candidateId, candidateId));
        }
        const [row] = await tx
          .insert(careerProfiles)
          .values({ workspaceId: actor.workspaceId, candidateId, ...data })
          .returning();
        await audit(tx, actor, 'profile.create', { type: 'career_profile', id: row!.id });
        return row!;
      });
    },

    async updateProfile(actor: Actor, profileId: string, input: z.input<typeof ProfilePatch>) {
      requireWriteOrScope(actor, 'profile:write');
      const data = ProfilePatch.parse(input);
      const cur = await this.getProfile(actor, profileId);
      return db.transaction(async (tx) => {
        if (data.isDefault) {
          await tx
            .update(careerProfiles)
            .set({ isDefault: false })
            .where(eq(careerProfiles.candidateId, cur.candidateId));
        }
        const { revision, ...rest } = data;
        const [row] = await tx
          .update(careerProfiles)
          .set({ ...rest, revision: cur.revision + 1, updatedAt: new Date() })
          .where(and(eq(careerProfiles.id, profileId), eq(careerProfiles.revision, revision)))
          .returning();
        if (!row)
          throw new DomainError('stale_revision', 'This profile was changed elsewhere. Reload and retry.');
        return row;
      });
    },

    async archiveProfile(actor: Actor, profileId: string) {
      requireWriteOrScope(actor, 'profile:write');
      const cur = await this.getProfile(actor, profileId);
      if (cur.isDefault)
        throw new DomainError('conflict', 'Choose another default profile before archiving this one.');
      await db.update(careerProfiles).set({ archived: true }).where(eq(careerProfiles.id, profileId));
    },

    async getProfile(actor: Actor, profileId: string) {
      if (!z.uuid().safeParse(profileId).success) throw new DomainError('not_found', 'Profile not found.');
      const [row] = await db
        .select()
        .from(careerProfiles)
        .where(and(eq(careerProfiles.id, profileId), eq(careerProfiles.workspaceId, actor.workspaceId)));
      if (!row || !candidateInScope(actor, row.candidateId))
        throw new DomainError('not_found', 'Profile not found.');
      return row;
    },

    /** Validates that every profile id belongs to the same candidate (§5.3: never mix identities). */
    async assertProfilesOfCandidate(actor: Actor, candidateId: string, profileIds: string[]) {
      if (profileIds.length === 0) return [];
      const rows = await db
        .select()
        .from(careerProfiles)
        .where(
          and(inArray(careerProfiles.id, profileIds), eq(careerProfiles.workspaceId, actor.workspaceId)),
        );
      if (rows.length !== new Set(profileIds).size || rows.some((r) => r.candidateId !== candidateId)) {
        throw new DomainError('bad_request', 'Selected profiles must all belong to the selected candidate.');
      }
      return rows;
    },
  };
}

export type CandidateService = ReturnType<typeof createCandidateService>;
