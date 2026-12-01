import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getServices } from '@/server/services';
import { getSessionActor } from '@/server/session';
import { BrandMark, Wordmark } from '@/ui/brand';
import { SetupForm } from '../setup/setup-form';

export const metadata: Metadata = { title: 'Create an account' };
export const dynamic = 'force-dynamic';

export default async function RegisterPage() {
  if (await getSessionActor()) redirect('/desk');
  const s = await getServices();
  if (await s.auth.needsSetup()) redirect('/setup');
  if (!s.auth.signupOpen()) redirect('/login');
  return (
    <main className="min-h-dvh flex items-center justify-center px-6 py-12">
      <div className="w-full max-w-[460px]">
        <div className="flex items-center gap-2.5 mb-10">
          <BrandMark size={26} />
          <Wordmark />
        </div>
        <p className="eyebrow mb-3">New account</p>
        <h1 className="page-title">Create an account</h1>
        <p className="mt-3 text-sm text-muted">
          You get your own private workspace. Candidates, documents and keys are never shared with other
          accounts on this installation.
        </p>
        <SetupForm
          requireToken={Boolean(s.env.bootstrapToken)}
          endpoint="/auth/register"
          submitLabel="Create account"
        />
      </div>
    </main>
  );
}
