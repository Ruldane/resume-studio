/**
 * Simulated hiring committee (NEXT_STEPS 21). For one application, three personas (rushed HR screener, sceptical tech
 * lead, hiring manager) read the current packet: the application's tailored resume (or the master resume when there is no
 * tailored one), the letter, the application answers, the offer's requirements and the candidate's confirmed claims. Each
 * returns a verdict (advance, hold or reject), objections that quote the packet, and what would change their mind; a final
 * call turns the three into a short debate and a synthesis.
 *
 * Advice only. A pass never edits a document, an answer or a proposal. The host verifies every quote against the part of the
 * packet it names, applies the same number and name grounding as letters and answers, drops claim ids that are not confirmed
 * claims of this candidate, and computes the committee lean itself. At most four model calls per pass; the workspace budget
 * is checked for four calls BEFORE anything starts (an external agent spends no API budget).
 *
 * Replay safety: a pass row is created first (status running) and the whole pass is one resumable operation keyed by its id.
 * The calls are sequential and positional; the result is written once, after the last call.
 */

import { createHash } from 'node:crypto';
import {
  type AdapterOptions,
  COMMITTEE_DEBATE_CONTRACT,
  COMMITTEE_PERSONA_INFO,
  COMMITTEE_PERSONAS,
  COMMITTEE_REVIEW_CONTRACT,
  CommitteeDebateOutput,
  type CommitteePersona,
  CommitteeReviewOutput,
  getOperationContract,
  ProviderError,
} from '@resume-studio/ai';
import { type Db, committeePasses as passesTable } from '@resume-studio/db';
import { DomainError, isModelTaskPending, untrustedBlock } from '@resume-studio/domain';
import { renderPlainText } from '@resume-studio/renderer';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { type Actor, requireWrite } from './actor';
import { audit } from './audit';
import type { BudgetService } from './budget';
import {
  committeeLean,
  type GuardContext,
  type GuardedDebate,
  type GuardedReview,
  guardDebate,
  guardReview,
  type PacketCorpus,
} from './committee-guards';
import type { CopilotService } from './copilot';
import type { DocumentService } from './documents';
import type { JobService } from './jobs';
import { operationKey } from './model-tasks';
import type { ProviderService } from './providers';
import { assemblePrompt } from './run-plan';

/** Calls per pass: three reviewers and one debate. The budget is checked for this many before starting. */
export const MAX_COMMITTEE_CALLS = 4;
const STALE_RUNNING_MS = 10 * 60 * 1000;
const EXTERNAL_WAIT_MS = 24 * 60 * 60 * 1000;

const SECTION_CAPS: Record<keyof PacketCorpus, number> = {
  resume: 14_000,
  letter: 6_000,
  answers: 6_000,
  offer: 8_000,
};

export const RunCommitteeInput = z.object({ providerId: z.uuid().optional() });

type Row = typeof passesTable.$inferSelect;

export interface CommitteePassView {
  id: string;
  applicationId: string;
  status: Row['status'];
  /** What was read. Never the packet text itself. */
  packet: PacketMeta | Record<string, never>;
  reviews: GuardedReview[];
  debate: (GuardedDebate & { lean: string }) | null;
  lean: string | null;
  model: string | null;
  error: string | null;
  callsPlanned: number;
  createdAt: string;
  completedAt: string | null;
}

interface PacketMeta {
  hash: string;
  resume: { documentId: string; title: string; revision: number; kind: 'tailored' | 'master'; chars: number };
  letter: { documentId: string; chars: number } | null;
  answers: number;
  requirements: number;
  claims: number;
}

export interface HiringCommitteeDeps {
  db: Db;
  jobs: JobService;
  documents: DocumentService;
  copilot: Pick<CopilotService, 'questions'>;
  providers: Pick<ProviderService, 'resolveForTask' | 'modelAdapterFor' | 'taskStore'>;
  budget: Pick<BudgetService, 'assertAvailable'>;
  adapterOptions?: AdapterOptions;
  now?: () => Date;
}

