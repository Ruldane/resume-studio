import { PROVIDER_LABELS, PROVIDER_TYPES } from '@resume-studio/services';
import type { Metadata } from 'next';
import { getStudioContext } from '@/server/context';
import { Note } from '@/ui/feedback';
import { Crumbs } from '@/ui/shell/shell';
import { SettingsNav } from '../settings-nav';
import { ProviderManager, type ProviderRow } from './provider-manager';

export const metadata: Metadata = { title: 'AI providers' };

export default async function ProvidersPage() {
  const { actor, services } = await getStudioContext();
  const views = await services.providers.list(actor);
  const rows: ProviderRow[] = views.map((v) => ({
    ...v,
    createdAt: v.createdAt.toISOString(),
    updatedAt: v.updatedAt.toISOString(),
  }));
  const canManage = actor.kind === 'user' && actor.role === 'owner';
  return (
    <div className="mx-auto max-w-[1100px] px-4 py-8 sm:px-8 sm:py-12">
      <Crumbs items={[{ label: 'Settings' }, { label: 'AI providers' }]} />
      <SettingsNav />
      <header className="border-b hairline pb-6 pt-6">
        <p className="eyebrow">Connections</p>
        <h1 className="mt-2 text-[40px] font-semibold leading-[1.05]">AI providers</h1>
        <p className="mt-2 max-w-[62ch] text-muted">
          Bring your own API key. Keys are encrypted on the server and never stored in your browser. Model IDs
          are yours to configure; nothing is chosen or switched for you, and a run never falls back to another
          provider.
        </p>
      </header>
      <div className="mt-5 grid gap-3">
        {actor.isDemo && (
          <Note tone="info" title="Demo workspace">
            Providers added here are for trying the app. Use only your own keys, and never real candidate data
            in the demo.
          </Note>
        )}
        {!canManage && (
          <Note tone="warning" title="Read-only">
            Only the workspace owner can add, change or test providers.
          </Note>
        )}
        <Note tone="info" title="What is sent where">
          Testing a provider sends only a short synthetic prompt. Runs send the selected candidate's evidence,
          job text and documents to the provider you choose, only after you enable data sharing for it.
        </Note>
      </div>
      <ProviderManager
        providers={rows}
        canManage={canManage}
        typeLabels={PROVIDER_LABELS}
        types={[...PROVIDER_TYPES]}
      />
    </div>
  );
}
