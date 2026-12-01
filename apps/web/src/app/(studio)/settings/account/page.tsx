import type { Metadata } from 'next';
import { getStudioContext } from '@/server/context';
import { Note } from '@/ui/feedback';
import { PageHeader } from '@/ui/page-header';
import { Crumbs } from '@/ui/shell/shell';
import { SettingsNav } from '../settings-nav';
import { PasswordForm } from './password-form';

export const metadata: Metadata = { title: 'Account' };
export const dynamic = 'force-dynamic';

export default async function AccountPage() {
  const { actor } = await getStudioContext();
  const isDemo = 'isDemo' in actor && Boolean(actor.isDemo);
  return (
    <div className="page">
      <Crumbs items={[{ label: 'Settings' }, { label: 'Account' }]} />
      <PageHeader
        rule={false}
        eyebrow="Sign-in"
        title="Account"
        lede="Change the password you sign in with. Other browsers signed in to this account are signed out; this one stays signed in."
      />
      <SettingsNav />
      <div className="mt-5 max-w-[460px]">
        {isDemo ? (
          <Note tone="info" title="Demo workspace">
            The demo desk has no password. Create your own account from the sign-in page.
          </Note>
        ) : (
          <PasswordForm />
        )}
        <p className="mt-6 text-sm text-muted">
          Forgot it entirely? On the machine that runs Resume Studio, run{' '}
          <code className="text-ink">pnpm --filter @resume-studio/services reset-password -- --email …</code>{' '}
          (prefix with <code className="text-ink">docker compose exec web</code> under Docker). No e-mail is
          involved.
        </p>
      </div>
    </div>
  );
}
