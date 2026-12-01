/**
 * The candidate's own structured profile (LinkedIn-style), docs/adr/0010.
 *
 * One typed jsonb document per candidate, edited through a single `apply` pipeline (UI routes and MCP tools both call
 * it). After every change the facts of the profile are mirrored into evidence:
 *  - one `manual_entry` source "Profile (self-declared)" whose latest snapshot is the rendered profile, with one span
 *    per entry;
 *  - one claim per fact, `candidate_attested` and `confirmed` (the user wrote it), identified by a stable fact key so
 *    editing updates the claim and removing retires it (status `superseded`). Claims from any other source are never
 *    touched: ownership is `value.origin = 'profile'`.
 * A claim the user rejected or disputed in the evidence review stays so until the underlying statement changes.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  candidateSelfProfiles,
  candidates,
  claimSupports,
  type Db,
  type DbOrTx,
  evidenceClaims,
  sourceSnapshots,
  sourceSpans,
  sources,
} from '@resume-studio/db';
import {
  DomainError,
  emptyProfileDocument,
  MAX_ENTRIES_PER_SECTION,
  PROFILE_SECTIONS,
  ProfileDocument,
  ProfileEntryInputs,
  ProfileEntrySchemas,
  type ProfileSection,
  ProfileSectionName,
} from '@resume-studio/domain';
import { canonicalize } from '@resume-studio/intelligence';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type Actor, requireWriteOrScope } from './actor';
import { audit } from './audit';
import { loadCandidate } from './candidates';
import { deriveProfileFacts, PROFILE_ORIGIN, type ProfileFact, renderProfileSource } from './profile-facts';

export const PROFILE_PARSER_VERSION = 'profile/1';
export const PROFILE_SOURCE_TITLE = 'Profile (self-declared)';
const EXTRACTOR = 'candidate-profile';

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

export const ProfileHeaderPatch = z
  .object({
    displayName: z.string().trim().min(1).max(160).optional(),
    headline: z.string().trim().max(240).nullish(),
    location: z.string().trim().max(160).nullish(),
    about: z.string().trim().max(3000).nullish(),
  })
  .strict();
export type ProfileHeaderPatch = z.infer<typeof ProfileHeaderPatch>;

const Id = z.uuid();

/** One edit. A request carries a list of them and is applied atomically against one revision. */
export const ProfileOp = z.discriminatedUnion('op', [
  z.object({ op: z.literal('header'), header: ProfileHeaderPatch }),
  z.object({
    op: z.literal('upsert'),
    section: ProfileSectionName,
    /** Validated against the section schema; an entry without an id is added, an entry with a known id replaced. */
    entry: z.record(z.string(), z.unknown()),
    /** Insert position for a new entry (default: end). */
    position: z.number().int().min(0).optional(),
  }),
  z.object({
    op: z.literal('patch'),
    section: ProfileSectionName,
    id: Id,
    /** Fields to change; everything else is kept. Send `null` to clear an optional field. */
    patch: z.record(z.string(), z.unknown()),
  }),
  z.object({ op: z.literal('delete'), section: ProfileSectionName, id: Id }),
  z.object({
    op: z.literal('reorder'),
    section: ProfileSectionName,
    /** All entry ids of the section in the new order. */
    ids: z.array(Id).max(200),
  }),
]);
export type ProfileOp = z.infer<typeof ProfileOp>;

export const ProfileApplyInput = z.object({
  /** Revision the caller read (0 for a profile never saved). Stale values are rejected. */
  revision: z.number().int().min(0),
  ops: z.array(ProfileOp).min(1).max(100),
});
export type ProfileApplyInput = z.input<typeof ProfileApplyInput>;

export interface ProfileView {
  candidateId: string;
  displayName: string;
  headline: string | null;
  /** Document revision; 0 when nothing was saved yet. Send it back as `revision` (If-Match). */
  revision: number;
  profile: ProfileDocument;
  /** The self-declared evidence source, once the profile has facts. */
  sourceId: string | null;
  /** Skills recognised by the taxonomy: entry id -> canonical name (the user's spelling is never rewritten). */
  recognisedSkills: Record<string, string>;
  claimCounts: { confirmed: number; retired: number };
}

function parseDoc(raw: unknown): ProfileDocument {
  const r = ProfileDocument.safeParse(raw ?? {});
  if (r.success) return r.data;
  // Stored data that no longer validates must never break reading; the user can re-save the sections.
  return emptyProfileDocument();
}

