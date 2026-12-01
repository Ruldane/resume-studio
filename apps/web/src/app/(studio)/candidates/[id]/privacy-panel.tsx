'use client';

import { Download, LoaderCircle, TriangleAlert } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { errorText } from '@/ui/copilot/common';
import { InlineError, Note } from '@/ui/feedback';

interface DryRun {
  confirmationToken: string;
  expiresAt: string;
  candidate: { id: string; displayName: string };
  willDelete: { rows: Record<string, number>; storedFiles: number };
  irreversible: true;
}

const LABEL: Record<string, string> = {
  career_profiles: 'Career lenses',
  sources: 'Sources',
  source_snapshots: 'Source snapshots',
  source_spans: 'Source spans',
  evidence_claims: 'Evidence claims',
  claim_supports: 'Claim supports',
  candidate_answers: 'Answer bank entries',
  applications: 'Applications',
  matches: 'Requirement matches',
  conversations: 'Conversations',
  messages: 'Chat messages',
  documents: 'Documents',
  document_versions: 'Document versions',
  proposals: 'Proposals',
  artifacts: 'Exported files',
  questions: 'Application questions',
  answer_versions: 'Answer versions',
  application_packets: 'Application packets',
  application_notes: 'Interview and follow-up notes',
  runs: 'Runs',
  run_steps: 'Run steps',
  run_events: 'Run events',
  evaluations: 'Evaluations',
};
const label = (k: string) => LABEL[k] ?? k.replace(/_/g, ' ');

