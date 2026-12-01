import type { Metadata } from 'next';
import { getStudioContext } from '@/server/context';
import { Note } from '@/ui/feedback';
import { PageHeader } from '@/ui/page-header';
import { Crumbs } from '@/ui/shell/shell';
import { ImportFlow } from '@/ui/skills/import-flow';

export const metadata: Metadata = { title: 'Import skills' };

export default async function ImportSkillsPage() {
  const { actor, services } = await getStudioContext();
  const curated = await services.skills.curatedCatalog();
  const canWrite = actor.role !== 'viewer';
  return (
    <div className="page page-narrow">
      <Crumbs items={[{ label: 'Skills', href: '/skills' }, { label: 'Import' }]} />
      <PageHeader
        eyebrow="Skill library"
        title="Import skills"
        lede="Preview first: see every skill, its license, scripts, requested permissions and audit findings, then choose what to import. Scripts are never run and nothing is enabled automatically."
      />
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
