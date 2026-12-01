'use client';

import * as Dialog from '@radix-ui/react-dialog';
import {
  CircleCheck,
  CircleDashed,
  CircleX,
  KeyRound,
  LoaderCircle,
  Pencil,
  PlugZap,
  Plus,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { EmptyState, InlineError } from '@/ui/feedback';

/** Documented Z.AI GLM endpoint (same value the server falls back to when no base URL is stored). */
const ZAI_BASE_URL = 'https://api.z.ai/api/paas/v4';

type ProviderType =
  | 'openai'
  | 'anthropic'
  | 'zai_glm'
  | 'openai_compatible'
  | 'ollama'
  | 'gemini'
  | 'openrouter';
type Probe = {
  status: 'pass' | 'fail' | 'skipped';
  latencyMs?: number;
  note?: string;
  error?: { kind: string; message: string };
};

export interface CapabilityReportView {
  checkedAt: string;
  endpointHost: string;
  model: string;
  ok: boolean;
  text: boolean;
  streaming: boolean;
  structuredOutput: 'native' | 'validated-fallback' | 'unsupported' | 'untested';
  usage: boolean;
  probes: { text: Probe; streaming: Probe; structured: Probe };
  notes: string[];
  error?: { kind: string; message: string; retryAfterMs?: number };
}

export interface ProviderRow {
  id: string;
  label: string;
  providerType: ProviderType;
  baseUrl: string | null;
  model: string;
  settings: {
    timeoutMs?: number;
    maxOutputTokens?: number;
    temperature?: number;
    supportsStructuredOutputs?: boolean;
    supportsVision?: boolean;
    contextLimit?: number;
  };
  hasKey: boolean;
  keyHint: string | null;
  enabled: boolean;
  isDefault: boolean;
  dataConsent: boolean;
  lastTest: CapabilityReportView | null;
  createdAt: string;
  updatedAt: string;
}

const STRUCTURED_LABEL: Record<CapabilityReportView['structuredOutput'], string> = {
  native: 'Provider-enforced JSON schema',
  'validated-fallback': 'JSON validated by Resume Studio',
  unsupported: 'Not working',
  untested: 'Not tested',
};

function ProbeLine({ label, probe }: { label: string; probe: Probe }) {
  const Icon = probe.status === 'pass' ? CircleCheck : probe.status === 'fail' ? CircleX : CircleDashed;
  const tone =
    probe.status === 'pass' ? 'text-success' : probe.status === 'fail' ? 'text-danger' : 'text-muted';
  return (
    <li className="flex flex-wrap items-center gap-x-2 gap-y-0.5 py-1.5 text-sm">
      <Icon size={16} className={tone} aria-hidden />
      <span className="font-semibold">{label}</span>
      <span className="text-muted">
        {probe.status === 'pass' ? 'Working' : probe.status === 'fail' ? 'Failed' : 'Skipped'}
        {probe.latencyMs !== undefined && probe.status !== 'skipped' ? ` · ${probe.latencyMs} ms` : ''}
        {probe.note ? ` · ${probe.note}` : ''}
      </span>
      {probe.error && <span className="basis-full pl-6 text-danger">{probe.error.message}</span>}
    </li>
  );
}

function Report({ report }: { report: CapabilityReportView }) {
  return (
    <div className="mt-4 border-t hairline pt-4">
      <p className="eyebrow">
        Last capability check ·{' '}
        <span className="numeral">{new Date(report.checkedAt).toLocaleString('en-GB')}</span>
      </p>
      {report.error && (
        <p className="mt-2 text-sm text-danger" role="status">
          {report.error.message}
          {report.error.retryAfterMs
            ? ` Try again in about ${Math.ceil(report.error.retryAfterMs / 1000)} s.`
            : ''}
        </p>
      )}
      <ul className="mt-1 divide-y divide-line">
        <ProbeLine label="Text generation" probe={report.probes.text} />
        <ProbeLine label="Streaming" probe={report.probes.streaming} />
        <ProbeLine
          label={`Structured output — ${STRUCTURED_LABEL[report.structuredOutput]}`}
          probe={report.probes.structured}
        />
        <li className="flex items-center gap-2 py-1.5 text-sm text-muted">
          <CircleDashed size={16} aria-hidden /> Tool calling and vision: not tested (tools are brokered by
          the host).
        </li>
        <li className="flex items-center gap-2 py-1.5 text-sm text-muted">
          <CircleDashed size={16} aria-hidden /> Token usage:{' '}
          {report.usage ? 'reported by the provider' : 'not reported, shown as unknown'}.
        </li>
      </ul>
      {report.notes.length > 0 && (
        <ul className="mt-2 list-disc pl-5 text-[13px] text-muted">
          {report.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ProviderDialog({
  mode,
  provider,
  types,
  typeLabels,
  trigger,
}: {
  mode: 'create' | 'edit';
  provider?: ProviderRow;
  types: ProviderType[];
  typeLabels: Record<string, string>;
  trigger: React.ReactNode;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [type, setType] = useState<ProviderType>(provider?.providerType ?? 'openai_compatible');
  const needsUrl = type === 'openai_compatible';
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? '');
  const isLocal = type === 'ollama';

  async function submit(form: FormData) {
    setBusy(true);
    setError(null);
    try {
      const num = (k: string) => {
        const v = String(form.get(k) ?? '').trim();
        return v ? Number(v) : undefined;
      };
      const settings: Record<string, unknown> = {};
      const timeout = num('timeoutSec');
      if (timeout) settings.timeoutMs = Math.round(timeout * 1000);
      const maxOut = num('maxOutputTokens');
      if (maxOut) settings.maxOutputTokens = maxOut;
      const temp = num('temperature');
      if (temp !== undefined) settings.temperature = temp;
      const ctx = num('contextLimit');
      if (ctx) settings.contextLimit = ctx;
      if (
        (needsUrl || type === 'ollama' || type === 'gemini' || type === 'openrouter') &&
        form.get('structured') === 'on'
      )
        settings.supportsStructuredOutputs = true;
      if (form.get('vision') === 'on') settings.supportsVision = true;

      const body: Record<string, unknown> = {
        label: String(form.get('label') ?? ''),
        providerType: type,
        baseUrl: String(form.get('baseUrl') ?? '').trim() || null,
        model: String(form.get('model') ?? ''),
        settings,
        dataConsent: form.get('consent') === 'on',
      };
      const key = String(form.get('apiKey') ?? '').trim();
      if (key) body.apiKey = key;
      if (mode === 'create') await api('/providers', { body });
      else await api(`/providers/${provider!.id}`, { method: 'PATCH', body });
      setOpen(false);
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save the provider.');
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
      <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-ink/30" />
        <Dialog.Content className="sheet fixed left-1/2 top-1/2 z-50 max-h-[calc(100dvh-24px)] w-[min(600px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto p-5 shadow-[var(--shadow-paper)] rise sm:p-6">
          <div className="flex items-start justify-between">
            <div>
              <p className="eyebrow">{mode === 'create' ? 'New connection' : 'Edit connection'}</p>
              <Dialog.Title className="mt-1 font-display text-[26px] font-semibold">
                {mode === 'create' ? 'Add an AI provider' : provider?.label}
              </Dialog.Title>
            </div>
            <Dialog.Close className="btn btn-ghost btn-icon btn-sm" aria-label="Close">
              <X size={17} aria-hidden />
            </Dialog.Close>
          </div>
          <Dialog.Description className="mt-2 text-sm text-muted">
            The API key is sent once to the server, encrypted there, and never shown again. It is not kept in
            this browser.
          </Dialog.Description>
          <form action={submit} className="mt-5 grid gap-4 sm:grid-cols-2" autoComplete="off">
            <div className="sm:col-span-2">
              <label className="label" htmlFor="pv-label">
                Display name
              </label>
              <input
                id="pv-label"
                name="label"
                required
                maxLength={80}
                className="field"
                defaultValue={provider?.label}
              />
            </div>
            <div>
              <label className="label" htmlFor="pv-type">
                Provider type
              </label>
              <select
                id="pv-type"
                className="field"
                value={type}
                onChange={(e) => {
                  const next = e.target.value as ProviderType;
                  setType(next);
                  // Prefill the vendor-documented endpoint; leave a URL the user typed alone.
                  setBaseUrl((cur) =>
                    next === 'zai_glm' && !cur.trim() ? ZAI_BASE_URL : cur === ZAI_BASE_URL ? '' : cur,
                  );
                }}
                disabled={mode === 'edit'}
              >
                {types.map((t) => (
                  <option key={t} value={t}>
                    {typeLabels[t]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="pv-model">
                Model ID
              </label>
              <input
                id="pv-model"
                name="model"
                required
                maxLength={200}
                className="field numeral"
                defaultValue={provider?.model}
                placeholder="exact ID from your provider"
                aria-describedby="pv-model-help"
              />
              <p id="pv-model-help" className="mt-1 text-xs text-muted">
                Nothing is pre-selected: use the model name from your provider's documentation.
              </p>
            </div>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="pv-url">
                Base URL {needsUrl ? '' : '(optional proxy)'}
              </label>
              <input
                id="pv-url"
                name="baseUrl"
                type="url"
                required={needsUrl}
                maxLength={500}
                className="field numeral"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder={needsUrl ? 'https://…/v1' : 'Leave empty for the official endpoint'}
              />
              <p className="mt-1 text-xs text-muted">
                https only. Private or local hosts must be allow-listed by the administrator
                (ALLOW_LOCAL_PROVIDER_HOSTS).
              </p>
            </div>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="pv-key">
                <KeyRound size={12} className="mr-1 inline" aria-hidden />
                API key{' '}
                {mode === 'edit' && provider?.hasKey
                  ? `(stored ${provider.keyHint}; leave empty to keep)`
                  : ''}
              </label>
              <input
                id="pv-key"
                name="apiKey"
                type="password"
                autoComplete="new-password"
                spellCheck={false}
                className="field numeral"
                placeholder={mode === 'edit' && provider?.hasKey ? '••••••••' : 'Paste your key'}
              />
              {mode === 'edit' && (
                <p className="mt-1 text-xs text-muted">
                  Changing the endpoint host requires entering the key again.
                </p>
              )}
            </div>
            <div>
              <label className="label" htmlFor="pv-timeout">
                Timeout (seconds)
              </label>
              <input
                id="pv-timeout"
                name="timeoutSec"
                type="number"
                min={1}
                max={600}
                className="field numeral"
                defaultValue={provider?.settings.timeoutMs ? provider.settings.timeoutMs / 1000 : ''}
                placeholder="120"
              />
            </div>
            <div>
              <label className="label" htmlFor="pv-max">
                Max output tokens
              </label>
              <input
                id="pv-max"
                name="maxOutputTokens"
                type="number"
                min={16}
                className="field numeral"
                defaultValue={provider?.settings.maxOutputTokens ?? ''}
                placeholder="provider default"
              />
            </div>
            <div>
              <label className="label" htmlFor="pv-temp">
                Temperature (optional)
              </label>
              <input
                id="pv-temp"
                name="temperature"
                type="number"
                min={0}
                max={2}
                step="0.1"
                className="field numeral"
                defaultValue={provider?.settings.temperature ?? ''}
              />
            </div>
            <div>
              <label className="label" htmlFor="pv-ctx">
                Context window (informational)
              </label>
              <input
                id="pv-ctx"
                name="contextLimit"
                type="number"
                min={1024}
                className="field numeral"
                defaultValue={provider?.settings.contextLimit ?? ''}
              />
            </div>
            {(needsUrl || type === 'ollama' || type === 'gemini' || type === 'openrouter') && (
              <label className="sm:col-span-2 flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  name="structured"
                  className="mt-1"
                  defaultChecked={provider?.settings.supportsStructuredOutputs}
                />
                <span>
                  This endpoint supports JSON-schema structured output
                  <span className="block text-xs text-muted">
                    Leave off if unsure. The capability test reports what actually works.
                  </span>
                </span>
              </label>
            )}
            <label className="sm:col-span-2 flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                name="vision"
                className="mt-1"
                defaultChecked={provider?.settings.supportsVision}
              />
              <span>
                This model accepts image input (declared, not verified)
                <span className="block text-xs text-muted">
                  Required for consented screenshot import of employer questions. The capability test does not
                  verify vision: it stays &quot;untested&quot;.
                </span>
              </span>
            </label>
            {isLocal && (
              <p className="sm:col-span-2 text-xs text-muted">
                Ollama runs on this machine or network. The administrator must list its host:port (default
                localhost:11434) in ALLOW_LOCAL_PROVIDER_HOSTS; no API key is needed. Leave the base URL empty
                to use http://localhost:11434/v1.
              </p>
            )}
            <label className="sm:col-span-2 flex items-start gap-2 border-t hairline pt-3 text-sm">
              <input type="checkbox" name="consent" className="mt-1" defaultChecked={provider?.dataConsent} />
              <span>
                <span className="font-semibold">Allow runs to send candidate data to this provider</span>
                <span className="block text-xs text-muted">
                  Evidence claims, job text and documents of the selected candidate are sent to this endpoint.
                  Without this, runs refuse to use the provider.
                </span>
              </span>
            </label>
            {error && (
              <div className="sm:col-span-2">
                <InlineError>{error}</InlineError>
              </div>
            )}
            <div className="flex justify-end gap-2 pt-1 sm:col-span-2">
              <Dialog.Close className="btn btn-ghost" type="button">
                Cancel
              </Dialog.Close>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy && <LoaderCircle size={16} className="animate-spin" aria-hidden />}{' '}
                {mode === 'create' ? 'Add provider' : 'Save changes'}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function ProviderManager({
  providers,
  canManage,
  types,
  typeLabels,
}: {
  providers: ProviderRow[];
  canManage: boolean;
  types: string[];
  typeLabels: Record<string, string>;
}) {
  const router = useRouter();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const typeList = types as ProviderType[];

  async function act(id: string, label: string, fn: () => Promise<unknown>, done?: string) {
    setBusyId(id);
    setError(null);
    setMessage(null);
    try {
      await fn();
      setMessage(done ?? `${label} done.`);
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : `${label} failed.`);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="mt-8" aria-labelledby="providers-h">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 id="providers-h" className="text-[22px] font-semibold">
          Configured providers
        </h2>
        {canManage && (
          <ProviderDialog
            mode="create"
            types={typeList}
            typeLabels={typeLabels}
            trigger={
              <button type="button" className="btn btn-primary">
                <Plus size={16} aria-hidden /> Add provider
              </button>
            }
          />
        )}
      </div>

      <div aria-live="polite" className="mt-3 min-h-5 text-sm">
        {message && <p className="text-success">{message}</p>}
        {error && <InlineError>{error}</InlineError>}
      </div>

      {providers.length === 0 ? (
        <div className="sheet mt-3">
          <EmptyState eyebrow="No provider" title="Manual editing works without one">
            Add a provider to run AI steps. External agents can also propose drafts through MCP without any
            key here.
          </EmptyState>
        </div>
      ) : (
        <ul className="mt-3 grid gap-4">
          {providers.map((p) => {
            const busy = busyId === p.id;
            const host = (() => {
              try {
                return p.baseUrl ? new URL(p.baseUrl).host : p.lastTest?.endpointHost || 'official endpoint';
              } catch {
                return 'invalid URL';
              }
            })();
            return (
              <li key={p.id} className="sheet p-4 sm:p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-display text-[20px] font-semibold">{p.label}</h3>
                      <span className="stamp stamp-muted">{typeLabels[p.providerType]}</span>
                      {p.isDefault && <span className="stamp stamp-accent">Default</span>}
                      {!p.enabled && <span className="stamp stamp-warning">Disabled</span>}
                      {p.dataConsent ? (
                        <span className="stamp stamp-success">Data sharing on</span>
                      ) : (
                        <span className="stamp stamp-copper">Data sharing off</span>
                      )}
                    </div>
                    <dl className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
                      <dt className="text-muted">Model</dt>
                      <dd className="numeral break-all">{p.model}</dd>
                      <dt className="text-muted">Endpoint</dt>
                      <dd className="numeral break-all">{host}</dd>
                      <dt className="text-muted">API key</dt>
                      <dd className="numeral">{p.hasKey ? p.keyHint : 'none (local endpoint)'}</dd>
                    </dl>
                  </div>
                  {canManage && (
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        disabled={busy}
                        onClick={() =>
                          act(
                            p.id,
                            'Test',
                            () => api(`/providers/${p.id}/test`, { method: 'POST' }),
                            'Capability check finished.',
                          )
                        }
                      >
                        {busy ? (
                          <LoaderCircle size={15} className="animate-spin" aria-hidden />
                        ) : (
                          <PlugZap size={15} aria-hidden />
                        )}{' '}
                        Test connection
                      </button>
                      {!p.isDefault && p.enabled && (
                        <button
                          type="button"
                          className="btn btn-outline btn-sm"
                          disabled={busy}
                          onClick={() =>
                            act(
                              p.id,
                              'Set default',
                              () => api(`/providers/${p.id}/default`, { method: 'POST' }),
                              'Default provider updated.',
                            )
                          }
                        >
                          <Star size={15} aria-hidden /> Make default
                        </button>
                      )}
                      <ProviderDialog
                        mode="edit"
                        provider={p}
                        types={typeList}
                        typeLabels={typeLabels}
                        trigger={
                          <button type="button" className="btn btn-ghost btn-sm" disabled={busy}>
                            <Pencil size={15} aria-hidden /> Edit
                          </button>
                        }
                      />
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={busy}
                        onClick={() =>
                          act(p.id, p.enabled ? 'Disable' : 'Enable', () =>
                            api(`/providers/${p.id}`, { method: 'PATCH', body: { enabled: !p.enabled } }),
                          )
                        }
                      >
                        {p.enabled ? 'Disable' : 'Enable'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        disabled={busy}
                        aria-label={`Delete ${p.label}`}
                        onClick={() => {
                          if (
                            window.confirm(
                              `Delete "${p.label}" and its stored key? Runs already started keep their record.`,
                            )
                          ) {
                            void act(
                              p.id,
                              'Delete',
                              () => api(`/providers/${p.id}`, { method: 'DELETE' }),
                              'Provider deleted.',
                            );
                          }
                        }}
                      >
                        <Trash2 size={15} aria-hidden /> Delete
                      </button>
                    </div>
                  )}
                </div>
                {p.lastTest ? (
                  <Report report={p.lastTest} />
                ) : (
                  <p className="mt-4 border-t hairline pt-3 text-sm text-muted">
                    Not tested yet. Run a connection test to see which capabilities this model really
                    supports.
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
