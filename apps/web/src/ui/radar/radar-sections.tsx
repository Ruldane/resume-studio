import type { RadarAnalysisView, RadarSetJobView } from '@resume-studio/services';
import { ArrowLeftRight, Check, CircleDashed, ExternalLink, Link as LinkIcon, Stamp } from 'lucide-react';
import Link from 'next/link';
import type { CSSProperties } from 'react';
import { Note } from '@/ui/feedback';
import { CreateApplicationButton, RemoveJobButton } from './radar-actions';

type Support = 'supported' | 'transferable' | 'missing';

const SUPPORT = {
  supported: { label: 'Supported', Icon: Check, stamp: 'stamp-accent' },
  transferable: { label: 'Transferable', Icon: ArrowLeftRight, stamp: 'stamp-copper' },
  missing: { label: 'Missing', Icon: CircleDashed, stamp: 'stamp-danger' },
} as const;

/** Bar skins: fill pattern AND outline style differ per status, so colour is never the only signal. */
const BAR: Record<Support, { wrap: CSSProperties; fill: CSSProperties }> = {
  supported: {
    wrap: {
      border: '1.5px solid var(--accent)',
      background: 'color-mix(in oklab, var(--accent-soft) 80%, transparent)',
    },
    fill: { background: 'var(--accent)' },
  },
  transferable: {
    wrap: {
      border: '1.5px solid var(--copper)',
      background: 'color-mix(in oklab, var(--copper-soft) 80%, transparent)',
    },
    fill: {
      backgroundImage: 'repeating-linear-gradient(135deg, var(--copper) 0 3px, transparent 3px 7px)',
    },
  },
  missing: {
    wrap: {
      border: '1.5px dashed var(--danger)',
      background: 'color-mix(in oklab, var(--danger-soft) 80%, transparent)',
    },
    fill: {
      backgroundImage: 'radial-gradient(circle, var(--danger) 1.3px, transparent 1.6px)',
      backgroundSize: '6px 6px',
    },
  },
};

export function SupportStamp({ support }: { support: Support }) {
  const s = SUPPORT[support];
  return (
    <span className={`stamp ${s.stamp}`}>
      <s.Icon size={12} aria-hidden /> {s.label}
    </span>
  );
}

