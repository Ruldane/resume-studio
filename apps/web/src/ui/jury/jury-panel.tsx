'use client';

/**
 * Jury: a simulated hiring committee for one application. Three reviewers (rushed HR screener, sceptical tech lead, hiring
 * manager) read the current packet and each give a verdict, objections that quote the packet and what would change their
 * mind; a debate and a short synthesis follow. Advice only: nothing is edited. Objections whose quote is not in the packet are
 * removed by the host before they get here.
 */
import { CircleCheck, CircleHelp, LoaderCircle, Scale, ShieldAlert, Users } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, pendingModelTasks } from '@/lib/api';
import { errorText, useApiData } from '@/ui/copilot/common';
import { InlineError, Note } from '@/ui/feedback';
import { ModelTaskNotice } from '@/ui/model-task-notice';

type Verdict = 'advance' | 'hold' | 'reject';
type Source = 'resume' | 'letter' | 'answers' | 'offer';
type Persona = 'hr_screener' | 'tech_lead' | 'hiring_manager';

interface Review {
  persona: Persona;
  verdict: Verdict;
  headline: string;
  objections: Array<{
    point: string;
    source: Source;
    quote: string;
    severity: 'high' | 'medium' | 'low';
    claimIds: string[];
  }>;
  wouldChangeMind: Array<{ change: string; claimIds: string[] }>;
  notes: string[];
}

interface Debate {
  turns: Array<{ persona: Persona; message: string }>;
  summary: string;
  priorityChanges: Array<{ change: string; why: string; source?: Source; quote?: string }>;
  disagreements: string[];
  notes: string[];
  lean: Verdict;
}

interface Pass {
  id: string;
  status: 'running' | 'completed' | 'failed';
  packet: {
    resume?: { title: string; kind: 'tailored' | 'master'; revision: number };
    letter?: { chars: number } | null;
    answers?: number;
    requirements?: number;
    claims?: number;
  };
  reviews: Review[];
  debate: Debate | null;
  lean: Verdict | null;
  model: string | null;
  error: string | null;
  createdAt: string;
}

interface Listing {
  items: Pass[];
  pendingTaskIds: string[];
}

const PERSONA: Record<Persona, { title: string; role: string }> = {
  hr_screener: { title: 'Rushed HR screener', role: 'Skims for about 30 seconds' },
  tech_lead: { title: 'Sceptical tech lead', role: 'Looks for verifiable depth' },
  hiring_manager: { title: 'Hiring manager', role: 'Weighs fit, impact and motivation' },
};
const SOURCE: Record<Source, string> = {
  resume: 'resume',
  letter: 'letter',
  answers: 'answers',
  offer: 'offer',
};
const VERDICT: Record<Verdict, { label: string; cls: string }> = {
  advance: { label: 'Advance', cls: 'stamp-success' },
  hold: { label: 'Hold', cls: 'stamp-warning' },
  reject: { label: 'Reject', cls: 'stamp-danger' },
};

function VerdictStamp({ v }: { v: Verdict }) {
  const Icon = v === 'advance' ? CircleCheck : v === 'hold' ? CircleHelp : ShieldAlert;
  return (
    <span className={`stamp ${VERDICT[v].cls}`}>
      <Icon size={11} aria-hidden /> {VERDICT[v].label}
    </span>
  );
}

