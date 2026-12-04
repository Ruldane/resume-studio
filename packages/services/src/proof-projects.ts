/**
 * Gap to real proof of work (NEXT_STEPS 22). For a requirement the candidate cannot yet evidence, the model designs a
 * realistic weekend mini-project (goal, scope, steps, repository skeleton, README outline, done criteria and how it
 * demonstrates the skill). The plan is stored per candidate and skill.
 *
 * The skill is NEVER claimed from a plan. It becomes evidence only through the existing GitHub import: the candidate links the
 * repository they built, the import proposes `repository_observed` claims, and the candidate confirms the skill once the
 * repository has commits (and is not a fork). Confirming is an approval (the candidate states they built it).
 *
 * Replay safety: the model call is the only awaited model work and the plan row is an upsert after it.
 */
import {
  type AdapterOptions,
  getOperationContract,
  PROOF_PROJECT_CONTRACT,
  ProofProjectPlanOutput,
  ProviderError,
} from '@resume-studio/ai';
import {
  claimSupports,
  type Db,
  evidenceClaims,
  proofProjects as proofProjectsTable,
  sourceSnapshots,
  sourceSpans,
  sources,
} from '@resume-studio/db';
import { DomainError, untrustedBlock } from '@resume-studio/domain';
import { detectTerms } from '@resume-studio/intelligence';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { type Actor, requireUserOrScope, requireWrite, requireWriteOrAnyScope } from './actor';
import { audit } from './audit';
import { loadCandidate } from './candidates';
import type { DocumentService } from './documents';
import type { EvidenceService } from './evidence';
import { slugKey } from './evidence-extract';
import type { JobService } from './jobs';
import { operationKey } from './model-tasks';
import { type GuardedPlan, guardProofPlan } from './proof-guards';
import type { ProviderService } from './providers';
import { createRematcher, type RematchImpact } from './rematch';
import { assemblePrompt } from './run-plan';

const REPO_SCOPES = ['profile:write', 'evidence:write'] as const;

export const PlanProofInput = z
  .object({
    candidateId: z.uuid().optional(),
    applicationId: z.uuid().optional(),
    requirementId: z.uuid().optional(),
    skill: z.string().trim().min(2).max(80).optional(),
    /** Replace the stored plan with a new one (otherwise the stored plan is returned and no model is called). */
    regenerate: z.boolean().optional(),
  })
  .refine((v) => (v.applicationId && v.requirementId) || (v.candidateId && v.skill), {
    message: 'Give an application and requirement, or a candidate and a skill.',
  });
export type PlanProofInput = z.input<typeof PlanProofInput>;

export const LinkRepositoryInput = z.object({ url: z.string().trim().min(1).max(500) });

type Row = typeof proofProjectsTable.$inferSelect;

export interface RepositoryReadiness {
  url: string | null;
  repository: string | null;
  /** The repository has at least one commit (read through the GitHub API). */
  hasCommits: boolean;
  isFork: boolean;
  /** Claims the import proposed or confirmed for exactly this skill. */
  proposedClaimIds: string[];
  confirmedClaimIds: string[];
  /** The candidate may confirm the skill now. */
  canConfirm: boolean;
  /** Why not, in plain English. */
  blockedBy: string | null;
}

