import type { Db } from '@resume-studio/db';
import { createEmployerLedgerOps } from './employer-ledger';
import type { EvidenceService } from './evidence';
import type { JobService } from './jobs';
import { createOfferCardOps } from './offer-card';
import type { ProfileService } from './profile';

export * from './employer-ledger';
export * from './ledger-checks';
export * from './offer-card';

/**
 * Deterministic per-application and per-employer insight (no model calls): the offer overview card with its skills
 * matrix, and the employer story ledger with contradiction alerts. Writes go through the existing Profile service.
 */
export function createApplicationInsightService(deps: {
  db: Db;
  jobs: JobService;
  evidence: EvidenceService;
  profile: ProfileService;
}) {
  return { ...createOfferCardOps(deps), ...createEmployerLedgerOps(deps) };
}

export type ApplicationInsightService = ReturnType<typeof createApplicationInsightService>;
