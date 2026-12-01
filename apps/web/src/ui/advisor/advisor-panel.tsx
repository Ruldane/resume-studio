'use client';

import { Info, LoaderCircle, SendHorizontal } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { errorText, useApiData } from '@/ui/copilot/common';
import { EmptyState, InlineError, Note } from '@/ui/feedback';
import { ModelTaskNotice, useModelTaskWait } from '@/ui/model-task-notice';

interface AdvisorMessage {
  id: string;
  seq: number;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: {
    text: string;
    kind?: 'notice' | 'run_error' | 'reply';
    code?: string;
    documentId?: string;
    proposalIds?: string[];
    answerDrafts?: Array<{
      questionId: string;
      position: number;
      outcome: 'saved' | 'sensitive' | 'kept_existing' | 'unknown_question';
      status?: string;
      valid?: boolean;
    }>;
    followUpQuestions?: string[];
  };
  provider: string | null;
  createdAt: string;
}

interface AdvisorView {
  conversation: { id: string; archived: boolean };
  messages: AdvisorMessage[];
  provider: { ready: boolean; label: string | null };
  busy: boolean;
}

interface PostResult {
  message: AdvisorMessage;
  reply: AdvisorMessage | null;
  notice: AdvisorMessage | null;
}

const QUICK_PROMPTS = [
  'How well do I match this offer?',
  'Help me answer question 2',
  'What should I emphasise from my GitHub?',
  'What is missing from my profile for this role?',
];

const ROLE_LABEL = { user: 'You', assistant: 'Advisor', system: 'Notice', tool: 'Tool' } as const;
const time = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

