import type { Metadata } from 'next';
import { getStudioContext } from '@/server/context';
import { Note } from '@/ui/feedback';
import { PageHeader } from '@/ui/page-header';
import { Crumbs } from '@/ui/shell/shell';
import { SettingsNav } from '../settings-nav';
import { BudgetManager } from './budget-manager';

export const metadata: Metadata = { title: 'AI budget' };
export const dynamic = 'force-dynamic';

export default async function BudgetPage() {
  const { actor, services } = await getStudioContext();
  const view = await services.budget.get(actor);
  const canManage = actor.kind === 'user' && actor.role === 'owner';
  return (
    <div className="page">
      <Crumbs items={[{ label: 'Settings' }, { label: 'Budget' }]} />
      <PageHeader
        rule={false}
        eyebrow="Cost control"
        title="AI budget"
        lede="Caps on how many model calls and tokens this workspace may spend per day and per month. Every provider call checks the caps first, and a call is refused with a clear message once a cap is reached. Windows are UTC calendar days and months."
      />
      <SettingsNav />
      <div className="mt-5 grid gap-3">
        {!canManage && (
          <Note tone="warning" title="Read-only">
            Only the workspace owner can change the budget.
          </Note>
        )}
        <Note tone="info" title="Soft caps">
          A call already in flight when a cap is crossed still finishes, so concurrent work can overshoot
          slightly. Token caps are enforced once already reached because tokens are only known after a call.
        </Note>
      </div>
      <BudgetManager canManage={canManage} initial={{ limits: view.limits, usage: view.usage }} />
    </div>
  );
}
