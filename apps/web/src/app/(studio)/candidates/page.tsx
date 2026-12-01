import type { Metadata } from 'next';
import Link from 'next/link';
import { getStudioContext } from '@/server/context';
import { Crumbs } from '@/ui/shell/shell';
import { NewCandidate } from './new-candidate';

export const metadata: Metadata = { title: 'Candidates' };

export default async function CandidatesPage({ searchParams }: { searchParams: Promise<{ new?: string }> }) {
  const { candidates, current } = await getStudioContext();
  const sp = await searchParams;
  return (
    <div className="mx-auto max-w-[1100px] px-4 sm:px-8 py-8 sm:py-12">
      <Crumbs items={[{ label: 'Candidates' }]} />
      <div className="flex flex-wrap items-end justify-between gap-4 border-b hairline pb-5">
        <div>
          <p className="eyebrow">Identities</p>
          <h1 className="mt-2 text-[40px] font-semibold">Candidates</h1>
          <p className="mt-2 text-sm text-muted max-w-[60ch]">
            Each candidate is a separate career record. Search, drafting and exports only ever use the
            selected candidate.
          </p>
        </div>
        <NewCandidate defaultOpen={sp.new === '1'} />
      </div>
      <table className="w-full mt-2 text-sm">
        <caption className="sr-only">Candidates in this workspace</caption>
        <thead>
          <tr className="text-left">
            <th scope="col" className="eyebrow font-normal py-3">
              Name
            </th>
            <th scope="col" className="eyebrow font-normal py-3 hidden md:table-cell">
              Headline
            </th>
            <th scope="col" className="eyebrow font-normal py-3 hidden sm:table-cell">
              Locale
            </th>
            <th scope="col" className="eyebrow font-normal py-3 text-right">
              Revision
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line border-t hairline">
          {candidates.map((c) => (
            <tr key={c.id} className="group">
              <td className="py-4 pr-4">
                <Link
                  href={`/candidates/${c.id}`}
                  className="font-display text-[18px] font-semibold group-hover:text-accent"
                >
                  {c.displayName}
                </Link>
                <Link
                  href={`/candidates/${c.id}/profile`}
                  className="ml-3 text-sm text-muted underline underline-offset-4 hover:text-accent"
                >
                  Profile
                </Link>
                {c.id === current?.id && (
                  <span className="stamp stamp-accent ml-2 align-middle">Selected</span>
                )}
                {c.isDemo && <span className="stamp stamp-copper ml-2 align-middle">Synthetic</span>}
              </td>
              <td className="py-4 pr-4 text-muted hidden md:table-cell">{c.headline ?? '—'}</td>
              <td className="py-4 pr-4 numeral text-muted hidden sm:table-cell">{c.locale}</td>
              <td className="py-4 numeral text-muted text-right">r{c.revision}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {candidates.length === 0 && (
        <p className="py-10 text-center text-muted">No candidates yet. Create the first one.</p>
      )}
    </div>
  );
}
