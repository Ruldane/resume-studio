'use client';

import { CircleCheck, CircleX, GraduationCap, LoaderCircle, RefreshCw, Unplug } from 'lucide-react';
import { type ChangeEvent, useId, useState } from 'react';
import { api } from '@/lib/api';
import { EmptyState, InlineError, Note } from '@/ui/feedback';
import {
  describeSync,
  describeSyncSources,
  errorMessage,
  formFromLink,
  isDirty,
  type LinkForm,
  planSave,
  type SyncResult,
  type TestResult,
  type TremplinLink,
  type TremplinLinkResponse,
} from '@/ui/tremplin/format';
import { useTremplinLink } from '@/ui/tremplin/use-tremplin-link';

const when = (iso: string) => new Date(iso).toLocaleString('en-GB');

type Busy = 'save' | 'test' | 'sync' | 'disconnect' | null;

export function TremplinSection({
  candidateId,
  candidateName,
  canWrite,
}: {
  candidateId: string | null;
  candidateName: string | null;
  canWrite: boolean;
}) {
  return (
    <section id="tremplin" className="mt-12 scroll-mt-20" aria-labelledby="tremplin-h">
      <div>
        <p className="eyebrow">Learning platform · per candidate</p>
        <h2 id="tremplin-h" className="text-[22px] font-semibold">
          Tremplin
        </h2>
        <p className="mt-1 max-w-[70ch] text-sm text-muted">
          Imports quiz results, guided study sessions and learning programmes from your own Tremplin as{' '}
          <strong>proposed</strong> facts that you confirm one by one, and sends an offer&apos;s missing
          skills to Tremplin so it can plan your learning. Nothing is ever sent to an employer.
        </p>
      </div>
      {candidateId ? (
        <TremplinCard
          key={candidateId}
          candidateId={candidateId}
          candidateName={candidateName}
          canWrite={canWrite}
        />
      ) : (
        <EmptyState eyebrow="No candidate" title="Choose a candidate first">
          The Tremplin link belongs to one candidate. Create or select a candidate in the header, then come
          back here.
        </EmptyState>
      )}
    </section>
  );
}

function TremplinCard({
  candidateId,
  candidateName,
  canWrite,
}: {
  candidateId: string;
  candidateName: string | null;
  canWrite: boolean;
}) {
  const { state, reload, setLink } = useTremplinLink(candidateId);

  if (state.status === 'loading')
    return (
      <p className="mt-4 flex items-center gap-2 text-sm text-muted" role="status">
        <LoaderCircle size={15} className="animate-spin" aria-hidden /> Loading the Tremplin link…
      </p>
    );
  if (state.status === 'unavailable')
    return (
      <div className="mt-3">
        <Note tone="info" title="Not available">
          The Tremplin integration is not available on this server yet. Nothing is connected and nothing will
          be sent.
        </Note>
      </div>
    );
  if (state.status === 'error')
    return (
      <div className="mt-3 grid gap-2">
        <InlineError>{state.message}</InlineError>
        <div>
          <button type="button" className="btn btn-outline btn-sm" onClick={() => void reload()}>
            <RefreshCw size={14} aria-hidden /> Try again
          </button>
        </div>
      </div>
    );
  return (
    <LinkEditor
      candidateId={candidateId}
      candidateName={candidateName}
      canWrite={canWrite}
      link={state.link}
      onLink={setLink}
      reload={reload}
    />
  );
}