const cap = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n[truncated]` : s);
const previewOf = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : null;

export function createHiringCommitteeService(deps: HiringCommitteeDeps) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const inFlight = new Set<string>();

  // ───────────── the packet ─────────────

  async function gatherPacket(actor: Actor, applicationId: string) {
    const app = await deps.jobs.getApplication(actor, applicationId);
    const view = await deps.jobs.get(
      actor,
      app.jobId,
      app.jobSnapshotId ? { snapshotId: app.jobSnapshotId } : {},
    );
    let matches = await deps.jobs.getMatches(actor, applicationId);
    if (!matches.ran && matches.items.length > 0) {
      await deps.jobs.matchApplication(actor, applicationId);
      matches = await deps.jobs.getMatches(actor, applicationId);
    }
    const docs = await deps.documents.list(actor, { applicationId });
    let resumeRef = docs.find((d) => d.kind === 'resume');
    let resumeKind: 'tailored' | 'master' = 'tailored';
    if (!resumeRef) {
      const all = await deps.documents.list(actor, { candidateId: app.candidateId });
      resumeRef = all.find((d) => d.kind === 'resume' && d.isMaster);
      resumeKind = 'master';
    }
    if (!resumeRef)
      throw new DomainError(
        'conflict',
        'There is no resume to read yet. Create the master resume or tailor one for this application first.',
      );
    const resume = await deps.documents.get(actor, resumeRef.id);
    if (resume.content.kind !== 'resume')
      throw new DomainError('conflict', 'The resume of this application cannot be read.');
    const letterRef = docs.find((d) => d.kind === 'letter');
    const letter = letterRef ? await deps.documents.get(actor, letterRef.id) : null;

    const questions = await deps.copilot.questions.list(actor, applicationId);
    const answerLines: string[] = [];
    for (const q of questions) {
      const a = previewOf(q.answer?.value);
      if (a && q.includeInPacket !== false) answerLines.push(`Q${q.order + 1}: ${q.originalText}\nA: ${a}`);
    }
    const offer = [
      `Role: ${view.job.title}`,
      `Company: ${view.job.company}`,
      'Requirements:',
      ...matches.items.map(({ requirement }) => `- (${requirement.priority}) ${requirement.phrase}`),
      '',
      `Posting text:\n${view.snapshot.normalizedText}`,
    ].join('\n');

    const corpus: PacketCorpus = {
      resume: cap(renderPlainText(resume.content), SECTION_CAPS.resume),
      letter:
        letter && letter.content.kind === 'letter'
          ? cap(renderPlainText(letter.content), SECTION_CAPS.letter)
          : '',
      answers: cap(answerLines.join('\n\n'), SECTION_CAPS.answers),
      offer: cap(offer, SECTION_CAPS.offer),
    };
    const claims = (await deps.jobs.candidateContext(actor, applicationId, { limit: 120 })).claims;
    const claimMap = new Map(claims.map((c) => [c.id, `${c.entityLabel}: ${c.valueText}`]));
    const meta: PacketMeta = {
      hash: createHash('sha256')
        .update(
          JSON.stringify([corpus.resume, corpus.letter, corpus.answers, corpus.offer, [...claimMap.keys()]]),
        )
        .digest('hex'),
      resume: {
        documentId: resume.id,
        title: resume.title,
        revision: resume.draftRevision,
        kind: resumeKind,
        chars: corpus.resume.length,
      },
      letter: letter ? { documentId: letter.id, chars: corpus.letter.length } : null,
      answers: answerLines.length,
      requirements: matches.items.length,
      claims: claimMap.size,
    };
    return {
      app,
      corpus,
      claims: claimMap,
      meta,
      allow: [view.job.title, view.job.company, ...Object.values(COMMITTEE_PERSONA_INFO).map((p) => p.title)],
      claimLines: claims.map(
        (c) => `- [${c.id}] ${c.predicate} | ${c.entityLabel}: ${cap(c.valueText, 300)}`,
      ),
      resumeLabel:
        resumeKind === 'tailored'
          ? 'the resume tailored for this application'
          : 'the master resume (no tailored resume exists yet)',
    };
  }
  type Packet = Awaited<ReturnType<typeof gatherPacket>>;

  // ───────────── the passes ─────────────

  const toView = (r: Row): CommitteePassView => {
    const reviews = (r.verdicts ?? []) as GuardedReview[];
    const debate = (r.synthesis ?? null) as CommitteePassView['debate'];
    return {
      id: r.id,
      applicationId: r.applicationId,
      status: r.status,
      packet: (r.packet ?? {}) as CommitteePassView['packet'],
      reviews,
      debate,
      lean: debate?.lean ?? null,
      model: r.model,
      error: r.error,
      callsPlanned: r.callsPlanned,
      createdAt: r.createdAt.toISOString(),
      completedAt: r.completedAt?.toISOString() ?? null,
    };
  };

  async function loadPass(actor: Actor, id: string): Promise<Row> {
    if (!z.uuid().safeParse(id).success) throw new DomainError('not_found', 'Committee pass not found.');
    const [row] = await db
      .select()
      .from(passesTable)
      .where(and(eq(passesTable.id, id), eq(passesTable.workspaceId, actor.workspaceId)));
    if (!row) throw new DomainError('not_found', 'Committee pass not found.');
    await deps.jobs.getApplication(actor, row.applicationId); // candidate scope and ownership
    return row;
  }

  const personaRequest = (p: CommitteePersona, resumeLabel: string) =>
    `${COMMITTEE_PERSONA_INFO[p].brief}\n\nYou are the ${COMMITTEE_PERSONA_INFO[p].title}. The resume in the packet is ${resumeLabel}. Give your verdict on this application packet.`;

  const packetBlocks = (pk: Packet) => [
    untrustedBlock(
      'candidate confirmed claims',
      pk.claimLines.join('\n') || 'No confirmed claims are available.',
    ),
    untrustedBlock('offer', pk.corpus.offer),
    untrustedBlock('resume', pk.corpus.resume),
    untrustedBlock('letter', pk.corpus.letter || 'There is no letter in this packet.'),
    untrustedBlock(
      'application answers',
      pk.corpus.answers || 'There are no application answers in this packet.',
    ),
  ];

  /** The three reviews and the debate: exactly four sequential model calls, then one write. */
  async function runPass(
    actor: Actor,
    row: Row,
    target: Awaited<ReturnType<ProviderService['resolveForTask']>>,
  ) {
    const adapter = deps.providers.modelAdapterFor(target, {
      workspaceId: actor.workspaceId,
      source: 'hiring_committee',
      adapterOptions: deps.adapterOptions,
    });
    const reviewContract =
      getOperationContract(COMMITTEE_REVIEW_CONTRACT.operation) ?? COMMITTEE_REVIEW_CONTRACT;
    const debateContract =
      getOperationContract(COMMITTEE_DEBATE_CONTRACT.operation) ?? COMMITTEE_DEBATE_CONTRACT;
    try {
      await deps.providers.taskStore.runOperation(
        {
          actor,
          candidateId: row.candidateId,
          key: operationKey('committee', [row.id]),
          feature: 'hiring_committee',
          origin: { kind: 'operation', name: 'committee.run', args: { passId: row.id } },
        },
        async () => {
          const pk = await gatherPacket(actor, row.applicationId);
          const ctx: GuardContext = { corpus: pk.corpus, claims: pk.claims, allow: pk.allow };
          const reviews: GuardedReview[] = [];
          let calls = 0;
          for (const persona of COMMITTEE_PERSONAS) {
            const prompt = assemblePrompt({
              contract: reviewContract,
              request: personaRequest(persona, pk.resumeLabel),
              skills: [],
            });
            const r = await adapter.generateStructured(
              {
                system: prompt.system,
                prompt: [prompt.prompt, ...packetBlocks(pk)].join('\n\n'),
                task: {
                  contract: `${reviewContract.operation}@${reviewContract.version}`,
                  purpose: `Hiring committee: ${COMMITTEE_PERSONA_INFO[persona].title}`,
                },
              },
              CommitteeReviewOutput,
            );
            calls += r.calls;
            reviews.push(guardReview(persona, r.value, ctx));
          }
          const digest = reviews.map(
            (rv) =>
              `${COMMITTEE_PERSONA_INFO[rv.persona].title} (${rv.persona}): verdict ${rv.verdict}. ${rv.headline}\n` +
              [
                ...rv.objections.map(
                  (o) => `  objection (${o.severity}, ${o.source}): ${o.point} — quote: "${o.quote}"`,
                ),
                ...rv.wouldChangeMind.map((c) => `  would change my mind: ${c.change}`),
              ].join('\n'),
          );
          const dPrompt = assemblePrompt({
            contract: debateContract,
            request:
              'Write the committee debate and synthesis from these three verified reviews. Quote only text that is in the packet.',
            skills: [],
          });
          const d = await adapter.generateStructured(
            {
              system: dPrompt.system,
              prompt: [
                dPrompt.prompt,
                untrustedBlock('reviewer verdicts', digest.join('\n\n')),
                untrustedBlock(
                  'candidate confirmed claims',
                  pk.claimLines.join('\n') || 'No confirmed claims are available.',
                ),
              ].join('\n\n'),
              task: {
                contract: `${debateContract.operation}@${debateContract.version}`,
                purpose: debateContract.title,
              },
            },
            CommitteeDebateOutput,
          );
          calls += d.calls;
          const debate = guardDebate(d.value, ctx);
          const lean = committeeLean(reviews.map((rv) => rv.verdict));
          await db
            .update(passesTable)
            .set({
              status: 'completed',
              packet: { ...pk.meta, calls },
              verdicts: reviews,
              synthesis: { ...debate, lean },
              model: adapter.model,
              error: null,
              completedAt: now(),
              updatedAt: now(),
            })
            .where(eq(passesTable.id, row.id));
          await audit(db, actor, 'committee.run', { type: 'committee_pass', id: row.id }, 'ok', {
            lean,
            calls,
            droppedObjections: reviews.reduce((n, rv) => n + rv.dropped.objections, 0),
            droppedClaimIds: reviews.reduce((n, rv) => n + rv.dropped.claimIds, 0) + debate.dropped.claimIds,
          });
        },
      );
    } catch (e) {
      if (isModelTaskPending(e)) throw e;
      const message =
        e instanceof ProviderError || e instanceof DomainError
          ? e.message
          : 'The committee could not finish this pass.';
      await db
        .update(passesTable)
        .set({ status: 'failed', error: message.slice(0, 500), updatedAt: now() })
        .where(eq(passesTable.id, row.id));
      await audit(db, actor, 'committee.run', { type: 'committee_pass', id: row.id }, 'error', {});
      if (e instanceof ProviderError)
        throw new DomainError('provider_error', e.message, { kind: e.kind }, e.retryable);
      throw e;
    }
    return toView(await loadPass(actor, row.id));
  }

  /** Continues a stored pass. A finished pass is returned unchanged. */
  async function resume(actor: Actor, passId: string) {
    requireWrite(actor);
    const row = await loadPass(actor, passId);
    if (row.status !== 'running') return toView(row);
    const target = await deps.providers.resolveForTask(actor.workspaceId, 'review');
    inFlight.add(row.id);
    try {
      return await runPass(actor, row, target);
    } finally {
      inFlight.delete(row.id);
    }
  }

  return {
    /**
     * Starts a pass (or continues the one that is waiting for an external agent). Throws `model_task_pending` when the
     * reviewers must be answered by an external agent: the pass is stored and resumes when the tasks are answered.
     */
    async run(actor: Actor, applicationId: string, input: z.input<typeof RunCommitteeInput> = {}) {
      requireWrite(actor);
      const data = RunCommitteeInput.parse(input);
      const app = await deps.jobs.getApplication(actor, applicationId);
      const target = await deps.providers
        .resolveForTask(actor.workspaceId, 'review', data.providerId)
        .catch((e: unknown) => {
          if (e instanceof DomainError && e.code === 'unavailable')
            throw new DomainError(
              'unavailable',
              'No AI provider is configured, so the committee cannot meet. Add a provider in Settings, or route Review to your external agent in Settings > AI routing.',
            );
          throw e;
        });
      if (!target.enabled || !target.dataConsent)
        throw new DomainError(
          'policy_blocked',
          'The AI provider is disabled or data sharing is off for it. Turn it on in Settings first.',
        );

      // A pass that is waiting for the external agent is continued, never duplicated.
      const [open] = await db
        .select()
        .from(passesTable)
        .where(and(eq(passesTable.applicationId, app.id), eq(passesTable.status, 'running')))
        .orderBy(desc(passesTable.createdAt))
        .limit(1);
      if (open) {
        const age = now().getTime() - open.createdAt.getTime();
        const limit = target.kind === 'external_agent' ? EXTERNAL_WAIT_MS : STALE_RUNNING_MS;
        if (age < limit && !inFlight.has(open.id)) return resume(actor, open.id);
        if (age >= limit)
          await db
            .update(passesTable)
            .set({ status: 'failed', error: 'This pass was abandoned.', updatedAt: now() })
            .where(eq(passesTable.id, open.id));
        else throw new DomainError('conflict', 'A committee pass is already running for this application.');
      }

      // Budget first: nothing is stored or sent if the four calls do not fit (an external agent spends no API budget).
      if (target.kind === 'api') await deps.budget.assertAvailable(actor.workspaceId, MAX_COMMITTEE_CALLS);
      // Read the packet once up front so a missing resume fails before a pass is stored.
      const pk = await gatherPacket(actor, app.id);
      const [row] = await db
        .insert(passesTable)
        .values({
          workspaceId: actor.workspaceId,
          candidateId: app.candidateId,
          applicationId: app.id,
          status: 'running',
          packet: pk.meta,
          callsPlanned: MAX_COMMITTEE_CALLS,
        })
        .returning();
      await audit(db, actor, 'committee.start', { type: 'committee_pass', id: row!.id }, 'ok', {
        applicationId: app.id,
        target: target.kind,
      });
      inFlight.add(row!.id);
      try {
        return await runPass(actor, row!, target);
      } finally {
        inFlight.delete(row!.id);
      }
    },

    /** Continues a stored pass (registered as `committee.run`). A finished pass is returned unchanged. */
    resume,

    /** The waiting task was cancelled: the pass says so instead of waiting forever. */
    async cancel(actor: Actor, passId: string) {
      const row = await loadPass(actor, passId).catch(() => null);
      if (row?.status !== 'running') return;
      await db
        .update(passesTable)
        .set({ status: 'failed', error: 'The committee task was cancelled.', updatedAt: now() })
        .where(eq(passesTable.id, row.id));
    },

    /** Passes of one application, newest first. */
    async list(actor: Actor, applicationId: string) {
      const app = await deps.jobs.getApplication(actor, applicationId);
      const rows = await db
        .select()
        .from(passesTable)
        .where(and(eq(passesTable.applicationId, app.id), eq(passesTable.workspaceId, actor.workspaceId)))
        .orderBy(desc(passesTable.createdAt))
        .limit(20);
      const taskIds =
        rows[0]?.status === 'running'
          ? await deps.providers.taskStore.openTaskIds(
              actor.workspaceId,
              operationKey('committee', [rows[0].id]),
            )
          : [];
      return { items: rows.map(toView), pendingTaskIds: taskIds };
    },

    async get(actor: Actor, passId: string) {
      return toView(await loadPass(actor, passId));
    },
  };
}

export type HiringCommitteeService = ReturnType<typeof createHiringCommitteeService>;
