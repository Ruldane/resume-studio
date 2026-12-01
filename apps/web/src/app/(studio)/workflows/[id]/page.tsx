import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getStudioContext } from '@/server/context';
import { PageHeader } from '@/ui/page-header';
import { Crumbs } from '@/ui/shell/shell';
import { WorkflowEditor } from '@/ui/skills/workflow-editor';

export const metadata: Metadata = { title: 'Workflow' };

export default async function WorkflowPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { actor, services } = await getStudioContext();
  const wf = await services.workflows.get(actor, id).catch(() => null);
  if (!wf) notFound();
  const [skillOptions, catalog, providers] = await Promise.all([
    services.workflows.skillOptions(actor),
    services.workflows.operationCatalog(actor),
    services.providers.list(actor),
  ]);
  const plain = JSON.parse(JSON.stringify({ versions: wf.versions, gates: wf.mandatoryGates })) as {
    versions: React.ComponentProps<typeof WorkflowEditor>['versions'];
    gates: React.ComponentProps<typeof WorkflowEditor>['mandatory'];
  };

  return (
    <div className="page">
      <Crumbs items={[{ label: 'Workflows', href: '/workflows' }, { label: wf.name }]} />
      <PageHeader
        eyebrow={<>{wf.builtin ? 'Built-in workflow' : 'Custom workflow'}</>}
        title={<>{wf.name}</>}
        lede={<>{wf.description}</>}
      />
      <div className="mt-6">
        <WorkflowEditor
          workflowId={wf.id}
          builtin={wf.builtin}
          activeVersionId={wf.active?.id ?? null}
          versions={plain.versions}
          mandatory={plain.gates}
          skillOptions={skillOptions}
          catalog={catalog}
          providers={providers.map((p) => ({
            id: p.id,
            label: p.label,
            enabled: p.enabled,
            dataConsent: p.dataConsent,
          }))}
          canWrite={actor.role !== 'viewer'}
        />
      </div>
    </div>
  );
}
