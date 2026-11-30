'use client';

import { LoaderCircle, Plus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { InlineError } from '@/ui/feedback';

/** Creates a custom workflow from the built-in template (mandatory gates included). */
export function NewWorkflow({ templateNodes }: { templateNodes: unknown[] }) {
  const router = useRouter();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          const r = await api<{ workflowId: string }>('/workflows', { body: { name, nodes: templateNodes } });
          router.push(`/workflows/${r.workflowId}`);
          router.refresh();
        } catch (err) {
          setError(err instanceof ApiError ? err.message : 'Could not create the workflow.');
        } finally {
          setBusy(false);
        }
      }}
    >
      <div>
        <label className="label" htmlFor="wf-name">
          New workflow from the built-in template
        </label>
        <input
          id="wf-name"
          className="field min-w-[220px]"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={120}
          required
          placeholder="e.g. Quick tailor"
        />
      </div>
      <button type="submit" className="btn btn-primary" disabled={busy || !name.trim()}>
        {busy ? (
          <LoaderCircle size={16} className="animate-spin" aria-hidden />
        ) : (
          <Plus size={16} aria-hidden />
        )}{' '}
        Create
      </button>
      {error && (
        <div className="basis-full">
          <InlineError>{error}</InlineError>
        </div>
      )}
    </form>
  );
}
