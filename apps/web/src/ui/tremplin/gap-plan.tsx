'use client';

/**
 * Offer card: send the offer's missing / unconfirmed skills to Tremplin so it can plan the learning. Shown only when the
 * candidate has a Tremplin link and at least one requirement is not backed by a confirmed fact. Nothing goes to an employer.
 */
import { ExternalLink, GraduationCap, LoaderCircle } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/lib/api';
import { InlineError } from '@/ui/feedback';
import { errorMessage, type GapPlanResult, gapStatusMessage, safeExternalUrl } from './format';
import { useTremplinLink } from './use-tremplin-link';

export function TremplinGapPlan({
  candidateId,
  applicationId,
  gapCount,
  canWrite,
}: {
  candidateId: string;
  applicationId: string;
  gapCount: number;
  canWrite: boolean;
}) {
  const { state } = useTremplinLink(candidateId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<GapPlanResult | null>(null);

  if (!canWrite || gapCount === 0 || state.status !== 'ready' || !state.link) return null;

  async function plan() {
    setBusy(true);
    setError(null);
    try {
      setResult(
        await api<GapPlanResult>(`/applications/${applicationId}/tremplin/plan-gap`, {
          method: 'POST',
          body: {},
        }),
      );
    } catch (e) {
      setError(errorMessage(e, 'Tremplin could not plan these gaps.'));
    } finally {
      setBusy(false);
    }
  }

  const openUrl = result ? safeExternalUrl(result.openUrl) : null;
  return (
    <div className="mt-4 max-w-[78ch] border-l-2 border-accent bg-accent-soft/40 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 flex-1 text-sm">
          <strong>
            {gapCount} requirement{gapCount === 1 ? ' is' : 's are'} missing or unconfirmed.
          </strong>{' '}
          <span className="text-muted">
            Tremplin can turn them into a learning plan. The offer and its missing skills are sent to your own
            Tremplin, never to an employer.
          </span>
        </p>
        <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => void plan()}>
          {busy ? (
            <LoaderCircle size={15} className="animate-spin" aria-hidden />
          ) : (
            <GraduationCap size={15} aria-hidden />
          )}
          Plan these gaps in Tremplin
        </button>
      </div>
      {error && (
        <div className="mt-3">
          <InlineError>{error}</InlineError>
        </div>
      )}
      <div aria-live="polite">
        {result && (
          <div className="mt-3 border-t hairline pt-3 text-sm">
            <p className="font-semibold">{gapStatusMessage(result.status)}</p>
            {result.message && <p className="mt-1 text-muted">{result.message}</p>}
            {result.skillsSent.length > 0 && (
              <>
                <p className="eyebrow mt-3">Skills sent</p>
                <ul className="mt-1 flex flex-wrap gap-1.5">
                  {result.skillsSent.map((s) => (
                    <li key={s} className="stamp stamp-muted">
                      {s}
                    </li>
                  ))}
                </ul>
              </>
            )}
            {openUrl && (
              <p className="mt-3">
                <a
                  href={openUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-semibold text-accent underline underline-offset-2"
                >
                  Open in Tremplin <ExternalLink size={13} aria-hidden />
                  <span className="sr-only">(opens in a new tab)</span>
                </a>
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
