'use client';

import { CircleCheck, Link2, ListPlus, LoaderCircle, OctagonAlert, Plus, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { InlineError } from '@/ui/feedback';

type ImportItem = {
  index: number;
  label: string;
  status: 'added' | 'duplicate' | 'error';
  title?: string;
  message?: string;
};
type ImportResult = {
  items: ImportItem[];
  added: number;
  duplicates: number;
  failed: number;
  setSize: number;
  max: number;
};

const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

export function NewSetForm({
  candidateId,
  profiles,
  autoOpen,
}: {
  candidateId: string;
  profiles: { id: string; title: string }[];
  autoOpen?: boolean;
}) {
  const router = useRouter();
  const uid = useId();
  const [open, setOpen] = useState(autoOpen ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(form: FormData) {
    setBusy(true);
    setError(null);
    try {
      const created = await api<{ id: string }>('/radar', {
        body: {
          candidateId,
          name: String(form.get('name') ?? ''),
          profileId: String(form.get('profileId') ?? '') || null,
        },
      });
      setOpen(false);
      router.push(`/radar?set=${created.id}`);
      router.refresh();
    } catch (e) {
      setError(errText(e, 'Could not create the radar set.'));
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button type="button" className="btn btn-outline btn-sm" onClick={() => setOpen(true)}>
        <Plus size={15} aria-hidden /> New set
      </button>
    );
  }
  return (
    <form action={submit} className="sheet grid w-full gap-3 p-4 sm:max-w-[520px]">
      <div>
        <label className="label" htmlFor={`${uid}-name`}>
          Set name
        </label>
        <input
          id={`${uid}-name`}
          name="name"
          required
          maxLength={120}
          className="field"
          placeholder="e.g. Backend roles, November"
        />
      </div>
      {profiles.length > 0 && (
        <div>
          <label className="label" htmlFor={`${uid}-lens`}>
            Career lens (optional)
          </label>
          <select id={`${uid}-lens`} name="profileId" className="field" defaultValue="">
            <option value="">Whole candidate</option>
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-muted">
            A lens leaves out the claims it has hidden from the analysis.
          </p>
        </div>
      )}
      {error && <InlineError>{error}</InlineError>}
      <div className="flex gap-2">
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
          {busy && <LoaderCircle size={15} className="animate-spin" aria-hidden />} Create set
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

const STATUS = {
  added: { cls: 'stamp-success', label: 'Added', Icon: CircleCheck },
  duplicate: { cls: 'stamp-muted', label: 'Already in set', Icon: Link2 },
  error: { cls: 'stamp-danger', label: 'Not imported', Icon: OctagonAlert },
} as const;

export function ImportPanel({ setId, count, max }: { setId: string; count: number; max: number }) {
  const router = useRouter();
  const uid = useId();
  const [mode, setMode] = useState<'paste' | 'urls'>('paste');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const full = count >= max;

  async function submit() {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const r = await api<ImportResult>(`/radar/${setId}/import`, { body: { mode, text } });
      setResult(r);
      if (r.added > 0) setText('');
      router.refresh();
    } catch (e) {
      setError(errText(e, 'Could not import.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby={`${uid}-h`} className="sheet p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <p className="eyebrow">Step 1</p>
          <h2 id={`${uid}-h`} className="font-display text-[22px] font-semibold">
            Add postings
          </h2>
        </div>
        <p className="numeral text-sm text-muted" aria-live="polite">
          {count} of {max} slots used
        </p>
      </div>
      <p className="mt-1 max-w-[70ch] text-sm text-muted">
        Postings stay radar-only: nothing becomes an application until you ask. Job pages are untrusted text;
        only readable text is stored.
      </p>

      <fieldset className="m-0 mt-4 flex min-w-0 gap-1 border-0 border-b p-0 hairline">
        <legend className="sr-only">Import mode</legend>
        {(
          [
            ['paste', 'Paste postings'],
            ['urls', 'URLs, one per line'],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={mode === value}
            data-state={mode === value ? 'active' : 'inactive'}
            className="paper-tab"
            onClick={() => setMode(value)}
          >
            {label}
          </button>
        ))}
      </fieldset>

      <div className="mt-4">
        <label className="label" htmlFor={`${uid}-text`}>
          {mode === 'paste' ? 'Postings, separated by a line containing only ---' : 'Job page URLs'}
        </label>
        <textarea
          id={`${uid}-text`}
          rows={mode === 'paste' ? 9 : 6}
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={full}
          aria-describedby={`${uid}-hint`}
          className="field font-mono text-[13px] leading-relaxed"
          placeholder={
            mode === 'paste'
              ? 'Senior Backend Engineer\nCompany: Example Ltd\n\nRequirements\n- Python\n- PostgreSQL\n---\nPlatform Engineer\n…'
              : 'https://jobs.example.com/roles/123\nhttps://jobs.example.com/roles/456'
          }
        />
        <p id={`${uid}-hint`} className="mt-1 text-xs text-muted">
          {mode === 'paste'
            ? 'Up to 60 postings per request. A posting that cannot be read is reported on its own; the rest still import.'
            : 'Each page is fetched on its own through the safe fetcher (private networks refused), three at a time. Pages that need a login or are rendered by script should be pasted instead.'}
        </p>
      </div>

      {error && (
        <div className="mt-3">
          <InlineError>{error}</InlineError>
        </div>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || !text.trim() || full}
          onClick={submit}
        >
          {busy ? (
            <LoaderCircle size={16} className="animate-spin" aria-hidden />
          ) : (
            <ListPlus size={16} aria-hidden />
          )}
          {busy ? 'Importing…' : 'Add to radar'}
        </button>
        {full && (
          <span className="text-sm text-muted">This set is full. Remove a posting to add another.</span>
        )}
      </div>

      {result && (
        <div className="mt-5" role="status">
          <p className="text-sm font-semibold">
            {result.added} added
            {result.duplicates > 0 && `, ${result.duplicates} already in the set`}
            {result.failed > 0 && `, ${result.failed} not imported`}.
          </p>
          <ol className="mt-2 divide-y divide-line border-y hairline">
            {result.items.map((i) => {
              const s = STATUS[i.status];
              return (
                <li key={i.index} className="flex flex-wrap items-start gap-x-3 gap-y-1 py-2">
                  <span className="numeral w-6 shrink-0 text-xs text-muted">{i.index}</span>
                  <span className="min-w-0 flex-1 break-words text-sm">
                    <span className="font-medium">{i.title || i.label || 'Untitled'}</span>
                    {i.message && <span className="block text-muted">{i.message}</span>}
                  </span>
                  <span className={`stamp ${s.cls}`}>
                    <s.Icon size={12} aria-hidden /> {s.label}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </section>
  );
}

export function CreateApplicationButton({ setId, jobId }: { setId: string; jobId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ application: { id: string } }>(`/radar/${setId}/jobs/${jobId}/application`, {
        body: {},
      });
      router.push(`/applications/${r.application.id}`);
      router.refresh();
    } catch (e) {
      setError(errText(e, 'Could not create the application.'));
      setBusy(false);
    }
  }
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button type="button" className="btn btn-accent btn-sm" disabled={busy} onClick={go}>
        {busy ? (
          <LoaderCircle size={14} className="animate-spin" aria-hidden />
        ) : (
          <Plus size={14} aria-hidden />
        )}
        Create application
      </button>
      {error && <InlineError>{error}</InlineError>}
    </span>
  );
}

export function RemoveJobButton({ setId, jobId, title }: { setId: string; jobId: string; title: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go() {
    if (
      !window.confirm(
        `Remove "${title}" from this radar set? Its text is deleted unless an application uses it.`,
      )
    )
      return;
    setBusy(true);
    setError(null);
    try {
      await api(`/radar/${setId}/jobs/${jobId}`, { method: 'DELETE' });
      router.refresh();
    } catch (e) {
      setError(errText(e, 'Could not remove the posting.'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={go}>
        <Trash2 size={14} aria-hidden /> Remove<span className="sr-only"> {title} from the set</span>
      </button>
      {error && <InlineError>{error}</InlineError>}
    </span>
  );
}

export function DeleteSetButton({ setId, name }: { setId: string; name: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go() {
    if (!window.confirm(`Delete the radar set "${name}" and its postings? Applications are kept.`)) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/radar/${setId}`, { method: 'DELETE' });
      router.push('/radar');
      router.refresh();
    } catch (e) {
      setError(errText(e, 'Could not delete the set.'));
      setBusy(false);
    }
  }
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button type="button" className="btn btn-ghost btn-sm text-danger" disabled={busy} onClick={go}>
        <Trash2 size={14} aria-hidden /> Delete set
      </button>
      {error && <InlineError>{error}</InlineError>}
    </span>
  );
}
