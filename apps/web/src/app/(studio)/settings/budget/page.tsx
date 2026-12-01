import type { Metadata } from 'next';
import { getStudioContext } from '@/server/context';
import { Note } from '@/ui/feedback';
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
    <div className="mx-auto max-w-[1100px] px-4 py-8 sm:px-8 sm:py-12">
      <Crumbs items={[{ label: 'Settings' }, { label: 'Budget' }]} />
      <SettingsNav />
      <header className="border-b hairline pb-6 pt-6">
        <p className="eyebrow">Cost control</p>
        <h1 className="mt-2 text-[40px] font-semibold leading-[1.05]">AI budget</h1>
        <p className="mt-2 max-w-[66ch] text-muted">
          Caps on how many model calls and tokens this workspace may spend per day and per month. Every
          provider call checks the caps first, and a call is refused with a clear message once a cap is
          reached. Windows are UTC calendar days and months.
        </p>
      </header>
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