function Message({
  m,
  onNavigate,
  onFollowUp,
}: {
  m: AdvisorMessage;
  onNavigate: (tab: string) => void;
  onFollowUp: (text: string) => void;
}) {
  const isNotice = m.role === 'system';
  const isError = m.content.kind === 'run_error';
  const saved = m.content.answerDrafts?.filter((d) => d.outcome === 'saved') ?? [];
  const proposals = m.content.proposalIds?.length ?? 0;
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
      {(saved.length > 0 || proposals > 0) && (
        <ul className="mt-2 grid gap-1.5 text-sm" aria-label="Created from this reply">
          {saved.map((d) => (
            <li key={d.questionId} className="flex flex-wrap items-center gap-2">
              <span className={`stamp ${d.valid === false ? 'stamp-danger' : 'stamp-copper'}`}>
                {d.valid === false ? 'Invalid draft' : 'Draft needs confirmation'} · Question {d.position + 1}
              </span>
              <button type="button" className="underline" onClick={() => onNavigate('questions')}>
                Review in Questions
              </button>
            </li>
          ))}
          {proposals > 0 && (
            <li className="flex flex-wrap items-center gap-2">
              <span className="stamp stamp-copper">
                {proposals} pending proposal{proposals > 1 ? 's' : ''}
              </span>
              {m.content.documentId ? (
                <Link href={`/documents/${m.content.documentId}`} className="underline">
                  Review in the document workbench
                </Link>
              ) : (
                <button type="button" className="underline" onClick={() => onNavigate('resume')}>
                  Review in Resume
                </button>
              )}
              <span className="block w-full text-xs text-muted">Nothing changes until you accept it.</span>
            </li>
          )}
        </ul>
      )}
      {m.content.followUpQuestions && m.content.followUpQuestions.length > 0 && (
        <div className="mt-2">
          <p className="text-xs text-muted">Questions for you (select one to answer it):</p>
          <ul className="mt-1 flex flex-wrap gap-1.5">
            {m.content.followUpQuestions.map((q) => (
              <li key={q}>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm text-left"
                  onClick={() => onFollowUp(q)}
                >
                  {q}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </li>
  );
}

export function AdvisorPanel({
  applicationId,
  candidateName,
  canWrite,
  onNavigate,
}: {
  applicationId: string;
  candidateName: string;
  canWrite: boolean;
  onNavigate: (tab: string) => void;
}) {
  const {
    data,
    error: loadError,
    loading,
    setData,
    reload,
  } = useApiData<AdvisorView>(`/applications/${applicationId}/advisor`);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [sentText, setSentText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const agent = useModelTaskWait();
  const log = useRef<HTMLOListElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);

  const count = data?.messages.length ?? 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll to the newest entry whenever one arrives or a send starts
  useEffect(() => {
    log.current?.lastElementChild?.scrollIntoView({ block: 'nearest' });
  }, [count, sending]);

  const ready = !!data?.provider.ready;
  const canSend = canWrite && ready && !sending && !data?.busy && !agent.waiting;

  function fill(value: string) {
    setText(value);
    textarea.current?.focus();
  }

  async function send() {
    const content = text.trim();
    if (!content || !canSend) return;
    setSending(true);
    setSentText(content);
    setError(null);
    try {
      const r = await api<PostResult>(`/applications/${applicationId}/advisor`, { body: { content } });
      setText('');
      setData((d) =>
        d
          ? {
              ...d,
              messages: [...d.messages, r.message, ...(r.reply ? [r.reply] : r.notice ? [r.notice] : [])],
            }
          : d,
      );
      // Created drafts and proposals live in other tabs: refresh the canonical history.
      await reload();
    } catch (e) {
      // Waiting for an external agent: the message is saved; the reply arrives when the agent answers.
      if (agent.catchPending(e)) setText('');
      else setError(errorText(e, 'The message could not be sent.'));
      await reload();
    } finally {
      setSending(false);
      setSentText(null);
      textarea.current?.focus();
    }
  }

  return (
    <section aria-label="Offer advisor" className="grid gap-4">
      <header>
        <p className="eyebrow">Offer advisor · persistent thread</p>
        <h2 className="mt-1 text-[26px] font-semibold leading-tight">Ask about this offer</h2>
        <p className="mt-1 max-w-[68ch] text-sm text-muted">
          Advice and answers from {candidateName}'s confirmed evidence (CV, LinkedIn, GitHub and other
          sources), this job posting, your questions, resume and letter. Nothing from other candidates or
          applications is shared.
        </p>
      </header>

      {data && !data.provider.ready && (
        <Note tone="warning" title="No AI provider ready">
          The advisor cannot reply until a provider with data sharing enabled exists. Your history stays
          readable. Add one under{' '}
          <Link href="/settings/providers" className="underline">
            AI providers
          </Link>
          .
        </Note>
      )}
      <Note tone="info" title="What the advisor can and cannot do">
        It never invents experience or personal facts. Answer drafts are saved as drafts that need your
        confirmation, questions about work authorization, salary, availability, health or demographics are
        left for you, and resume wording changes arrive as proposals you accept yourself.
      </Note>

      {loading && !data && (
        <p className="text-sm text-muted" role="status">
          Loading the conversation…
        </p>
      )}
      {loadError && !data && <InlineError>{loadError}</InlineError>}

      {data && (
        <>
          <ol
            ref={log}
            role="log"
            aria-live="polite"
            aria-label="Advisor messages"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable message log must be reachable by keyboard
            tabIndex={0}
            className="thread max-h-[56dvh] min-h-40 overflow-y-auto pr-1 scroll-quiet focus-visible:outline-2"
          >
            {data.messages.length === 0 && !sending && (
              <li className="py-4">
                <EmptyState eyebrow="Start here" title="No messages yet">
                  Pick a suggestion below or write your own question about this offer.
                </EmptyState>
              </li>
            )}
            {data.messages.map((m) => (
              <Message key={m.id} m={m} onNavigate={onNavigate} onFollowUp={fill} />
            ))}
            {agent.waiting && (
              <li className="thread-node py-3" data-active="true">
                <p className="eyebrow">Advisor</p>
                <ModelTaskNotice
                  taskIds={agent.waiting}
                  onDone={(o) => {
                    agent.clear();
                    if (o && !o.ok && o.message) setError(o.message);
                    void reload();
                  }}
                />
              </li>
            )}
            {sending && sentText && (
              <li className="thread-node py-3" data-active="true">
                <p className="eyebrow">Advisor</p>
                <p className="mt-1 flex items-center gap-2 text-sm text-muted" role="status">
                  <LoaderCircle size={14} className="animate-spin" aria-hidden />
                  Reading your profile and this offer… this can take up to a minute.
                </p>
              </li>
            )}
          </ol>

          <form
            className="grid gap-2 border-t hairline pt-4"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <fieldset className="m-0 flex min-w-0 flex-wrap gap-1.5 border-0 p-0">
              <legend className="mb-1 text-xs text-muted">
                Suggestions (they only fill the message box)
              </legend>
              {QUICK_PROMPTS.map((q) => (
                <button
                  key={q}
                  type="button"
                  className="btn btn-ghost btn-sm text-left"
                  disabled={!canSend}
                  onClick={() => fill(q)}
                >
                  {q}
                </button>
              ))}
            </fieldset>
            <label className="label" htmlFor="adv-msg">
              Message
            </label>
            <textarea
              id="adv-msg"
              ref={textarea}
              className="field min-h-24 resize-y"
              maxLength={4000}
              value={text}
              disabled={!canSend && !sending}
              placeholder={
                !canWrite
                  ? 'Your role is read-only.'
                  : ready
                    ? 'Ask about this offer… (Enter sends, Shift+Enter adds a line)'
                    : 'Sending is unavailable until an AI provider is ready.'
              }
              aria-describedby="adv-help"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p id="adv-help" className="numeral text-xs text-muted">
                {text.length}/4000 · replies come from a model, check them against your evidence
              </p>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={!canSend || text.trim().length === 0}
              >
                {sending ? (
                  <LoaderCircle size={16} className="animate-spin" aria-hidden />
                ) : (
                  <SendHorizontal size={16} aria-hidden />
                )}{' '}
                Send
              </button>
            </div>
          </form>
          {error && <InlineError>{error}</InlineError>}
        </>
      )}
    </section>
  );
}
