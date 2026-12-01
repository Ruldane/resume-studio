import { Radar } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getStudioContext } from '@/server/context';
import { EmptyState, Note } from '@/ui/feedback';
import { DeleteSetButton, ImportPanel, NewSetForm } from '@/ui/radar/radar-actions';
import {
  CoverageList,
  DemandChart,
  RisingPanel,
  StrongMatches,
  UnlockPanel,
} from '@/ui/radar/radar-sections';
import { Crumbs } from '@/ui/shell/shell';

export const metadata: Metadata = { title: 'Market radar' };
export const dynamic = 'force-dynamic';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const num = (v: string | undefined) => (v === undefined || v === '' ? undefined : Number(v));

export default async function RadarPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const { actor, services, current } = await getStudioContext();
  const profiles = current ? await services.candidates.listProfiles(actor, current.id) : [];
  const sets = current ? await services.radar.list(actor, { candidateId: current.id }) : [];
  const selected = sets.find((s) => s.id === one(sp.set)) ?? sets[0] ?? null;

  const detail = selected ? await services.radar.get(actor, selected.id) : null;
  let analysis = null;
  let optionsError: string | null = null;
  if (selected) {
    try {
      analysis = await services.radar.analyze(actor, selected.id, {
        strongThreshold: num(one(sp.threshold)),
        minMustHaves: num(one(sp.min)),
      });
    } catch {
      optionsError = 'Those threshold values are not valid; showing the defaults.';
      analysis = await services.radar.analyze(actor, selected.id);
    }
  }
  const jobs = new Map((detail?.jobs ?? []).map((j) => [j.jobId, j]));
  const lens = selected?.profileId ? profiles.find((p) => p.id === selected.profileId) : null;

  return (
    <div className="mx-auto max-w-[1180px] px-4 py-8 sm:px-8 sm:py-12">
      <Crumbs items={[{ label: 'Market radar' }]} />
      <header className="border-b hairline pb-6">
        <p className="eyebrow">Market survey {current ? `· ${current.displayName}` : ''}</p>
        <h1 className="mt-2 text-[40px] font-semibold leading-[1.05]">Market radar</h1>
        <p className="mt-2 max-w-[66ch] text-muted">
          Collect 20 to 60 postings and see which skills the market asks for next to{' '}
          {current ? current.displayName : 'the candidate'}
          &apos;s confirmed evidence: offers worth a second look, the skill that would open the most of them,
          and keywords on the rise. Everything here is counted by rules, with no model calls and no scores.
        </p>
      </header>

      {!current ? (
        <EmptyState eyebrow="No candidate" title="Create a candidate first">
          A radar always belongs to one candidate.{' '}
          <Link className="underline" href="/candidates">
            Go to candidates
          </Link>
          .
        </EmptyState>
      ) : (
        <>
          <nav aria-label="Radar sets" className="mt-6 flex flex-wrap items-start gap-3">
            {sets.length > 0 && (
              <ul className="flex flex-wrap gap-1.5">
                {sets.map((s) => (
                  <li key={s.id}>
                    <Link
                      href={`/radar?set=${s.id}`}
                      aria-current={selected?.id === s.id ? 'page' : undefined}
                      className={`btn btn-sm ${selected?.id === s.id ? 'btn-primary' : 'btn-outline'}`}
                    >
                      {s.name} <span className="numeral opacity-70">{s.jobCount}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            <NewSetForm
              candidateId={current.id}
              profiles={profiles.map((p) => ({ id: p.id, title: p.title }))}
              autoOpen={sets.length === 0}
            />
          </nav>

          {!selected || !detail || !analysis ? (
            <EmptyState eyebrow="No radar yet" title="Start a radar set">
              <Radar className="mx-auto mb-2 text-accent" size={28} aria-hidden />
              Name a set, then paste postings or URLs. Postings added here are not applications.
            </EmptyState>
          ) : (
            <div className="mt-6 grid gap-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-[26px] font-semibold">{selected.name}</h2>
                  <p className="text-sm text-muted">
                    {lens ? `Lens: ${lens.title}` : 'Whole candidate'} ·{' '}
                    <span className="numeral">{analysis.confirmedClaims}</span> confirmed claims counted
                    {analysis.capturedFrom && analysis.capturedTo && (
                      <>
                        {' '}
                        · captured {new Date(analysis.capturedFrom).toLocaleDateString('en-GB')} to{' '}
                        {new Date(analysis.capturedTo).toLocaleDateString('en-GB')}
                      </>
                    )}
                  </p>
                </div>
                <DeleteSetButton setId={selected.id} name={selected.name} />
              </div>

              {optionsError && <Note tone="warning">{optionsError}</Note>}

              <ImportPanel setId={selected.id} count={detail.jobs.length} max={detail.max} />

              {detail.jobs.length === 0 ? (
                <EmptyState eyebrow="Empty set" title="No postings yet">
                  Add postings above to map what the market asks for.
                </EmptyState>
              ) : (
                <>
                  {analysis.confirmedClaims === 0 && (
                    <Note tone="warning" title="No confirmed evidence yet">
                      Nothing can count as supported until claims are confirmed in the candidate&apos;s
                      evidence. Unconfirmed claims never support a term.
                    </Note>
                  )}
                  <DemandChart analysis={analysis} />
                  <StrongMatches analysis={analysis} setId={selected.id} jobs={jobs} />
                  <UnlockPanel analysis={analysis} jobs={jobs} />
                  <RisingPanel analysis={analysis} />
                  <CoverageList analysis={analysis} setId={selected.id} jobs={jobs} />
                  <p className="font-mono text-[11px] text-muted">
                    metric {analysis.metricVersion} · taxonomy {analysis.taxonomyVersion} · extraction{' '}
                    {analysis.extractionVersion} · input {analysis.inputHash.slice(0, 12)}
                    {analysis.cached ? ' · cached' : ''}
                  </p>
                </>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
