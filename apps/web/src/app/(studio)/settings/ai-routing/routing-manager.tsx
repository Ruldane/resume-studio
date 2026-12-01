'use client';

import { LoaderCircle, RefreshCw, X } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/lib/api';
import { errorText } from '@/ui/copilot/common';
import { EmptyState, InlineError } from '@/ui/feedback';

type Mode = 'api' | 'external_agent' | 'hybrid';
interface Routing {
  mode: Mode;
  classes: Record<string, string>;
}
interface ClassInfo {
  id: string;
  title: string;
  covers: string;
}
interface ProviderOption {
  id: string;
  label: string;
  model: string;
  enabled: boolean;
  isDefault: boolean;
}
interface TaskRow {
  id: string;
  status: string;
  feature: string;
  purpose: string;
  taskClass: string;
  attempts: number;
  ageSeconds: number;
  expiresAt: string;
  validationErrors: Array<{ path: string; message: string }> | null;
}

const MODES: Array<{ id: Mode; title: string; text: string }> = [
  {
    id: 'api',
    title: 'API providers',
    text: 'Every task uses an AI provider of this workspace (the default one unless a task class names another).',
  },
  {
    id: 'external_agent',
    title: 'External agent only',
    text: 'Every model call becomes a task for Claude Code or Codex over MCP. No provider call, no API budget.',
  },
  {
    id: 'hybrid',
    title: 'Hybrid',
    text: 'Choose per task class: some go to a provider, others to your external agent.',
  },
];

