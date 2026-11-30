'use client';

import * as Dialog from '@radix-ui/react-dialog';
import { CircleCheck, CircleX, LoaderCircle, PlugZap, Plus, Trash2, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { EmptyState, InlineError, Note } from '@/ui/feedback';

export interface ConnectionRow {
  id: string;
  name: string;
  url: string | null;
  hasSecret: boolean;
  secretHint: string | null;
  enabled: boolean;
  privateDataConsent: boolean;
  allowedTools: string[];
  tools: Array<{ name: string; description: string; classification: 'read' | 'write'; allowed: boolean }>;
  lastTest: { ok: boolean; at: string; toolCount: number; error?: string } | null;
  createdAt: string;
}

function AddConnectionDialog() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(form: FormData) {
    setBusy(true);
    setError(null);
    try {
      const secret = String(form.get('secret') ?? '').trim();
      await api('/mcp/connections', {
        body: {
          name: String(form.get('name') ?? ''),
          url: String(form.get('url') ?? ''),
          ...(secret && { secret }),
        },
      });
      setOpen(false);
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not add the connection.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setError(null);
      }}
    >
      <Dialog.Trigger asChild>
        <button type="button" className="btn btn-primary">
          <Plus size={16} aria-hidden /> Add server
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-ink/30" />
        <Dialog.Content className="sheet fixed left-1/2 top-1/2 z-50 max-h-[calc(100dvh-24px)] w-[min(560px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto p-5 shadow-[var(--shadow-paper)] rise sm:p-6">
          <div className="flex items-start justify-between">
            <div>
              <p className="eyebrow">New connection</p>
              <Dialog.Title className="mt-1 font-display text-[26px] font-semibold">
                Add an MCP server
              </Dialog.Title>
            </div>
            <Dialog.Close className="btn btn-ghost btn-icon btn-sm" aria-label="Close">
              <X size={17} aria-hidden />
            </Dialog.Close>
          </div>
          <Dialog.Description className="mt-2 text-sm text-muted">
            https only. The server starts disabled. Its secret is encrypted on the server and never shown
            again.
          </Dialog.Description>
          <form action={submit} className="mt-4 grid gap-4" autoComplete="off">
            <div>
              <label className="label" htmlFor="cn-name">
                Display name
              </label>
              <input
                id="cn-name"
                name="name"
                required
                maxLength={80}
                className="field"
                placeholder="GitHub"
              />
            </div>
            <div>
              <label className="label" htmlFor="cn-url">
                Server URL
              </label>
              <input
                id="cn-url"
                name="url"
                type="url"
                required
                maxLength={500}
                className="field numeral"
                placeholder="https://…/mcp"
              />
              <p className="mt-1 text-xs text-muted">
                Private, loopback and cloud-metadata addresses are refused. Local servers need an
                administrator allowlist entry (ALLOW_LOCAL_PROVIDER_HOSTS).
              </p>
            </div>
            <div>
              <label className="label" htmlFor="cn-secret">
                Access token (optional)
              </label>
              <input
                id="cn-secret"
                name="secret"
                type="password"
                autoComplete="new-password"
                spellCheck={false}
                className="field numeral"
                placeholder="Paste a token with the least access needed"
              />
            </div>
            {error && <InlineError>{error}</InlineError>}
            <div className="flex justify-end gap-2">
              <Dialog.Close className="btn btn-ghost" type="button">
                Cancel
              </Dialog.Close>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy && <LoaderCircle size={16} className="animate-spin" aria-hidden />} Add server
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function ConnectionCard({ c }: { c: ConnectionRow }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  async function act(key: string, fn: () => Promise<unknown>) {
    setBusy(key);
    setError(null);
    try {
      await fn();
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'That did not work.');
    } finally {
      setBusy(null);
    }
  }
  const patch = (key: string, body: Record<string, unknown>) =>
    act(key, () => api(`/mcp/connections/${c.id}`, { method: 'PATCH', body }));
  const toggleTool = (name: string, allowed: boolean) =>
    patch('tools', {
      allowedTools: allowed
        ? [...new Set([...c.allowedTools, name])]
        : c.allowedTools.filter((t) => t !== name),
    });

  return (
    <li className="py-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2">
            <PlugZap size={16} aria-hidden className="text-muted" />
            <span className="font-semibold">{c.name}</span>
            <span className={`stamp ${c.enabled ? 'stamp-success' : 'stamp-muted'}`}>
              {c.enabled ? 'enabled' : 'disabled'}
            </span>
          </p>
          <p className="numeral mt-1 break-all text-xs text-muted">
            {c.url} · secret {c.hasSecret ? c.secretHint : 'none'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={busy !== null}
            onClick={() =>
              act('test', () => api(`/mcp/connections/${c.id}/test`, { method: 'POST', body: {} }))
            }
          >
            {busy === 'test' && <LoaderCircle size={14} className="animate-spin" aria-hidden />} Test and
            discover
          </button>
          {confirmDelete ? (
            <>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmDelete(false)}>
                Keep
              </button>
              <button
                type="button"
                className="btn btn-danger btn-sm"
                disabled={busy !== null}
                onClick={() => act('delete', () => api(`/mcp/connections/${c.id}`, { method: 'DELETE' }))}
              >
                Delete now
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              aria-label={`Delete ${c.name}`}
              onClick={() => setConfirmDelete(true)}
            >
              <Trash2 size={14} aria-hidden /> Delete
            </button>
          )}
        </div>
      </div>

      <p className="mt-2 flex items-center gap-2 text-sm" role="status">
        {c.lastTest ? (
          c.lastTest.ok ? (
            <>
              <CircleCheck size={15} className="text-success" aria-hidden /> {c.lastTest.toolCount} tools
              discovered
              <span className="text-xs text-muted">· {new Date(c.lastTest.at).toLocaleString('en-GB')}</span>
            </>
          ) : (
            <>
              <CircleX size={15} className="text-danger" aria-hidden />{' '}
              {c.lastTest.error ?? 'Connection failed.'}
            </>
          )
        ) : (
          <span className="text-muted">Not tested yet. Test the connection to see its tools.</span>
        )}
      </p>

      {error && (
        <div className="mt-2">
          <InlineError>{error}</InlineError>
        </div>
      )}

      {c.tools.length > 0 && (
        <fieldset className="mt-3">
          <legend className="label">Tools (descriptions come from the server and are untrusted)</legend>
          <ul className="divide-y divide-line border-y hairline">
            {c.tools.map((t) => (
              <li key={t.name} className="flex items-start gap-3 py-2 text-sm">
                <input
                  type="checkbox"
                  id={`tool-${c.id}-${t.name}`}
                  className="mt-1"
                  checked={t.allowed}
                  disabled={busy !== null}
                  onChange={(e) => toggleTool(t.name, e.target.checked)}
                />
                <label htmlFor={`tool-${c.id}-${t.name}`} className="min-w-0 flex-1">
                  <span className="numeral font-semibold">{t.name}</span>{' '}
                  <span
                    className={`stamp ${t.classification === 'read' ? 'stamp-success' : 'stamp-warning'}`}
                  >
                    {t.classification}
                  </span>
                  {t.description && <span className="block text-xs text-muted">{t.description}</span>}
                  {t.classification === 'write' && (
                    <span className="block text-xs text-muted">
                      Never used automatically. Each call needs your approval.
                    </span>
                  )}
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
      )}

      <div className="mt-3 grid gap-2 text-sm">
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            className="mt-1"
            checked={c.privateDataConsent}
            disabled={busy !== null}
            onChange={(e) => patch('consent', { privateDataConsent: e.target.checked })}
          />
          <span>
            <span className="font-semibold">Allow sending private candidate content to this server</span>
            <span className="block text-xs text-muted">
              Needed before any run can pass candidate data to its tools. Without it the server's tools are
              not offered to runs at all.
            </span>
          </span>
        </label>
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            className="mt-1"
            checked={c.enabled}
            disabled={busy !== null || !c.lastTest?.ok}
            onChange={(e) => patch('enabled', { enabled: e.target.checked })}
          />
          <span>
            <span className="font-semibold">Enabled</span>
            <span className="block text-xs text-muted">
              {c.lastTest?.ok ? 'Only allowed read tools are offered to runs.' : 'Test the connection first.'}
            </span>
          </span>
        </label>
      </div>
    </li>
  );
}

export function ConnectionManager({ connections }: { connections: ConnectionRow[] }) {
  return (
    <section className="mt-12" aria-labelledby="connections-h">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow">Outbound · this app calls external servers</p>
          <h2 id="connections-h" className="text-[22px] font-semibold">
            External MCP servers
          </h2>
        </div>
        <AddConnectionDialog />
      </div>
      <div className="mt-3">
        <Note tone="warning" title="Treat everything a server sends as untrusted">
          Tool descriptions and results can contain instructions aimed at the AI. They are shown to you as
          data and are never able to approve, export or send anything. Prefer read-only tools and tokens with
          minimal access.
        </Note>
      </div>
      {connections.length === 0 ? (
        <EmptyState eyebrow="None connected" title="No external MCP servers">
          Add a server such as a GitHub MCP server to let runs read project details you permit. Nothing is
          called until you test, enable and consent.
        </EmptyState>
      ) : (
        <ul className="mt-2 divide-y divide-line border-y hairline">
          {connections.map((c) => (
            <ConnectionCard key={c.id} c={c} />
          ))}
        </ul>
      )}
    </section>
  );
}
