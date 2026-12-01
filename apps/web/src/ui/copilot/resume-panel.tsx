'use client';

import { FileText } from 'lucide-react';
import Link from 'next/link';
import { useId } from 'react';
import { InlineError, Note } from '@/ui/feedback';
import { StateStamp, useApiData } from './common';
import type { PacketState } from './types';

/** Resume tab: which resume this application uses, whether it is approved, and the way into the editor. */
export function ResumePanel({ applicationId }: { applicationId: string }) {
  const uid = useId();
  const { data, error, loading } = useApiData<PacketState>(`/applications/${applicationId}/packet`);
  const item = data?.preflight.items.find((i) => i.kind === 'resume');
  return (
    <section aria-labelledby={`${uid}-h`} className="max-w-[70ch]">
      <p className="eyebrow">Resume</p>
      <h2 id={`${uid}-h`} className="text-[22px] font-semibold">
        The resume this application sends
      </h2>
      {error && <InlineError>{error}</InlineError>}
      {loading && !data && <p className="mt-3 text-sm text-muted">Loading…</p>}
      {data && !item?.documentId && (
        <div className="mt-3">
          <Note title="No resume yet">
            Tailor the master resume from the Brief tab. Until then the master resume is used when one exists.
          </Note>
        </div>
      )}
      {item?.documentId && (
        <div className="sheet mt-4 p-4 sm:p-5">
          <p className="font-semibold">{item.label}</p>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted">
            <StateStamp state={item.state} /> {item.detail}
          </p>
          <Link href={`/documents/${item.documentId}`} className="btn btn-accent mt-4">
            <FileText size={16} aria-hidden /> Open in the editor
          </Link>
          <p className="mt-3 text-xs text-muted">
            The editor holds the live preview, the review tray with every proposed change, the evidence behind
            each line and the omission ledger. Approve the exact version there before building the packet.
          </p>
        </div>
      )}
    </section>
  );
}
