'use client';

import { LoaderCircle } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { InlineError } from '@/ui/feedback';

export function SetupForm({
  requireToken,
  endpoint = '/auth/setup',
  submitLabel = 'Create workspace',
}: {
  requireToken: boolean;
  endpoint?: '/auth/setup' | '/auth/register';
  submitLabel?: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  async function submit(form: FormData) {
    setBusy(true);
    setError(null);
    setFieldErrors({});
    try {
      await api(endpoint, {
        body: {
          displayName: form.get('displayName'),
          email: form.get('email'),
          password: form.get('password'),
          workspaceName: form.get('workspaceName') || undefined,
          bootstrapToken: form.get('bootstrapToken') || undefined,
        },
      });
      router.replace('/desk');
      router.refresh();
    } catch (e) {
      if (e instanceof ApiError && Array.isArray(e.details)) {
        setFieldErrors(
          Object.fromEntries(
            (e.details as { path: string; message: string }[]).map((d) => [d.path, d.message]),
          ),
        );
      }
      setError(e instanceof ApiError ? e.message : 'Setup failed.');
      setBusy(false);
    }
  }

  const f = (name: string, label: string, type = 'text', auto?: string) => (
    <div>
      <label htmlFor={name} className="label">
        {label}
      </label>
      <input
        id={name}
        name={name}
        type={type}
        autoComplete={auto}
        className="field"
        aria-invalid={fieldErrors[name] ? true : undefined}
        aria-describedby={fieldErrors[name] ? `${name}-err` : undefined}
        required={name !== 'workspaceName'}
      />
      {fieldErrors[name] && (
        <p id={`${name}-err`} className="mt-1 text-xs text-danger">
          {fieldErrors[name]}
        </p>
      )}
    </div>
  );

  return (
    <form action={submit} className="mt-8 space-y-4">
      {f('displayName', 'Your name', 'text', 'name')}
      {f('email', 'Email', 'email', 'email')}
      {f('password', 'Password (12+ characters)', 'password', 'new-password')}
      {f('workspaceName', 'Workspace name (optional)')}
      {requireToken && f('bootstrapToken', 'Bootstrap token from the server environment', 'password', 'off')}
      {error && <InlineError>{error}</InlineError>}
      <button type="submit" className="btn btn-primary w-full" disabled={busy}>
        {busy && <LoaderCircle size={16} className="animate-spin" aria-hidden />}
        {submitLabel}
      </button>
      <p className="pt-2 text-sm text-muted">
        Already have an account?{' '}
        <Link href="/login" className="text-accent font-semibold underline underline-offset-4">
          Sign in
        </Link>
      </p>
    </form>
  );
}
