import { type AdapterOptions, createTranscriberFromEnv, type Transcriber } from '@resume-studio/ai';
import type { Db } from '@resume-studio/db';
import type { SecretBox } from '@resume-studio/security';
import { createAdvisorService } from './advisor';
import { createApplicationInsightService } from './application-insight';
import { createAuthService } from './auth';
import { createBudgetService } from './budget';
import { createCandidateService } from './candidates';
import { createCareerService } from './career';
import { createConversationService } from './conversations';
import { createCopilotService } from './copilot';
import { createDesignService } from './design';
import { createDocumentService } from './documents';
import { createEvidenceService, type EvidenceDeps } from './evidence';
import { createHiringCommitteeService } from './hiring-committee';
import { createInterviewSessionService } from './interview-sessions';
import { createInterviewsService } from './interviews';
import { createJobService } from './jobs';
import { createMcpConnectionService, type McpConnectionDeps } from './mcp-connections';
import { createMcpTokenService } from './mcp-tokens';
import { registerModelTaskOperations } from './model-task-registry';
import { createModelTaskService } from './model-tasks';
import { createOverviewService } from './overview';
import { createPacketExtrasService } from './packet-extras';
import { createPrivacyService } from './privacy';
import { createProfileService } from './profile';
import { createProfileDocumentService } from './profile-documents';
import { createProofProjectService } from './proof-projects';
import { createProviderService, type ProviderDeps } from './providers';
import { createQuestionImportService } from './question-import';
import { createRadarService } from './radar';
import { createResultsService } from './results';
import { createReviewService, type RenderParse } from './review';
import { createRunDataSources, createRunService, type RunServiceDeps } from './runs';
import { createSkillAi, createSkillBuilder } from './skill-ai';
import { asRunSkillSource, createSkillService } from './skills';
import { createLocalStorage, type ObjectStorage } from './storage';
import { createTailorService } from './tailor';
import { createTremplinService, type TremplinClientPort } from './tremplin';
import { createVoiceService } from './voice';
import { createWorkflowService } from './workflows';

// Log-safe error text for apps that do not depend on the security package directly (worker).
export { safeErrorMessage } from '@resume-studio/security';
export * from './actor';
export * from './advisor';
export * from './advisor-context';
export * from './application-insight';
export * from './audit';
export * from './auth';
export * from './budget';
export * from './candidates';
export * from './career';
export * from './committee-guards';
export * from './context-guards';
export * from './conversations';
export * from './copilot';
export * from './copilot-support';
export * from './design';
export * from './documents';
export * from './evidence';
export * from './evidence-tremplin';
export * from './hiring-committee';
export * from './interview-guards';
export * from './interview-sessions';
export * from './interviews';
export * from './jobs';
export * from './mcp-connections';
export * from './mcp-tokens';
export * from './model-routing';
export * from './model-tasks';
export * from './overview';
export * from './packet-extras';
export * from './privacy';
export * from './profile';
export * from './profile-documents';
export * from './profile-facts';
export * from './proof-guards';
export * from './proof-projects';
export * from './provider-fetch';
export * from './providers';
export * from './question-import';
export * from './radar';
export * from './rematch';
export * from './results';
export * from './review';
export * from './review-core';
export * from './run-tools';
export * from './runs';
export * from './seed-skills';
export * from './skill-ai';
export * from './skills';
export * from './storage';
export * from './tailor';
export * from './tremplin';
export * from './voice';
export * from './workflows';
export * from './zip';

export interface ServiceEnv {
  demoMode: boolean;
  bootstrapToken?: string;
  /** "Create an account" on the sign-in page. Default on (local installs); set ALLOW_SIGNUP=false to close it. */
  allowSignup?: boolean;
  storagePath: string;
}

