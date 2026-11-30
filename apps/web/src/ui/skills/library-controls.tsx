'use client';

import { LoaderCircle, Plus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { InlineError } from '@/ui/feedback';
import { type SkillStatus, Toggle } from './common';

function useAction() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run };
}

export function SkillToggle({
  skillId,
  name,
  status,
  locked,
}: {
  skillId: string;
  name: string;
  status: SkillStatus;
  /** Mandatory gate or read-only state: the switch is shown but cannot be turned off. */
  locked?: boolean;
}) {
  const { busy, error, run } = useAction();
  const quarantined = status === 'quarantined';
  return (
    <span className="flex flex-col items-end">
      <Toggle
        checked={status === 'enabled'}
        disabled={busy || locked || quarantined || status === 'archived'}
        label={`${status === 'enabled' ? 'Disable' : 'Enable'} ${name}`}
        onCheckedChange={(next) =>
          run(() => api(`/skills/${skillId}/${next ? 'enable' : 'disable'}`, { body: {} }))
        }
      />
      {error && <InlineError>{error}</InlineError>}
    </span>
  );
}

export function PackToggle({
  packId,
  name,
  enabled,
  disableAllowed = true,
}: {
  packId: string;
  name: string;
  enabled: boolean;
  disableAllowed?: boolean;
}) {
  const { busy, error, run } = useAction();
  const [note, setNote] = useState<string | null>(null);
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-2">
        <span className="text-sm text-muted" aria-hidden>
          Whole pack
        </span>
        <Toggle
          checked={enabled}
          disabled={busy || (enabled && !disableAllowed)}
          label={`${enabled ? 'Disable' : 'Enable'} all skills in ${name}`}
          onCheckedChange={(next) =>
            run(async () => {
              const r = await api<{ skipped: Array<{ slug: string; reason: string }> }>(
                `/skills/packs/${packId}`,
                {
                  body: { enabled: next },
                },
              );
              setNote(
                r.skipped.length > 0
                  ? `${r.skipped.length} skill${r.skipped.length === 1 ? '' : 's'} left as is: ${r.skipped
                      .slice(0, 3)
                      .map((s) => s.slug)
                      .join(', ')}${r.skipped.length > 3 ? '…' : ''}.`
                  : null,
              );
            })
          }
        />
      </div>
      {note && (
        <p className="max-w-[34ch] text-right text-xs text-muted" role="status">
          {note}
        </p>
      )}
      {error && <InlineError>{error}</InlineError>}
    </div>
  );
}

const STARTER = `---
name: my-new-skill
description: Describe what this skill does and when to use it, in one or two sentences.
---

# Instructions

Write the guidance here. Keep it grounded in confirmed evidence; never invent facts or metrics.
`;

export function NewSkillButton() {
  const router = useRouter();
  const { busy, error, run } = useAction();
  return (
    <div>
      <button
        type="button"
        className="btn btn-outline"
        disabled={busy}
        onClick={() =>
          run(async () => {
            const name = `my-skill-${Math.random().toString(36).slice(2, 7)}`;
            const r = await api<{ skillId: string }>('/skills', {
              body: { markdown: STARTER.replace('my-new-skill', name) },
            });
            router.push(`/skills/${r.skillId}`);
          })
        }
      >
        {busy ? (
          <LoaderCircle size={16} className="animate-spin" aria-hidden />
        ) : (
          <Plus size={16} aria-hidden />
        )}{' '}
        New skill
      </button>
      {error && <InlineError>{error}</InlineError>}
    </div>
  );
}
