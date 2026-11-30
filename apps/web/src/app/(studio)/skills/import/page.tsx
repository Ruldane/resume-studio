import type { Metadata } from 'next';
import { getStudioContext } from '@/server/context';
import { Note } from '@/ui/feedback';
import { Crumbs } from '@/ui/shell/shell';
import { ImportFlow } from '@/ui/skills/import-flow';

export const metadata: Metadata = { title: 'Import skills' };

export default async function ImportSkillsPage() {
  const { actor, services } = await getStudioContext();
  const curated = await services.skills.curatedCatalog();
  const canWrite = actor.role !== 'viewer';
  return (
    <div className="mx-auto max-w-[920px] px-4 py-8 sm:px-8 sm:py-12">
      <Crumbs items={[{ label: 'Skills', href: '/skills' }, { label: 'Import' }]} />
      <header className="border-b hairline pb-6">
        <p className="eyebrow">Skill library</p>
        <h1 className="mt-2 text-[40px] font-semibold leading-[1.05]">Import skills</h1>
        <p className="mt-2 max-w-[62ch] text-muted">
          Preview first: see every skill, its license, scripts, requested permissions and audit findings, then
          choose what to import. Scripts are never run and nothing is enabled automatically.
        </p>
      </header>
      {canWrite ? (
        <ImportFlow curated={curated} />
      ) : (
        <div className="mt-6">
          <Note tone="info" title="Read-only access">
            Your role cannot import skills.
          </Note>
        </div>
      )}
    </div>
  );
}