export interface ProofProjectView {
  id: string;
  candidateId: string;
  skillKey: string;
  skillLabel: string;
  status: Row['status'];
  origin: {
    applicationId?: string;
    requirementId?: string;
    phrase?: string;
    jobTitle?: string;
    company?: string;
  };
  plan: GuardedPlan;
  revision: number;
  model: string | null;
  repo: RepositoryReadiness | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProofProjectDeps {
  db: Db;
  jobs: JobService;
  evidence: EvidenceService;
  documents: Pick<DocumentService, 'list'>;
  providers: Pick<ProviderService, 'resolveForTask' | 'modelAdapterFor' | 'taskStore'>;
  adapterOptions?: AdapterOptions;
  now?: () => Date;
}

const SKILL_PREDICATES = new Set(['used_skill', 'worked_on_project', 'responsible_for', 'held_title']);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Canonical taxonomy spelling when the whole phrase is one known term; otherwise the phrase as written. */
export function skillIdentity(raw: string): { label: string; key: string } {
  const phrase = raw.replace(/\s+/g, ' ').trim();
  const hit = detectTerms(phrase)[0];
  const compact = (s: string) => s.toLowerCase().replace(/[^a-z0-9+#]/g, '');
  const label = hit && compact(hit.matched) === compact(phrase) ? hit.canonical : phrase;
  return { label, key: slugKey(label) };
}

export function createProofProjectService(deps: ProofProjectDeps) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const rematch = createRematcher({ jobs: deps.jobs, documents: deps.documents, now });

  async function load(actor: Actor, id: string): Promise<Row> {
    if (!z.uuid().safeParse(id).success) throw new DomainError('not_found', 'Proof project not found.');
    const [row] = await db
      .select()
      .from(proofProjectsTable)
      .where(and(eq(proofProjectsTable.id, id), eq(proofProjectsTable.workspaceId, actor.workspaceId)));
    if (!row) throw new DomainError('not_found', 'Proof project not found.');
    await loadCandidate(db, actor, row.candidateId); // scope and ownership
    return row;
  }

  /** What the linked repository supports for exactly this skill (claims of the repository source only). */
  async function readiness(row: Row): Promise<RepositoryReadiness | null> {
    if (!row.repoSourceId) return null;
    const [src] = await db
      .select()
      .from(sources)
      .where(and(eq(sources.id, row.repoSourceId), eq(sources.candidateId, row.candidateId)));
    if (!src) return null;
    const prov = (src.provenance ?? {}) as { commitSha?: string; fork?: boolean; repository?: string };
    const claims = await db
      .selectDistinct({ id: evidenceClaims.id, status: evidenceClaims.assertionStatus })
      .from(claimSupports)
      .innerJoin(evidenceClaims, eq(claimSupports.claimId, evidenceClaims.id))
      .innerJoin(sourceSpans, eq(claimSupports.spanId, sourceSpans.id))
      .innerJoin(sourceSnapshots, eq(sourceSpans.snapshotId, sourceSnapshots.id))
      .where(
        and(
          eq(sourceSnapshots.sourceId, src.id),
          eq(claimSupports.candidateId, row.candidateId),
          eq(evidenceClaims.entityKey, `skill:${row.skillKey}`),
          eq(evidenceClaims.predicate, 'used_skill'),
          inArray(evidenceClaims.assertionStatus, ['proposed', 'confirmed']),
        ),
      );
    const proposedClaimIds = claims.filter((c) => c.status === 'proposed').map((c) => c.id);
    const confirmedClaimIds = claims.filter((c) => c.status === 'confirmed').map((c) => c.id);
    const hasCommits = !!prov.commitSha;
    const isFork = prov.fork === true;
    const blockedBy = !hasCommits
      ? 'The repository has no commits yet. Push your work, then refresh.'
      : isFork
        ? 'This repository is a fork, so it does not show your own work. Link the repository you built.'
        : proposedClaimIds.length === 0 && confirmedClaimIds.length === 0
          ? `The repository does not mention ${row.skillLabel} in its README, topics or language yet. Describe it in the README, then refresh.`
          : null;
    return {
      url: row.repoUrl,
      repository: prov.repository ?? src.title,
      hasCommits,
      isFork,
      proposedClaimIds,
      confirmedClaimIds,
      canConfirm: !blockedBy && proposedClaimIds.length > 0,
      blockedBy: confirmedClaimIds.length > 0 && !blockedBy ? null : blockedBy,
    };
  }

  async function toView(row: Row): Promise<ProofProjectView> {
    const repo = await readiness(row);
    // Once the candidate confirmed the skill from the repository the project counts as evidenced.
    let status = row.status;
    if (repo && repo.confirmedClaimIds.length > 0 && status !== 'evidenced' && status !== 'dropped') {
      status = 'evidenced';
      await db
        .update(proofProjectsTable)
        .set({ status, updatedAt: now() })
        .where(eq(proofProjectsTable.id, row.id));
    }
    return {
      id: row.id,
      candidateId: row.candidateId,
      skillKey: row.skillKey,
      skillLabel: row.skillLabel,
      status,
      origin: (row.origin ?? {}) as ProofProjectView['origin'],
      plan: row.plan as GuardedPlan,
      revision: row.revision,
      model: row.model,
      repo,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async function confirmedClaimMap(actor: Actor, candidateId: string) {
    const { items } = await deps.evidence.listClaims(actor, candidateId, { status: 'confirmed', limit: 300 });
    return new Map(
      items.map((c) => [
        c.id,
        { id: c.id, entityLabel: c.entityLabel, predicate: c.predicate, valueText: c.valueText },
      ]),
    );
  }

  /** Links the repository the candidate built. The existing GitHub import reads it; nothing is credited yet. */
  async function link(actor: Actor, id: string, input: z.input<typeof LinkRepositoryInput>) {
    requireWriteOrAnyScope(actor, REPO_SCOPES);
    const row = await load(actor, id);
    const data = LinkRepositoryInput.parse(input);
    const imported = await deps.evidence.importGithub(actor, row.candidateId, { url: data.url });
    const [updated] = await db
      .update(proofProjectsTable)
      .set({
        repoUrl: imported.source.url ?? data.url,
        repoSourceId: imported.source.id,
        repoLinkedAt: now(),
        status: row.status === 'evidenced' ? 'evidenced' : 'repo_linked',
        updatedAt: now(),
      })
      .where(eq(proofProjectsTable.id, row.id))
      .returning();
    await audit(db, actor, 'proof_project.link_repository', { type: 'proof_project', id: row.id }, 'ok', {
      repository: imported.source.title,
      proposedClaims: imported.counts.claims,
    });
    return toView(updated!);
  }

  return {
    async list(actor: Actor, candidateId: string) {
      await loadCandidate(db, actor, candidateId);
      const rows = await db
        .select()
        .from(proofProjectsTable)
        .where(
          and(
            eq(proofProjectsTable.candidateId, candidateId),
            eq(proofProjectsTable.workspaceId, actor.workspaceId),
          ),
        )
        .orderBy(desc(proofProjectsTable.updatedAt));
      const items: ProofProjectView[] = [];
      for (const r of rows) items.push(await toView(r));
      return { items };
    },

    async get(actor: Actor, id: string) {
      return toView(await load(actor, id));
    },

    /** The stored plan for this candidate and skill, if any (no model call). */
    async forSkill(actor: Actor, candidateId: string, skill: string) {
      await loadCandidate(db, actor, candidateId);
      const { key } = skillIdentity(skill);
      const [row] = await db
        .select()
        .from(proofProjectsTable)
        .where(and(eq(proofProjectsTable.candidateId, candidateId), eq(proofProjectsTable.skillKey, key)));
      return row ? toView(row) : null;
    },

    /**
     * Plans (or returns the stored plan of) a proof project for one skill. The model call goes through the routing layer
     * (task class `drafting`): with an external agent this throws `model_task_pending` and resumes as `proof.plan`.
     */
    async plan(actor: Actor, input: PlanProofInput) {
      requireWrite(actor);
      const data = PlanProofInput.parse(input);
      let candidateId: string;
      let phrase: string;
      let origin: ProofProjectView['origin'] = {};
      if (data.applicationId && data.requirementId) {
        const app = await deps.jobs.getApplication(actor, data.applicationId);
        candidateId = app.candidateId;
        const m = await deps.jobs.getMatches(actor, app.id);
        const item = m.items.find((i) => i.requirement.id === data.requirementId);
        if (!item) throw new DomainError('not_found', 'Requirement not found for this application.');
        if (item.match?.grade === 'direct')
          throw new DomainError(
            'conflict',
            'Your confirmed evidence already covers this requirement, so no proof project is needed.',
          );
        phrase = item.requirement.canonical || item.requirement.phrase;
        const view = await deps.jobs.get(
          actor,
          app.jobId,
          app.jobSnapshotId ? { snapshotId: app.jobSnapshotId } : {},
        );
        origin = {
          applicationId: app.id,
          requirementId: item.requirement.id,
          phrase: clip(item.requirement.phrase, 300),
          jobTitle: view.job.title,
          company: view.job.company,
        };
      } else {
        candidateId = data.candidateId as string;
        await loadCandidate(db, actor, candidateId);
        phrase = data.skill as string;
      }
      const { label, key } = skillIdentity(phrase);

      const [existing] = await db
        .select()
        .from(proofProjectsTable)
        .where(and(eq(proofProjectsTable.candidateId, candidateId), eq(proofProjectsTable.skillKey, key)));
      if (existing && !data.regenerate) return { project: await toView(existing), existing: true as const };

      const target = await deps.providers
        .resolveForTask(actor.workspaceId, 'drafting')
        .catch((e: unknown) => {
          if (e instanceof DomainError && e.code === 'unavailable')
            throw new DomainError(
              'unavailable',
              'No AI provider is configured, so no plan can be drafted. Add a provider in Settings, or route Drafting to your external agent in Settings > AI routing.',
            );
          throw e;
        });
      if (!target.enabled || !target.dataConsent)
        throw new DomainError(
          'policy_blocked',
          'The AI provider is disabled or data sharing is off for it. Turn it on in Settings first.',
        );

      const confirmed = await confirmedClaimMap(actor, candidateId);
      const skillClaims = [...confirmed.values()]
        .filter((c) => SKILL_PREDICATES.has(c.predicate))
        .slice(0, 40);
      const contract = getOperationContract(PROOF_PROJECT_CONTRACT.operation) ?? PROOF_PROJECT_CONTRACT;
      const adapter = deps.providers.modelAdapterFor(target, {
        workspaceId: actor.workspaceId,
        source: 'proof_project',
        adapterOptions: deps.adapterOptions,
      });
      const args = {
        candidateId,
        skill: phrase,
        ...(origin.applicationId && {
          applicationId: origin.applicationId,
          requirementId: origin.requirementId,
        }),
        ...(data.regenerate && { regenerate: true }),
      };
      return deps.providers.taskStore.runOperation(
        {
          actor,
          candidateId,
          key: operationKey('proof_project', [candidateId, key], { regenerate: !!data.regenerate }),
          feature: 'proof_project',
          origin: { kind: 'operation', name: 'proof.plan', args },
        },
        async () => {
          const prompt = assemblePrompt({
            contract,
            request: `Plan a weekend proof project for the skill: ${label}.${origin.phrase ? ` The offer asks for: "${origin.phrase}".` : ''}`,
            skills: [],
          });
          let r: { value: ProofProjectPlanOutput };
          try {
            r = await adapter.generateStructured(
              {
                system: prompt.system,
                prompt: [
                  prompt.prompt,
                  untrustedBlock(
                    'candidate confirmed skills',
                    skillClaims.length
                      ? skillClaims
                          .map((c) => `- [${c.id}] ${c.entityLabel}: ${clip(c.valueText, 240)}`)
                          .join('\n')
                      : 'No confirmed skills are on file yet.',
                  ),
                  untrustedBlock(
                    'job requirement',
                    origin.jobTitle
                      ? `Role: ${origin.jobTitle} at ${origin.company}\nRequirement: ${origin.phrase}`
                      : `Skill: ${label}`,
                  ),
                ].join('\n\n'),
                task: { contract: `${contract.operation}@${contract.version}`, purpose: contract.title },
              },
              ProofProjectPlanOutput,
            );
          } catch (e) {
            if (e instanceof ProviderError)
              throw new DomainError('provider_error', e.message, { kind: e.kind }, e.retryable);
            throw e;
          }
          const plan = guardProofPlan(r.value, confirmed);
          if (plan.repoTree.length < 4)
            throw new DomainError(
              'policy_blocked',
              'The plan did not contain a usable repository skeleton. Try again.',
            );
          const [row] = await db
            .insert(proofProjectsTable)
            .values({
              workspaceId: actor.workspaceId,
              candidateId,
              skillKey: key,
              skillLabel: label,
              origin,
              plan,
              planVersion: `${contract.operation}@${contract.version}`,
              model: adapter.model,
            })
            .onConflictDoUpdate({
              target: [proofProjectsTable.candidateId, proofProjectsTable.skillKey],
              // Re-planning replaces the plan; a repository the candidate already linked stays linked.
              set: {
                plan,
                planVersion: `${contract.operation}@${contract.version}`,
                model: adapter.model,
                origin,
                revision: existing ? existing.revision + 1 : 1,
                updatedAt: now(),
              },
            })
            .returning();
          await audit(db, actor, 'proof_project.plan', { type: 'proof_project', id: row!.id }, 'ok', {
            skill: label,
            regenerate: !!data.regenerate,
            droppedClaimIds: plan.guards.rejectedClaimIds,
          });
          return { project: await toView(row!), existing: false as const };
        },
      );
    },

    /** Links the repository the candidate built. The existing GitHub import reads it; nothing is credited yet. */
    linkRepository: link,

    /** Reads the linked repository again (new commits, an updated README). */
    async refreshRepository(actor: Actor, id: string) {
      const row = await load(actor, id);
      if (!row.repoUrl) throw new DomainError('conflict', 'No repository is linked to this project yet.');
      return link(actor, id, { url: row.repoUrl });
    },

    /**
     * The candidate confirms the skill from the linked repository. Needs `approve` for tokens. Refused until the repository
     * has commits, is not a fork and really mentions the skill. Re-runs matching for open applications afterwards.
     */
    async confirmEvidence(
      actor: Actor,
      id: string,
    ): Promise<{ project: ProofProjectView; impact: RematchImpact | null }> {
      requireUserOrScope(actor, 'approve');
      const row = await load(actor, id);
      const repo = await readiness(row);
      if (!repo) throw new DomainError('conflict', 'Link the repository you built first.');
      if (repo.blockedBy && repo.confirmedClaimIds.length === 0)
        throw new DomainError('policy_blocked', repo.blockedBy);
      let confirmed = 0;
      for (const claimId of repo.proposedClaimIds) {
        await deps.evidence.confirm(actor, claimId);
        confirmed++;
      }
      await db
        .update(proofProjectsTable)
        .set({ status: 'evidenced', updatedAt: now() })
        .where(eq(proofProjectsTable.id, row.id));
      await audit(db, actor, 'proof_project.confirm', { type: 'proof_project', id: row.id }, 'ok', {
        confirmed,
      });
      const impact = confirmed > 0 ? await rematch(actor, row.candidateId) : null;
      return { project: await toView((await load(actor, id)) as Row), impact };
    },

    async drop(actor: Actor, id: string) {
      requireWriteOrAnyScope(actor, REPO_SCOPES);
      const row = await load(actor, id);
      await db
        .update(proofProjectsTable)
        .set({ status: 'dropped', updatedAt: now() })
        .where(eq(proofProjectsTable.id, row.id));
      await audit(db, actor, 'proof_project.drop', { type: 'proof_project', id: row.id });
      return { dropped: true as const };
    },
  };
}

export type ProofProjectService = ReturnType<typeof createProofProjectService>;
