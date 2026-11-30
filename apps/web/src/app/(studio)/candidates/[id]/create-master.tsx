'use client';

import { FilePlus2, LoaderCircle } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { InlineError } from '@/ui/feedback';

export function CreateMasterButton({ candidateId }: { candidateId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col items-end gap-2">
      <button
        type="button"
        className="btn btn-primary"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            const d = await api<{ id: string }>(`/candidates/${candidateId}/master-resume`, { body: {} });
            router.push(`/documents/${d.id}`);
          } catch (e) {
            setError(e instanceof ApiError ? e.message : 'Could not create the resume.');
            setBusy(false);
          }
        }}
      >
        {busy ? (
          <LoaderCircle size={16} className="animate-spin" aria-hidden />
        ) : (
          <FilePlus2 size={16} aria-hidden />
        )}
        Create master resume
      </button>
      {error && <InlineError>{error}</InlineError>}
    </div>
  );
}
