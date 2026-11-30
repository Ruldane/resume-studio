import type { AdapterOptions } from '@resume-studio/ai';
import type { Db } from '@resume-studio/db';
import type { SecretBox } from '@resume-studio/security';
import { createAuthService } from './auth';
import { createCandidateService } from './candidates';
import { createConversationService } from './conversations';
import { createCopilotService } from './copilot';
import { createDocumentService } from './documents';
import { createEvidenceService } from './evidence';
import { createJobService } from './jobs';
import { createMcpConnectionService, type McpConnectionDeps } from './mcp-connections';
import { createMcpTokenService } from './mcp-tokens';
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
export * from './conversations';
export * from './copilot';
export * from './copilot-support';
export * from './documents';
export * from './evidence';
export * from './jobs';
export * from './mcp-connections';
export * from './mcp-tokens';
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
export * from './zip';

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
    /** MCP: client transport (SDK-backed in the web app, fake in tests), local-host allowlist and test clock. */
    mcp?: Pick<McpConnectionDeps, 'client' | 'allowLocalHosts'> & { now?: () => Date };
    /** Test seam for the review's parse check (default: render the real PDF and verify its text). */
    renderParse?: RenderParse;
    /** Application copilot test seams (model factory and clock). Defaults to the runs seams. */
    copilot?: { adapterOptions?: AdapterOptions; now?: () => Date };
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
    conversations: createConversationService(db, { runs }),
    mcpTokens: createMcpTokenService(db, { now: extra.mcp?.now }),
    mcpConnections: createMcpConnectionService(db, {
      client: extra.mcp?.client,
      allowLocalHosts: extra.mcp?.allowLocalHosts,
      secretBox: extra.secretBox ? () => extra.secretBox as SecretBox : undefined,
    }),
    documents,
    evidence,
    jobs,
    providers,
    runs,
    skills,
    workflows,
    review: createReviewService({ db, documents, jobs, providers, renderParse: extra.renderParse }),
    tailor: createTailorService({ db, documents, jobs, runs, workflows }),
    copilot: createCopilotService({
      db,
      storage,
      documents,
      jobs,
      providers,
      adapterOptions: extra.copilot?.adapterOptions ?? extra.runs?.adapterOptions,
      now: extra.copilot?.now ?? extra.runs?.now,
    }),
  };
}

export type Services = ReturnType<typeof createServices>;
