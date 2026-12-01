'use client';

import { Info, LoaderCircle, MessageSquarePlus, SendHorizontal, Square } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { EmptyState, InlineError, Note } from '@/ui/feedback';

export interface ChatMessage {
  id: string;
  seq: number;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: {
    text: string;
    kind?: 'notice' | 'run_error' | 'reply';
    code?: string;
    operation?: string;
    documentId?: string;
    proposalIds?: string[];
  };
  runId: string | null;
  provider: string | null;
  createdAt: string;
}

export interface ChatData {
  candidate: { id: string; name: string };
  conversations: Array<{ id: string; title: string; applicationId: string | null; updatedAt: string }>;
  applications: Array<{ id: string; label: string }>;
  documents: Array<{ id: string; title: string; kind: string; applicationId: string | null }>;
  providerReady: boolean;
  canWrite: boolean;
  active: {
    id: string;
    title: string;
    applicationId: string | null;
    archived: boolean;
    messages: ChatMessage[];
    pending: { runId: string; state: string } | null;
  } | null;
}

const SHORTCUTS = [
  { cmd: '/analyze', hint: 'Fit review of the job against evidence (needs an application)' },
  { cmd: '/review', hint: 'Review a document (select one)' },
  { cmd: '/edit', hint: 'Propose edits to a document (select one)' },
  { cmd: '/questions', hint: 'Questions to fill gaps in the evidence' },
];

const STATE_LABEL: Record<string, string> = {
  queued: 'Queued for a worker',
  running: 'Working',
  awaiting_input: 'Waiting for your input',
  awaiting_model: 'Waiting for your external agent (Claude Code or Codex)',
  awaiting_approval: 'Waiting for your approval',
  cancel_requested: 'Cancelling',
};

const ROLE_LABEL = { user: 'You', assistant: 'Copilot', system: 'Notice', tool: 'Tool' } as const;
const time = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

function Message({ m }: { m: ChatMessage }) {
  const isNotice = m.role === 'system';
  const isError = m.content.kind === 'run_error';
  return (
    <li className="thread-node py-3" data-active={m.role === 'assistant'}>
      <p className="eyebrow flex flex-wrap items-center gap-x-2">
        <span>{ROLE_LABEL[m.role]}</span>
        <span className="numeral normal-case tracking-normal">{time(m.createdAt)}</span>
        {m.provider && <span className="normal-case tracking-normal">· {m.provider}</span>}
      </p>
      <div
        className={`mt-1 max-w-[72ch] whitespace-pre-wrap break-words text-[15px] leading-6 ${
          m.role === 'assistant' ? 'font-display text-[17px] leading-7' : ''
        } ${isNotice ? (isError ? 'text-danger' : 'text-muted') : ''}`}
      >
        {isNotice && <Info size={14} className="mr-1.5 inline align-[-2px]" aria-hidden />}
        {m.content.text}
      </div>
      {m.content.proposalIds && m.content.proposalIds.length > 0 && (
        <p className="mt-2 text-sm">
          <span className="stamp stamp-copper">
            {m.content.proposalIds.length} pending proposal{m.content.proposalIds.length > 1 ? 's' : ''}
          </span>{' '}
          {m.content.documentId ? (
            <Link href={`/documents/${m.content.documentId}`} className="underline">
              Review in the document workbench
            </Link>
          ) : (
            <span className="text-muted">Review in the document workbench.</span>
          )}
          <span className="block text-xs text-muted">Nothing changes until you accept it there.</span>
        </p>
      )}
      {m.runId && m.role !== 'user' && (
        <p className="mt-1 text-xs">
          <Link href={`/runs/${m.runId}`} className="text-muted underline">
            View run trace
          </Link>
        </p>
      )}
    </li>
  );
}