function LinkEditor({
  candidateId,
  candidateName,
  canWrite,
  link,
  onLink,
  reload,
}: {
  candidateId: string;
  candidateName: string | null;
  canWrite: boolean;
  link: TremplinLink | null;
  onLink: (l: TremplinLink | null) => void;
  reload: () => Promise<void>;
}) {
  const uid = useId();
  const base = `/candidates/${candidateId}/tremplin`;
  const [form, setForm] = useState<LinkForm>(() => formFromLink(link));
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [test, setTest] = useState<TestResult | null>(null);
  const [sync, setSync] = useState<SyncResult | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  const dirty = isDirty(form, link);
  const set = (k: keyof LinkForm) => (e: ChangeEvent<HTMLInputElement>) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
    setSaved(false);
  };

  async function run(key: Exclude<Busy, null>, fn: () => Promise<void>, failure: string) {
    setBusy(key);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e, failure));
    } finally {
      setBusy(null);
    }
  }

  function save() {
    const plan = planSave(form, link);
    if (!plan.ok) {
      if (plan.reason) setError(plan.reason);
      return;
    }
    void run(
      'save',
      async () => {
        const r = await api<TremplinLinkResponse>(base, { method: 'PUT', body: plan.payload });
        onLink(r.link);
        setForm(formFromLink(r.link));
        setTest(null);
        setSaved(true);
      },
      'Could not save the Tremplin link.',
    );
  }

  const testConnection = () =>
    run(
      'test',
      async () => {
        setTest(await api<TestResult>(`${base}/test`, { method: 'POST', body: {} }));
        await reload();
      },
      'The connection test failed.',
    );

  const syncNow = () =>
    run(
      'sync',
      async () => {
        setSync(await api<SyncResult>(`${base}/sync`, { method: 'POST', body: {} }));
        await reload();
      },
      'The sync failed.',
    );

  const disconnect = () =>
    run(
      'disconnect',
      async () => {
        await api(base, { method: 'DELETE' });
        onLink(null);
        setForm(formFromLink(null));
        setTest(null);
        setSync(null);
        setConfirmDisconnect(false);
      },
      'Could not disconnect Tremplin.',
    );

  const idle = busy === null;
  const actionable = !!link && !dirty && idle;
  const spinner = (k: Exclude<Busy, null>) =>
    busy === k ? <LoaderCircle size={15} className="animate-spin" aria-hidden /> : null;

  return (
    <div className="mt-4">
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <GraduationCap size={16} aria-hidden className="text-muted" />
        <span className="font-semibold">{candidateName ?? 'Current candidate'}</span>
        <span className={`stamp ${link ? 'stamp-success' : 'stamp-muted'}`}>
          {link ? 'linked' : 'not linked'}
        </span>
      </p>
      <p className="mt-1 max-w-[70ch] text-xs text-muted">
        In Tremplin, open Settings &rarr; MCP access and create a token with the permissions to read skills,
        write postings and plan gaps. Paste it below. It is stored encrypted and never shown again.
      </p>

      {!canWrite && (
        <div className="mt-3">
          <Note tone="warning" title="Read-only">
            Your role cannot change the Tremplin link.
          </Note>
        </div>
      )}

      <form
        className="mt-4 grid max-w-[70ch] gap-4"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <div>
          <label className="label" htmlFor={`${uid}-url`}>
            Tremplin MCP URL
          </label>
          <input
            id={`${uid}-url`}
            className="field numeral"
            type="url"
            required
            maxLength={500}
            value={form.url}
            onChange={set('url')}
            disabled={!canWrite}
            spellCheck={false}
          />
          <p className="mt-1 text-xs text-muted">
            From inside Docker, the host machine is reachable as host.docker.internal.
          </p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor={`${uid}-host`}>
              Host header
            </label>
            <input
              id={`${uid}-host`}
              className="field numeral"
              maxLength={200}
              value={form.hostHeader}
              onChange={set('hostHeader')}
              disabled={!canWrite}
              spellCheck={false}
            />
          </div>
          <div>
            <label className="label" htmlFor={`${uid}-app`}>
              Tremplin app URL
            </label>
            <input
              id={`${uid}-app`}
              className="field numeral"
              type="url"
              maxLength={500}
              value={form.appUrl}
              onChange={set('appUrl')}
              disabled={!canWrite}
              spellCheck={false}
              aria-describedby={`${uid}-app-hint`}
            />
            <p id={`${uid}-app-hint`} className="mt-1 text-xs text-muted">
              Used for the &ldquo;Open in Tremplin&rdquo; links.
            </p>
          </div>
        </div>
        <div>
          <label className="label" htmlFor={`${uid}-token`}>
            Access token
          </label>
          <input
            id={`${uid}-token`}
            className="field numeral"
            type="password"
            autoComplete="new-password"
            spellCheck={false}
            value={form.token}
            onChange={set('token')}
            disabled={!canWrite}
            placeholder={link ? 'Leave empty to keep the saved token' : 'Paste the token from Tremplin'}
            aria-describedby={link ? `${uid}-token-hint` : undefined}
          />
          {link && (
            <p id={`${uid}-token-hint`} className="mt-1 text-xs text-muted">
              Saved: <span className="numeral">{link.tokenMask}</span>
            </p>
          )}
        </div>

        {error && <InlineError>{error}</InlineError>}
        <p className="sr-only" role="status" aria-live="polite">
          {saved ? 'Tremplin link saved.' : ''}
        </p>
        {saved && !error && (
          <p className="flex items-center gap-2 text-sm font-semibold text-success" aria-hidden>
            <CircleCheck size={15} /> Saved.
          </p>
        )}

        {canWrite && (
          <div className="flex flex-wrap gap-2">
            <button type="submit" className="btn btn-primary" disabled={!idle || !dirty}>
              {spinner('save')} {link ? 'Save changes' : 'Connect Tremplin'}
            </button>
            <button type="button" className="btn btn-outline" disabled={!actionable} onClick={testConnection}>
              {spinner('test')} Test connection
            </button>
            <button type="button" className="btn btn-accent" disabled={!actionable} onClick={syncNow}>
              {spinner('sync')} Sync now
            </button>
            {link &&
              (confirmDisconnect ? (
                <>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    disabled={!idle}
                    onClick={() => setConfirmDisconnect(false)}
                  >
                    Keep link
                  </button>
                  <button type="button" className="btn btn-danger" disabled={!idle} onClick={disconnect}>
                    {spinner('disconnect')} Disconnect now
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={!idle}
                  onClick={() => setConfirmDisconnect(true)}
                >
                  <Unplug size={15} aria-hidden /> Disconnect
                </button>
              ))}
          </div>
        )}
        {link && dirty && canWrite && (
          <p className="-mt-2 text-xs text-muted">Save your changes before testing or syncing.</p>
        )}
        {confirmDisconnect && (
          <p className="-mt-2 text-sm text-muted" role="alert">
            This removes the saved token and the link for this candidate. Facts already imported stay in the
            evidence vault until you reject them.
          </p>
        )}
      </form>

      <div aria-live="polite" className="mt-5 grid max-w-[70ch] gap-4">
        {test && <TestOutcome test={test} />}
        {sync && (
          <div className="border-t hairline pt-4">
            <p className="eyebrow">Sync result</p>
            <p className="mt-1 flex items-start gap-2 text-sm font-semibold">
              <CircleCheck size={15} className="mt-0.5 shrink-0 text-success" aria-hidden />
              {describeSync(sync)}
            </p>
            <p className="mt-1 text-xs text-muted">From {describeSyncSources(sync.items)}.</p>
          </div>
        )}
      </div>

      {link && (
        <dl className="mt-5 grid max-w-[70ch] gap-x-8 gap-y-3 border-t hairline pt-4 sm:grid-cols-2">
          <div>
            <dt className="eyebrow">Last sync</dt>
            <dd className="mt-0.5 text-sm">
              {link.lastSyncAt ? (
                <>
                  {when(link.lastSyncAt)}
                  {link.lastSync && (
                    <span className="block text-xs text-muted">{describeSync(link.lastSync)}</span>
                  )}
                </>
              ) : (
                <span className="text-muted">Never synced</span>
              )}
            </dd>
          </div>
          <div>
            <dt className="eyebrow">Last error</dt>
            <dd className="mt-0.5 text-sm">
              {link.lastError ? (
                <InlineError>{link.lastError}</InlineError>
              ) : (
                <span className="text-muted">None</span>
              )}
            </dd>
          </div>
        </dl>
      )}
    </div>
  );
}

