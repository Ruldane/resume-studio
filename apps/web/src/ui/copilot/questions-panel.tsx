'use client';

import { ClipboardCopy, ListPlus, LoaderCircle } from 'lucide-react';
import { useId, useState } from 'react';
import { api } from '@/lib/api';
import { EmptyState, InlineError, Note } from '@/ui/feedback';
import { errorText, useApiData } from './common';
import { QuestionCard } from './question-card';
import { ScreenshotImport } from './screenshot-import';
import type { QuestionView } from './types';

const SAMPLE = `1. Why do you want to work at this company? (max 800 characters)
2. Describe your experience with retrieval systems (500 characters)
3. Will you require visa sponsorship now or in the future?`;

/** Questions tab: paste the employer questions, answer each within its limits, approve answers individually. */
export function QuestionsPanel({ applicationId, canWrite }: { applicationId: string; canWrite: boolean }) {
  const uid = useId();
  const { data, error, loading, reload, setData } = useApiData<{ items: QuestionView[] }>(
    `/applications/${applicationId}/questions`,
  );
  const [paste, setPaste] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function add() {
    setBusy(true);
    setProblem(null);
    setNotice(null);
    try {
      const r = await api<{ created: number; skippedDuplicates: number; items: QuestionView[] }>(
        `/applications/${applicationId}/questions`,
        { body: { text: paste } },
      );
      setData({ items: r.items });
      setPaste('');
      setNotice(
        `${r.created} question${r.created === 1 ? '' : 's'} added${r.skippedDuplicates ? `, ${r.skippedDuplicates} already on the list` : ''}. Check the detected type and limit on each card.`,
      );
    } catch (e) {
      setProblem(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function copyApproved() {
    try {
      const r = await api<{ count: number; text: string }>(`/applications/${applicationId}/answers`);
      if (r.count === 0) {
        setProblem('No answer is approved yet. Only approved answers are copied together.');
        return;
      }
      await navigator.clipboard.writeText(r.text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch (e) {
      setProblem(errorText(e, 'Copy is not available here.'));
    }
  }

  const items = data?.items ?? [];
  const approved = items.filter((q) => q.answer?.status === 'approved').length;

  return (
    <section aria-labelledby={`${uid}-h`}>
      <p className="eyebrow">Employer questions</p>
      <h2 id={`${uid}-h`} className="text-[22px] font-semibold">
        Answers within the limits, from your own facts
      </h2>
      <p className="mt-1 max-w-[70ch] text-sm text-muted">
        Paste the questions exactly as the employer shows them. Limits are counted live and never cut for you.
        Sponsorship, work authorization, salary, availability, health and demographic questions are always
        answered by you; the AI only drafts ordinary text answers from confirmed evidence.
      </p>

      {canWrite && (
        <form
          className="sheet mt-4 p-4 sm:p-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (paste.trim()) void add();
          }}
        >
          <label className="label" htmlFor={`${uid}-paste`}>
            Paste one or several questions
          </label>
          <textarea
            id={`${uid}-paste`}
            className="field min-h-[110px]"
            placeholder={SAMPLE}
            maxLength={40000}
            value={paste}
            onChange={(e) => setPaste(e.target.value)}
          />
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button type="submit" className="btn btn-primary" disabled={busy || !paste.trim()}>
              {busy ? (
                <LoaderCircle size={16} className="animate-spin" aria-hidden />
              ) : (
                <ListPlus size={16} aria-hidden />
              )}
              Add questions
            </button>
            <p className="text-xs text-muted">Numbering, order and wording are kept as pasted.</p>
          </div>
        </form>
      )}
      {canWrite && (
        <ScreenshotImport
          applicationId={applicationId}
          onStored={(r) => {
            setData({ items: r.items });
            setNotice(
              `${r.created} question${r.created === 1 ? '' : 's'} added from the screenshot${r.skippedDuplicates ? `, ${r.skippedDuplicates} already on the list` : ''}. Check the detected type and limit on each card.`,
            );
          }}
        />
      )}

      <div aria-live="polite" className="mt-3 max-w-[70ch] space-y-2">
        {problem && <InlineError>{problem}</InlineError>}
        {error && <InlineError>{error}</InlineError>}
        {notice && <Note tone="success">{notice}</Note>}
      </div>

      {loading && !data ? (
        <p className="mt-6 text-sm text-muted">Loading questions…</p>
      ) : items.length === 0 ? (
        <EmptyState eyebrow="No questions yet" title="Paste the application form questions">
          Each one becomes a card with its type, limit and sensitivity, an answer editor and a live counter.
        </EmptyState>
      ) : (
        <>
          <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted">
              <span className="numeral">
                {approved} of {items.length}
              </span>{' '}
              approved
            </p>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => void copyApproved()}>
              <ClipboardCopy size={14} aria-hidden /> {copied ? 'Copied' : 'Copy all approved answers'}
            </button>
          </div>
          <ol className="mt-3 space-y-5">
            {items.map((q, i) => (
              <li key={q.id}>
                <QuestionCard
                  q={q}
                  index={i}
                  canWrite={canWrite}
                  onChanged={(next) => setData({ items: items.map((x) => (x.id === next.id ? next : x)) })}
                  onRemoved={(id) => {
                    setData({ items: items.filter((x) => x.id !== id) });
                    void reload();
                  }}
                />
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
