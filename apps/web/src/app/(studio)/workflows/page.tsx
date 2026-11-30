import { Lock } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getStudioContext } from '@/server/context';
import { Crumbs } from '@/ui/shell/shell';
import { NewWorkflow } from '@/ui/skills/new-workflow';

export const metadata: Metadata = { title: 'Workflows' };

export default async function WorkflowsPage() {
  const { actor, services } = await getStudioContext();
  const list = await services.workflows.list(actor);
  const template = list.find((w) => w.builtin);
  const templateNodes = template
    ? ((await services.workflows.get(actor, template.id)).active?.nodes ?? [])
    : [];
  const canWrite = actor.role !== 'viewer';

  return (
    <div className="mx-auto max-w-[1100px] px-4 py-8 sm:px-8 sm:py-12">
      <Crumbs items={[{ label: 'Workflows' }]} />
      <header className="flex flex-wrap items-end justify-between gap-4 border-b hairline pb-6">
        <div>
          <p className="eyebrow">Controlled steps</p>
          <h1 className="mt-2 text-[40px] font-semibold leading-[1.05]">Workflows</h1>
          <p className="mt-2 max-w-[62ch] text-muted">
            Ordered steps with optional skills and conditions. Factual verification, the policy check and your
            approval are mandatory gates: they stay in every workflow. Every edit saves a new version; runs
            keep the version they started with.
          </p>
        </div>
        {canWrite && templateNodes.length > 0 && (
          <NewWorkflow templateNodes={JSON.parse(JSON.stringify(templateNodes))} />
        )}
      </header>
      <ul className="mt-6 grid gap-3 sm:grid-cols-2">
        {list.map((w, i) => (
          <li key={w.id} className="rise" style={{ animationDelay: `${i * 40}ms` }}>
            <Link
              href={`/workflows/${w.id}`}
              className="sheet group flex h-full flex-col gap-2 p-4 transition-shadow hover:shadow-md focus-visible:outline-2 focus-visible:outline-accent"
            >
              <div className="flex items-start justify-between gap-2">
                <p className="eyebrow">{w.builtin ? 'Built-in workflow' : 'Custom workflow'}</p>
                {w.builtin && (
                  <span className="stamp stamp-copper">
                    <Lock size={12} aria-hidden /> Gates locked
                  </span>
                )}
              </div>
              <h2 className="font-display text-[22px] font-semibold leading-snug group-hover:underline">
                {w.name}
              </h2>
              <p className="line-clamp-3 text-sm text-muted">{w.description}</p>
              <p className="mt-auto font-mono text-[11px] text-muted">
                {w.stepCount} steps · active v{w.activeVersion ?? '—'} · {w.versionCount} version
                {w.versionCount === 1 ? '' : 's'}
              </p>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