export function PrivacyPanel({
  candidateId,
  candidateName,
  isDemo,
  canDelete,
}: {
  candidateId: string;
  candidateName: string;
  isDemo: boolean;
  canDelete: boolean;
}) {
  const router = useRouter();
  const [plan, setPlan] = useState<DryRun | null>(null);
  const [typed, setTyped] = useState('');
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState<'plan' | 'delete' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  async function review() {
    setBusy('plan');
    setError(null);
    try {
      setPlan(await api<DryRun>(`/candidates/${candidateId}/deletion`, { body: {} }));
      setTyped('');
      setUnderstood(false);
    } catch (e) {
      setError(errorText(e, 'Could not prepare the deletion summary.'));
    } finally {
      setBusy(null);
    }
  }

  async function confirm() {
    if (!plan) return;
    setBusy('delete');
    setError(null);
    try {
      const r = await api<{ state: string }>(`/candidates/${candidateId}`, {
        method: 'DELETE',
        body: { confirmationToken: plan.confirmationToken, confirmName: typed },
      });
      setResult(
        r.state === 'storage_pending'
          ? 'The candidate data was deleted. Some stored files could not be removed yet; ask the administrator to retry the storage cleanup.'
          : 'The candidate and all linked data were deleted.',
      );
      setPlan(null);
      setTimeout(() => {
        router.push('/candidates');
        router.refresh();
      }, 1500);
    } catch (e) {
      setError(errorText(e, 'The candidate could not be deleted.'));
    } finally {
      setBusy(null);
    }
  }

  const rows = plan
    ? Object.entries(plan.willDelete.rows)
        .filter(([, n]) => n > 0)
        .sort(([a], [b]) => label(a).localeCompare(label(b)))
    : [];
  const nameMatches = typed === candidateName;

  return (
    <section id="privacy" aria-labelledby="privacy-h" className="mt-14 border-t hairline pt-8">
      <p className="eyebrow">Your data</p>
      <h2 id="privacy-h" className="mt-1 text-[24px] font-semibold">
        Data and privacy
      </h2>
      <p className="mt-1 max-w-[66ch] text-sm text-muted">
        Everything stored for {candidateName} can be downloaded or permanently deleted. Data of other
        candidates is never included.
      </p>

      <div className="mt-6 grid gap-10 lg:grid-cols-2">
        <div>
          <h3 className="text-[18px] font-semibold">Download a copy</h3>
          <p className="mt-1 text-sm text-muted">
            The JSON bundle holds profiles, sources, claims, documents, applications, questions, answers and
            conversations. The ZIP adds the stored source files, exported files and packets.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <a
              className="btn btn-outline"
              href={`/api/v1/candidates/${candidateId}/export`}
              download
              aria-label={`Download ${candidateName} data as JSON`}
            >
              <Download size={16} aria-hidden /> Download JSON
            </a>
            <a
              className="btn btn-outline"
              href={`/api/v1/candidates/${candidateId}/export?format=zip`}
              download
              aria-label={`Download ${candidateName} data and files as ZIP`}
            >
              <Download size={16} aria-hidden /> Download ZIP with files
            </a>
          </div>
        </div>

        <div>
          <h3 className="text-[18px] font-semibold">Delete this candidate</h3>
          {isDemo ? (
            <p className="mt-1 text-sm text-muted">
              Deletion is disabled: this is a synthetic demo candidate that ships with the workspace.
            </p>
          ) : !canDelete ? (
            <p className="mt-1 text-sm text-muted">Only the workspace owner can delete a candidate.</p>
          ) : result ? (
            <p role="status" className="mt-2 text-sm">
              {result}
            </p>
          ) : !plan ? (
            <>
              <p className="mt-1 text-sm text-muted">
                Step 1 shows exactly what would be removed. Nothing is deleted until you confirm in step 2.
              </p>
              <button
                type="button"
                className="btn btn-outline mt-3"
                onClick={review}
                disabled={busy !== null}
              >
                {busy === 'plan' && <LoaderCircle size={16} className="animate-spin" aria-hidden />} Review
                what will be deleted
              </button>
            </>
          ) : (
            <div className="mt-2 grid gap-3">
              <Note tone="warning" title="This cannot be undone">
                Permanent deletion removes the rows listed below and the stored files, and scrubs the
                candidate from audit metadata. Download a copy first if you may need it. Backups are not
                touched.
              </Note>
              <div>
                <p className="text-sm font-semibold">Step 1 · What will be deleted</p>
                <ul className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                  {rows.map(([k, n]) => (
                    <li key={k} className="flex justify-between gap-3 border-b hairline py-1">
                      <span>{label(k)}</span>
                      <span className="numeral">{n.toLocaleString('en-GB')}</span>
                    </li>
                  ))}
                  <li className="flex justify-between gap-3 border-b hairline py-1">
                    <span>Stored files</span>
                    <span className="numeral">{plan.willDelete.storedFiles.toLocaleString('en-GB')}</span>
                  </li>
                </ul>
                <p className="mt-2 text-xs text-muted">
                  This summary is valid until{' '}
                  {new Date(plan.expiresAt).toLocaleTimeString('en-GB', {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                  .
                </p>
              </div>
              <form
                className="grid gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (nameMatches && understood) void confirm();
                }}
              >
                <p className="text-sm font-semibold">Step 2 · Confirm</p>
                <div>
                  <label className="label" htmlFor="del-name">
                    Type the candidate name exactly: <span className="numeral">{candidateName}</span>
                  </label>
                  <input
                    id="del-name"
                    className="field"
                    value={typed}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(e) => setTyped(e.target.value)}
                    aria-invalid={typed.length > 0 && !nameMatches}
                  />
                </div>
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={understood}
                    onChange={(e) => setUnderstood(e.target.checked)}
                  />
                  <span>I understand that this deletion is permanent and cannot be undone.</span>
                </label>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="submit"
                    className="btn btn-danger"
                    disabled={!nameMatches || !understood || busy !== null}
                  >
                    {busy === 'delete' ? (
                      <LoaderCircle size={16} className="animate-spin" aria-hidden />
                    ) : (
                      <TriangleAlert size={16} aria-hidden />
                    )}{' '}
                    Delete permanently
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => setPlan(null)}
                    disabled={busy !== null}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            </div>
          )}
          {error && (
            <div className="mt-2">
              <InlineError>{error}</InlineError>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
