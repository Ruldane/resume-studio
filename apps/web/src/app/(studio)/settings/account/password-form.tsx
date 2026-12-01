'use client';

import { KeyRound, LoaderCircle } from 'lucide-react';
import { useRef, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { InlineError, Note } from '@/ui/feedback';

export function PasswordForm() {
  const ref = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function submit(form: FormData) {
    setError(null);
    setDone(false);
    const next = String(form.get('newPassword') ?? '');
    if (next !== String(form.get('confirmPassword') ?? '')) {
      setError('The two new passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      await api('/auth/password', {
        body: { currentPassword: form.get('currentPassword'), newPassword: next },
      });
      ref.current?.reset();
      setDone(true);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not change the password.');
    } finally {
      setBusy(false);
    }
  }

  const field = (name: string, label: string, auto: string) => (
    <div>
      <label htmlFor={name} className="label">
        {label}
      </label>
      <input id={name} name={name} type="password" autoComplete={auto} required className="field" />
    </div>
  );

  return (
    <form ref={ref} action={submit} className="space-y-4">
      <h2 className="text-lg font-semibold">Change password</h2>
      {field('currentPassword', 'Current password', 'current-password')}
      {field('newPassword', 'New password (12+ characters)', 'new-password')}
      {field('confirmPassword', 'Repeat the new password', 'new-password')}
      {error && <InlineError>{error}</InlineError>}
      {done && (
        <Note tone="success" title="Password changed">
          Other sessions of this account were signed out.
        </Note>
      )}
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy ? (
          <LoaderCircle size={16} className="animate-spin" aria-hidden />
        ) : (
          <KeyRound size={16} aria-hidden />
        )}
        Change password
      </button>
    </form>
  );
}
