'use client';

import { ClipboardPaste, GitBranch, Link2, LoaderCircle, Upload, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { InlineError, Note } from '@/ui/feedback';

export type Mode = 'paste' | 'upload' | 'linkedin' | 'github';

const TABS: Array<{ id: Mode; label: string; Icon: typeof Upload }> = [
  { id: 'paste', label: 'Paste text', Icon: ClipboardPaste },
  { id: 'upload', label: 'Upload file', Icon: Upload },
  { id: 'linkedin', label: 'LinkedIn', Icon: Link2 },
  { id: 'github', label: 'GitHub repository', Icon: GitBranch },
];

interface ImportResult {
  duplicate: boolean;
  source: { title: string };
  counts: { claims: number; linked: number; skippedRejected: number };
}

export function ImportDialog({
  candidateId,
  open,
  onClose,
  onImported,
  initialMode = 'paste',
  initialGithubUrl = '',
}: {
  candidateId: string;
  open: boolean;
  onClose: () => void;
  onImported: () => void;
  /** Tab to show when the panel opens (the Profile page opens it on GitHub or LinkedIn). */
  initialMode?: Mode;
  initialGithubUrl?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<Mode>(initialMode);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const uid = useId();

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      setMode(initialMode);
      d.showModal();
    }
    if (!open && d.open) d.close();
  }, [open, initialMode]);

  async function submit(fn: () => Promise<ImportResult>) {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const r = await fn();
      setResult(r);
      onImported();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'The import failed. Nothing was saved.');
    } finally {
      setBusy(false);
    }
  }

  async function upload(f: FormData, origin: 'resume' | 'linkedin') {
    const file = f.get('file');
    if (!(file instanceof File) || file.size === 0)
      throw new ApiError(400, 'bad_request', 'Choose a file to upload.');
    f.set('origin', origin);
    const res = await fetch(`/api/v1/candidates/${candidateId}/sources`, {
      method: 'POST',
      body: f,
      credentials: 'same-origin',
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok)
      throw new ApiError(
        res.status,
        json?.error?.code ?? 'error',
        json?.error?.message ?? 'The upload failed.',
      );
    return json as ImportResult;
  }

  function onTabKey(e: React.KeyboardEvent, i: number) {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const next = TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length]!;
    setMode(next.id);
    document.getElementById(`${uid}-tab-${next.id}`)?.focus();
  }

  const panel = `${uid}-panel`;

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      aria-labelledby={`${uid}-title`}
      className="m-0 ml-auto h-dvh max-h-dvh w-full max-w-[520px] bg-surface text-ink border-l hairline p-0 backdrop:bg-ink/40"
    >
      <div className="flex h-full flex-col">
        <div className="flex items-start justify-between gap-4 border-b hairline px-5 py-4">
          <div>
            <p className="eyebrow">Source vault</p>
            <h2 id={`${uid}-title`} className="mt-1 text-[22px] font-semibold">
              Import a source
            </h2>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            onClick={onClose}
            aria-label="Close import panel"
          >
            <X size={18} aria-hidden />
          </button>
        </div>

        <div
          role="tablist"
          aria-label="Source type"
          className="flex flex-wrap gap-1 border-b hairline px-4 pt-3"
        >
          {TABS.map((t, i) => (
            <button
              key={t.id}
              id={`${uid}-tab-${t.id}`}
              type="button"
              role="tab"
              aria-selected={mode === t.id}
              aria-controls={panel}
              tabIndex={mode === t.id ? 0 : -1}
              className="paper-tab flex items-center gap-1.5 !px-3"
              onClick={() => {
                setMode(t.id);
                setError(null);
                setResult(null);
              }}
              onKeyDown={(e) => onTabKey(e, i)}
            >
              <t.Icon size={14} aria-hidden /> {t.label}
            </button>
          ))}
        </div>

        <div
          id={panel}
          role="tabpanel"
          aria-labelledby={`${uid}-tab-${mode}`}
          className="flex-1 overflow-y-auto px-5 py-5"
        >
          {mode === 'paste' && (
            <form
              className="space-y-4"
              action={(f) =>
                submit(() =>
                  api<ImportResult>(`/candidates/${candidateId}/sources`, {
                    body: { mode: 'text', kind: 'text_note', title: f.get('title'), text: f.get('text') },
                  }),
                )
              }
            >
              <p className="text-sm text-muted">
                Paste a CV, career notes, project descriptions or a cover letter you wrote. The original text
                is kept unchanged.
              </p>
              <div>
                <label className="label" htmlFor={`${uid}-pt`}>
                  Title
                </label>
                <input
                  id={`${uid}-pt`}
                  name="title"
                  required
                  maxLength={200}
                  className="field"
                  placeholder="e.g. CV 2026 (text)"
                />
              </div>
              <div>
                <label className="label" htmlFor={`${uid}-px`}>
                  Text
                </label>
                <textarea
                  id={`${uid}-px`}
                  name="text"
                  required
                  rows={12}
                  className="field resize-y font-mono text-[13px]"
                />
              </div>
              <Submit busy={busy} label="Import and extract" />
            </form>
          )}

          {mode === 'upload' && (
            <form className="space-y-4" action={(f) => submit(() => upload(f, 'resume'))}>
              <p className="text-sm text-muted">
                PDF, DOCX, TXT or Markdown, up to 10 MB. Files are checked by content, not just by name.
                Macro-enabled documents are refused. Scanned images need OCR, which is not enabled.
              </p>
              <div>
                <label className="label" htmlFor={`${uid}-ut`}>
                  Title (optional)
                </label>
                <input
                  id={`${uid}-ut`}
                  name="title"
                  maxLength={200}
                  className="field"
                  placeholder="Defaults to the file name"
                />
              </div>
              <div>
                <label className="label" htmlFor={`${uid}-uf`}>
                  File
                </label>
                <input
                  id={`${uid}-uf`}
                  name="file"
                  type="file"
                  required
                  accept=".pdf,.docx,.txt,.md,.markdown"
                  className="field !py-2"
                />
              </div>
              <Submit busy={busy} label="Upload and extract" />
            </form>
          )}

          {mode === 'linkedin' && (
            <div className="space-y-6">
              <Note title="No scraping, no sign-in">
                A LinkedIn profile link on its own is only a reference, not evidence. Paste the profile
                sections you copied, or upload the profile PDF or text export you downloaded from your own
                account.
              </Note>
              <form
                className="space-y-4"
                action={(f) =>
                  submit(() =>
                    api<ImportResult>(`/candidates/${candidateId}/sources`, {
                      body: {
                        mode: 'text',
                        kind: 'linkedin_paste',
                        title: f.get('title') || 'LinkedIn profile paste',
                        text: f.get('text'),
                      },
                    }),
                  )
                }
              >
                <div>
                  <label className="label" htmlFor={`${uid}-lt`}>
                    Title
                  </label>
                  <input
                    id={`${uid}-lt`}
                    name="title"
                    maxLength={200}
                    className="field"
                    defaultValue="LinkedIn profile paste"
                  />
                </div>
                <div>
                  <label className="label" htmlFor={`${uid}-lx`}>
                    Pasted profile sections
                  </label>
                  <textarea
                    id={`${uid}-lx`}
                    name="text"
                    required
                    rows={8}
                    className="field resize-y font-mono text-[13px]"
                  />
                </div>
                <Submit busy={busy} label="Import pasted profile" />
              </form>
              <form
                className="space-y-4 border-t hairline pt-5"
                action={(f) => submit(() => upload(f, 'linkedin'))}
              >
                <div>
                  <label className="label" htmlFor={`${uid}-lf`}>
                    Or upload an exported profile (PDF, TXT)
                  </label>
                  <input
                    id={`${uid}-lf`}
                    name="file"
                    type="file"
                    required
                    accept=".pdf,.txt,.md"
                    className="field !py-2"
                  />
                </div>
                <Submit busy={busy} label="Upload export" />
              </form>
            </div>
          )}

          {mode === 'github' && (
            <form
              className="space-y-4"
              action={(f) =>
                submit(() =>
                  api<ImportResult>(`/candidates/${candidateId}/sources`, {
                    body: { mode: 'github', url: f.get('url') },
                  }),
                )
              }
            >
              <p className="text-sm text-muted">
                Reads a public repository through the GitHub API only: description, language, README and
                top-level file names. Nothing is cloned or run, secret-looking content is skipped or redacted.
                Observed facts never claim you wrote the code — you confirm that yourself.
              </p>
              <div>
                <label className="label" htmlFor={`${uid}-gu`}>
                  Repository URL
                </label>
                <input
                  id={`${uid}-gu`}
                  name="url"
                  type="url"
                  required
                  className="field"
                  defaultValue={initialGithubUrl}
                  key={initialGithubUrl}
                  placeholder="https://github.com/owner/repository"
                />
              </div>
              <Submit busy={busy} label="Read repository" />
            </form>
          )}

          <div aria-live="polite" className="mt-5 space-y-3">
            {error && <InlineError>{error}</InlineError>}
            {result && (
              <Note tone="success" title={result.duplicate ? 'Already imported' : 'Imported for review'}>
                {result.duplicate
                  ? `${result.source.title} matches an existing source, so no facts were added.`
                  : `${result.counts.claims} new proposed fact${result.counts.claims === 1 ? '' : 's'}${
                      result.counts.linked ? `, ${result.counts.linked} matched to existing facts` : ''
                    }${result.counts.skippedRejected ? `, ${result.counts.skippedRejected} skipped because you rejected them before` : ''}. Nothing is trusted until you confirm it.`}
              </Note>
            )}
          </div>
        </div>
      </div>
    </dialog>
  );
}

function Submit({ busy, label }: { busy: boolean; label: string }) {
  return (
    <button type="submit" className="btn btn-primary" disabled={busy}>
      {busy && <LoaderCircle size={15} className="animate-spin" aria-hidden />} {label}
    </button>
  );
}
