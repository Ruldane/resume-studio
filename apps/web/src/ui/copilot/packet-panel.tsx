'use client';

import { Download, FileArchive, LoaderCircle, Send } from 'lucide-react';
import Link from 'next/link';
import { useId, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { InlineError, Note } from '@/ui/feedback';
import { type Finding, FindingList, StateStamp, useApiData } from './common';
import { PacketExtras } from './packet-extras';
import { SentRecord } from './sent-record';
import type { PacketState, TrackerState } from './types';

const KIND_LABEL = { resume: 'Resume', letter: 'Cover letter', answer: 'Answer' } as const;

/** Today in the browser's time zone, as YYYY-MM-DD. */
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/** Packet tab: what the employer ZIP would contain, whether it is allowed yet, and the explicit "applied" step. */
export function PacketPanel({ applicationId, canWrite }: { applicationId: string; canWrite: boolean }) {
  const uid = useId();
  const packet = useApiData<PacketState>(`/applications/${applicationId}/packet`);
  const tracker = useApiData<TrackerState>(`/applications/${applicationId}/tracker`);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<{ reasons: string[]; findings: Finding[] } | null>(null);
  const [submittedMyself, setSubmittedMyself] = useState(false);
  const [appliedOn, setAppliedOn] = useState(today);
  const [combined, setCombined] = useState(false);

  async function build() {
    setBusy('build');
    setProblem(null);
    setBlocked(null);
    try {
      const res = await fetch(`/api/v1/applications/${applicationId}/packet`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ combinedPdf: combined }),
        credentials: 'same-origin',
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: { message?: string; details?: { reasons?: string[]; findings?: Finding[] } };
        } | null;
        setProblem(body?.error?.message ?? 'The packet could not be built.');
        if (body?.error?.details)
          setBlocked({
            reasons: body.error.details.reasons ?? [],
            findings: body.error.details.findings ?? [],
          });
        return;
      }
      const name =
        /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ??
        'Application_Packet.zip';
      download(await res.blob(), name);
      await Promise.all([packet.reload(), tracker.reload()]);
    } catch {
      setProblem('The packet could not be built. Check your connection and try again.');
    } finally {
      setBusy(null);
    }
  }

  async function markApplied() {
    setBusy('applied');
    setProblem(null);
    try {
      await api(`/applications/${applicationId}/tracker`, {
        body: { action: 'mark_applied', confirm: true, ...(appliedOn && { appliedOn }) },
      });
      setSubmittedMyself(false);
      await Promise.all([packet.reload(), tracker.reload()]);
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'Could not update the application.');
    } finally {
      setBusy(null);
    }
  }

  const pre = packet.data?.preflight;
  const t = tracker.data;
  const applied = t?.status === 'applied' || !!t?.appliedAt;

  return (
    <section
      aria-labelledby={`${uid}-h`}
      className="grid gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,1fr)_minmax(300px,380px)]"
    >
      <div className="min-w-0">
        <p className="eyebrow">Application packet</p>
        <h2 id={`${uid}-h`} className="text-[22px] font-semibold">
          Exactly what you approved, nothing else
        </h2>
        <p className="mt-1 max-w-[70ch] text-sm text-muted">
          The ZIP holds the approved resume and letter (PDF and DOCX) and your approved answers (text and
          Markdown), with plain file names and no internal identifiers. Anything unapproved, edited since
          approval, out of date or contradicting another document blocks it.
        </p>

        {packet.error && (
          <div className="mt-3">
            <InlineError>{packet.error}</InlineError>
          </div>
        )}
        {!pre ? (
          <p className="mt-4 text-sm text-muted">Checking the packet…</p>
        ) : (
          <>
            <ul aria-label="Packet checklist" className="mt-4 divide-y divide-line border-y hairline">
              {pre.items.map((i) => (
                <li
                  key={`${i.kind}-${i.documentId ?? i.questionId ?? i.label}`}
                  className="flex flex-wrap items-start justify-between gap-2 py-3"
                >
                  <div className="min-w-0">
                    <p className="eyebrow">{KIND_LABEL[i.kind]}</p>
                    <p className="font-semibold leading-snug">
                      {i.documentId ? (
                        <Link
                          href={`/documents/${i.documentId}`}
                          className="underline-offset-2 hover:underline"
                        >
                          {i.label}
                        </Link>
                      ) : (
                        i.label
                      )}
                    </p>
                    <p className="text-sm text-muted">{i.detail}</p>
                  </div>
                  <StateStamp state={i.state} />
                </li>
              ))}
            </ul>

            {pre.findings.length > 0 && (
              <div className="mt-5">
                <p className="eyebrow">Consistency and grounding checks</p>
                <FindingList findings={pre.findings} label="Consistency findings" />
              </div>
            )}

            <div aria-live="polite" className="mt-4 max-w-[70ch] space-y-2">
              {problem && <InlineError>{problem}</InlineError>}
              {pre.blocked ? (
                <Note tone="danger" title="The packet is blocked">
                  <ul className="list-disc pl-4">
                    {(blocked?.reasons.length ? blocked.reasons : pre.reasons).slice(0, 8).map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ul>
                </Note>
              ) : (
                <Note tone="success" title="Ready to build">
                  Everything included is approved and consistent.
                </Note>
              )}
            </div>

            {canWrite && (
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy !== null || pre.blocked}
                  onClick={() => void build()}
                >
                  {busy === 'build' ? (
                    <LoaderCircle size={16} className="animate-spin" aria-hidden />
                  ) : (
                    <FileArchive size={16} aria-hidden />
                  )}
                  Build ZIP
                </button>
                <p className="text-xs text-muted">
                  Nothing is sent to an employer; you submit the application yourself.
                </p>
              </div>
            )}
            <PacketExtras
              applicationId={applicationId}
              canWrite={canWrite}
              combined={combined}
              onCombined={setCombined}
            />
          </>
        )}
      </div>

      <aside
        aria-label="Packet history and tracker"
        className="min-w-0 space-y-6 lg:sticky lg:top-4 lg:self-start"
      >
        <div className="sheet p-4 sm:p-5">
          <p className="eyebrow">Tracker</p>
          {t ? (
            <>
              <p className="mt-1 flex flex-wrap items-center gap-2">
                <span className="font-semibold capitalize">{t.status}</span>
                {t.appliedAt && (
                  <span className="text-sm text-muted">
                    on{' '}
                    <time dateTime={t.appliedAt}>
                      {new Date(t.appliedAt).toLocaleDateString('en-GB', {
                        day: 'numeric',
                        month: 'short',
                        year: 'numeric',
                      })}
                    </time>
                  </span>
                )}
              </p>
              {!applied && (
                <p className="mt-1 text-sm text-muted">
                  {['saved', 'analyzing', 'drafting', 'ready'].includes(t.status)
                    ? 'This application is still unsubmitted.'
                    : 'No sending date recorded yet. Mark it as applied to count it in Results; its status stays as it is.'}
                </p>
              )}
              {canWrite && !applied && (
                <div className="mt-3 space-y-2">
                  <label className="flex min-h-[44px] items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={submittedMyself}
                      onChange={(e) => setSubmittedMyself(e.target.checked)}
                    />
                    I submitted this application to the employer myself.
                  </label>
                  <div>
                    <label className="label" htmlFor={`${uid}-applied-on`}>
                      Sent on
                    </label>
                    <input
                      id={`${uid}-applied-on`}
                      type="date"
                      className="field"
                      max={today()}
                      value={appliedOn}
                      onChange={(e) => setAppliedOn(e.target.value)}
                    />
                  </div>
                  <button
                    type="button"
                    className="btn btn-accent w-full justify-center"
                    disabled={busy !== null || !submittedMyself}
                    onClick={() => void markApplied()}
                  >
                    {busy === 'applied' ? (
                      <LoaderCircle size={16} className="animate-spin" aria-hidden />
                    ) : (
                      <Send size={16} aria-hidden />
                    )}
                    Mark as applied
                  </button>
                </div>
              )}
              <ol className="mt-4 space-y-1 border-t hairline pt-3 text-xs text-muted">
                {t.history.map((h) => (
                  <li key={`${h.status}-${h.at}`} className="flex justify-between gap-3">
                    <span className="capitalize">{h.status}</span>
                    <time dateTime={h.at} className="numeral">
                      {new Date(h.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}
                    </time>
                  </li>
                ))}
              </ol>
            </>
          ) : (
            <p className="mt-1 text-sm text-muted">Loading…</p>
          )}
        </div>

        {t && <SentRecord submissions={t.submissions} />}

        <div className="sheet p-4 sm:p-5">
          <p className="eyebrow">Built packets</p>
          {packet.data?.packets.length ? (
            <ul className="mt-2 space-y-2 text-sm">
              {packet.data.packets.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-2">
                  <span className="min-w-0">
                    <span className="numeral font-semibold">v{p.version}</span>{' '}
                    <span className="text-xs text-muted">
                      {new Date(p.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}{' '}
                      · {Math.max(1, Math.round(p.sizeBytes / 1024))} KB
                    </span>
                  </span>
                  <a className="btn btn-outline btn-sm" href={`/api/v1/packets/${p.id}`} download>
                    <Download size={14} aria-hidden /> ZIP
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-sm text-muted">No packet has been built yet.</p>
          )}
        </div>
      </aside>
    </section>
  );
}
