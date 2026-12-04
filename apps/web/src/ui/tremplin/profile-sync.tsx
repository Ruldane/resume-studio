'use client';

/**
 * Profile: compact "Sync from Tremplin" action. Visible when the candidate has a Tremplin link, otherwise a small pointer to
 * Settings -> Integrations. Imported facts arrive as PROPOSED and are reviewed in the evidence vault; nothing is confirmed here.
 */
import { CircleCheck, GraduationCap, LoaderCircle, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { InlineError } from '@/ui/feedback';
import { describeSync, describeSyncSources, errorMessage, type SyncResult } from './format';
import { useTremplinLink } from './use-tremplin-link';

export function TremplinProfileSync({ candidateId, canWrite }: { candidateId: string; canWrite: boolean }) {
  const { state, reload } = useTremplinLink(candidateId);
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SyncResult | null>(null);

  // Loading, route not deployed or load error: show nothing rather than a dead control.
  if (state.status !== 'ready') return null;

  const evidenceHref = `/candidates/${candidateId}/evidence`;

  async function sync() {
    setBusy(true);
    setError(null);
    try {
      setResult(
        await api<SyncResult>(`/candidates/${candidateId}/tremplin/sync`, { method: 'POST', body: {} }),
      );
      await reload();
      router.refresh();
    } catch (e) {
      setError(errorMessage(e, 'The Tremplin sync failed.'));
    } finally {
      setBusy(false);
    }
  }

  if (!state.link) {
    return (
      <p className="flex flex-wrap items-center gap-2 text-sm text-muted">
        <GraduationCap size={16} aria-hidden />
        <span>
          Learn with Tremplin?{' '}
          <Link
            href="/settings/integrations#tremplin"
            className="font-semibold text-accent underline underline-offset-2"
          >
            Connect it in Settings &rarr; Integrations
          </Link>{' '}
          to import quiz results and study sessions as facts you confirm.
        </span>
      </p>
    );
  }

  const last = state.link.lastSyncAt ? new Date(state.link.lastSyncAt).toLocaleString('en-GB') : null;
  return (
    <section aria-labelledby="tremplin-sync-h" className="sheet p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="eyebrow">Tremplin</p>
          <h2 id="tremplin-sync-h" className="mt-0.5 text-[17px] font-semibold">
            Sync from Tremplin
          </h2>
          <p className="mt-0.5 text-xs text-muted">
            Quiz results, study sessions and programmes come in as proposed facts.{' '}
            {last ? `Last sync ${last}.` : 'Never synced.'}
          </p>
        </div>
        {canWrite && (
          <button type="button" className="btn btn-accent btn-sm" disabled={busy} onClick={() => void sync()}>
            {busy ? (
              <LoaderCircle size={15} className="animate-spin" aria-hidden />
            ) : (
              <RefreshCw size={15} aria-hidden />
            )}
            Sync now
          </button>
        )}
      </div>
      {error && (
        <div className="mt-3">
          <InlineError>{error}</InlineError>
        </div>
      )}
      <div aria-live="polite">
        {result && (
          <div className="mt-3 border-t hairline pt-3 text-sm">
            <p className="flex items-start gap-2 font-semibold">
              <CircleCheck size={15} className="mt-0.5 shrink-0 text-success" aria-hidden />
              {describeSync(result)}
            </p>
            <p className="mt-0.5 text-xs text-muted">From {describeSyncSources(result.items)}.</p>
            <p className="mt-2">
              <Link href={evidenceHref} className="font-semibold text-accent underline underline-offset-2">
                {result.created > 0
                  ? `Review ${result.created} proposed fact${result.created === 1 ? '' : 's'} in the evidence vault`
                  : 'Open the evidence vault'}
              </Link>
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
