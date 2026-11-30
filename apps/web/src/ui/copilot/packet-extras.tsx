'use client';

import { ClipboardList, FileStack, LoaderCircle } from 'lucide-react';
import { useId, useState } from 'react';
import { InlineError } from '@/ui/feedback';
import { useApiData } from './common';

interface Naming {
  zipName: string;
  files: Array<{ name: string; kind: string; format: string; note?: string }>;
  internalOnly: Array<{ name: string; note: string }>;
  combinedAvailable: boolean;
}

async function fetchFile(url: string, init?: RequestInit): Promise<{ blob: Blob; name: string } | string> {
  try {
    const res = await fetch(url, { credentials: 'same-origin', ...init });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      return body?.error?.message ?? 'The file could not be created.';
    }
    const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'file';
    return { blob: await res.blob(), name };
  } catch {
    return 'The file could not be created. Check your connection and try again.';
  }
}

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/**
 * Packet extras: file-name preview before building, an optional combined resume + letter PDF and the internal
 * checklist. The checklist is for the user only and is never part of the employer ZIP.
 */
export function PacketExtras({
  applicationId,
  canWrite,
  combined,
  onCombined,
}: {
  applicationId: string;
  canWrite: boolean;
  combined: boolean;
  onCombined: (v: boolean) => void;
}) {
  const uid = useId();
  const naming = useApiData<Naming>(
    `/packets/extras/naming?applicationId=${applicationId}&combined=${combined ? '1' : '0'}`,
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const n = naming.data;

  async function download(kind: 'md' | 'pdf' | 'combined') {
    setBusy(kind);
    setError(null);
    const r =
      kind === 'combined'
        ? await fetchFile('/api/v1/packets/extras/combined', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ applicationId }),
          })
        : await fetchFile(`/api/v1/packets/extras/checklist?applicationId=${applicationId}&format=${kind}`);
    setBusy(null);
    if (typeof r === 'string') setError(r);
    else save(r.blob, r.name);
  }

  return (
    <div className="mt-8 border-t hairline pt-5">
      <p className="eyebrow">Before you build</p>
      <h3 className="text-lg font-semibold">File names and extras</h3>
      {naming.error && (
        <div className="mt-2">
          <InlineError>{naming.error}</InlineError>
        </div>
      )}
      {n && (
        <>
          <ul
            aria-label="Files in the employer ZIP"
            className="mt-2 divide-y divide-line border-y hairline text-sm"
          >
            {n.files.map((f) => (
              <li key={f.name} className="flex flex-wrap items-baseline justify-between gap-x-3 py-1.5">
                <code className="min-w-0 break-all font-mono text-[12px]">{f.name}</code>
                <span className="text-xs text-muted capitalize">
                  {f.kind === 'combined' ? 'Combined PDF' : f.kind}
                </span>
              </li>
            ))}
            <li className="flex flex-wrap items-baseline justify-between gap-x-3 py-1.5">
              <code className="min-w-0 break-all font-mono text-[12px]">{n.zipName}</code>
              <span className="text-xs text-muted">The ZIP</span>
            </li>
          </ul>
          <p className="mt-1 text-xs text-muted">Names are plain text with no internal identifiers.</p>

          <label className="mt-3 flex min-h-[44px] items-start gap-2 text-sm" htmlFor={`${uid}-comb`}>
            <input
              id={`${uid}-comb`}
              type="checkbox"
              className="mt-1"
              checked={combined}
              disabled={!n.combinedAvailable}
              onChange={(e) => onCombined(e.target.checked)}
            />
            <span>
              Also include one combined PDF (resume, then cover letter) in the ZIP.
              {!n.combinedAvailable && (
                <span className="block text-xs text-muted">Needs an approved resume and letter.</span>
              )}
            </span>
          </label>

          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-outline btn-sm"
              disabled={!canWrite || !n.combinedAvailable || busy !== null}
              onClick={() => void download('combined')}
            >
              {busy === 'combined' ? (
                <LoaderCircle size={14} className="animate-spin" aria-hidden />
              ) : (
                <FileStack size={14} aria-hidden />
              )}
              Download combined PDF only
            </button>
          </div>

          <div className="mt-5 sheet p-3">
            <p className="eyebrow">Internal checklist · for you only</p>
            <p className="text-sm text-muted">
              Approvals, open checks and what to do before you submit. It is not part of the ZIP and must not
              be sent to an employer.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {(['md', 'pdf'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  className="btn btn-outline btn-sm"
                  disabled={busy !== null}
                  onClick={() => void download(f)}
                >
                  {busy === f ? (
                    <LoaderCircle size={14} className="animate-spin" aria-hidden />
                  ) : (
                    <ClipboardList size={14} aria-hidden />
                  )}
                  {f === 'md' ? 'Markdown' : 'PDF'}
                </button>
              ))}
            </div>
          </div>
        </>
      )}
      {error && (
        <div className="mt-2">
          <InlineError>{error}</InlineError>
        </div>
      )}
    </div>
  );
}
