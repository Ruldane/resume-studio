'use client';

import * as Dialog from '@radix-ui/react-dialog';
import { Check, Copy, KeyRound, LoaderCircle, Plus, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { EmptyState, InlineError, Note } from '@/ui/feedback';

export interface TokenRow {
  id: string;
  label: string;
  prefix: string;
  scopes: string[];
  candidateIds: string[];
  allCandidates: boolean;
  status: 'active' | 'expired' | 'revoked';
  expiresAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}

interface Props {
  endpoint: string;
  tokens: TokenRow[];
  candidates: Array<{ id: string; name: string }>;
  scopes: Array<{ id: string; label: string; write: boolean; group: ScopeGroup }>;
  groups: Record<ScopeGroup, string>;
}

type ScopeGroup = 'read' | 'changes' | 'approval' | 'privacy';
const GROUP_ORDER: ScopeGroup[] = ['read', 'changes', 'approval', 'privacy'];
const GROUP_HINT: Record<ScopeGroup, string> = {
  read: 'Cannot change anything.',
  changes: 'Creates or edits data. Everything stays a draft or a proposal until someone approves it.',
  approval: 'Acts as you: accepts proposals, confirms facts and answers, approves and exports final files.',
  privacy: 'Exports every piece of data of a candidate, or permanently deletes it.',
};

const fmt = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : null;

const STATUS_STAMP = { active: 'stamp-success', expired: 'stamp-warning', revoked: 'stamp-muted' } as const;

function CreateTokenDialog({ candidates, scopes, groups }: Pick<Props, 'candidates' | 'scopes' | 'groups'>) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  // An empty workspace has no candidate to tick, so the all-candidates choice is the default there.
  const [mode, setMode] = useState<'all' | 'some'>(candidates.length === 0 ? 'all' : 'some');

  async function submit(form: FormData) {
    setBusy(true);
    setError(null);
    try {
      const chosenScopes = form.getAll('scope').map(String);
      const chosenCandidates = form.getAll('candidate').map(String);
      if (chosenScopes.length === 0) throw new Error('Choose at least one permission.');
      if (mode === 'some' && chosenCandidates.length === 0) {
        throw new Error('Choose at least one candidate, or choose "All candidates in this workspace".');
      }
      const res = await api<{ token: string }>('/mcp/tokens', {
        body: {
          label: String(form.get('label') ?? ''),
          scopes: chosenScopes,
          ...(mode === 'all' ? { allCandidates: true } : { candidateIds: chosenCandidates }),
          expiresInDays: Number(form.get('days') ?? 30),
        },
      });
      setSecret(res.token);
    } catch (e) {
      setError(e instanceof ApiError || e instanceof Error ? e.message : 'Could not create the token.');
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!secret) return;
    try {
      await navigator.clipboard.writeText(secret);
    } catch {
      input.current?.select();
      document.execCommand?.('copy');
    }
    setCopied(true);
  }

  function close(o: boolean) {
    setOpen(o);
    if (!o) {
      setSecret(null);
      setCopied(false);
      setError(null);
      setMode(candidates.length === 0 ? 'all' : 'some');
      router.refresh();
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={close}>
      <Dialog.Trigger asChild>
        <button type="button" className="btn btn-primary">
          <Plus size={16} aria-hidden /> New token
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-ink/30" />
        <Dialog.Content className="sheet fixed left-1/2 top-1/2 z-50 max-h-[calc(100dvh-24px)] w-[min(600px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto p-5 shadow-[var(--shadow-paper)] rise sm:p-6">
          <div className="flex items-start justify-between">
            <div>
              <p className="eyebrow">{secret ? 'Copy it now' : 'New token'}</p>
              <Dialog.Title className="mt-1 font-display text-[26px] font-semibold">
                {secret ? 'Your MCP token' : 'Create an MCP token'}
              </Dialog.Title>
            </div>
            <Dialog.Close className="btn btn-ghost btn-icon btn-sm" aria-label="Close">
              <X size={17} aria-hidden />
            </Dialog.Close>
          </div>
          {secret ? (
            <div className="mt-4 grid gap-3">
              <Dialog.Description className="text-sm text-muted">
                This is the only time the token is shown. Only a hash is stored, so it cannot be recovered; if
                you lose it, revoke it and create another.
              </Dialog.Description>
              <label className="label" htmlFor="tk-secret">
                Token
              </label>
              <div className="flex gap-2">
                <input
                  id="tk-secret"
                  ref={input}
                  readOnly
                  value={secret}
                  className="field numeral min-w-0 flex-1"
                  onFocus={(e) => e.currentTarget.select()}
                />
                <button type="button" className="btn btn-outline" onClick={copy}>
                  {copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
              <p className="text-xs text-muted" role="status">
                {copied ? 'Token copied to the clipboard.' : 'Treat it like a password.'}
              </p>
              <div className="flex justify-end">
                <Dialog.Close className="btn btn-primary">I have saved it</Dialog.Close>
              </div>
            </div>
          ) : (
            <form action={submit} className="mt-4 grid gap-4" autoComplete="off">
              <Dialog.Description className="text-sm text-muted">
                A token is limited to the permissions and candidates you choose. By default nothing here lets
                an agent approve anything or export a final file: those are separate permissions under
                "Approvals and final output". Nothing is ever sent to an employer.
              </Dialog.Description>
              <div>
                <label className="label" htmlFor="tk-label">
                  Name
                </label>
                <input
                  id="tk-label"
                  name="label"
                  required
                  maxLength={80}
                  className="field"
                  placeholder="e.g. Claude Code on my laptop"
                />
              </div>
              <fieldset>
                <legend className="label">Permissions</legend>
                <div className="grid gap-4">
                  {GROUP_ORDER.map((g) => {
                    const inGroup = scopes.filter((s) => s.group === g);
                    if (inGroup.length === 0) return null;
                    return (
                      <div key={g} data-scope-group={g}>
                        <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                          {groups[g]}
                          {g !== 'read' && (
                            <span className="stamp stamp-warning">
                              {g === 'changes' ? 'Changes data' : 'Acts as you'}
                            </span>
                          )}
                        </p>
                        <p className="mb-1.5 text-xs text-muted">{GROUP_HINT[g]}</p>
                        <div className="grid gap-1.5">
                          {inGroup.map((s) => (
                            <label key={s.id} className="flex items-start gap-2 text-sm">
                              <input
                                type="checkbox"
                                name="scope"
                                value={s.id}
                                className="mt-1"
                                defaultChecked={g === 'read'}
                              />
                              <span>
                                <span className="numeral font-semibold">{s.id}</span>
                                <span className="block text-xs text-muted">{s.label}</span>
                              </span>
                            </label>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </fieldset>
              <fieldset>
                <legend className="label">Candidates this token may access</legend>
                <div className="grid gap-2">
                  <label className="flex items-start gap-2 text-sm">
                    <input
                      type="radio"
                      name="candidate-mode"
                      value="all"
                      className="mt-1"
                      checked={mode === 'all'}
                      onChange={() => setMode('all')}
                    />
                    <span>
                      <span className="font-semibold">
                        All candidates in this workspace, including ones created later
                      </span>
                      <span className="block text-xs text-muted">
                        Needed for an agent to create candidates. Works before any candidate exists.
                      </span>
                    </span>
                  </label>
                  <label className="flex items-start gap-2 text-sm">
                    <input
                      type="radio"
                      name="candidate-mode"
                      value="some"
                      className="mt-1"
                      checked={mode === 'some'}
                      disabled={candidates.length === 0}
                      onChange={() => setMode('some')}
                    />
                    <span>
                      <span className="font-semibold">Only the candidates I choose</span>
                      {candidates.length === 0 && (
                        <span className="block text-xs text-muted">
                          No candidate exists yet. Create one, or use the all-candidates choice.
                        </span>
                      )}
                    </span>
                  </label>
                  {mode === 'some' && candidates.length > 0 && (
                    <div className="ml-6 grid gap-1.5 border-l hairline pl-3">
                      {candidates.map((c) => (
                        <label key={c.id} className="flex items-center gap-2 text-sm">
                          <input type="checkbox" name="candidate" value={c.id} />
                          {c.name}
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              </fieldset>
              <div>
                <label className="label" htmlFor="tk-days">
                  Expires after
                </label>
                <select id="tk-days" name="days" className="field" defaultValue="30">
                  <option value="1">1 day</option>
                  <option value="7">7 days</option>
                  <option value="30">30 days</option>
                  <option value="90">90 days</option>
                  <option value="365">1 year</option>
                </select>
              </div>
              {error && <InlineError>{error}</InlineError>}
              <div className="flex justify-end gap-2">
                <Dialog.Close className="btn btn-ghost" type="button">
                  Cancel
                </Dialog.Close>
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  {busy && <LoaderCircle size={16} className="animate-spin" aria-hidden />} Create token
                </button>
              </div>
            </form>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function TokenManager({ endpoint, tokens, candidates, scopes, groups }: Props) {
  const router = useRouter();
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const names = new Map(candidates.map((c) => [c.id, c.name]));

  async function revoke(id: string) {
    setBusy(id);
    setError(null);
    try {
      await api(`/mcp/tokens/${id}`, { method: 'DELETE' });
      setConfirming(null);
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not revoke the token.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="mt-10" aria-labelledby="tokens-h">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow">Inbound · external agents call this app</p>
          <h2 id="tokens-h" className="text-[22px] font-semibold">
            MCP server and tokens
          </h2>
        </div>
        <CreateTokenDialog candidates={candidates} scopes={scopes} groups={groups} />
      </div>

      <div className="mt-4 grid gap-3 border-y hairline py-4 text-sm">
        <p>
          Endpoint <span className="numeral font-semibold">{endpoint}</span>{' '}
          <span className="text-muted">(Streamable HTTP, bearer token in the Authorization header)</span>
        </p>
        <details>
          <summary className="cursor-pointer font-semibold">Example client configuration</summary>
          <pre className="numeral mt-2 overflow-x-auto bg-surface p-3 text-xs leading-5">
            {`claude mcp add --transport http resume-studio ${endpoint} \\\n  --header "Authorization: Bearer <YOUR_TOKEN>"`}
          </pre>
          <pre className="numeral mt-2 overflow-x-auto bg-surface p-3 text-xs leading-5">
            {`{\n  "mcpServers": {\n    "resume-studio": {\n      "type": "http",\n      "url": "${endpoint}",\n      "headers": { "Authorization": "Bearer <YOUR_TOKEN>" }\n    }\n  }\n}`}
          </pre>
          <p className="mt-2 text-xs text-muted">
            Placeholders only: paste your token yourself. The server is verified with the official MCP SDK
            client in automated tests; real desktop clients such as Claude Desktop or Codex have not been
            tested yet.
          </p>
        </details>
      </div>

      {error && (
        <div className="mt-3">
          <InlineError>{error}</InlineError>
        </div>
      )}

      {tokens.length === 0 ? (
        <EmptyState eyebrow="No tokens" title="No external agent can connect yet">
          Create a token to let an agent such as Claude Code or Codex read the candidates you choose, submit
          proposals and, if you allow it, create candidates and fill in their profile. This works even before
          you have created a candidate. Nothing is shared until you do.
        </EmptyState>
      ) : (
        <ul className="mt-4 divide-y divide-line border-y hairline">
          {tokens.map((t) => (
            <li key={t.id} className="grid gap-2 py-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2">
                  <KeyRound size={15} aria-hidden className="text-muted" />
                  <span className="font-semibold">{t.label}</span>
                  <span className={`stamp ${STATUS_STAMP[t.status]}`}>{t.status}</span>
                  <span className="numeral text-xs text-muted">{t.prefix}…</span>
                </p>
                <p className="mt-1 text-sm text-muted">
                  {t.allCandidates
                    ? 'All candidates in this workspace, including ones created later'
                    : t.candidateIds.map((id) => names.get(id) ?? 'Unknown candidate').join(', ')}
                </p>
                <p className="mt-1 flex flex-wrap gap-1.5">
                  {t.scopes.map((s) => (
                    <span key={s} className="stamp stamp-muted numeral">
                      {s}
                    </span>
                  ))}
                </p>
                <p className="mt-1 text-xs text-muted">
                  Last used {fmt(t.lastUsedAt) ?? 'never'} ·{' '}
                  {t.expiresAt ? `expires ${fmt(t.expiresAt)}` : 'no expiry'}
                </p>
              </div>
              {t.status === 'active' && (
                <div className="flex gap-2">
                  {confirming === t.id ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setConfirming(null)}
                      >
                        Keep
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        disabled={busy === t.id}
                        onClick={() => revoke(t.id)}
                      >
                        {busy === t.id && <LoaderCircle size={14} className="animate-spin" aria-hidden />}{' '}
                        Revoke now
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      aria-label={`Revoke ${t.label}`}
                      onClick={() => setConfirming(t.id)}
                    >
                      Revoke
                    </button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3">
        <Note tone="info" title="What a token can never do">
          Reach a candidate you did not tick, read contact details, or send anything to an employer.
          Approving, confirming facts, exporting final files and deleting data need their own permissions.
          Revoking takes effect on the next call.
        </Note>
      </div>
    </section>
  );
}
