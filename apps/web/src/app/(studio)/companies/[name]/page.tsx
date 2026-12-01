import { FileText, TriangleAlert } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getStudioContext } from '@/server/context';
import { EmptyState } from '@/ui/feedback';
import { PrintButton } from '@/ui/ledger/print-button';
import { Crumbs } from '@/ui/shell/shell';
import { ViewedCandidate } from '@/ui/shell/viewed-candidate';

export const metadata: Metadata = { title: 'Employer ledger' };

const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const when = (d: Date | null) => (d ? day.format(d) : 'not dated');

function decode(name: string) {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

export default async function CompanyLedgerPage({
  params,
  searchParams,
}: {
  params: Promise<{ name: string }>;
  searchParams: Promise<{ candidateId?: string }>;
}) {
  const { name } = await params;
  const { candidateId } = await searchParams;
  const { actor, services, current } = await getStudioContext();
  const company = decode(name);
  const id = candidateId ?? current?.id;
  if (!id) notFound();
  const candidate = await services.candidates.get(actor, id).catch(() => null);
  if (!candidate) notFound();
  const ledger = await services.applicationInsight.employerLedger(actor, id, company);

  const crumbs = [
    { label: 'Desk', href: '/desk' },
    { label: candidate.displayName, href: `/candidates/${id}` },
    { label: ledger.company || company },
  ];
  if (ledger.applications.length === 0) {
    return (
      <div className="mx-auto max-w-[900px] px-4 py-8 sm:px-8 sm:py-12">
        <ViewedCandidate candidateId={id} />
        <Crumbs items={crumbs} />
        <EmptyState
          eyebrow="Employer ledger"
          title={`No applications to ${company} for ${candidate.displayName}`}
          action={
            <Link href="/desk" className="btn btn-primary">
              Back to the Desk
            </Link>
          }
        >
          The ledger lists what was prepared for one employer. It reads only this candidate's own
          applications.
        </EmptyState>
      </div>
    );
  }

  return (
    <div className="ledger-page mx-auto max-w-[900px] px-4 py-8 sm:px-8 sm:py-12">
      <ViewedCandidate candidateId={id} />
      <Crumbs items={crumbs} />
      <header className="border-b hairline pb-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <p className="eyebrow">
            Employer story ledger · {candidate.displayName}
            {candidate.isDemo && ' · synthetic'}
          </p>
          <PrintButton />
        </div>
        <h1 className="mt-2 break-words text-[34px] font-semibold leading-[1.05] sm:text-[44px]">
          {ledger.company}
        </h1>
        <p className="mt-3 max-w-[66ch] text-muted">{ledger.basis}</p>
        <p className="mt-1 text-xs text-muted">
          Read on <time dateTime={ledger.generatedAt.toISOString()}>{when(ledger.generatedAt)}</time>.
        </p>
      </header>

      {/* ── contradictions ── */}
      <section aria-labelledby="alerts-h" className="mt-8">
        <h2 id="alerts-h" className="text-[24px] font-semibold">
          Things to check <span className="numeral text-muted">({ledger.alerts.length})</span>
        </h2>
        {ledger.alerts.length === 0 ? (
          <p className="mt-2 text-sm text-muted">
            No differences found in dates, salary, notice period, years of experience or motivation across
            this candidate's approved documents and answers. This compares wording and numbers only; it cannot
            tell whether a statement is true.
          </p>
        ) : (
          <ul className="mt-3 space-y-4">
            {ledger.alerts.map((a) => (
              <li key={a.id} className="sheet print-avoid-break p-4">
                <p className="flex flex-wrap items-center gap-2 font-semibold">
                  <span className="stamp stamp-copper">
                    <TriangleAlert size={11} aria-hidden /> Check
                  </span>
                  {a.title}
                </p>
                <p className="mt-1 text-sm text-muted">{a.explanation}</p>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  {a.quotes.map((q) => (
                    <figure key={`${q.href}-${q.text}`} className="min-w-0">
                      <blockquote className="border-l-2 border-line-strong pl-3 text-[15px] break-words">
                        {q.text}
                      </blockquote>
                      <figcaption className="mt-1 text-xs">
                        <Link href={q.href} className="text-accent underline underline-offset-2">
                          {q.label}
                        </Link>
                      </figcaption>
                    </figure>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* ── applications ── */}
      <section aria-labelledby="apps-h" className="mt-10">
        <h2 id="apps-h" className="text-[24px] font-semibold">
          Applications
        </h2>
        <ul className="mt-2 divide-y divide-line border-y hairline">
          {ledger.applications.map((a) => (
            <li key={a.id} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 py-3">
              <Link href={a.href} className="min-w-0 font-semibold underline underline-offset-4">
                {a.jobTitle}
              </Link>
              <span className="stamp stamp-muted">{a.status}</span>
              <span className="numeral text-xs text-muted">
                created {when(a.createdAt)}
                {a.appliedAt ? ` · marked applied ${when(a.appliedAt)}` : ''}
              </span>
            </li>
          ))}
        </ul>
      </section>

      {/* ── documents ── */}
      <section aria-labelledby="docs-h" className="mt-10">
        <h2 id="docs-h" className="text-[24px] font-semibold">
          Resume and letter versions
        </h2>
        {ledger.documents.length === 0 ? (
          <p className="mt-2 text-sm text-muted">No resume or letter exists for these applications yet.</p>
        ) : (
          <ul className="mt-2 space-y-4">
            {ledger.documents.map((d) => (
              <li key={d.documentId} className="print-avoid-break border-b hairline pb-4">
                <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <FileText size={15} className="shrink-0 text-muted" aria-hidden />
                  <Link href={d.href} className="font-semibold underline underline-offset-4">
                    {d.title}
                  </Link>
                  <span className="eyebrow">{d.kind}</span>
                  {d.state === 'approved' ? (
                    <span className="stamp stamp-success">
                      Approved · revision {d.versionNumber} · {when(d.approvedAt)}
                    </span>
                  ) : (
                    <span className="stamp stamp-warning">Draft, not approved</span>
                  )}
                  {d.editedSinceApproval && (
                    <span className="stamp stamp-warning">Edited since approval</span>
                  )}
                </p>
                <p className="mt-1 text-xs text-muted">
                  For {d.jobTitle}
                  {d.contentHash && (
                    <>
                      {' · '}version fingerprint{' '}
                      <span className="font-mono">{d.contentHash.slice(0, 10)}</span>
                    </>
                  )}
                </p>
                {d.exports.length > 0 && (
                  <p className="mt-1 text-xs text-muted">
                    Final exports: {d.exports.map((e) => `${e.filename} (${when(e.createdAt)})`).join(', ')}
                  </p>
                )}
                {d.letterText && (
                  <details open className="mt-2">
                    <summary className="cursor-pointer text-sm font-semibold no-print">Letter text</summary>
                    <p className="mt-2 max-w-[72ch] whitespace-pre-line text-[15px]">{d.letterText}</p>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* ── answers ── */}
      <section aria-labelledby="answers-h" className="mt-10">
        <h2 id="answers-h" className="text-[24px] font-semibold">
          Approved answers
        </h2>
        {ledger.answers.length === 0 ? (
          <p className="mt-2 text-sm text-muted">No answer has been approved for this employer yet.</p>
        ) : (
          <ol className="mt-2 divide-y divide-line border-y hairline">
            {ledger.answers.map((a) => (
              <li key={a.questionId} className="print-avoid-break py-3">
                <p className="text-sm font-semibold">{a.question}</p>
                <p className="mt-1 max-w-[72ch] whitespace-pre-line text-[15px]">{a.answer}</p>
                <p className="mt-1 text-xs text-muted">
                  <Link href={a.href} className="text-accent underline underline-offset-2">
                    {a.jobTitle}
                  </Link>
                  {' · '}revision {a.revision} · approved {when(a.approvedAt)}
                </p>
              </li>
            ))}
          </ol>
        )}
      </section>

      {/* ── packets ── */}
      <section aria-labelledby="packets-h" className="mt-10">
        <h2 id="packets-h" className="text-[24px] font-semibold">
          Packets built
        </h2>
        {ledger.packets.length === 0 ? (
          <p className="mt-2 text-sm text-muted">No application packet was built for this employer.</p>
        ) : (
          <ul className="mt-2 divide-y divide-line border-y hairline">
            {ledger.packets.map((p) => (
              <li key={p.id} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 py-3">
                <Link href={p.href} className="font-semibold underline underline-offset-4">
                  {p.filename}
                </Link>
                <span className="numeral text-xs text-muted">
                  version {p.version} · {when(p.createdAt)} · {Math.max(1, Math.round(p.sizeBytes / 1024))} KB
                  · checksum <span className="font-mono">{p.checksumShort}</span>
                </span>
                <span className="text-xs text-muted">{p.jobTitle}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
