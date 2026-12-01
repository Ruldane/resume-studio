import { TASK_CLASS_LABELS, TASK_CLASSES } from '@resume-studio/services';
import type { Metadata } from 'next';
import { getStudioContext } from '@/server/context';
import { Note } from '@/ui/feedback';
import { Crumbs } from '@/ui/shell/shell';
import { SettingsNav } from '../settings-nav';
import { RoutingManager } from './routing-manager';

export const metadata: Metadata = { title: 'AI routing' };
export const dynamic = 'force-dynamic';

export default async function AiRoutingPage() {
  const { actor, services } = await getStudioContext();
  const [routing, providers, tasks] = await Promise.all([
    services.modelRouting.get(actor),
    services.providers.list(actor),
    services.modelTasks.list(actor, { status: 'open' }),
  ]);
  const canManage = actor.kind === 'user' && actor.role === 'owner';
  return (
    <div className="mx-auto max-w-[1100px] px-4 py-8 sm:px-8 sm:py-12">
      <Crumbs items={[{ label: 'Settings' }, { label: 'AI routing' }]} />
      <SettingsNav />
      <header className="border-b hairline pb-6 pt-6">
        <p className="eyebrow">Execution mode</p>
        <h1 className="mt-2 text-[40px] font-semibold leading-[1.05]">AI routing</h1>
        <p className="mt-2 max-w-[66ch] text-muted">
          Choose who does the model work for each kind of task: an AI provider of this workspace (through its
          API) or your external agent (Claude Code or Codex connected over MCP). Whichever answers, the same
          checks apply: schemas, evidence grounding, and nothing is approved for you.
        </p>
      </header>
      <div className="mt-5 grid gap-3">
        {!canManage && (
          <Note tone="warning" title="Read-only">
            Only the workspace owner can change the AI routing.
          </Note>
        )}
        <Note tone="info" title="What it costs">
          External agent: Claude Code or Codex does the reasoning through MCP; Resume Studio makes no provider
          call and spends no API budget. The agent needs an integration token with the “Act as the model”
          permission (Settings &gt; Integrations).
        </Note>
      </div>
      <RoutingManager
        canManage={canManage}
        initial={routing}
        classes={TASK_CLASSES.map((c) => ({ id: c, ...TASK_CLASS_LABELS[c] }))}
        providers={providers.map((p) => ({
          id: p.id,
          label: p.label,
          model: p.model,
          enabled: p.enabled,
          isDefault: p.isDefault,
        }))}
        tasks={tasks}
      />
    </div>
  );
}
