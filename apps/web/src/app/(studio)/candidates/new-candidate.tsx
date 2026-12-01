'use client';

import * as Dialog from '@radix-ui/react-dialog';
import { LoaderCircle, Plus, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { InlineError } from '@/ui/feedback';
import { setCandidateCookie } from '@/ui/shell/candidate-switcher';

export function NewCandidate({ defaultOpen = false }: { defaultOpen?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(defaultOpen);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(form: FormData) {
    setBusy(true);
    setError(null);
    try {
      const name = String(form.get('displayName') ?? '');
      const c = await api<{ id: string }>('/candidates', {
        body: {
          displayName: name,
          headline: form.get('headline') || undefined,
          contact: {
            fullName: name,
            email: form.get('email') || undefined,
            location: form.get('location') || undefined,
            links: [],
          },
          locale: form.get('locale'),
        },
      });
      setCandidateCookie(c.id);
      setOpen(false);
      router.push(`/candidates/${c.id}/profile`);
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not create the candidate.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <button type="button" className="btn btn-primary">
          <Plus size={16} aria-hidden /> New candidate
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-ink/30" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[min(520px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 sheet p-6 shadow-[var(--shadow-paper)] rise">
          <div className="flex items-start justify-between">
            <div>
              <p className="eyebrow">New identity</p>
              <Dialog.Title className="font-display text-[26px] font-semibold mt-1">
                Create a candidate
              </Dialog.Title>
            </div>
            <Dialog.Close className="btn btn-ghost btn-icon btn-sm" aria-label="Close">
              <X size={17} aria-hidden />
            </Dialog.Close>
          </div>
          <Dialog.Description className="text-sm text-muted mt-2">
            Start with the basics. You will land on the candidate's Profile page to fill in experience and
            skills, or import a resume and other sources.
          </Dialog.Description>
          <form action={submit} className="mt-5 grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className="label" htmlFor="nc-name">
                Full name
              </label>
              <input
                id="nc-name"
                name="displayName"
                required
                maxLength={160}
                className="field"
                autoComplete="off"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="nc-headline">
                Headline (optional)
              </label>
              <input
                id="nc-headline"
                name="headline"
                maxLength={240}
                className="field"
                placeholder="e.g. Backend engineer moving into applied AI"
              />
            </div>
            <div>
              <label className="label" htmlFor="nc-email">
                Email (optional)
              </label>
              <input id="nc-email" name="email" type="email" className="field" autoComplete="off" />
            </div>
            <div>
              <label className="label" htmlFor="nc-location">
                Location (optional)
              </label>
              <input id="nc-location" name="location" className="field" />
            </div>
            <div>
              <label className="label" htmlFor="nc-locale">
                English variant
              </label>
              <select id="nc-locale" name="locale" className="field" defaultValue="en-GB">
                <option value="en-GB">British English</option>
                <option value="en-US">American English</option>
                <option value="en-CA">Canadian English</option>
              </select>
            </div>
            {error && (
              <div className="sm:col-span-2">
                <InlineError>{error}</InlineError>
              </div>
            )}
            <div className="sm:col-span-2 flex justify-end gap-2 pt-2">
              <Dialog.Close className="btn btn-ghost" type="button">
                Cancel
              </Dialog.Close>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy && <LoaderCircle size={16} className="animate-spin" aria-hidden />} Create candidate
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
