/**
 * Persistent Career Copilot chat (SPEC §8.2). A conversation belongs to one candidate (optionally one application);
 * each user message starts a durable run that sees only that candidate's context. Replies are stored when the run
 * settles, so history survives disconnects and a missing provider never blocks reading. The chat itself never writes
 * evidence or documents: edits can only arrive as pending proposals created by runs.
 */
import { getOperationContract } from '@resume-studio/ai';
import { applications, conversations, type Db, type DbOrTx, messages } from '@resume-studio/db';
import { DomainError } from '@resume-studio/domain';
import { redactSecrets } from '@resume-studio/security';
import { and, asc, desc, eq, gt, lt, max } from 'drizzle-orm';
import { z } from 'zod';
import { type Actor, candidateInScope, requireWrite } from './actor';
import { audit } from './audit';
import { loadCandidate } from './candidates';
import type { RunService } from './runs';

export const MAX_MESSAGE_CHARS = 4_000;
const HISTORY_TURNS = 6;
const HISTORY_CHARS = 3_000;
const DEFAULT_TITLE = 'New conversation';
/** Title of the conversation the offer advisor owns for an application (one per application). */
export const ADVISOR_TITLE = 'Offer advisor';

export const ConversationInput = z.object({
  candidateId: z.uuid(),
  applicationId: z.uuid().optional(),
  title: z.string().trim().min(1).max(120).optional(),
});

export const ConversationPatch = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  archived: z.boolean().optional(),
});

export const MessageInput = z.object({
  content: z.string().trim().min(1).max(MAX_MESSAGE_CHARS),
  documentId: z.uuid().optional(),
  providerId: z.uuid().optional(),
});

/** Slash shortcuts map to existing operation contracts; anything else is plain free text. */
export const SLASH_OPERATIONS: Record<string, { operation: string; label: string } | null> = {
  '/analyze': { operation: 'fit_review', label: 'Fit review' },
  '/resume': { operation: 'resume_strategy', label: 'Resume strategy' },
  '/review': { operation: 'hr_review', label: 'Resume review' },
  '/questions': { operation: 'candidate_questions', label: 'Candidate questions' },
  '/edit': { operation: 'propose_edits', label: 'Propose document edits' },
  '/letter': null,
  '/design': null,
  '/skills': null,
};

export type MessageContent = {
  text: string;
  kind?: 'notice' | 'run_error' | 'reply';
  code?: string;
  operation?: string;
  documentId?: string;
  proposalIds?: string[];
  /** Offer advisor replies: answer drafts the host saved (or refused) for this reply. */
  answerDrafts?: Array<{
    questionId: string;
    position: number;
    outcome: 'saved' | 'sensitive' | 'kept_existing' | 'unknown_question';
    status?: string;
    valid?: boolean;
    errors?: string[];
  }>;
  advisorNotes?: string[];
  followUpQuestions?: string[];
};

export interface MessageView {
  id: string;
  seq: number;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: MessageContent;
  runId: string | null;
  provider: string | null;
  createdAt: Date;
}

type ConvRow = typeof conversations.$inferSelect;
type MsgRow = typeof messages.$inferSelect;

const toMessage = (m: MsgRow): MessageView => ({
  id: m.id,
  seq: m.seq,
  role: m.role,
  content: (m.content ?? { text: '' }) as MessageContent,
  runId: m.runId,
  provider: m.provider,
  createdAt: m.createdAt,
});

const ACTIVE_STATES = new Set([
  'queued',
  'running',
  'awaiting_input',
  'awaiting_approval',
  'cancel_requested',
]);

function formatOutput(output: unknown): string {
  if (output && typeof output === 'object' && typeof (output as { text?: unknown }).text === 'string') {
    return (output as { text: string }).text;
  }
  return `\`\`\`json\n${JSON.stringify(output ?? {}, null, 2)}\n\`\`\``;
}