export function envFromProcess(): ServiceEnv {
  return {
    demoMode: (process.env.DEMO_MODE ?? 'true') === 'true',
    bootstrapToken: process.env.BOOTSTRAP_TOKEN || undefined,
    allowSignup: (process.env.ALLOW_SIGNUP ?? 'true') !== 'false',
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
    /** Spoken interview: speech-to-text adapter (default from TRANSCRIBER_* env) and model test seam. */
    voice?: { transcriber?: Transcriber; adapterOptions?: AdapterOptions; now?: () => Date };
    /** Application copilot test seams (model factory and clock). Defaults to the runs seams. */
    copilot?: { adapterOptions?: AdapterOptions; now?: () => Date };
    /** Tremplin: transport (node:http based in the web app, fake in tests) and the host:port allowlist override. */
    tremplin?: { client?: TremplinClientPort; allowedHosts?: string; now?: () => Date };
    /** Evidence test seams: the SSRF-safe fetcher used for GitHub and context-document URLs, and an extractor. */
    evidence?: EvidenceDeps;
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
  const documents = createDocumentService(db, storage);
  const evidence = createEvidenceService(db, storage, extra.evidence);
  const jobs = createJobService(db);
  const providers = createProviderService(db, {
    now: extra.runs?.now,
    ...extra.providers,
    secretBox: extra.secretBox ? () => extra.secretBox as SecretBox : extra.providers?.secretBox,
  });
  // AI skill evaluation uses the workspace default provider (unavailable, never passed, when none is usable).
  const skillAi = createSkillAi({
    providers,
    adapterOptions: extra.runs?.adapterOptions,
  });
  const skills = createSkillService(db, { aiEvaluation: skillAi.evaluate });
  const skillBuilder = createSkillBuilder({ ai: skillAi, skills });
  const mcpConnections = createMcpConnectionService(db, {
    client: extra.mcp?.client,
    allowLocalHosts: extra.mcp?.allowLocalHosts,
    secretBox: extra.secretBox ? () => extra.secretBox as SecretBox : undefined,
  });
  const runs = createRunService(db, {
    // External MCP read tools reach run `tool` steps only through the broker (consent re-checked per call).
    mcpTools: (actor, candidateId) => mcpConnections.brokerTools(actor, candidateId),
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
  const workflows = createWorkflowService(db, skills, {
    grantedPermissions: extra.runs?.grantedPermissions,
    externalTools: (actor) => mcpConnections.brokerTools(actor, ''),
  });
  const copilot = createCopilotService({
    db,
    storage,
    documents,
    jobs,
    providers,
    adapterOptions: extra.copilot?.adapterOptions ?? extra.runs?.adapterOptions,
    now: extra.copilot?.now ?? extra.runs?.now,
  });
  const conversations = createConversationService(db, { runs });
  const adapterOptions = extra.copilot?.adapterOptions ?? extra.runs?.adapterOptions;
  const profile = createProfileService(db);
  const radar = createRadarService({ db, jobs });
  const applicationInsight = createApplicationInsightService({ db, jobs, evidence, profile });
  const services = {
    db,
    storage,
    env,
    auth: createAuthService(db, env),
    // External-agent execution (ADR-0011): routing settings and the model tasks agents fulfil over MCP.
    modelRouting: providers.routing,
    modelTasks: createModelTaskService({ db, store: providers.taskStore, runs }),
    budget: createBudgetService(db, { now: extra.runs?.now }),
    privacy: createPrivacyService({ db, storage, now: extra.runs?.now }),
    candidates: createCandidateService(db),
    profile,
    overview: createOverviewService({ db, profile, radar }),
    results: createResultsService({ db }),
    interviews: createInterviewsService({ db, jobs }),
    applicationInsight,
    tremplin: createTremplinService({
      db,
      evidence,
      jobs,
      insight: applicationInsight,
      client: extra.tremplin?.client,
      allowedHosts: extra.tremplin?.allowedHosts,
      secretBox: extra.secretBox ? () => extra.secretBox as SecretBox : undefined,
      now: extra.tremplin?.now ?? extra.runs?.now,
    }),
    conversations,
    mcpTokens: createMcpTokenService(db, { now: extra.mcp?.now }),
    mcpConnections,
    documents,
    evidence,
    jobs,
    providers,
    runs,
    skills,
    skillBuilder,
    workflows,
    review: createReviewService({ db, documents, jobs, providers, renderParse: extra.renderParse }),
    tailor: createTailorService({ db, documents, jobs, runs, workflows }),
    copilot,
    design: createDesignService({ db, storage, documents }),
    advisor: createAdvisorService({
      db,
      skills: asRunSkillSource(skills),
      conversations,
      jobs,
      evidence,
      documents,
      copilot,
      providers,
      adapterOptions,
    }),
    career: createCareerService({
      db,
      skills: asRunSkillSource(skills),
      jobs,
      providers,
      adapterOptions: extra.copilot?.adapterOptions ?? extra.runs?.adapterOptions,
      now: extra.copilot?.now ?? extra.runs?.now,
    }),
    radar,
    interviewSessions: createInterviewSessionService({
      db,
      jobs,
      evidence,
      documents,
      copilot,
      providers,
      adapterOptions,
      now: extra.copilot?.now ?? extra.runs?.now,
    }),
    voice: createVoiceService({
      db,
      storage,
      transcriber: extra.voice?.transcriber ?? createTranscriberFromEnv(),
      providers,
      adapterOptions:
        extra.voice?.adapterOptions ?? extra.copilot?.adapterOptions ?? extra.runs?.adapterOptions,
      now: extra.voice?.now ?? extra.runs?.now,
    }),
    packetExtras: createPacketExtrasService({ db, jobs, documents, copilot }),
    profileDocuments: createProfileDocumentService({
      db,
      evidence,
      jobs,
      documents,
      providers,
      storage,
      adapterOptions,
      now: extra.runs?.now,
    }),
    proofProjects: createProofProjectService({
      db,
      jobs,
      evidence,
      documents,
      providers,
      adapterOptions,
      now: extra.runs?.now,
    }),
    hiringCommittee: createHiringCommitteeService({
      db,
      jobs,
      documents,
      copilot,
      providers,
      budget: createBudgetService(db, { now: extra.runs?.now }),
      adapterOptions,
      now: extra.runs?.now,
    }),
    questionImport: createQuestionImportService({
      db,
      jobs,
      providers,
      copilot,
      adapterOptions: extra.copilot?.adapterOptions ?? extra.runs?.adapterOptions,
    }),
  };
  registerModelTaskOperations(services);
  return services;
}

export type Services = ReturnType<typeof createServices>;