export function JuryPanel({ applicationId, canWrite }: { applicationId: string; canWrite: boolean }) {
  const { data, error, loading, reload } = useApiData<Listing>(`/applications/${applicationId}/committee`);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [waiting, setWaiting] = useState<string[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  const newest = data?.items[0] ?? null;
  const shown =
    data?.items.find((p) => p.id === selected) ?? data?.items.find((p) => p.status !== 'running') ?? null;
  const open = newest?.status === 'running' ? newest : null;

  // A pass that is still waiting for the external agent keeps showing its notice after a reload.
  const pendingIds = waiting ?? (open && data && data.pendingTaskIds.length > 0 ? data.pendingTaskIds : null);

  useEffect(() => {
    if (selected && data && !data.items.some((p) => p.id === selected)) setSelected(null);
  }, [data, selected]);

  async function run() {
    setBusy(true);
    setProblem(null);
    try {
      await api(`/applications/${applicationId}/committee`, { body: {} });
      setWaiting(null);
      setSelected(null);
      await reload();
    } catch (e) {
      const ids = pendingModelTasks(e);
      if (ids) {
        setWaiting(ids);
        await reload();
      } else setProblem(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="jury-h" className="max-w-[1100px]">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="eyebrow">Simulated hiring committee</p>
          <h2 id="jury-h" className="mt-1 text-[24px] font-semibold">
            Jury
          </h2>
          <p className="mt-1 max-w-[70ch] text-sm text-muted">
            Three reviewers read your current packet (resume, letter, answers and the offer) and say what they
            would do and why, quoting what they read. It is advice, not a prediction: nothing is edited and no
            score is given.
          </p>
        </div>
        {canWrite && (
          <button
            type="button"
            className="btn btn-accent"
            disabled={busy || !!pendingIds}
            onClick={() => void run()}
          >
            {busy ? (
              <LoaderCircle size={16} className="animate-spin" aria-hidden />
            ) : (
              <Users size={16} aria-hidden />
            )}
            {data && data.items.length > 0 ? 'Convene the jury again' : 'Convene the jury'}
          </button>
        )}
      </div>
      <p className="mt-2 text-xs text-muted">
        One pass uses up to 4 model calls (3 reviewers and a debate), checked against your budget first. With
        an external agent it spends no API budget.
      </p>

      <div aria-live="polite" className="mt-4 space-y-3">
        {problem && <InlineError>{problem}</InlineError>}
        {error && !data && <InlineError>{error}</InlineError>}
        {pendingIds && (
          <div className="max-w-[70ch]">
            <ModelTaskNotice
              taskIds={pendingIds}
              onDone={(o) => {
                setWaiting(null);
                if (o && !o.ok && o.message) setProblem(o.message);
                void reload();
              }}
            />
          </div>
        )}
      </div>

      {loading && !data && <p className="mt-6 text-sm text-muted">Loading…</p>}
      {data && !shown && !pendingIds && (
        <p className="mt-6 text-sm text-muted">
          No pass yet. Convene the jury to hear what each reviewer would say.
        </p>
      )}

      {shown && <PassView pass={shown} />}

      {data && data.items.filter((p) => p.status !== 'running').length > 1 && (
        <div className="mt-8 border-t hairline pt-4">
          <h3 className="eyebrow">Earlier passes</h3>
          <ul className="mt-2 flex flex-wrap gap-2">
            {data.items
              .filter((p) => p.status !== 'running')
              .map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    aria-pressed={shown?.id === p.id}
                    className={`btn btn-sm ${shown?.id === p.id ? 'btn-primary' : 'btn-outline'}`}
                    onClick={() => setSelected(p.id)}
                  >
                    {new Date(p.createdAt).toLocaleString('en-GB', {
                      day: 'numeric',
                      month: 'short',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                    {p.status === 'failed' ? ' · failed' : p.lean ? ` · ${VERDICT[p.lean].label}` : ''}
                  </button>
                </li>
              ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function PassView({ pass }: { pass: Pass }) {
  if (pass.status === 'failed')
    return (
      <div className="mt-6 max-w-[70ch]">
        <Note tone="danger" title="This pass did not finish">
          {pass.error ?? 'The committee could not finish.'}
        </Note>
      </div>
    );
  const p = pass.packet;
  return (
    <div className="mt-6 space-y-8">
      <div className="sheet p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-3">
          <Scale size={20} className="text-accent" aria-hidden />
          <p className="text-lg font-semibold">
            Committee lean: {pass.lean ? VERDICT[pass.lean].label : 'n/a'}
          </p>
          {pass.lean && <VerdictStamp v={pass.lean} />}
        </div>
        <p className="mt-1 text-xs text-muted">
          Two of three reviewers decide, otherwise Hold. Advice only; it says nothing about what a real
          employer would do.
        </p>
        <p className="mt-3 text-xs text-muted">
          Read:{' '}
          {p.resume
            ? `${p.resume.kind === 'tailored' ? 'tailored' : 'master'} resume "${p.resume.title}" (revision ${p.resume.revision})`
            : 'resume'}{' '}
          · {p.letter ? 'cover letter' : 'no letter'} · {p.answers ?? 0} answer{p.answers === 1 ? '' : 's'} ·{' '}
          {p.requirements ?? 0} requirement{p.requirements === 1 ? '' : 's'} · {p.claims ?? 0} confirmed fact
          {p.claims === 1 ? '' : 's'}
          {pass.model ? ` · ${pass.model}` : ''}
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        {pass.reviews.map((r) => (
          <article
            key={r.persona}
            className="sheet flex min-w-0 flex-col gap-3 p-4"
            aria-label={PERSONA[r.persona].title}
          >
            <header>
              <p className="eyebrow">{PERSONA[r.persona].role}</p>
              <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[18px] font-semibold leading-snug">{PERSONA[r.persona].title}</h3>
                <VerdictStamp v={r.verdict} />
              </div>
              <p className="mt-2 text-sm [overflow-wrap:anywhere]">{r.headline}</p>
            </header>
            {r.objections.length > 0 ? (
              <div>
                <h4 className="eyebrow">Objections</h4>
                <ul className="mt-1 space-y-3">
                  {r.objections.map((o) => (
                    <li key={`${o.source}|${o.quote}|${o.point}`} className="text-sm">
                      <p className="flex flex-wrap items-center gap-2">
                        <span
                          className={`stamp ${o.severity === 'high' ? 'stamp-danger' : o.severity === 'medium' ? 'stamp-warning' : 'stamp-muted'}`}
                        >
                          {o.severity}
                        </span>
                        <span className="[overflow-wrap:anywhere]">{o.point}</span>
                      </p>
                      <blockquote className="mt-1 border-l-2 border-accent pl-2 text-xs text-muted [overflow-wrap:anywhere]">
                        <span className="block">In the {SOURCE[o.source]}:</span>
                        &ldquo;{o.quote}&rdquo;
                      </blockquote>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="text-sm text-muted">
                No objection that could be tied to a quote from the packet.
              </p>
            )}
            {r.wouldChangeMind.length > 0 && (
              <div>
                <h4 className="eyebrow">What would change their mind</h4>
                <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">
                  {r.wouldChangeMind.map((c) => (
                    <li key={c.change} className="[overflow-wrap:anywhere]">
                      {c.change}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {r.notes.map((n) => (
              <p key={n} className="text-xs text-muted">
                {n}
              </p>
            ))}
          </article>
        ))}
      </div>

      {pass.debate && (
        <div className="grid gap-6 lg:grid-cols-2">
          <section aria-labelledby="debate-h">
            <h3 id="debate-h" className="eyebrow">
              The debate
            </h3>
            <ul className="mt-2 space-y-2">
              {pass.debate.turns.map((t, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a debate is an ordered transcript
                <li key={i} className="text-sm">
                  <span className="font-semibold">{PERSONA[t.persona].title}:</span> {t.message}
                </li>
              ))}
            </ul>
            {pass.debate.notes.map((n) => (
              <p key={n} className="mt-2 text-xs text-muted">
                {n}
              </p>
            ))}
          </section>
          <section aria-labelledby="syn-h">
            <h3 id="syn-h" className="eyebrow">
              Synthesis
            </h3>
            <p className="mt-2 text-sm [overflow-wrap:anywhere]">{pass.debate.summary}</p>
            {pass.debate.priorityChanges.length > 0 && (
              <>
                <h4 className="eyebrow mt-4">Change first</h4>
                <ol className="mt-1 list-decimal space-y-2 pl-5 text-sm">
                  {pass.debate.priorityChanges.map((c) => (
                    <li key={c.change}>
                      <span className="font-semibold">{c.change}</span>{' '}
                      <span className="text-muted">{c.why}</span>
                      {c.quote && c.source && (
                        <blockquote className="mt-1 border-l-2 border-accent pl-2 text-xs text-muted [overflow-wrap:anywhere]">
                          In the {SOURCE[c.source]}: &ldquo;{c.quote}&rdquo;
                        </blockquote>
                      )}
                    </li>
                  ))}
                </ol>
              </>
            )}
            {pass.debate.disagreements.length > 0 && (
              <>
                <h4 className="eyebrow mt-4">Where they disagree</h4>
                <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">
                  {pass.debate.disagreements.map((d) => (
                    <li key={d}>{d}</li>
                  ))}
                </ul>
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