export function createConversationService(db: Db, deps: { runs: RunService }) {
  async function load(actor: Actor, id: string, q: DbOrTx = db): Promise<ConvRow> {
    if (!z.uuid().safeParse(id).success) throw new DomainError('not_found', 'Conversation not found.');
    const [row] = await q
      .select()
      .from(conversations)
      .where(and(eq(conversations.id, id), eq(conversations.workspaceId, actor.workspaceId)));
    if (!row || !candidateInScope(actor, row.candidateId)) {
      throw new DomainError('not_found', 'Conversation not found.');
    }
    return row;
  }

  /** Appends one message; the conversation row lock serializes seq allocation across concurrent callers. */
  async function append(
    conv: ConvRow,
    role: MsgRow['role'],
    content: MessageContent,
    extra: { runId?: string | null; provider?: string | null; onlyIfNoRunReply?: boolean } = {},
  ): Promise<MsgRow | null> {
    return db.transaction(async (tx) => {
      await tx
        .select({ id: conversations.id })
        .from(conversations)
        .where(eq(conversations.id, conv.id))
        .for('update');
      if (extra.onlyIfNoRunReply && extra.runId) {
        const existing = await tx
          .select({ id: messages.id, role: messages.role })
          .from(messages)
          .where(and(eq(messages.conversationId, conv.id), eq(messages.runId, extra.runId)));
        if (existing.some((m) => m.role !== 'user')) return null;
      }
      const [{ m } = { m: 0 }] = await tx
        .select({ m: max(messages.seq) })
        .from(messages)
        .where(eq(messages.conversationId, conv.id));
      const [row] = await tx
        .insert(messages)
        .values({
          workspaceId: conv.workspaceId,
          candidateId: conv.candidateId,
          conversationId: conv.id,
          seq: (m ?? 0) + 1,
          role,
          content,
          runId: extra.runId ?? null,
          provider: extra.provider ?? null,
        })
        .returning();
      await tx.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, conv.id));
      return row!;
    });
  }

  /** Stores the reply of every finished run that has none yet; returns the run still in flight, if any. */
  async function settle(actor: Actor, conv: ConvRow): Promise<{ runId: string; state: string } | null> {
    const rows = await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, conv.id))
      .orderBy(asc(messages.seq));
    const answered = new Set(rows.filter((m) => m.role !== 'user' && m.runId).map((m) => m.runId));
    let pending: { runId: string; state: string } | null = null;
    for (const m of rows) {
      if (m.role !== 'user' || !m.runId || answered.has(m.runId)) continue;
      let detail: Awaited<ReturnType<RunService['get']>> | null = null;
      try {
        detail = await deps.runs.get(actor, m.runId, { limit: 1000 });
      } catch {
        detail = null;
      }
      if (!detail) {
        await append(
          conv,
          'system',
          {
            kind: 'run_error',
            code: 'run_missing',
            text: 'The run for this message is no longer available.',
          },
          { runId: m.runId, onlyIfNoRunReply: true },
        );
        continue;
      }
      const { run, steps, events } = detail;
      if (ACTIVE_STATES.has(run.state)) {
        pending = { runId: run.id, state: run.state };
        continue;
      }
      const provider = run.provider ? `${run.provider.label} · ${run.provider.model}` : null;
      if (run.state === 'completed') {
        const last = [...steps].reverse().find((s) => s.state === 'completed' && s.output != null);
        const proposalIds = events
          .filter((e) => e.type === 'proposal.created')
          .map((e) => String((e.payload as { proposalId?: unknown }).proposalId ?? ''))
          .filter(Boolean);
        await append(
          conv,
          'assistant',
          {
            kind: 'reply',
            operation: run.kind,
            ...(run.documentId && { documentId: run.documentId }),
            text: redactSecrets(formatOutput(last?.output)).slice(0, 20_000),
            ...(proposalIds.length > 0 && { proposalIds }),
          },
          { runId: run.id, provider, onlyIfNoRunReply: true },
        );
      } else {
        await append(
          conv,
          'system',
          {
            kind: 'run_error',
            code: run.error?.code ?? run.state,
            text:
              run.error?.message ??
              (run.state === 'cancelled' ? 'This run was cancelled.' : 'This run failed.'),
          },
          { runId: run.id, provider, onlyIfNoRunReply: true },
        );
      }
    }
    return pending;
  }

  function recentHistory(rows: MsgRow[]): string {
    const turns = rows
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .slice(-HISTORY_TURNS)
      .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${(m.content as MessageContent).text ?? ''}`);
    const joined = turns.join('\n\n');
    return joined.length > HISTORY_CHARS ? joined.slice(-HISTORY_CHARS) : joined;
  }

  return {
    async create(actor: Actor, input: z.input<typeof ConversationInput>) {
      requireWrite(actor);
      const data = ConversationInput.parse(input);
      const candidate = await loadCandidate(db, actor, data.candidateId);
      if (data.applicationId) {
        const [app] = await db
          .select({ id: applications.id })
          .from(applications)
          .where(and(eq(applications.id, data.applicationId), eq(applications.candidateId, candidate.id)));
        if (!app) throw new DomainError('not_found', 'Application not found.');
      }
      const [row] = await db
        .insert(conversations)
        .values({
          workspaceId: actor.workspaceId,
          candidateId: candidate.id,
          applicationId: data.applicationId ?? null,
          title: data.title ?? DEFAULT_TITLE,
        })
        .returning();
      await audit(db, actor, 'conversation.create', { type: 'conversation', id: row!.id });
      return row!;
    },

    /** The application's offer-advisor conversation: reused when it exists, created on first use. */
    async forApplication(actor: Actor, applicationId: string) {
      requireWrite(actor);
      if (!z.uuid().safeParse(applicationId).success)
        throw new DomainError('not_found', 'Application not found.');
      const [app] = await db
        .select({ id: applications.id, candidateId: applications.candidateId })
        .from(applications)
        .where(and(eq(applications.id, applicationId), eq(applications.workspaceId, actor.workspaceId)));
      if (!app || !candidateInScope(actor, app.candidateId))
        throw new DomainError('not_found', 'Application not found.');
      const [existing] = await db
        .select()
        .from(conversations)
        .where(
          and(
            eq(conversations.workspaceId, actor.workspaceId),
            eq(conversations.candidateId, app.candidateId),
            eq(conversations.applicationId, app.id),
            eq(conversations.title, ADVISOR_TITLE),
            eq(conversations.archived, false),
          ),
        )
        .orderBy(asc(conversations.createdAt))
        .limit(1);
      if (existing) return existing;
      const [row] = await db
        .insert(conversations)
        .values({
          workspaceId: actor.workspaceId,
          candidateId: app.candidateId,
          applicationId: app.id,
          title: ADVISOR_TITLE,
        })
        .returning();
      await audit(db, actor, 'conversation.create', { type: 'conversation', id: row!.id });
      return row!;
    },

    /** Appends a message to a conversation the actor can write to (used by the offer advisor, which has no run). */
    async appendMessage(
      actor: Actor,
      id: string,
      role: MsgRow['role'],
      content: MessageContent,
      extra: { provider?: string | null } = {},
    ) {
      requireWrite(actor);
      const conv = await load(actor, id);
      return toMessage((await append(conv, role, content, extra))!);
    },

    /** One message of the conversation (null when it does not belong to it). */
    async message(actor: Actor, id: string, messageId: string): Promise<MessageView | null> {
      const conv = await load(actor, id);
      const [row] = await db
        .select()
        .from(messages)
        .where(and(eq(messages.conversationId, conv.id), eq(messages.id, messageId)));
      return row ? toMessage(row) : null;
    },

    /** The message right after `seq` when it is not a user message (the reply to it), else null. */
    async replyAfter(actor: Actor, id: string, seq: number): Promise<MessageView | null> {
      const conv = await load(actor, id);
      const [row] = await db
        .select()
        .from(messages)
        .where(and(eq(messages.conversationId, conv.id), gt(messages.seq, seq)))
        .orderBy(asc(messages.seq))
        .limit(1);
      return row && row.role !== 'user' ? toMessage(row) : null;
    },

    /** The most recent user/assistant turns as plain text, for prompt context. */
    async recentTurns(actor: Actor, id: string, opts: { beforeSeq?: number } = {}) {
      const conv = await load(actor, id);
      const rows = await db
        .select()
        .from(messages)
        .where(
          and(
            eq(messages.conversationId, conv.id),
            // Replays of a waiting reply see the history exactly as it was when the message was sent.
            opts.beforeSeq !== undefined ? lt(messages.seq, opts.beforeSeq) : undefined,
          ),
        )
        .orderBy(asc(messages.seq));
      return recentHistory(rows);
    },

    async list(actor: Actor, opts: { candidateId: string; applicationId?: string; archived?: boolean }) {
      await loadCandidate(db, actor, opts.candidateId);
      const rows = await db
        .select()
        .from(conversations)
        .where(
          and(
            eq(conversations.workspaceId, actor.workspaceId),
            eq(conversations.candidateId, opts.candidateId),
            eq(conversations.archived, opts.archived ?? false),
            opts.applicationId ? eq(conversations.applicationId, opts.applicationId) : undefined,
          ),
        )
        .orderBy(desc(conversations.updatedAt))
        .limit(100);
      return rows;
    },

    /** The conversation, its messages and the run still in flight (settling finished runs first). */
    async get(actor: Actor, id: string) {
      const conv = await load(actor, id);
      const pending = await settle(actor, conv);
      const rows = await db
        .select()
        .from(messages)
        .where(eq(messages.conversationId, id))
        .orderBy(asc(messages.seq));
      return { conversation: await load(actor, id), messages: rows.map(toMessage), pending };
    },

    async update(actor: Actor, id: string, input: z.input<typeof ConversationPatch>) {
      requireWrite(actor);
      const data = ConversationPatch.parse(input);
      const conv = await load(actor, id);
      const [row] = await db
        .update(conversations)
        .set({
          ...(data.title !== undefined && { title: data.title }),
          ...(data.archived !== undefined && { archived: data.archived }),
          updatedAt: new Date(),
        })
        .where(eq(conversations.id, conv.id))
        .returning();
      return row!;
    },

    /** Stores the user's message and starts a run for it. Never throws for a missing provider: the chat stays usable. */
    async postMessage(actor: Actor, id: string, input: z.input<typeof MessageInput>) {
      requireWrite(actor);
      const data = MessageInput.parse(input);
      const conv = await load(actor, id);
      if (conv.archived) throw new DomainError('conflict', 'This conversation is archived.');
      const pending = await settle(actor, conv);
      if (pending) {
        throw new DomainError(
          'conflict',
          'Wait for the current reply before sending another message.',
          pending,
        );
      }

      const userMsg = (await append(conv, 'user', { text: data.content }))!;
      const notice = async (code: string, text: string) => {
        const m = await append(conv, 'system', { kind: 'notice', code, text });
        return { message: toMessage(userMsg), notice: toMessage(m!), run: null };
      };

      // Slash shortcut -> operation contract (host-validated), otherwise free text.
      let operation = 'free_text';
      let request = data.content;
      const slash = /^(\/[a-z]+)(?:\s+([\s\S]*))?$/.exec(data.content);
      if (slash && slash[1]! in SLASH_OPERATIONS) {
        const mapped = SLASH_OPERATIONS[slash[1]!];
        if (!mapped) {
          return notice(
            'shortcut_unavailable',
            `${slash[1]} runs from the application workbench and is not available in chat yet.`,
          );
        }
        const contract = getOperationContract(mapped.operation);
        if (!contract) return notice('shortcut_unavailable', `${slash[1]} is not available in this release.`);
        if (contract.needsApplication && !conv.applicationId) {
          return notice(
            'needs_application',
            `${slash[1]} needs an application. Open a conversation from an application to use it.`,
          );
        }
        if (contract.needsDocument && !data.documentId) {
          return notice('needs_document', `${slash[1]} needs a document. Select one before sending.`);
        }
        operation = mapped.operation;
        request = slash[2]?.trim() || `Run: ${mapped.label}`;
      }

      const prior = await db
        .select()
        .from(messages)
        .where(eq(messages.conversationId, conv.id))
        .orderBy(asc(messages.seq));
      const history = recentHistory(prior.filter((m) => m.id !== userMsg.id));
      const fullRequest = (
        history
          ? `Earlier in this conversation (context only):\n${history}\n\nCurrent task: ${request}`
          : request
      ).slice(0, 8_000);

      try {
        const run = await deps.runs.create(actor, {
          candidateId: conv.candidateId,
          operation,
          request: fullRequest,
          ...(conv.applicationId && { applicationId: conv.applicationId }),
          ...(data.documentId && { documentId: data.documentId }),
          ...(data.providerId && { providerId: data.providerId }),
        });
        await db.update(messages).set({ runId: run.id }).where(eq(messages.id, userMsg.id));
        if (conv.title === DEFAULT_TITLE) {
          await db
            .update(conversations)
            .set({ title: data.content.slice(0, 60) })
            .where(eq(conversations.id, conv.id));
        }
        return {
          message: { ...toMessage(userMsg), runId: run.id },
          notice: null,
          run: { id: run.id, state: run.state },
        };
      } catch (e) {
        if (e instanceof DomainError || (e instanceof Error && e.name === 'DomainError')) {
          const code = (e as DomainError).code;
          const text =
            code === 'unavailable'
              ? 'No AI provider is configured, so the copilot cannot reply. You can still read this history; add a provider in Settings, or connect an external agent through MCP.'
              : (e as DomainError).message;
          return notice(code === 'unavailable' ? 'no_provider' : code, text);
        }
        throw e;
      }
    },
  };
}

export type ConversationService = ReturnType<typeof createConversationService>;
