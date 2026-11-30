import type { Db } from '@resume-studio/db';
import type { SecretBox } from '@resume-studio/security';
import { createAuthService } from './auth';
import { createCandidateService } from './candidates';
import { createDocumentService } from './documents';
import { createEvidenceService } from './evidence';
import { createJobService } from './jobs';
import { createProviderService, type ProviderDeps } from './providers';
import { createReviewService, type RenderParse } from './review';
import { createRunDataSources, createRunService, type RunServiceDeps } from './runs';
import { asRunSkillSource, createSkillService } from './skills';
import { createLocalStorage, type ObjectStorage } from './storage';
import { createTailorService } from './tailor';
import { createWorkflowService } from './workflows';

export * from './actor';
export * from './audit';
export * from './auth';
export * from './candidates';
export * from './documents';
export * from './evidence';
export * from './jobs';
export * from './providers';
export * from './review';
export * from './review-core';
export * from './run-tools';
export * from './runs';
export * from './seed-skills';
export * from './skills';
export * from './storage';
export * from './tailor';
export * from './workflows';

export interface ServiceEnv {
  demoMode: boolean;
  bootstrapToken?: string;
  storagePath: string;
}

export function envFromProcess(): ServiceEnv {
  return {
    demoMode: (process.env.DEMO_MODE ?? 'true') === 'true',
    bootstrapToken: process.env.BOOTSTRAP_TOKEN || undefined,
    storagePath: process.env.STORAGE_PATH || './.data/objects',
  };
}

export function createServices(
  db: Db,
  env: ServiceEnv,
  storage: ObjectStorage = createLocalStorage(env.storagePath),
  extra: {
    /** Defaults to ENCRYPTION_KEY from the environment, resolved lazily on first provider use. */
    secretBox?: SecretBox;
    providers?: ProviderDeps;
    /** Test seam for the review's parse check (default: render the real PDF and verify its text). */
    renderParse?: RenderParse;
    /** Wires the skill registry into runs (default: no skills). */
    runs?: Partial<
      Pick<
        RunServiceDeps,
        | 'skillSource'
        | 'grantedPermissions'
        | 'adapterOptions'
        | 'now'
        | 'leaseMs'
        | 'heartbeatMs'
        | 'hooks'
        | 'random'
      >
    >;
  } = {},
) {
  const skills = createSkillService(db);
  const documents = createDocumentService(db, storage);
  const evidence = createEvidenceService(db, storage);
  const jobs = createJobService(db);
  const providers = createProviderService(db, {
    ...extra.providers,
    secretBox: extra.secretBox ? () => extra.secretBox as SecretBox : extra.providers?.secretBox,
  });
  const runs = createRunService(db, {
    // Skills selected by the registry (host-validated, pinned versions) feed run prompts.
    skillSource: asRunSkillSource(skills),
    ...extra.runs,
    providers,
    data: createRunDataSources({ evidence, jobs, documents } as never),
    // Proposals created by a run join the step's transaction (atomic with the step commit).
    proposals: {
      async create(tx, actor, documentId, input) {
        const p = await createDocumentService(tx as unknown as Db, storage).createProposal(
          actor,
          documentId,
          {
            ...input,
            origin: 'workflow',
          },
        );
        return { id: p.id };
      },
    },
  });
  const workflows = createWorkflowService(db, skills);
  return {
    db,
    storage,
    env,
    auth: createAuthService(db, env),
    candidates: createCandidateService(db),
    documents,
    evidence,
    jobs,
    providers,
    runs,
    skills,
    workflows,
    review: createReviewService({ db, documents, jobs, providers, renderParse: extra.renderParse }),
    tailor: createTailorService({ db, documents, jobs, runs, workflows }),
  };
}

export type Services = ReturnType<typeof createServices>;