function TestOutcome({ test }: { test: TestResult }) {
  return (
    <div className="border-t hairline pt-4">
      <p className="eyebrow">Connection test</p>
      <p className="mt-1 flex items-start gap-2 text-sm font-semibold">
        {test.ok ? (
          <CircleCheck size={15} className="mt-0.5 shrink-0 text-success" aria-hidden />
        ) : (
          <CircleX size={15} className="mt-0.5 shrink-0 text-danger" aria-hidden />
        )}
        <span>
          {test.ok ? 'Connected to' : 'Reached'} {test.serverName || 'the server'} ·{' '}
          <span className="numeral">{test.toolCount}</span> tool{test.toolCount === 1 ? '' : 's'} available
          {!test.ok && ' — but it cannot be used yet'}
        </span>
      </p>
      {test.missingTools.length > 0 && (
        <div className="mt-2">
          <Note tone="warning" title="Missing tools">
            <p>
              The token lacks access to these tools. Create a new token in Tremplin with the skills, postings
              and gap-planning permissions.
            </p>
            <ul className="mt-1 list-disc pl-5">
              {test.missingTools.map((t) => (
                <li key={t} className="numeral">
                  {t}
                </li>
              ))}
            </ul>
          </Note>
        </div>
      )}
    </div>
  );
}
