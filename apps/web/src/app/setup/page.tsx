import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getServices } from '@/server/services';
import { BrandMark, Wordmark } from '@/ui/brand';
import { SetupForm } from './setup-form';

export const metadata: Metadata = { title: 'Set up workspace' };
export const dynamic = 'force-dynamic';

export default async function SetupPage() {
  const s = await getServices();
  if (!(await s.auth.needsSetup())) redirect('/login');
  return (
    <main className="min-h-dvh flex items-center justify-center px-6 py-12">
      <div className="w-full max-w-[460px]">
        <div className="flex items-center gap-2.5 mb-10">
          <BrandMark size={26} />
          <Wordmark />
        </div>
        <p className="eyebrow mb-3">First run</p>
        <h1 className="text-[34px] font-semibold">Create your private workspace</h1>
        <p className="mt-3 text-sm text-muted">
          This creates the single owner account for this installation. There is no public sign-up. Your data stays in
          this deployment's database and storage volume.
        </p>
        <SetupForm requireToken={Boolean(s.env.bootstrapToken)} />
      </div>
    </main>
  );
}