function SectionHead({
  eyebrow,
  title,
  id,
  children,
}: {
  eyebrow: string;
  title: string;
  id: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <p className="eyebrow">{eyebrow}</p>
        <h2 id={id} className="font-display text-[24px] font-semibold leading-tight">
          {title}
        </h2>
      </div>
      {children}
    </div>
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ───────────────────────────── demand ─────────────────────────────

const CHART_TERMS = 15;

export function DemandChart({ analysis }: { analysis: RadarAnalysisView }) {
  const { demand, totalJobs } = analysis;
  const top = demand.slice(0, CHART_TERMS);
  return (
    <section aria-labelledby="radar-demand" className="sheet p-4 sm:p-5">
      <SectionHead
        eyebrow="What the market asks for"
        title="Skill demand against your evidence"
        id="radar-demand"
      />
      <p className="mt-1 max-w-[70ch] text-sm text-muted">
        Each bar counts the postings that name the term. The filled part is must-have, the lighter part
        nice-to-have. The pattern and label show whether your <em>confirmed</em> evidence supports it.
      </p>
      <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-2" aria-label="Legend">
        {(['supported', 'transferable', 'missing'] as const).map((s) => (
          <li key={s} className="flex items-center gap-2 text-xs text-muted">
            <span className="inline-block h-3 w-8" style={{ ...BAR[s].wrap }}>
              <span className="block h-full w-1/2" style={BAR[s].fill} />
            </span>
            <SupportStamp support={s} />
          </li>
        ))}
      </ul>

      {top.length === 0 ? (
        <p className="mt-5 text-sm text-muted">
          No requirements could be read from these postings yet. Add postings that list requirements.
        </p>
      ) : (
        <ol className="mt-4 divide-y divide-line border-y hairline">
          {top.map((d) => {
            const skin = BAR[d.support];
            const width = Math.max(2, (d.jobCount / Math.max(1, totalJobs)) * 100);
            const mustPart = d.jobCount ? (d.mustCount / d.jobCount) * 100 : 0;
            return (
              <li
                key={d.termKey}
                className="grid gap-1.5 py-2.5 sm:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_minmax(0,15rem)] sm:items-center sm:gap-4"
              >
                <span className="min-w-0 break-words font-medium">{d.label}</span>
                <div className="h-5 w-full" role="presentation">
                  <div className="h-full" style={{ width: `${width}%`, ...skin.wrap }}>
                    <div className="h-full" style={{ width: `${mustPart}%`, ...skin.fill }} />
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                  <span>
                    <span className="numeral font-semibold text-ink">{d.jobCount}</span> of {totalJobs} offers
                    <span className="numeral">
                      {' '}
                      · {d.mustCount} must · {d.niceCount} nice
                    </span>
                  </span>
                  <SupportStamp support={d.support} />
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {demand.length > 0 && (
        <details className="mt-4">
          <summary className="cursor-pointer text-sm font-semibold underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-accent">
            View all {demand.length} terms as a table
          </summary>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[480px] border-collapse text-left text-sm">
              <caption className="sr-only">Terms requested by the postings in this set</caption>
              <thead>
                <tr className="border-b hairline text-xs text-muted">
                  <th scope="col" className="py-1.5 pr-3 font-semibold">
                    Term
                  </th>
                  <th scope="col" className="py-1.5 pr-3 font-semibold">
                    Offers
                  </th>
                  <th scope="col" className="py-1.5 pr-3 font-semibold">
                    Must-have
                  </th>
                  <th scope="col" className="py-1.5 pr-3 font-semibold">
                    Nice-to-have
                  </th>
                  <th scope="col" className="py-1.5 font-semibold">
                    Your evidence
                  </th>
                </tr>
              </thead>
              <tbody>
                {demand.map((d) => (
                  <tr key={d.termKey} className="border-b hairline">
                    <th scope="row" className="py-1.5 pr-3 font-medium">
                      {d.label}
                    </th>
                    <td className="numeral py-1.5 pr-3">{d.jobCount}</td>
                    <td className="numeral py-1.5 pr-3">{d.mustCount}</td>
                    <td className="numeral py-1.5 pr-3">{d.niceCount}</td>
                    <td className="py-1.5">
                      <SupportStamp support={d.support} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </section>
  );
}

// ───────────────────────────── strong matches ─────────────────────────────

export function StrongMatches({
  analysis,
  setId,
  jobs,
}: {
  analysis: RadarAnalysisView;
  setId: string;
  jobs: Map<string, RadarSetJobView>;
}) {
  const { strongMatches, options } = analysis;
  const pctValue = Math.round(options.strongThreshold * 100);
  const hidden = strongMatches.filter((m) => m.notYetApplied);
  return (
    <section aria-labelledby="radar-strong" className="sheet p-4 sm:p-5">
      <SectionHead eyebrow="Offers you may not have targeted" title="Strong matches" id="radar-strong">
        <form method="get" className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="set" value={setId} />
          <div>
            <label className="label" htmlFor="radar-threshold">
              Strong means at least
            </label>
            <select
              id="radar-threshold"
              name="threshold"
              defaultValue={String(options.strongThreshold)}
              className="field !w-auto"
            >
              {[1, 0.9, 0.8, 0.7, 0.6].map((v) => (
                <option key={v} value={v}>
                  {Math.round(v * 100)}% of must-haves
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="radar-min">
              With at least
            </label>
            <select
              id="radar-min"
              name="min"
              defaultValue={String(options.minMustHaves)}
              className="field !w-auto"
            >
              {[2, 3, 4, 5].map((v) => (
                <option key={v} value={v}>
                  {v} must-haves
                </option>
              ))}
            </select>
          </div>
          <button type="submit" className="btn btn-outline btn-sm">
            Apply
          </button>
        </form>
      </SectionHead>
      <p className="mt-1 max-w-[70ch] text-sm text-muted">
        At least {pctValue}% of the posting&apos;s must-haves are supported by confirmed evidence, and the
        posting has at least {options.minMustHaves} of them. This is a count of requirements, not a chance of
        getting the job.
      </p>
      {strongMatches.length === 0 ? (
        <p className="mt-5 text-sm text-muted">
          No posting in this set reaches that threshold with your confirmed evidence. See the unlock ranking
          below for what would change that.
        </p>
      ) : (
        <>
          <p className="mt-3 text-sm" aria-live="polite">
            <span className="numeral font-semibold">{strongMatches.length}</span> strong{' '}
            {strongMatches.length === 1 ? 'match' : 'matches'}
            {hidden.length > 0 && (
              <>
                , <span className="numeral font-semibold">{hidden.length}</span> with no application yet
              </>
            )}
            .
          </p>
          <ol className="mt-3 divide-y divide-line border-y hairline">
            {strongMatches.map((m) => {
              const job = jobs.get(m.jobId);
              return (
                <li
                  key={m.jobId}
                  className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3"
                >
                  <div className="min-w-0">
                    <p className="font-display text-[18px] font-semibold leading-snug">{m.title}</p>
                    <p className="text-sm text-muted">
                      {m.company || 'Employer not stated'} · <span className="numeral">{m.display}</span>
                    </p>
                    {m.missingMust.length > 0 && (
                      <p className="mt-0.5 text-xs text-muted">
                        Not yet supported: {m.missingMust.join(', ')}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    {m.notYetApplied ? (
                      <>
                        <span className="stamp stamp-copper">
                          <Stamp size={12} aria-hidden /> Not yet applied
                        </span>
                        <CreateApplicationButton setId={setId} jobId={m.jobId} />
                      </>
                    ) : (
                      <>
                        <span className="stamp stamp-muted">Application exists</span>
                        {job?.applicationId && (
                          <Link
                            className="btn btn-outline btn-sm"
                            href={`/applications/${job.applicationId}`}
                          >
                            Open application
                          </Link>
                        )}
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </>
      )}
    </section>
  );
}

// ───────────────────────────── unlock ─────────────────────────────

export function UnlockPanel({
  analysis,
  jobs,
}: {
  analysis: RadarAnalysisView;
  jobs: Map<string, RadarSetJobView>;
}) {
  const { singles, pairs } = analysis.unlock;
  return (
    <section aria-labelledby="radar-unlock" className="sheet p-4 sm:p-5">
      <SectionHead eyebrow="What to learn next" title="Unlock ranking" id="radar-unlock" />
      <p className="mt-1 max-w-[70ch] text-sm text-muted">
        For each term you cannot yet support, how many postings would reach the strong-match threshold if only
        that term were supported. Learning it and confirming the evidence is the only way it counts.
      </p>
      {singles.length === 0 ? (
        <p className="mt-5 text-sm text-muted">
          No single missing term would bring another posting to the threshold in this set.
        </p>
      ) : (
        <ol className="mt-4 divide-y divide-line border-y hairline">
          {singles.slice(0, 10).map((s, i) => (
            <li key={s.termKey} className="grid grid-cols-[2.5rem_minmax(0,1fr)] items-start gap-x-3 py-3">
              <span
                className="numeral text-right text-[28px] font-semibold leading-none text-accent"
                aria-hidden
              >
                {s.unlocks}
              </span>
              <div className="min-w-0">
                <p className="font-medium">
                  <span className="sr-only">{i + 1}. </span>
                  {s.statement}
                </p>
                <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                  <SupportStamp support={s.support} />
                  <span>Must-have in {plural(s.mustCount, 'posting')}</span>
                </p>
                <p className="mt-1 text-xs text-muted">
                  Would reach: {s.jobIds.map((id) => jobs.get(id)?.title || 'Untitled role').join(', ')}
                </p>
              </div>
            </li>
          ))}
        </ol>
      )}
      {pairs.length > 0 && (
        <div className="mt-5">
          <h3 className="font-display text-[18px] font-semibold">Best pairs</h3>
          <p className="text-xs text-muted">
            Only pairs that reach more postings than either term alone, among the top 10 terms above.
          </p>
          <ul className="mt-2 divide-y divide-line border-y hairline">
            {pairs.map((p) => (
              <li key={p.termKeys.join('+')} className="py-2 text-sm">
                {p.statement}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

// ───────────────────────────── rising ─────────────────────────────

export function RisingPanel({ analysis }: { analysis: RadarAnalysisView }) {
  const r = analysis.rising;
  return (
    <section aria-labelledby="radar-rising" className="sheet p-4 sm:p-5">
      <SectionHead eyebrow="Over time" title="Rising keywords" id="radar-rising" />
      {r.status === 'insufficient' ? (
        <div className="mt-3">
          <Note title="Not enough data yet">
            {r.reason} Capture dates are when each posting was added to the set.
          </Note>
        </div>
      ) : (
        <>
          <p className="mt-1 max-w-[70ch] text-sm text-muted">
            Newer half ({plural(r.newerJobs, 'posting')}, from{' '}
            {new Date(r.splitDate).toLocaleDateString('en-GB')}) against the older half (
            {plural(r.olderJobs, 'posting')}). A term is listed when its share of postings grew by at least 15
            points and it appears in at least 2 newer postings.
          </p>
          {r.terms.length === 0 ? (
            <p className="mt-4 text-sm text-muted">No term rose clearly between the two halves.</p>
          ) : (
            <ol className="mt-4 divide-y divide-line border-y hairline">
              {r.terms.map((t) => (
                <li
                  key={t.termKey}
                  className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5"
                >
                  <span className="font-medium">{t.label}</span>
                  <span className="flex flex-wrap items-center gap-3 text-xs text-muted">
                    <span className="numeral">
                      {t.olderCount} of {r.olderJobs} → {t.newerCount} of {r.newerJobs} postings
                    </span>
                    <SupportStamp support={t.support} />
                  </span>
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </section>
  );
}

// ───────────────────────────── per-job coverage ─────────────────────────────

export function CoverageList({
  analysis,
  setId,
  jobs,
}: {
  analysis: RadarAnalysisView;
  setId: string;
  jobs: Map<string, RadarSetJobView>;
}) {
  const rows = [...analysis.jobs].sort(
    (a, b) =>
      Number(b.strong) - Number(a.strong) ||
      (b.mustTotal ? b.mustSupported / b.mustTotal : -1) -
        (a.mustTotal ? a.mustSupported / a.mustTotal : -1) ||
      a.title.localeCompare(b.title, 'en'),
  );
  return (
    <section aria-labelledby="radar-coverage" className="sheet p-4 sm:p-5">
      <SectionHead eyebrow="Posting by posting" title="Coverage of each offer" id="radar-coverage" />
      <p className="mt-1 max-w-[70ch] text-sm text-muted">
        Must-haves supported by confirmed evidence, counted per posting. Logistics such as work authorization
        are never scored.
      </p>
      <ol className="mt-4 divide-y divide-line border-y hairline">
        {rows.map((c) => {
          const job = jobs.get(c.jobId);
          return (
            <li key={c.jobId} className="py-3">
              <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                <div className="min-w-0">
                  <p className="font-display text-[17px] font-semibold leading-snug">{c.title}</p>
                  <p className="text-sm text-muted">
                    {c.company || 'Employer not stated'} ·{' '}
                    <time dateTime={c.capturedAt}>
                      captured{' '}
                      {new Date(c.capturedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}
                    </time>
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {c.strong && <span className="stamp stamp-accent">Strong match</span>}
                  {c.applied && <span className="stamp stamp-muted">Application exists</span>}
                </div>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-3">
                {c.mustTotal > 0 && (
                  <span className="flex gap-0.5" aria-hidden>
                    {Array.from({ length: Math.min(c.mustTotal, 20) }, (_, i) => (
                      <span
                        // biome-ignore lint/suspicious/noArrayIndexKey: decorative, fixed-length meter
                        key={i}
                        className="inline-block h-2.5 w-2.5"
                        style={
                          i < c.mustSupported
                            ? { background: 'var(--accent)', border: '1px solid var(--accent)' }
                            : { border: '1px dashed var(--muted)' }
                        }
                      />
                    ))}
                  </span>
                )}
                <p className="numeral text-sm font-semibold">{c.display}</p>
              </div>
              {c.missingMust.length > 0 && (
                <p className="mt-1 text-xs text-muted">
                  Missing or unconfirmed must-haves: {c.missingMust.join(', ')}
                  {c.transferableMust.length > 0 && <> (transferable: {c.transferableMust.join(', ')})</>}
                </p>
              )}
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
                {job && (
                  <details className="min-w-0 basis-full sm:basis-auto">
                    <summary className="cursor-pointer text-sm font-semibold underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-accent">
                      Read the posting text
                    </summary>
                    <div className="mt-2 max-w-[80ch] border-l-2 border-line pl-3">
                      {job.sourceUrl && (
                        <p className="mb-1 flex items-center gap-1 text-xs text-muted">
                          <ExternalLink size={12} aria-hidden />{' '}
                          <span className="break-all">{job.sourceUrl}</span>
                        </p>
                      )}
                      <pre className="whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed text-muted">
                        {job.excerpt}
                        {job.excerpt.length >= 1200 ? '…' : ''}
                      </pre>
                    </div>
                  </details>
                )}
                {!c.applied && c.strong === false && job && (
                  <CreateApplicationButton setId={setId} jobId={c.jobId} />
                )}
                {job?.applicationId && (
                  <Link className="btn btn-ghost btn-sm" href={`/applications/${job.applicationId}`}>
                    <LinkIcon size={14} aria-hidden /> Open application
                  </Link>
                )}
                <RemoveJobButton setId={setId} jobId={c.jobId} title={c.title} />
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
