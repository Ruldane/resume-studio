'use client';

import { FileText, LoaderCircle, Mail, Sparkles } from 'lucide-react';
import Link from 'next/link';
import { useId, useState } from 'react';
import { api } from '@/lib/api';
import { InlineError, Note } from '@/ui/feedback';
import { ModelTaskNotice, useModelTaskWait } from '@/ui/model-task-notice';
import { errorText, FindingList, StateStamp, useApiData } from './common';
import type { LetterState } from './types';

interface GenerateResult {
  documentId: string;
  proposalId: string;
  findings: LetterState['findings'];
  openQuestions: string[];
  motivation: { status: 'supplied' | 'missing'; note: string };
  angle: string;
}

/** Cover letter tab: generate a grounded draft as a pending proposal, then review and approve it in the editor. */
export function LetterPanel({ applicationId, canWrite }: { applicationId: string; canWrite: boolean }) {
  const uid = useId();
  const { data, error, loading, reload } = useApiData<LetterState>(`/applications/${applicationId}/letter`);
  const [tone, setTone] = useState<'direct' | 'warm' | 'formal' | 'concise'>('direct');
  const [words, setWords] = useState('');
  const [language, setLanguage] = useState('English');
  const [motivation, setMotivation] = useState('');
  const [facts, setFacts] = useState('');
  const [fact, setFact] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [result, setResult] = useState<GenerateResult | null>(null);
  const agent = useModelTaskWait();

  async function act(key: string, body: Record<string, unknown>, after?: (r: unknown) => void) {
    setBusy(key);
    setProblem(null);
    try {
      const r = await api(`/applications/${applicationId}/letter`, { body });
      after?.(r);
      await reload();
    } catch (e) {
      if (!agent.catchPending(e)) setProblem(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  if (loading && !data) return <p className="text-sm text-muted">Loading the letter…</p>;
  if (error && !data) return <InlineError>{error}</InlineError>;
  if (!data) return null;
  const doc = data.document;
  const blockers = data.findings.filter((f) => f.severity === 'blocker');

  return (
    <section
      aria-labelledby={`${uid}-h`}
      className="grid gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,1fr)_minmax(300px,380px)]"
    >
      <div className="min-w-0">
        <p className="eyebrow">Cover letter</p>
        <h2 id={`${uid}-h`} className="text-[22px] font-semibold">
          A letter built only from your confirmed evidence
        </h2>
        <p className="mt-1 max-w-[70ch] text-sm text-muted">
          The draft arrives as a proposal you review in the editor. It never replaces text you wrote, never
          names a recruiter or states a motivation you did not give, and every figure, employer and name in it
          is checked against your evidence, the posting and the stored company research.
        </p>

        {!data.providerReady && (
          <div className="mt-4 max-w-[70ch]">
            <Note tone="warning" title="No AI provider is ready">
              Drafting needs a configured provider with data sharing enabled.{' '}
              <Link href="/settings" className="underline underline-offset-2">
                Open settings
              </Link>
              . You can still create the letter and write it yourself in the editor.
            </Note>
          </div>
        )}

        <div aria-live="polite" className="mt-3 max-w-[70ch]">
          {agent.waiting && (
            <ModelTaskNotice
              taskIds={agent.waiting}
              onDone={(o) => {
                agent.clear();
                if (o && !o.ok && o.message) setProblem(o.message);
                void reload();
              }}
            />
          )}
          {problem && <InlineError>{problem}</InlineError>}
        </div>

        {canWrite && (
          <form
            className="sheet mt-4 grid gap-4 p-4 sm:p-5"
            onSubmit={(e) => {
              e.preventDefault();
              void act(
                'generate',
                {
                  action: 'generate',
                  tone,
                  language,
                  ...(words ? { targetWords: Number(words) } : {}),
                  ...(motivation.trim() ? { motivation: motivation.trim() } : {}),
                  ...(facts.trim() ? { facts: facts.trim() } : {}),
                },
                (r) => setResult(r as GenerateResult),
              );
            }}
          >
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label className="label" htmlFor={`${uid}-lang`}>
                  Language
                </label>
                <select
                  id={`${uid}-lang`}
                  className="field"
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                >
                  <option value="English">English</option>
                  <option value="French">French</option>
                  <option value="German">German</option>
                  <option value="Spanish">Spanish</option>
                </select>
              </div>
              <div>
                <label className="label" htmlFor={`${uid}-tone`}>
                  Tone
                </label>
                <select
                  id={`${uid}-tone`}
                  className="field"
                  value={tone}
                  onChange={(e) => setTone(e.target.value as typeof tone)}
                >
                  <option value="direct">Direct</option>
                  <option value="warm">Warm</option>
                  <option value="formal">Formal</option>
                  <option value="concise">Concise</option>
                </select>
              </div>
              <div>
                <label className="label" htmlFor={`${uid}-words`}>
                  Target length in words (optional)
                </label>
                <input
                  id={`${uid}-words`}
                  className="field numeral"
                  inputMode="numeric"
                  placeholder="250-400 by default"
                  value={words}
                  onChange={(e) => setWords(e.target.value.replace(/[^\d]/g, '').slice(0, 4))}
                />
              </div>
            </div>
            <div>
              <label className="label" htmlFor={`${uid}-mot`}>
                Why this role or company, in your own words (optional)
              </label>
              <textarea
                id={`${uid}-mot`}
                className="field min-h-[84px]"
                maxLength={1500}
                value={motivation}
                onChange={(e) => setMotivation(e.target.value)}
                aria-describedby={`${uid}-mot-h`}
              />
              <p id={`${uid}-mot-h`} className="mt-1 text-xs text-muted">
                Without this the letter leaves motivation out and asks you a question instead. It is never
                invented.
              </p>
            </div>
            <div>
              <label className="label" htmlFor={`${uid}-facts`}>
                Facts you confirm for this letter (optional)
              </label>
              <textarea
                id={`${uid}-facts`}
                className="field min-h-[64px]"
                maxLength={1000}
                placeholder="For example: the recruiter is Priya Raman."
                value={facts}
                onChange={(e) => setFacts(e.target.value)}
              />
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="submit"
                className="btn btn-primary"
                disabled={busy !== null || !data.providerReady}
              >
                {busy === 'generate' ? (
                  <LoaderCircle size={16} className="animate-spin" aria-hidden />
                ) : (
                  <Sparkles size={16} aria-hidden />
                )}
                {doc?.hasBody ? 'Draft a new version' : 'Draft cover letter'}
              </button>
              {!doc && (
                <button
                  type="button"
                  className="btn btn-outline"
                  disabled={busy !== null}
                  onClick={() => void act('ensure', { action: 'ensure' })}
                >
                  {busy === 'ensure' ? (
                    <LoaderCircle size={16} className="animate-spin" aria-hidden />
                  ) : (
                    <Mail size={16} aria-hidden />
                  )}
                  Create an empty letter
                </button>
              )}
            </div>
          </form>
        )}

        {result && (
          <div className="mt-5 max-w-[70ch] space-y-3">
            <Note tone="success" title="Draft ready for review">
              {result.angle} It is waiting as a proposal in the editor; nothing was changed in your letter.
            </Note>
            {result.openQuestions.length > 0 && (
              <div>
                <p className="eyebrow">Questions for you</p>
                <ul className="mt-1 list-disc pl-5 text-sm">
                  {result.openQuestions.map((q) => (
                    <li key={q}>{q}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        <FindingList findings={result?.findings ?? []} label="Findings in the new draft" />
      </div>

      <aside aria-label="Letter status" className="min-w-0 lg:sticky lg:top-4 lg:self-start">
        <div className="sheet p-4 sm:p-5">
          <p className="eyebrow">Letter</p>
          {!doc ? (
            <p className="mt-2 text-sm text-muted">There is no letter for this application yet.</p>
          ) : (
            <div className="mt-2 space-y-3">
              <p className="font-semibold">{doc.title}</p>
              <p className="flex flex-wrap items-center gap-2 text-sm">
                <StateStamp
                  state={doc.approved ? 'approved' : doc.status === 'approved' ? 'changed' : 'unapproved'}
                />
                {data.stale && <StateStamp state="stale" />}
                <span className="numeral text-muted">{doc.wordCount} words</span>
              </p>
              {data.pendingProposals > 0 && (
                <p className="text-sm">
                  <strong className="numeral">{data.pendingProposals}</strong> draft proposal
                  {data.pendingProposals === 1 ? '' : 's'} waiting for your review.
                </p>
              )}
              <Link href={`/documents/${doc.id}`} className="btn btn-accent w-full justify-center">
                <FileText size={16} aria-hidden /> Open in the editor
              </Link>
              <p className="text-xs text-muted">
                Edit, compare versions, approve and export (PDF, DOCX, Markdown, plain text) in the document
                workbench.
              </p>
            </div>
          )}
        </div>

        {data.stale && (
          <div className="mt-4">
            <Note tone="warning" title="This letter may be out of date">
              <ul className="list-disc pl-4">
                {data.staleReasons.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
              {canWrite && (
                <button
                  type="button"
                  className="btn btn-outline btn-sm mt-2"
                  disabled={busy !== null}
                  onClick={() => void act('confirm', { action: 'confirm_context' })}
                >
                  I reviewed it against the current resume
                </button>
              )}
            </Note>
          </div>
        )}

        {doc && data.basis && (
          <div className="mt-4 text-xs text-muted">
            <p>
              Drafted{' '}
              {data.basis.generatedAt ? new Date(data.basis.generatedAt).toLocaleString('en-GB') : 'by hand'}
              {data.basis.model ? ` with ${data.basis.model}` : ''}.
            </p>
            {data.basis.openQuestions.length > 0 && (
              <ul className="mt-1 list-disc pl-4">
                {data.basis.openQuestions.map((q) => (
                  <li key={q}>{q}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        {doc && canWrite && (
          <form
            className="mt-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!fact.trim()) return;
              void act('fact', { action: 'fact', text: fact.trim() }, () => setFact(''));
            }}
          >
            <label className="label" htmlFor={`${uid}-fact`}>
              Confirm a fact for the letter
            </label>
            <div className="flex gap-2">
              <input
                id={`${uid}-fact`}
                className="field"
                maxLength={500}
                value={fact}
                onChange={(e) => setFact(e.target.value)}
                placeholder="Recruiter name, a company fact you checked…"
              />
              <button type="submit" className="btn btn-outline" disabled={busy !== null || !fact.trim()}>
                Add
              </button>
            </div>
            {data.basis && data.basis.userTexts.length > 0 && (
              <ul className="mt-2 list-disc pl-4 text-xs text-muted">
                {data.basis.userTexts.map((t) => (
                  <li key={t} className="[overflow-wrap:anywhere]">
                    {t}
                  </li>
                ))}
              </ul>
            )}
          </form>
        )}

        {data.findings.length > 0 && (
          <div className="mt-4">
            <p className="eyebrow">
              In the current letter{blockers.length > 0 ? ` · ${blockers.length} blocking` : ''}
            </p>
            <FindingList findings={data.findings} label="Findings in the current letter" />
          </div>
        )}
      </aside>
    </section>
  );
}
