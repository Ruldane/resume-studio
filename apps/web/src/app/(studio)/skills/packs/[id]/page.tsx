import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getStudioContext } from '@/server/context';
import { Crumbs } from '@/ui/shell/shell';
import { StatusStamp } from '@/ui/skills/common';
import { shortHash } from '@/ui/skills/format';

export const metadata: Metadata = { title: 'Pack audit' };

export default async function PackAuditPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { actor, services } = await getStudioContext();
  const audit = await services.skills.packAudit(actor, id).catch(() => null);
  if (!audit) notFound();
  const { pack } = audit;

  return (
    <div className="mx-auto max-w-[1100px] px-4 py-8 sm:px-8 sm:py-12">
      <Crumbs items={[{ label: 'Skills', href: '/skills' }, { label: pack.name }]} />
      <header className="border-b hairline pb-5">
        <p className="eyebrow">Pack audit</p>
        <h1 className="mt-2 text-[34px] font-semibold leading-[1.1]">{pack.name}</h1>
        <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-4">
          <div>
            <dt className="eyebrow">Origin</dt>
            <dd>{pack.origin}</dd>
          </div>
          <div>
            <dt className="eyebrow">Pinned source ref</dt>
            <dd className="font-mono text-xs">
              {pack.sourceRef ? shortHash(pack.sourceRef) : 'none (not from a repository)'}
            </dd>
          </div>
          <div>
            <dt className="eyebrow">License</dt>
            <dd>{pack.license ?? 'not recorded'}</dd>
          </div>
          <div>
            <dt className="eyebrow">Source</dt>
            <dd className="break-words font-mono text-xs">{pack.sourceUrl ?? 'bundled with the app'}</dd>
          </div>
        </dl>
        <p className="mt-3 max-w-[75ch] text-sm text-muted">
          This is the stored audit from import time ({audit.totals.skills} skills,{' '}
          {audit.totals.withBlockingFindings} with blocking findings, {audit.totals.withScripts} containing
          scripts). Nothing is downloaded or re-run here. Script files are never executed. The skill count
          comes from the discovered directories, not a hardcoded number.
          {audit.curated &&
            ` This is the curated pack pinned to commit ${audit.curated.ref} (${audit.curated.license}); the pin changes only through an explicit re-import.`}
        </p>
      </header>

      <div className="mt-6 overflow-x-auto">
        <table className="w-full min-w-[720px] text-left text-sm">
          <caption className="sr-only">Audit of every skill in {pack.name}</caption>
          <thead>
            <tr className="border-b hairline">
              {['Skill', 'Status', 'License', 'Requests', 'Findings'].map((h) => (
                <th key={h} scope="col" className="py-2 pr-3 eyebrow font-normal">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {audit.skills.map((s) => (
              <tr key={s.skillId} className="border-b border-line align-top">
                <th scope="row" className="py-2 pr-3 font-normal">
                  <a
                    className="font-display text-[16px] font-semibold underline-offset-2 hover:underline"
                    href={`/skills/${s.skillId}`}
                  >
                    {s.name}
                  </a>
                  {s.hasScripts && <span className="stamp stamp-warning ml-2">Scripts, never run</span>}
                </th>
                <td className="py-2 pr-3">
                  <StatusStamp status={s.status} />
                </td>
                <td className="py-2 pr-3">{s.license ?? 'none'}</td>
                <td className="py-2 pr-3 font-mono text-xs">{s.requestedTools.join(', ') || 'none'}</td>
                <td className="py-2">
                  <p>
                    {s.findingCounts.block} blocking, {s.findingCounts.warn} warnings
                  </p>
                  {s.topFindings.length > 0 && (
                    <ul className="mt-1 list-disc pl-4 text-xs text-muted">
                      {s.topFindings.map((f) => (
                        <li key={f.code + f.message}>{f.message}</li>
                      ))}
                    </ul>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