type Entry = { id: string } & Record<string, unknown>;
const listOf = (doc: ProfileDocument, section: ProfileSection) => doc[section] as unknown as Entry[];

function invalid(e: z.ZodError, what: string): never {
  throw new DomainError(
    'validation_failed',
    `${what}: ${e.issues.map((i) => `${i.path.join('.') || 'value'} ${i.message}`).join('; ')}`,
    e.issues.map((i) => ({ path: i.path, message: i.message })),
  );
}

/** Applies ops to a copy of the document. Pure; throws DomainError on invalid input. */
export function applyProfileOps(
  current: ProfileDocument,
  ops: ProfileOp[],
  newId: () => string = randomUUID,
): { doc: ProfileDocument; header: ProfileHeaderPatch | null; touched: string[] } {
  const doc = structuredClone(current) as ProfileDocument;
  let header: ProfileHeaderPatch | null = null;
  const touched = new Set<string>();
  for (const op of ops) {
    if (op.op === 'header') {
      header = { ...(header ?? {}), ...op.header };
      if ('location' in op.header) doc.header.location = op.header.location?.trim() || undefined;
      if ('about' in op.header) doc.header.about = op.header.about?.trim() || undefined;
      touched.add('header');
      continue;
    }
    const list = listOf(doc, op.section);
    const idx = (id: string) => list.findIndex((e) => e.id === id);
    if (op.op === 'upsert') {
      const parsed = ProfileEntryInputs[op.section].safeParse(op.entry);
      if (!parsed.success) invalid(parsed.error, `Invalid ${op.section} entry`);
      const entry = { ...(parsed.data as Record<string, unknown>) } as Entry;
      const at = entry.id ? idx(entry.id) : -1;
      if (at >= 0) list[at] = entry;
      else {
        entry.id = entry.id ?? newId();
        if (list.length >= MAX_ENTRIES_PER_SECTION[op.section]) {
          throw new DomainError(
            'validation_failed',
            `At most ${MAX_ENTRIES_PER_SECTION[op.section]} ${op.section} entries.`,
          );
        }
        list.splice(Math.min(op.position ?? list.length, list.length), 0, entry);
      }
      touched.add(op.section);
    } else if (op.op === 'patch') {
      const at = idx(op.id);
      if (at < 0) throw new DomainError('not_found', `No ${op.section} entry with this id.`);
      const merged: Record<string, unknown> = { ...list[at] };
      for (const [k, v] of Object.entries(op.patch)) {
        if (k === 'id') continue;
        if (v === null) delete merged[k];
        else merged[k] = v;
      }
      const parsed = ProfileEntrySchemas[op.section].safeParse(merged);
      if (!parsed.success) invalid(parsed.error, `Invalid ${op.section} entry`);
      list[at] = parsed.data as Entry;
      touched.add(op.section);
    } else if (op.op === 'delete') {
      const at = idx(op.id);
      if (at < 0) throw new DomainError('not_found', `No ${op.section} entry with this id.`);
      list.splice(at, 1);
      if (op.section === 'experience') {
        for (const s of doc.skills) s.usedIn = s.usedIn.filter((x) => x !== op.id);
        touched.add('skills');
      }
      touched.add(op.section);
    } else {
      const have = new Set(list.map((e) => e.id));
      if (
        op.ids.length !== have.size ||
        new Set(op.ids).size !== have.size ||
        op.ids.some((i) => !have.has(i))
      ) {
        throw new DomainError('bad_request', `Send every ${op.section} entry id exactly once to reorder.`);
      }
      const byId = new Map(list.map((e) => [e.id, e]));
      list.splice(0, list.length, ...op.ids.map((i) => byId.get(i) as Entry));
      touched.add(op.section);
    }
  }
  // Cross-entry rules: "where used" must point at existing experience entries.
  const expIds = new Set(doc.experience.map((e) => e.id));
  for (const s of doc.skills) {
    const bad = s.usedIn.filter((id) => !expIds.has(id));
    if (bad.length) {
      throw new DomainError(
        'validation_failed',
        `Skill "${s.name}" is used in an experience entry that does not exist.`,
      );
    }
  }
  const whole = ProfileDocument.safeParse(doc);
  if (!whole.success) invalid(whole.error, 'Invalid profile');
  return { doc: whole.data, header, touched: [...touched] };
}

const stable = (v: unknown): string =>
  JSON.stringify(v, (_k, x) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)))
      : x,
  );