export function CopilotChat({ data }: { data: ChatData }) {
  const router = useRouter();
  const { candidate, active } = data;
  const [messages, setMessages] = useState<ChatMessage[]>(active?.messages ?? []);
  const [pending, setPending] = useState(active?.pending ?? null);
  const [text, setText] = useState('');
  const [documentId, setDocumentId] = useState('');
  const [newApp, setNewApp] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const log = useRef<HTMLOListElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);

  const appLabel = data.applications.find((a) => a.id === active?.applicationId)?.label ?? null;
  const docs = data.documents.filter(
    (d) => !active?.applicationId || d.applicationId === active.applicationId || d.applicationId === null,
  );
  const canSend = data.canWrite && data.providerReady && !!active && !active.archived && !pending && !busy;

  const refresh = useCallback(async () => {
    if (!active) return;
    try {
      const r = await api<{ messages: ChatMessage[]; pending: typeof pending }>(
        `/conversations/${active.id}`,
      );
      setMessages(r.messages);
      setPending(r.pending);
    } catch {
      /* transient: the next poll retries */
    }
  }, [active]);

  // Poll the run while a reply is pending (the stored message arrives when the run settles).
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(refresh, 1500);
    return () => clearInterval(t);
  }, [pending, refresh]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll to the newest entry whenever one arrives or the pending row changes
  useEffect(() => {
    log.current?.lastElementChild?.scrollIntoView({ block: 'nearest' });
  }, [messages.length, pending]);

  async function createConversation(applicationId: string) {
    setBusy(true);
    setError(null);
    try {
      const c = await api<{ id: string }>('/conversations', {
        body: { candidateId: candidate.id, ...(applicationId && { applicationId }) },
      });
      router.push(`/candidates/${candidate.id}/copilot?c=${c.id}`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not start a conversation.');
      setBusy(false);
    }
  }

  async function send() {
    const content = text.trim();
    if (!content || !canSend || !active) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/conversations/${active.id}/messages`, {
        body: { content, ...(documentId && { documentId }) },
      });
      setText('');
      await refresh();
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'The message could not be sent.');
    } finally {
      setBusy(false);
      textarea.current?.focus();
    }
  }

  async function cancel() {
    if (!pending) return;
    try {
      await api(`/runs/${pending.runId}/cancel`, { method: 'POST', body: {} });
      await refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not cancel the run.');
    }
  }

  async function archive() {
    if (!active) return;
    await api(`/conversations/${active.id}`, { method: 'PATCH', body: { archived: true } }).catch(() => {});
    router.push(`/candidates/${candidate.id}/copilot`);
    router.refresh();
  }

  return (
    <div>
      <header className="grid gap-4 border-b hairline pb-5 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end">
        <div>
          <p className="eyebrow">Career Copilot · persistent thread</p>
          <h1 className="mt-2 text-[34px] font-semibold leading-[1.05] sm:text-[44px]">
            {active ? active.title : 'Conversations'}
          </h1>
          <ul className="mt-3 flex flex-wrap gap-2" aria-label="Conversation context">
            <li className="stamp stamp-accent">Candidate · {candidate.name}</li>
            <li className="stamp stamp-muted">{appLabel ? `Application · ${appLabel}` : 'No application'}</li>
          </ul>
        </div>
        {active && data.canWrite && !active.archived && (
          <button
            type="button"
            className="btn btn-ghost btn-sm justify-self-start lg:justify-self-end"
            onClick={archive}
          >
            Archive thread
          </button>
        )}
      </header>

      <div className="mt-4 grid gap-3">
        {!data.providerReady && (
          <Note tone="warning" title="No AI provider ready">
            The copilot cannot reply until a provider with data sharing enabled exists. You can still read
            your history. Add one under{' '}
            <Link href="/settings/providers" className="underline">
              AI providers
            </Link>
            , or let an external agent work through{' '}
            <Link href="/settings/integrations" className="underline">
              MCP integrations
            </Link>{' '}
            without any provider.
          </Note>
        )}
        <Note tone="info" title="Only this candidate">
          The copilot sees {candidate.name}'s confirmed evidence only. It cannot change evidence or documents:
          suggested edits arrive as proposals you accept in the document workbench.
        </Note>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-[260px_minmax(0,1fr)]">
        <aside aria-label="Threads" className="grid content-start gap-4">
          {data.canWrite && (
            <form
              className="grid gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void createConversation(newApp);
              }}
            >
              <label className="label" htmlFor="cc-app">
                New thread about
              </label>
              <select
                id="cc-app"
                className="field"
                value={newApp}
                onChange={(e) => setNewApp(e.target.value)}
              >
                <option value="">The candidate in general</option>
                {data.applications.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
              </select>
              <button type="submit" className="btn btn-outline" disabled={busy}>
                <MessageSquarePlus size={16} aria-hidden /> New thread
              </button>
            </form>
          )}
          <nav aria-label="Existing threads">
            {data.conversations.length === 0 ? (
              <p className="text-sm text-muted">No threads yet.</p>
            ) : (
              <ul className="divide-y divide-line border-y hairline">
                {data.conversations.map((c) => (
                  <li key={c.id}>
                    <Link
                      href={`/candidates/${candidate.id}/copilot?c=${c.id}`}
                      aria-current={c.id === active?.id ? 'page' : undefined}
                      className={`block py-2 pl-2 text-sm hover:bg-surface ${c.id === active?.id ? 'border-l-2 border-accent font-semibold' : ''}`}
                    >
                      <span className="line-clamp-2">{c.title}</span>
                      <span className="numeral text-xs font-normal text-muted">
                        {new Date(c.updatedAt).toLocaleDateString('en-GB')}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </nav>
        </aside>

        <section aria-label="Conversation" className="min-w-0">
          {!active ? (
            <EmptyState eyebrow="Start here" title="Open or start a thread">
              Each thread is tied to {candidate.name} and, optionally, one application. History is kept and
              stays readable even without a provider.
            </EmptyState>
          ) : (
            <>
              <ol
                ref={log}
                role="log"
                aria-live="polite"
                aria-label="Messages"
                // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable message log must be reachable by keyboard
                tabIndex={0}
                className="thread max-h-[56dvh] min-h-40 overflow-y-auto pr-1 scroll-quiet focus-visible:outline-2"
              >
                {messages.length === 0 && (
                  <li className="py-6 text-sm text-muted">
                    No messages yet. Ask about the evidence, or use a shortcut.
                  </li>
                )}
                {messages.map((m) => (
                  <Message key={m.id} m={m} />
                ))}
                {pending && (
                  <li className="thread-node py-3" data-active="true">
                    <p className="eyebrow">Copilot</p>
                    <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted" role="status">
                      <LoaderCircle size={14} className="animate-spin" aria-hidden />
                      {STATE_LABEL[pending.state] ?? 'Working'}…{' '}
                      <Link href={`/runs/${pending.runId}`} className="underline">
                        Open run
                      </Link>
                      {data.canWrite && (
                        <button type="button" className="btn btn-ghost btn-sm" onClick={cancel}>
                          <Square size={12} aria-hidden /> Cancel
                        </button>
                      )}
                    </p>
                  </li>
                )}
              </ol>

              {active.archived ? (
                <p className="mt-4 text-sm text-muted">This thread is archived and read-only.</p>
              ) : (
                <form
                  className="mt-4 grid gap-2 border-t hairline pt-4"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void send();
                  }}
                >
                  <fieldset className="m-0 flex min-w-0 flex-wrap gap-1.5 border-0 p-0">
                    <legend className="sr-only">Shortcuts</legend>
                    {SHORTCUTS.map((s) => (
                      <button
                        key={s.cmd}
                        type="button"
                        className="btn btn-ghost btn-sm numeral"
                        title={s.hint}
                        disabled={!canSend}
                        onClick={() => {
                          setText((t) => (t.startsWith('/') ? t : `${`${s.cmd} ${t}`.trimEnd()} `));
                          textarea.current?.focus();
                        }}
                      >
                        {s.cmd}
                      </button>
                    ))}
                  </fieldset>
                  {docs.length > 0 && (
                    <div>
                      <label className="label" htmlFor="cc-doc">
                        Selected document (for /review and /edit)
                      </label>
                      <select
                        id="cc-doc"
                        className="field"
                        value={documentId}
                        onChange={(e) => setDocumentId(e.target.value)}
                      >
                        <option value="">None</option>
                        {docs.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.title} ({d.kind})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <label className="label" htmlFor="cc-msg">
                    Message
                  </label>
                  <textarea
                    id="cc-msg"
                    ref={textarea}
                    className="field min-h-24 resize-y"
                    maxLength={4000}
                    value={text}
                    disabled={!canSend && !busy}
                    placeholder={
                      data.providerReady
                        ? 'Ask about this candidate’s evidence… (Enter sends, Shift+Enter adds a line)'
                        : 'Sending is unavailable until an AI provider is ready.'
                    }
                    aria-describedby="cc-help"
                    onChange={(e) => setText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        void send();
                      }
                    }}
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p id="cc-help" className="numeral text-xs text-muted">
                      {text.length}/4000 · replies come from a model, check them against your evidence
                    </p>
                    <button
                      type="submit"
                      className="btn btn-primary"
                      disabled={!canSend || text.trim().length === 0}
                    >
                      {busy ? (
                        <LoaderCircle size={16} className="animate-spin" aria-hidden />
                      ) : (
                        <SendHorizontal size={16} aria-hidden />
                      )}{' '}
                      Send
                    </button>
                  </div>
                </form>
              )}
              {error && (
                <div className="mt-2">
                  <InlineError>{error}</InlineError>
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
