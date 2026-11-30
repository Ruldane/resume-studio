'use client';

import * as Dialog from '@radix-ui/react-dialog';
import { LoaderCircle, Pin, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { InlineError, Note } from '@/ui/feedback';

interface Preview {
  current: { version: number } | null;
  target: { version: number; state: string };
  diff: {
    lines: Array<{ type: 'same' | 'add' | 'del'; text: string }>;
    changes: {
      license: { from: string | null; to: string | null } | null;
      requestedTools: { added: string[]; removed: string[] };
      files: { added: string[]; removed: string[]; changed: string[] };
    };
    fileDiffs: Array<{
      path: string;
      status: 'added' | 'removed' | 'changed';
      binary: boolean;
      script: boolean;
      lines: Array<{ type: 'same' | 'add' | 'del'; text: string }>;
    }>;
  } | null;
  findingCounts: { block: number; warn: number; info: number };
  blocking: Array<{ code: string; message: string }>;
  newPermissions: string[];
  test: { passed: boolean; ranAt: string | null } | null;
  workflowsPinnedToCurrent: number;
  canPin: boolean;
  reasonsCannotPin: string[];
}

function Lines({ lines }: { lines: Array<{ type: 'same' | 'add' | 'del'; text: string }> }) {
  const changed = lines.map((l, i) => ({ l, i })).filter(({ l }) => l.type !== 'same');
  if (changed.length === 0) return <p className="text-sm text-muted">No text changes.</p>;
  return (
    <pre className="max-h-64 overflow-auto rounded border hairline bg-surface p-2 font-mono text-xs leading-5">
      {changed.slice(0, 300).map(({ l, i }) => (
        <span key={i} className={`block ${l.type === 'add' ? 'text-success' : 'text-danger'}`}>
          {l.type === 'add' ? '+ ' : '- '}
          {l.text}
        </span>
      ))}
    </pre>
  );
}

/** Shows what changes before a version becomes current. Pinning is a separate, explicit click. */
export function SkillUpdatePreview({
  skillId,
  versionId,
  version,
  canWrite,
}: {
  skillId: string;
  versionId: string;
  version: number;
  canWrite: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Preview | null>(null);
  const [busy, setBusy] = useState<'load' | 'pin' | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setBusy('load');
    setError(null);
    try {
      setData(await api<Preview>(`/skills/${skillId}/update-preview?versionId=${versionId}`));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the update preview.');
    } finally {
      setBusy(null);
    }
  }
  async function pin() {
    setBusy('pin');
    setError(null);
    try {
      await api(`/skills/${skillId}/pin`, { body: { versionId } });
      setOpen(false);
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not pin this version.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) void load();
      }}
    >
      <Dialog.Trigger asChild>
        <button type="button" className="btn btn-outline btn-sm">
          <Pin size={14} aria-hidden /> Review and pin v{version}
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-ink/30" />
        <Dialog.Content className="sheet fixed left-1/2 top-1/2 z-50 max-h-[calc(100dvh-24px)] w-[min(720px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto p-5 shadow-[var(--shadow-paper)] rise sm:p-6">
          <div className="flex items-start justify-between">
            <div>
              <p className="eyebrow">Version update</p>
              <Dialog.Title className="mt-1 font-display text-[24px] font-semibold">
                Review v{version} before it becomes current
              </Dialog.Title>
              <Dialog.Description className="sr-only">
                Differences, permission changes, audit and test status of this version.
              </Dialog.Description>
            </div>
            <Dialog.Close className="btn btn-ghost btn-icon btn-sm" aria-label="Close">
              <X size={17} aria-hidden />
            </Dialog.Close>
          </div>
          {busy === 'load' && (
            <p className="mt-4 flex items-center gap-2 text-sm text-muted" role="status">
              <LoaderCircle size={15} className="animate-spin" aria-hidden /> Loading the comparison…
            </p>
          )}
          {error && <InlineError>{error}</InlineError>}
          {data && (
            <div className="mt-4 space-y-4">
              <p className="text-sm text-muted">
                {data.current ? `Current is v${data.current.version}.` : 'There is no current version yet.'}{' '}
                Workflows and earlier runs keep the exact version they used
                {data.workflowsPinnedToCurrent > 0 &&
                  `; ${data.workflowsPinnedToCurrent} workflow version${data.workflowsPinnedToCurrent === 1 ? '' : 's'} reference the current version and will NOT be updated automatically`}
                .
              </p>
              {data.blocking.length > 0 && (
                <Note tone="warning" title="Blocking audit findings">
                  {data.blocking.map((b) => b.message).join(' ')}
                </Note>
              )}
              <dl className="grid gap-2 text-sm sm:grid-cols-3">
                <div>
                  <dt className="eyebrow">Audit</dt>
                  <dd>
                    {data.findingCounts.block} blocking, {data.findingCounts.warn} warnings
                  </dd>
                </div>
                <div>
                  <dt className="eyebrow">Tests</dt>
                  <dd>{data.test ? (data.test.passed ? 'Passed' : 'Failed') : 'Not run for this version'}</dd>
                </div>
                <div>
                  <dt className="eyebrow">New permission requests</dt>
                  <dd>{data.newPermissions.length ? data.newPermissions.join(', ') : 'None'}</dd>
                </div>
              </dl>
              {data.diff?.changes.license && (
                <p className="text-sm">
                  License changes from {data.diff.changes.license.from ?? 'none'} to{' '}
                  {data.diff.changes.license.to ?? 'none'}.
                </p>
              )}
              {data.diff && (
                <>
                  <div>
                    <h3 className="font-display text-[16px] font-semibold">SKILL.md</h3>
                    <Lines lines={data.diff.lines} />
                  </div>
                  <div>
                    <h3 className="font-display text-[16px] font-semibold">Files</h3>
                    {data.diff.fileDiffs.length === 0 ? (
                      <p className="text-sm text-muted">No other files changed.</p>
                    ) : (
                      <ul className="space-y-2">
                        {data.diff.fileDiffs.map((f) => (
                          <li key={f.path}>
                            <p className="font-mono text-xs">
                              {f.status} · {f.path}
                              {f.script && ' · script (stored, never executed)'}
                              {f.binary && ' · binary'}
                            </p>
                            {!f.binary && <Lines lines={f.lines} />}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </>
              )}
              {data.reasonsCannotPin.length > 0 && (
                <p className="text-sm text-danger" role="alert">
                  {data.reasonsCannotPin.join(' ')}
                </p>
              )}
              <div className="flex justify-end gap-2 border-t hairline pt-3">
                <Dialog.Close className="btn btn-ghost">Keep the current version</Dialog.Close>
                {canWrite && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={!data.canPin || busy !== null}
                    onClick={pin}
                  >
                    {busy === 'pin' ? (
                      <LoaderCircle size={15} className="animate-spin" aria-hidden />
                    ) : (
                      <Pin size={15} aria-hidden />
                    )}{' '}
                    Pin v{version}
                  </button>
                )}
              </div>
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