export function createProfileService(db: Db) {
  async function loadRow(tx: DbOrTx, candidateId: string) {
    const [row] = await tx
      .select()
      .from(candidateSelfProfiles)
      .where(eq(candidateSelfProfiles.candidateId, candidateId));
    return row;
  }

  /** Mirrors the facts of `doc` into the self-declared source and claims. Idempotent. */
  async function syncEvidence(
    tx: DbOrTx,
    actor: Actor,
    candidate: { id: string; displayName: string; headline: string | null },
    doc: ProfileDocument,
  ) {
    const facts = deriveProfileFacts(doc);
    const existing = await tx
      .select()
      .from(evidenceClaims)
      .where(
        and(
          eq(evidenceClaims.candidateId, candidate.id),
          sql`${evidenceClaims.value}->>'origin' = ${PROFILE_ORIGIN}`,
        ),
      );
    if (facts.length === 0 && existing.length === 0) return { sourceId: null as string | null };

    const byKey = new Map(
      existing.map((c) => [(c.value as { profileFactKey?: string }).profileFactKey ?? '', c]),
    );
    const desired = new Map(facts.map((f) => [f.factKey, f]));
    const live = new Map<string, string>(); // factKey -> claim id (claims that exist after this sync and are not retired)
    const now = new Date();

    for (const f of facts) {
      const cur = byKey.get(f.factKey);
      const fields = {
        entityKey: f.entityKey,
        entityLabel: f.entityLabel,
        predicate: f.predicate,
        value: f.value,
        valueText: f.valueText,
        precision: f.precision,
      };
      if (!cur) {
        const [row] = await tx
          .insert(evidenceClaims)
          .values({
            workspaceId: actor.workspaceId,
            candidateId: candidate.id,
            ...fields,
            assertionStatus: 'confirmed',
            verification: 'candidate_attested',
          })
          .returning({ id: evidenceClaims.id });
        live.set(f.factKey, row!.id);
        continue;
      }
      const same =
        cur.valueText === f.valueText &&
        cur.entityLabel === f.entityLabel &&
        cur.entityKey === f.entityKey &&
        cur.predicate === f.predicate &&
        stable(cur.value) === stable(f.value);
      if (same && cur.assertionStatus !== 'superseded') {
        live.set(f.factKey, cur.id); // unchanged; a user's reject/dispute stays in force
        continue;
      }
      await tx
        .update(evidenceClaims)
        .set({
          ...fields,
          assertionStatus: 'confirmed',
          verification: 'candidate_attested',
          supersededBy: null,
          revision: cur.revision + 1,
          updatedAt: now,
        })
        .where(eq(evidenceClaims.id, cur.id));
      live.set(f.factKey, cur.id);
    }
    // Retire facts that are gone (history is kept; rejected claims stay rejected).
    for (const [key, cur] of byKey) {
      if (desired.has(key) || cur.assertionStatus === 'superseded' || cur.assertionStatus === 'rejected')
        continue;
      await tx
        .update(evidenceClaims)
        .set({ assertionStatus: 'superseded', revision: cur.revision + 1, updatedAt: now })
        .where(eq(evidenceClaims.id, cur.id));
    }

    // Source + snapshot + spans (replaced wholesale: spans only describe the current profile text).
    const rendered = renderProfileSource(doc, candidate);
    const textHash = sha256(rendered.text);
    const [src] = await tx
      .select()
      .from(sources)
      .where(
        and(
          eq(sources.candidateId, candidate.id),
          eq(sources.kind, 'manual_entry'),
          sql`${sources.provenance}->>'importer' = 'profile'`,
        ),
      );
    let sourceId = src?.id;
    if (src && src.sha256 === textHash && (await hasSupports(tx, candidate.id, [...live.values()]))) {
      return { sourceId: src.id };
    }
    const raw = new TextEncoder().encode(rendered.text);
    const base = {
      sha256: textHash,
      sizeBytes: raw.byteLength,
      status: 'committed',
      parserVersion: PROFILE_PARSER_VERSION,
      updatedAt: now,
      fetchedAt: now,
    };
    if (src) {
      await tx.update(sources).set(base).where(eq(sources.id, src.id));
      // Cascades to spans and to the claim supports that pointed at them.
      await tx.delete(sourceSnapshots).where(eq(sourceSnapshots.sourceId, src.id));
    } else {
      const [created] = await tx
        .insert(sources)
        .values({
          workspaceId: actor.workspaceId,
          candidateId: candidate.id,
          kind: 'manual_entry',
          title: PROFILE_SOURCE_TITLE,
          mimeType: 'text/plain',
          provenance: { importer: 'profile', note: 'Written by the candidate in the Profile page.' },
          ...base,
        })
        .returning({ id: sources.id });
      sourceId = created!.id;
    }
    const [snap] = await tx
      .insert(sourceSnapshots)
      .values({
        workspaceId: actor.workspaceId,
        candidateId: candidate.id,
        sourceId: sourceId!,
        textHash,
        normalizedText: rendered.text,
        meta: { chars: rendered.text.length, extractionMethod: 'candidate_profile', extractorVersion: '1' },
      })
      .returning({ id: sourceSnapshots.id });
    const spanIds = new Map<string, string>();
    const spanRows: Array<typeof sourceSpans.$inferInsert> = [];
    for (const [entryId, span] of rendered.spans) {
      const slice = rendered.text.slice(span.start, span.end);
      const id = randomUUID();
      spanIds.set(entryId, id);
      spanRows.push({
        id,
        workspaceId: actor.workspaceId,
        candidateId: candidate.id,
        snapshotId: snap!.id,
        startOffset: span.start,
        endOffset: span.end,
        path: entryId,
        lineStart: rendered.text.slice(0, span.start).split('\n').length,
        lineEnd: rendered.text.slice(0, span.end).split('\n').length,
        textHash: sha256(slice),
        excerpt: slice.slice(0, 500),
      });
    }
    for (let i = 0; i < spanRows.length; i += 200)
      await tx.insert(sourceSpans).values(spanRows.slice(i, i + 200));
    const factByKey: Map<string, ProfileFact> = desired;
    const supportRows: Array<typeof claimSupports.$inferInsert> = [];
    for (const [key, claimId] of live) {
      const f = factByKey.get(key);
      const spanId = f ? spanIds.get(f.entryId) : undefined;
      if (!f || !spanId) continue;
      const span = rendered.spans.get(f.entryId)!;
      supportRows.push({
        workspaceId: actor.workspaceId,
        candidateId: candidate.id,
        claimId,
        spanId,
        relation: 'supports',
        excerpt: rendered.text.slice(span.start, span.end).slice(0, 500),
        extractor: EXTRACTOR,
        extractorVersion: '1',
      });
    }
    for (let i = 0; i < supportRows.length; i += 200)
      await tx.insert(claimSupports).values(supportRows.slice(i, i + 200));
    return { sourceId: sourceId! };
  }

  async function hasSupports(tx: DbOrTx, candidateId: string, claimIds: string[]) {
    if (claimIds.length === 0) return true;
    const rows = await tx
      .selectDistinct({ id: claimSupports.claimId })
      .from(claimSupports)
      .where(and(eq(claimSupports.candidateId, candidateId), sql`${claimSupports.extractor} = ${EXTRACTOR}`));
    return rows.length >= claimIds.length;
  }

  async function view(
    tx: DbOrTx,
    candidateId: string,
    workspaceId: string,
    actor: Actor,
  ): Promise<ProfileView> {
    const candidate = await loadCandidate(tx, actor, candidateId);
    const row = await loadRow(tx, candidateId);
    const profile = parseDoc(row?.data);
    const [src] = await tx
      .select({ id: sources.id })
      .from(sources)
      .where(
        and(
          eq(sources.candidateId, candidateId),
          eq(sources.workspaceId, workspaceId),
          eq(sources.kind, 'manual_entry'),
          sql`${sources.provenance}->>'importer' = 'profile'`,
        ),
      );
    const claims = await tx
      .select({ status: evidenceClaims.assertionStatus, n: sql<number>`count(*)::int` })
      .from(evidenceClaims)
      .where(
        and(
          eq(evidenceClaims.candidateId, candidateId),
          sql`${evidenceClaims.value}->>'origin' = ${PROFILE_ORIGIN}`,
        ),
      )
      .groupBy(evidenceClaims.assertionStatus);
    const count = (s: string) => claims.find((c) => c.status === s)?.n ?? 0;
    const recognisedSkills: Record<string, string> = {};
    for (const s of profile.skills) {
      const c = canonicalize(s.name);
      if (c.termId) recognisedSkills[s.id] = c.canonical;
    }
    return {
      candidateId,
      displayName: candidate.displayName,
      headline: candidate.headline,
      revision: row?.revision ?? 0,
      profile,
      sourceId: src?.id ?? null,
      recognisedSkills,
      claimCounts: { confirmed: count('confirmed'), retired: count('superseded') },
    };
  }

  const staleError = () =>
    new DomainError('stale_revision', 'This profile was changed elsewhere. Reload and retry.');

  /** The single write path: validates, persists, mirrors into evidence, audits. All-or-nothing. */
  async function apply(actor: Actor, candidateId: string, input: ProfileApplyInput): Promise<ProfileView> {
    requireWriteOrScope(actor, 'profile:write');
    const data = ProfileApplyInput.parse(input);
    try {
      return await db.transaction(async (tx) => {
        const candidate = await loadCandidate(tx, actor, candidateId);
        const row = await loadRow(tx, candidateId);
        const currentRevision = row?.revision ?? 0;
        if (data.revision !== currentRevision) throw staleError();
        const { doc, header, touched } = applyProfileOps(parseDoc(row?.data), data.ops);

        let { displayName, headline } = candidate;
        if (header) {
          const patch: Partial<typeof candidates.$inferInsert> = {};
          if (header.displayName !== undefined) patch.displayName = displayName = header.displayName;
          if (header.headline !== undefined) patch.headline = headline = header.headline?.trim() || null;
          const contact = { ...(candidate.contact as Record<string, unknown>) };
          if (header.displayName !== undefined) contact.fullName = header.displayName;
          if (header.location !== undefined) {
            if (header.location?.trim()) contact.location = header.location.trim();
            else delete contact.location;
          }
          await tx
            .update(candidates)
            .set({ ...patch, contact, revision: candidate.revision + 1, updatedAt: new Date() })
            .where(eq(candidates.id, candidateId));
        }

        const next = currentRevision + 1;
        if (row) {
          const [upd] = await tx
            .update(candidateSelfProfiles)
            .set({ data: doc, revision: next, updatedAt: new Date() })
            .where(
              and(eq(candidateSelfProfiles.id, row.id), eq(candidateSelfProfiles.revision, currentRevision)),
            )
            .returning({ id: candidateSelfProfiles.id });
          if (!upd) throw staleError();
        } else {
          await tx
            .insert(candidateSelfProfiles)
            .values({ workspaceId: actor.workspaceId, candidateId, data: doc, revision: next });
        }
        await syncEvidence(tx, actor, { id: candidateId, displayName, headline }, doc);
        await audit(tx, actor, 'profile.update', { type: 'candidate', id: candidateId }, 'ok', {
          revision: next,
          sections: touched,
          ops: data.ops.map((o) => o.op),
        });
        return view(tx, candidateId, actor.workspaceId, actor);
      });
    } catch (err) {
      // Two first saves racing on the one-row-per-candidate constraint: the loser sees a stale revision.
      if (/candidate_self_profiles_cand_uq|duplicate key/i.test(String((err as Error)?.message ?? err))) {
        throw staleError();
      }
      throw err;
    }
  }

  const run = (actor: Actor, candidateId: string, revision: number, ops: ProfileOp[]) =>
    apply(actor, candidateId, { revision, ops });

  return {
    /** Reading needs no write role. A never-saved profile is an empty document at revision 0. */
    async get(actor: Actor, candidateId: string): Promise<ProfileView> {
      return view(db, candidateId, actor.workspaceId, actor);
    },
    apply,

    // Convenience wrappers over `apply` (same validation, same evidence sync).
    updateHeader: (actor: Actor, candidateId: string, revision: number, header: ProfileHeaderPatch) =>
      run(actor, candidateId, revision, [{ op: 'header', header }]),
    addEntry: (
      actor: Actor,
      candidateId: string,
      section: ProfileSection,
      revision: number,
      entry: Record<string, unknown>,
      position?: number,
    ) => run(actor, candidateId, revision, [{ op: 'upsert', section, entry, position }]),
    updateEntry: (
      actor: Actor,
      candidateId: string,
      section: ProfileSection,
      id: string,
      revision: number,
      patch: Record<string, unknown>,
    ) => run(actor, candidateId, revision, [{ op: 'patch', section, id, patch }]),
    deleteEntry: (actor: Actor, candidateId: string, section: ProfileSection, id: string, revision: number) =>
      run(actor, candidateId, revision, [{ op: 'delete', section, id }]),
    reorder: (actor: Actor, candidateId: string, section: ProfileSection, ids: string[], revision: number) =>
      run(actor, candidateId, revision, [{ op: 'reorder', section, ids }]),
  };
}

export type ProfileService = ReturnType<typeof createProfileService>;
export { PROFILE_SECTIONS };
