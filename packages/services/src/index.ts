import type { Db } from '@resume-studio/db';
import { createAuthService } from './auth';
import { createCandidateService } from './candidates';
import { createDocumentService } from './documents';
import { createEvidenceService } from './evidence';
import { createJobService } from './jobs';
import { createLocalStorage, type ObjectStorage } from './storage';

export * from './actor';
export * from './audit';
export * from './auth';
export * from './candidates';
export * from './documents';
export * from './evidence';
export * from './jobs';
export * from './storage';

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
) {
  return {
    db,
    storage,
    env,
    auth: createAuthService(db, env),
    candidates: createCandidateService(db),
    documents: createDocumentService(db, storage),
    evidence: createEvidenceService(db, storage),
    jobs: createJobService(db),
  };
}

export type Services = ReturnType<typeof createServices>;
