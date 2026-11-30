'use client';

import * as Dialog from '@radix-ui/react-dialog';
import { LoaderCircle, Plus, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { InlineError } from '@/ui/feedback';

type Mode = 'paste' | 'url';

export function NewApplication({
  candidateId,
  candidateName,
  profiles,
}: {
  candidateId: string;
  candidateName: string;
  profiles: { id: string; title: string; isDefault: boolean }[];
}) {
  const router = useRouter();
  const uid = useId();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>('paste');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(form: FormData) {
    setBusy(true);
    setError(null);
    try {
      const text = String(form.get('text') ?? '');
      const url = String(form.get('url') ?? '').trim();
      const created = await api<{ id: string }>('/applications', {
        body: {
          candidateId,
          profileId: form.get('profileId') || undefined,
          ...(mode === 'paste' ? { text } : { url }),
        },
      });
      setOpen(false);
      router.push(`/applications/${created.id}`);
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not create the application.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <button type="button" className="btn btn-primary">
          <Plus size={16} aria-hidden /> New application
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-ink/30" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[calc(100dvh-24px)] w-[min(640px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto sheet p-6 shadow-[var(--shadow-paper)] rise">
          <div className="flex items-start justify-between">
            <div>
              <p className="eyebrow">For {candidateName}</p>
              <Dialog.Title className="font-display text-[26px] font-semibold mt-1">
                New application
              </Dialog.Title>
            </div>
            <Dialog.Close className="btn btn-ghost btn-icon btn-sm" aria-label="Close">
              <X size={17} aria-hidden />
            </Dialog.Close>
          </div>
          <Dialog.Description className="text-sm text-muted mt-2">
            Job pages are treated as untrusted text. Only readable text is stored, as an immutable snapshot.
          </Dialog.Description>

          <form action={submit} className="mt-5 grid gap-4">
            <fieldset className="m-0 flex min-w-0 gap-1 border-0 border-b p-0 hairline">
              <legend className="sr-only">Job source</legend>
              {(
                [
                  ['paste', 'Paste text'],
                  ['url', 'Import from URL'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={mode === value}
                  data-state={mode === value ? 'active' : 'inactive'}
                  className="paper-tab"
                  onClick={() => setMode(value)}
                >
                  {label}
                </button>
              ))}
            </fieldset>

            {mode === 'paste' ? (
              <div>
                <label className="label" htmlFor={`${uid}-text`}>
                  Job posting text
                </label>
                <textarea
                  id={`${uid}-text`}
                  name="text"
                  required
                  rows={12}
                  maxLength={200000}
                  className="field font-mono text-[13px] leading-relaxed"
                  placeholder="Paste the full posting: title, company, requirements, nice-to-haves, location and any sponsorship line."
                />
              </div>
            ) : (
              <div>
                <label className="label" htmlFor={`${uid}-url`}>
                  Job page URL
                </label>
                <input
                  id={`${uid}-url`}
                  name="url"
                  type="url"
                  required
                  className="field"
                  placeholder="https://jobs.example.com/roles/123"
                  autoComplete="off"
                />
                <p className="mt-1 text-xs text-muted">
                  Only this one page is fetched. Private networks are refused. If a page needs a login or is
                  rendered by script, paste the text instead.
                </p>
              </div>
            )}

            <div>
              <label className="label" htmlFor={`${uid}-profile`}>
                Career lens
              </label>
              <select
                id={`${uid}-profile`}
                name="profileId"
                className="field"
                defaultValue={profiles.find((p) => p.isDefault)?.id ?? profiles[0]?.id ?? ''}
              >
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                    {p.isDefault ? ' (default)' : ''}
                  </option>
                ))}
              </select>
            </div>

            {error && <InlineError>{error}</InlineError>}
            <div className="flex justify-end gap-2 pt-2">
              <Dialog.Close className="btn btn-ghost" type="button">
                Cancel
              </Dialog.Close>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy && <LoaderCircle size={16} className="animate-spin" aria-hidden />} Create application
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
