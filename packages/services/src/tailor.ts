/**
 * Tailoring entry point (M4): fork the candidate master into the application's own resume, then start the seeded
 * "tailor resume" workflow on it. The run can only ever create PENDING proposals on that document; the user decides
 * what is applied. Without a configured provider the document is still created and no run is started.
 */
import type { Db } from '@resume-studio/db';
import { AnyDocument, DomainError } from '@resume-studio/domain';
import { z } from 'zod';
import { type Actor, requireWrite, requireWriteOrScope } from './actor';
import type { DocumentService } from './documents';
import type { JobService } from './jobs';
import type { RunService } from './runs';
import type { WorkflowService } from './workflows';

export const TAILOR_MODES = [
  'conservative',
  'optimized',
  'comprehensive',
  'technical',
  'executive',
  'academic',
] as const;
export type TailorMode = (typeof TAILOR_MODES)[number];

export const TailorInput = z.object({
  mode: z.enum(TAILOR_MODES).default('comprehensive'),
  /** A preference, never a truncation rule (SPEC §11.2). */
  pagePreference: z.number().int().min(1).max(8).default(2),
  /** `thorough` also runs the optional recruiter, technical and completeness model reviews. */
  reviewDepth: z.enum(['standard', 'thorough']).default('standard'),
});
export type TailorInput = z.input<typeof TailorInput>;

export interface TailorResult {
  documentId: string;
  runId: string | null;
  reason?: 'no_provider';
}

const MODE_GUIDANCE: Record<TailorMode, string> = {
  conservative: 'minimal structural edits; keep the existing wording wherever it is already accurate',
  optimized:
    'position the existing material for this job; reorder and rephrase, add only what is clearly supported',
  comprehensive:
    'add substantiated evidence the resume does not show yet (projects, tools, outcomes) and keep all relevant detail',
  technical:
    'deepen the technical detail: architecture, tooling, testing, deployment and outcomes that are supported',
  executive:
    'lead with scope, leadership and outcomes that are supported; keep technical depth where it matters',
  academic: 'keep full academic detail (publications, research, teaching); length is not restricted',
};

export interface TailorDeps {
  db: Db;
  documents: DocumentService;
  jobs: JobService;
  runs: RunService;
  workflows: Pick<WorkflowService, 'ensureDefaultWorkflow'>;
}

export function createTailorService(deps: TailorDeps) {
  type App = Awaited<ReturnType<JobService['getApplication']>>;
  type JobView = Awaited<ReturnType<JobService['get']>>;

  /** The application's own resume: the existing one, else a fork of the candidate master (same content, ledger base). */
  async function forkResume(actor: Actor, app: App, job: JobView) {
    const existing = (await deps.documents.list(actor, { applicationId: app.id })).find(
      (d) => d.kind === 'resume',
    );
    if (existing) return { documentId: existing.id, created: false };
    const master = await deps.documents.findMaster(actor, app.candidateId);
    if (!master) throw new DomainError('validation_failed', 'Create a master resume before tailoring.');
    const title = `${job.job.title}${job.job.company ? ` at ${job.job.company}` : ''}`.slice(0, 160);
    const created = await deps.documents.create(actor, {
      candidateId: app.candidateId,
      applicationId: app.id,
      kind: 'resume',
      title,
      isMaster: false,
      content: AnyDocument.parse(master.draft),
      baseDocumentId: master.id,
    });
    return { documentId: created.id, created: true };
  }

  return {
    /** Creates (or returns) the application's tailored copy of the master resume. No model run is started. */
    async ensureApplicationResume(actor: Actor, applicationId: string) {
      requireWriteOrScope(actor, 'applications:write');
      const app = await deps.jobs.getApplication(actor, applicationId);
      const job = await deps.jobs.get(
        actor,
        app.jobId,
        app.jobSnapshotId ? { snapshotId: app.jobSnapshotId } : {},
      );
      return forkResume(actor, app, job);
    },

    async tailor(actor: Actor, applicationId: string, input: TailorInput = {}): Promise<TailorResult> {
      requireWrite(actor);
      const data = TailorInput.parse(input);
      // Scope check first: another candidate's or workspace's application is a 404.
      const app = await deps.jobs.getApplication(actor, applicationId);
      const job = await deps.jobs.get(
        actor,
        app.jobId,
        app.jobSnapshotId ? { snapshotId: app.jobSnapshotId } : {},
      );

      const { documentId } = await forkResume(actor, app, job);

      // Idempotent: makes the evidence grades the draft and the review rely on available.
      await deps.jobs.matchApplication(actor, app.id);

      const wf = await deps.workflows.ensureDefaultWorkflow(actor.workspaceId);
      if (!wf.versionId) throw new DomainError('unavailable', 'The tailoring workflow is not available.');
      const request = [
        `Tailor this resume for the role "${job.job.title}"${job.job.company ? ` at ${job.job.company}` : ''}.`,
        `Mode: ${data.mode} (${MODE_GUIDANCE[data.mode]}).`,
        `Page preference: ${data.pagePreference} page${data.pagePreference === 1 ? '' : 's'}. This is a preference, not a limit: never remove relevant detail to fit it.`,
        'Use only confirmed evidence, keep actual titles and chronology, and propose changes only; the user decides what is applied.',
      ].join('\n');
      try {
        const run = await deps.runs.create(actor, {
          candidateId: app.candidateId,
          workflowVersionId: wf.versionId,
          applicationId: app.id,
          documentId,
          request,
          reviewDepth: data.reviewDepth,
        });
        return { documentId, runId: run.id };
      } catch (e) {
        if (e instanceof DomainError && e.code === 'unavailable')
          return { documentId, runId: null, reason: 'no_provider' };
        throw e;
      }
    },
  };
}

export type TailorService = ReturnType<typeof createTailorService>;
