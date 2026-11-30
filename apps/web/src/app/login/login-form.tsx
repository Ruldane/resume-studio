'use client';

import { ArrowRight, FlaskConical, LoaderCircle } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { InlineError } from '@/ui/feedback';

export function LoginForm({ needsSetup, demoEnabled }: { needsSetup: boolean; demoEnabled: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState<'login' | 'demo' | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function login(form: FormData) {
    setBusy('login');
    setError(null);
    try {
      await api('/auth/login', { body: { email: form.get('email'), password: form.get('password') } });
      router.replace('/desk');
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Sign-in failed.');
      setBusy(null);
    }
  }

  async function demo() {
    setBusy('demo');
    setError(null);
    try {
      await api('/auth/demo', { body: {} });
      router.replace('/desk');
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not open the demo workspace.');
      setBusy(null);
    }
  }

  return (
    <div>
      <h2 className="text-[28px] font-semibold">Sign in</h2>
      <p className="text-sm text-muted mt-1">Private workspace</p>

      <form action={login} className="mt-7 space-y-4" aria-describedby={error ? 'login-error' : undefined}>
        <div>
          <label htmlFor="email" className="label">
            Email
          </label>
          <input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            required
            className="field"
            disabled={needsSetup}
          />
        </div>
        <div>
          <label htmlFor="password" className="label">
            Password
          </label>
          <input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            className="field"
            disabled={needsSetup}
          />
        </div>
        {error && <InlineError id="login-error">{error}</InlineError>}
        <button type="submit" className="btn btn-primary w-full" disabled={busy !== null || needsSetup}>
          {busy === 'login' ? (
            <LoaderCircle size={16} className="animate-spin" aria-hidden />
          ) : (
            <ArrowRight size={16} aria-hidden />
          )}
          Sign in
        </button>
      </form>

      {demoEnabled && (
        <div className="mt-8">
          <div className="flex items-center gap-3 mb-4" aria-hidden>
            <div className="rule flex-1" />
            <span className="eyebrow">or explore</span>
            <div className="rule flex-1" />
          </div>
          <button type="button" onClick={demo} className="btn btn-outline w-full" disabled={busy !== null}>
            {busy === 'demo' ? (
              <LoaderCircle size={16} className="animate-spin" aria-hidden />
            ) : (
              <FlaskConical size={16} aria-hidden />
            )}
            Enter the demo desk
          </button>
          <p className="mt-2 text-xs text-muted">
            Synthetic, fictional candidates only. No AI provider key needed for editing and exports.
          </p>
        </div>
      )}
    </div>
  );
}