const age = (s: number) =>
  s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.round(s / 3600)} h`;

export function RoutingManager({
  canManage,
  initial,
  classes,
  providers,
  tasks: initialTasks,
}: {
  canManage: boolean;
  initial: Routing;
  classes: ClassInfo[];
  providers: ProviderOption[];
  tasks: TaskRow[];
}) {
  const [routing, setRouting] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [tasks, setTasks] = useState(initialTasks);
  const [taskBusy, setTaskBusy] = useState<string | null>(null);
  const [taskError, setTaskError] = useState<string | null>(null);

  const dirty = JSON.stringify(draft) !== JSON.stringify(routing);
  const perClass = draft.mode === 'hybrid';

  async function save() {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const next = await api<Routing>('/model-routing', { method: 'PATCH', body: draft });
      setRouting(next);
      setDraft(next);
      setSaved(true);
    } catch (e) {
      setError(errorText(e, 'The routing could not be saved.'));
    } finally {
      setBusy(false);
    }
  }

  async function refreshTasks() {
    setTaskError(null);
    try {
      setTasks((await api<{ items: TaskRow[] }>('/model-tasks')).items);
    } catch (e) {
      setTaskError(errorText(e, 'The tasks could not be loaded.'));
    }
  }

  async function cancel(id: string) {
    setTaskBusy(id);
    setTaskError(null);
    try {
      await api(`/model-tasks/${id}/cancel`, { method: 'POST' });
      await refreshTasks();
    } catch (e) {
      setTaskError(errorText(e, 'The task could not be cancelled.'));
    } finally {
      setTaskBusy(null);
    }
  }

  const defaultProvider = providers.find((p) => p.isDefault);
  return (
    <div className="mt-8 grid gap-10">
      <form
        className="grid gap-8"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <fieldset className="m-0 border-0 p-0">
          <legend className="text-[22px] font-semibold">Mode</legend>
          <div className="mt-3 grid gap-3 md:grid-cols-3">
            {MODES.map((m) => (
              <label
                key={m.id}
                className={`sheet flex cursor-pointer gap-3 p-4 ${draft.mode === m.id ? 'outline outline-2 outline-accent' : ''}`}
              >
                <input
                  type="radio"
                  name="mode"
                  value={m.id}
                  checked={draft.mode === m.id}
                  disabled={!canManage || busy}
                  onChange={() => {
                    setSaved(false);
                    setDraft((d) => ({ ...d, mode: m.id }));
                  }}
                  className="mt-1"
                />
                <span>
                  <span className="block font-semibold">{m.title}</span>
                  <span className="block text-sm text-muted">{m.text}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset className="m-0 border-0 p-0">
          <legend className="text-[22px] font-semibold">Task classes</legend>
          <p className="mt-1 text-sm text-muted">
            {draft.mode === 'external_agent'
              ? 'External agent only: every class goes to your external agent.'
              : draft.mode === 'api'
                ? 'API mode: a class may name a specific provider; "External agent" applies only in hybrid mode.'
                : 'Hybrid: each class goes where you choose.'}{' '}
            Default provider:{' '}
            {defaultProvider ? `${defaultProvider.label} · ${defaultProvider.model}` : 'none'}.
          </p>
          <div className="mt-3 border-t hairline">
            {classes.map((c) => {
              const value = draft.classes[c.id] ?? 'default';
              return (
                <div
                  key={c.id}
                  className="grid gap-2 border-b hairline py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,320px)] sm:items-center"
                >
                  <div>
                    <label htmlFor={`route-${c.id}`} className="font-semibold">
                      {c.title}
                    </label>
                    <p className="text-sm text-muted">{c.covers}</p>
                  </div>
                  <select
                    id={`route-${c.id}`}
                    className="field"
                    value={draft.mode === 'external_agent' ? 'external_agent' : value}
                    disabled={!canManage || busy || draft.mode === 'external_agent'}
                    onChange={(e) => {
                      setSaved(false);
                      setDraft((d) => ({ ...d, classes: { ...d.classes, [c.id]: e.target.value } }));
                    }}
                  >
                    <option value="default">Default provider</option>
                    <option value="external_agent" disabled={!perClass && draft.mode !== 'external_agent'}>
                      External agent (MCP){perClass ? '' : ' — hybrid mode only'}
                    </option>
                    {providers.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label} · {p.model}
                        {p.enabled ? '' : ' (disabled)'}
                      </option>
                    ))}
                  </select>
                </div>
              );
            })}
          </div>
        </fieldset>

        {error && <InlineError>{error}</InlineError>}
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" className="btn btn-primary" disabled={!canManage || busy || !dirty}>
            {busy && <LoaderCircle size={16} className="animate-spin" aria-hidden />} Save routing
          </button>
          <p role="status" className="text-sm text-muted">
            {saved ? 'Routing saved. It applies to new work.' : ''}
          </p>
        </div>
      </form>

      <section aria-labelledby="mt-h">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="mt-h" className="text-[22px] font-semibold">
            Tasks waiting for your external agent
          </h2>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void refreshTasks()}>
            <RefreshCw size={14} aria-hidden /> Refresh
          </button>
        </div>
        <p className="mt-1 text-sm text-muted">
          Ask Claude Code or Codex to run the pending Resume Studio tasks. A task expires after 24 hours.
        </p>
        {taskError && <InlineError>{taskError}</InlineError>}
        {tasks.length === 0 ? (
          <div className="mt-3">
            <EmptyState eyebrow="All clear" title="Nothing is waiting">
              Tasks appear here when a feature routed to the external agent needs a model answer.
            </EmptyState>
          </div>
        ) : (
          <ul className="mt-3 divide-y divide-line border-y hairline">
            {tasks.map((t) => (
              <li key={t.id} className="flex flex-wrap items-start gap-x-4 gap-y-1 py-3">
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">{t.purpose}</p>
                  <p className="text-sm text-muted">
                    {t.feature} · {t.taskClass} · waiting {age(t.ageSeconds)}
                    {t.attempts > 0 ? ` · ${t.attempts} invalid attempt${t.attempts === 1 ? '' : 's'}` : ''}
                  </p>
                  {t.validationErrors?.length ? (
                    <p className="text-sm text-danger">
                      Last output rejected: {t.validationErrors[0]?.message}
                    </p>
                  ) : null}
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={taskBusy !== null}
                  onClick={() => void cancel(t.id)}
                  aria-label={`Cancel task: ${t.purpose}`}
                >
                  {taskBusy === t.id ? (
                    <LoaderCircle size={14} className="animate-spin" aria-hidden />
                  ) : (
                    <X size={14} aria-hidden />
                  )}{' '}
                  Cancel
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
