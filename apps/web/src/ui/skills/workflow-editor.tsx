'use client';

import {
  ArrowDown,
  ArrowUp,
  CircleCheck,
  CircleX,
  LoaderCircle,
  Lock,
  Plus,
  Save,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { InlineError, Note } from '@/ui/feedback';
import { formatDate } from './common';
import { type OperationCatalog, type ProviderOption, WorkflowGraph } from './workflow-graph';

type Kind = 'deterministic' | 'model' | 'tool' | 'review' | 'human';
type Condition =
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition }
  | { path: string; op: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'exists' | 'in'; value?: unknown };

export interface StepNode {
  id: string;
  kind: Kind;
  operation: string;
  label?: string;
  skillVersionIds: string[];
  dependsOn: string[];
  inputMapping: Record<string, string>;
  timeoutMs: number;
  maxAttempts: number;
  optional: boolean;
  condition?: Condition;
  onFailure: 'stop' | 'review' | 'skip_optional';
  providerId?: string;
}

interface Policy {
  disabledSteps: string[];
  maxConcurrency: number;
}

interface VersionView {
  id: string;
  version: number;
  nodes: StepNode[];
  policy: Policy;
  createdAt: string;
}

interface Issue {
  code: string;
  message: string;
  stepId?: string;
}

interface Props {
  workflowId: string;
  builtin: boolean;
  activeVersionId: string | null;
  versions: VersionView[];
  mandatory: ReadonlyArray<{ operation: string; kind: string; label: string }>;
  skillOptions: Array<{ versionId: string; name: string; status: string; origin: string }>;
  catalog: OperationCatalog;
  providers: ProviderOption[];
  canWrite: boolean;
}

const KIND_LABEL: Record<Kind, string> = {
  deterministic: 'Deterministic',
  model: 'Model',
  tool: 'Tool',
  review: 'Review',
  human: 'Your decision',
};

const OPS = [
  ['eq', 'equals'],
  ['neq', 'does not equal'],
  ['gt', 'is greater than'],
  ['gte', 'is at least'],
  ['lt', 'is less than'],
  ['lte', 'is at most'],
  ['exists', 'exists'],
  ['in', 'is one of (comma separated)'],
] as const;

/** Keeps the ordered list a valid graph after reorder/remove: only earlier steps are dependencies and none dangle. */
function relink(list: StepNode[]): StepNode[] {
  const out = list.map((n, i) => {
    const earlier = new Set(list.slice(0, i).map((x) => x.id));
    const deps = n.dependsOn.filter((d) => earlier.has(d));
    return { ...n, dependsOn: deps.length === 0 && i > 0 ? [list[i - 1]!.id] : deps };
  });
  for (let i = 0; i < out.length - 1; i++) {
    const id = out[i]!.id;
    if (!out.some((n) => n.dependsOn.includes(id))) {
      const next = out[i + 1]!;
      out[i + 1] = { ...next, dependsOn: [...next.dependsOn, id] };
    }
  }
  return out;
}

const newId = () => `step_${Math.random().toString(36).slice(2, 8)}`;

function conditionText(c: Condition): string {
  if ('all' in c) return `all of (${c.all.map(conditionText).join('; ')})`;
  if ('any' in c) return `any of (${c.any.map(conditionText).join('; ')})`;
  if ('not' in c) return `not (${conditionText(c.not)})`;
  return `${c.path} ${c.op}${c.value !== undefined ? ` ${JSON.stringify(c.value)}` : ''}`;
}

export function WorkflowEditor({
  workflowId,
  builtin,
  activeVersionId,
  versions,
  mandatory,
  skillOptions,
  catalog,
  providers,
  canWrite,
}: Props) {
  const router = useRouter();
  const gateOps = new Set(mandatory.map((m) => m.operation));
  const active = versions.find((v) => v.id === activeVersionId) ?? versions[0];
  const [nodes, setNodes] = useState<StepNode[]>(active?.nodes ?? []);
  const [policy, setPolicy] = useState<Policy>(active?.policy ?? { disabledSteps: [], maxConcurrency: 2 });
  const [basedOn, setBasedOn] = useState<number | null>(active?.version ?? null);
  const [dirty, setDirty] = useState(false);
  const [issues, setIssues] = useState<{ errors: Issue[]; warnings: Issue[] } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [activate, setActivate] = useState(true);
  const [adding, setAdding] = useState({ label: '', kind: 'model' as Kind, operation: '' });
  const seq = useRef(0);

  const edit = (next: StepNode[], nextPolicy: Policy = policy) => {
    setNodes(next);
    setPolicy(nextPolicy);
    setDirty(true);
    setMessage(null);
  };
  const patch = (id: string, change: Partial<StepNode>) =>
    edit(nodes.map((n) => (n.id === id ? { ...n, ...change } : n)));

  const validate = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const r = await api<{ errors: Issue[]; warnings: Issue[] }>('/workflows/validate', {
        body: { nodes, policy },
      });
      if (mine === seq.current) setIssues(r);
    } catch (e) {
      if (mine === seq.current)
        setIssues({
          errors: [
            { code: 'invalid', message: e instanceof ApiError ? e.message : 'Validation is unavailable.' },
          ],
          warnings: [],
        });
    }
  }, [nodes, policy]);

  useEffect(() => {
    const t = setTimeout(validate, 350);
    return () => clearTimeout(t);
  }, [validate]);

  function move(i: number, dir: -1 | 1) {
    const j = i + dir;
    if (j < 0 || j >= nodes.length) return;
    const next = [...nodes];
    [next[i], next[j]] = [next[j]!, next[i]!];
    edit(relink(next));
  }

  function remove(id: string) {
    const target = nodes.find((n) => n.id === id);
    if (!target || gateOps.has(target.operation)) return;
    const rest = nodes
      .filter((n) => n.id !== id)
      .map((n) =>
        n.dependsOn.includes(id)
          ? { ...n, dependsOn: [...new Set([...n.dependsOn.filter((d) => d !== id), ...target.dependsOn])] }
          : n,
      );
    edit(relink(rest), { ...policy, disabledSteps: policy.disabledSteps.filter((d) => d !== id) });
  }

  function addStep() {
    const label = adding.label.trim();
    const operation =
      adding.operation
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, '_')
        .replace(/^_+|_+$/g, '') || 'custom_step';
    if (!label) return;
    const firstGate = nodes.findIndex((n) => gateOps.has(n.operation));
    const at = firstGate === -1 ? nodes.length : firstGate;
    const prev = nodes[at - 1];
    const step: StepNode = {
      id: newId(),
      kind: adding.kind,
      operation,
      label,
      skillVersionIds: [],
      dependsOn: prev ? [prev.id] : [],
      inputMapping: {},
      timeoutMs: adding.kind === 'deterministic' ? 30_000 : 60_000,
      maxAttempts: adding.kind === 'deterministic' ? 1 : 2,
      optional: false,
      onFailure: 'stop',
    };
    const next = [...nodes];
    next.splice(at, 0, step);
    // The first mandatory gate must come after the new step.
    if (firstGate !== -1)
      next[at + 1] = { ...next[at + 1]!, dependsOn: [...next[at + 1]!.dependsOn, step.id] };
    edit(relink(next));
    setAdding({ label: '', kind: 'model', operation: '' });
  }

  async function save() {
    setBusy('save');
    setError(null);
    try {
      const r = await api<{ version: number }>(`/workflows/${workflowId}/versions`, {
        body: { nodes, policy, activate },
      });
      setMessage(
        `Saved as version ${r.version}${activate ? ' and activated' : ''}. Earlier versions are unchanged.`,
      );
      setDirty(false);
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save the workflow.');
    } finally {
      setBusy(null);
    }
  }

  async function activateVersion(id: string) {
    setBusy(`act-${id}`);
    setError(null);
    try {
      await api(`/workflows/${workflowId}/versions/${id}/activate`, { body: {} });
      setMessage('Version activated. Runs already in progress keep the version they started with.');
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not activate that version.');
    } finally {
      setBusy(null);
    }
  }

  const labelOf = (id: string) =>
    nodes.find((n) => n.id === id)?.label || nodes.find((n) => n.id === id)?.operation || id;
  const errorsFor = (id: string) => issues?.errors.filter((e) => e.stepId === id) ?? [];
  const hasErrors = (issues?.errors.length ?? 0) > 0;

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="space-y-4">
        <WorkflowGraph
          nodes={nodes}
          onChange={(next) => edit(next)}
          gateOps={gateOps}
          errors={issues?.errors ?? []}
          canWrite={canWrite}
          catalog={catalog}
          providers={providers}
          skillOptions={skillOptions}
          maxConcurrency={policy.maxConcurrency}
          onConcurrency={(n) => edit(nodes, { ...policy, maxConcurrency: n })}
        />
        <ol className="space-y-3">
          {nodes.map((n, i) => {
            const locked = gateOps.has(n.operation);
            const disabled = policy.disabledSteps.includes(n.id);
            const stepErrors = errorsFor(n.id);
            const simpleCondition = n.condition && 'path' in n.condition ? n.condition : null;
            return (
              <li
                key={n.id}
                className={`sheet p-3 sm:p-4 ${disabled ? 'opacity-70' : ''}`}
                aria-label={`Step ${i + 1}: ${n.label || n.operation}`}
              >
                <div className="flex flex-wrap items-start gap-3">
                  <span className="numeral mt-1 w-6 shrink-0 text-lg text-muted">{i + 1}</span>
                  <div className="min-w-0 flex-1 basis-[220px]">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="stamp stamp-muted">{KIND_LABEL[n.kind]}</span>
                      {locked && (
                        <span className="stamp stamp-copper">
                          <Lock size={12} aria-hidden /> Mandatory gate
                        </span>
                      )}
                      {n.optional && <span className="stamp stamp-muted">Optional</span>}
                      {n.condition && <span className="stamp stamp-accent">Conditional</span>}
                      {disabled && <span className="stamp stamp-warning">Skipped</span>}
                    </div>
                    <label className="sr-only" htmlFor={`lbl-${n.id}`}>
                      Step label
                    </label>
                    <input
                      id={`lbl-${n.id}`}
                      className="field mt-2 font-display text-[17px] font-semibold"
                      value={n.label ?? ''}
                      maxLength={120}
                      disabled={!canWrite}
                      onChange={(e) => patch(n.id, { label: e.target.value })}
                      placeholder="Step label"
                    />
                    <p className="mt-1 font-mono text-[11px] text-muted">
                      {n.operation}
                      {n.dependsOn.length > 0 && ` · after ${n.dependsOn.map(labelOf).join(', ')}`}
                      {n.skillVersionIds.length > 0 &&
                        ` · ${n.skillVersionIds.length} skill${n.skillVersionIds.length === 1 ? '' : 's'}`}
                    </p>
                  </div>
                  {canWrite && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon btn-sm"
                        aria-label={`Move step ${i + 1} up`}
                        disabled={i === 0}
                        onClick={() => move(i, -1)}
                      >
                        <ArrowUp size={16} aria-hidden />
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon btn-sm"
                        aria-label={`Move step ${i + 1} down`}
                        disabled={i === nodes.length - 1}
                        onClick={() => move(i, 1)}
                      >
                        <ArrowDown size={16} aria-hidden />
                      </button>
                      {locked ? (
                        <span
                          className="px-2"
                          title="Mandatory gates cannot be removed"
                          role="img"
                          aria-label="Mandatory gate cannot be removed"
                        >
                          <Lock size={16} className="text-copper" aria-hidden />
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-ghost btn-icon btn-sm"
                          aria-label={`Remove step ${i + 1}`}
                          onClick={() => remove(n.id)}
                        >
                          <Trash2 size={16} aria-hidden />
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {stepErrors.map((e) => (
                  <div key={e.code + e.message} className="mt-2">
                    <InlineError>{e.message}</InlineError>
                  </div>
                ))}

                <details className="mt-3">
                  <summary className="cursor-pointer text-sm font-semibold">
                    Settings, skills and conditions
                  </summary>
                  <div className="mt-3 grid gap-4 sm:grid-cols-2">
                    <fieldset className="sm:col-span-2">
                      <legend className="label">Runs after</legend>
                      <div className="flex flex-wrap gap-x-4 gap-y-1">
                        {nodes
                          .filter((o) => o.id !== n.id)
                          .map((o) => (
                            <label key={o.id} className="flex items-center gap-1.5 text-sm">
                              <input
                                type="checkbox"
                                checked={n.dependsOn.includes(o.id)}
                                disabled={!canWrite}
                                onChange={(e) =>
                                  patch(n.id, {
                                    dependsOn: e.target.checked
                                      ? [...n.dependsOn, o.id]
                                      : n.dependsOn.filter((d) => d !== o.id),
                                  })
                                }
                              />
                              {o.label || o.operation}
                            </label>
                          ))}
                      </div>
                    </fieldset>
                    <div>
                      <label className="label" htmlFor={`to-${n.id}`}>
                        Timeout (seconds)
                      </label>
                      <input
                        id={`to-${n.id}`}
                        type="number"
                        min={1}
                        max={600}
                        className="field"
                        value={Math.round(n.timeoutMs / 1000)}
                        disabled={!canWrite}
                        onChange={(e) =>
                          patch(n.id, {
                            timeoutMs: Math.min(600, Math.max(1, Number(e.target.value) || 1)) * 1000,
                          })
                        }
                      />
                    </div>
                    <div>
                      <label className="label" htmlFor={`at-${n.id}`}>
                        Attempts (1 to 5)
                      </label>
                      <input
                        id={`at-${n.id}`}
                        type="number"
                        min={1}
                        max={5}
                        className="field"
                        value={n.maxAttempts}
                        disabled={!canWrite}
                        onChange={(e) =>
                          patch(n.id, { maxAttempts: Math.min(5, Math.max(1, Number(e.target.value) || 1)) })
                        }
                      />
                    </div>

                    {locked ? (
                      <p className="flex items-start gap-2 text-sm text-muted sm:col-span-2">
                        <Lock size={15} className="mt-0.5 shrink-0 text-copper" aria-hidden />
                        This gate always runs. It cannot be removed, skipped, made optional or conditional,
                        and a failure always stops for review.
                      </p>
                    ) : (
                      <>
                        <div>
                          <label className="label" htmlFor={`of-${n.id}`}>
                            If this step fails
                          </label>
                          <select
                            id={`of-${n.id}`}
                            className="field"
                            value={n.onFailure}
                            disabled={!canWrite}
                            onChange={(e) =>
                              patch(n.id, { onFailure: e.target.value as StepNode['onFailure'] })
                            }
                          >
                            <option value="stop">Stop the run</option>
                            <option value="review">Pause for my review</option>
                            <option value="skip_optional">Skip it (optional steps only)</option>
                          </select>
                        </div>
                        <div className="space-y-2">
                          <label className="flex items-center gap-2 text-sm">
                            <input
                              type="checkbox"
                              checked={n.optional}
                              disabled={!canWrite}
                              onChange={(e) => patch(n.id, { optional: e.target.checked })}
                            />
                            Optional step
                          </label>
                          {n.optional && (
                            <label className="flex items-center gap-2 text-sm">
                              <input
                                type="checkbox"
                                checked={disabled}
                                disabled={!canWrite}
                                onChange={(e) =>
                                  edit(nodes, {
                                    ...policy,
                                    disabledSteps: e.target.checked
                                      ? [...policy.disabledSteps, n.id]
                                      : policy.disabledSteps.filter((d) => d !== n.id),
                                  })
                                }
                              />
                              Skip this step in runs
                            </label>
                          )}
                        </div>
                        <fieldset className="sm:col-span-2">
                          <legend className="label">Run only when (gate condition)</legend>
                          {n.condition && !simpleCondition ? (
                            <div className="flex flex-wrap items-center gap-3 text-sm">
                              <code className="break-words text-xs">{conditionText(n.condition)}</code>
                              {canWrite && (
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm"
                                  onClick={() => patch(n.id, { condition: undefined })}
                                >
                                  Clear condition
                                </button>
                              )}
                            </div>
                          ) : (
                            <ConditionEditor
                              value={simpleCondition}
                              disabled={!canWrite}
                              idPrefix={n.id}
                              onChange={(c) => patch(n.id, { condition: c ?? undefined })}
                            />
                          )}
                        </fieldset>
                      </>
                    )}

                    {n.kind !== 'human' && (
                      <fieldset className="sm:col-span-2">
                        <legend className="label">Skills for this step</legend>
                        {skillOptions.length === 0 ? (
                          <p className="text-sm text-muted">No usable skills.</p>
                        ) : (
                          <div className="grid max-h-[220px] gap-1 overflow-auto sm:grid-cols-2">
                            {skillOptions.map((s) => (
                              <label key={s.versionId} className="flex items-start gap-1.5 text-sm">
                                <input
                                  type="checkbox"
                                  className="mt-1"
                                  checked={n.skillVersionIds.includes(s.versionId)}
                                  disabled={!canWrite}
                                  onChange={(e) =>
                                    patch(n.id, {
                                      skillVersionIds: e.target.checked
                                        ? [...n.skillVersionIds, s.versionId]
                                        : n.skillVersionIds.filter((x) => x !== s.versionId),
                                    })
                                  }
                                />
                                <span>
                                  {s.name}
                                  {s.status === 'disabled' && <span className="text-muted"> (disabled)</span>}
                                </span>
                              </label>
                            ))}
                          </div>
                        )}
                      </fieldset>
                    )}
                  </div>
                </details>
              </li>
            );
          })}
        </ol>

        {canWrite && (
          <form
            className="sheet grid gap-3 p-4 sm:grid-cols-[1fr_160px_1fr_auto] sm:items-end"
            onSubmit={(e) => {
              e.preventDefault();
              addStep();
            }}
          >
            <div>
              <label className="label" htmlFor="add-label">
                New step label
              </label>
              <input
                id="add-label"
                className="field"
                value={adding.label}
                onChange={(e) => setAdding({ ...adding, label: e.target.value })}
                maxLength={120}
                placeholder="e.g. Tone check"
              />
            </div>
            <div>
              <label className="label" htmlFor="add-kind">
                Kind
              </label>
              <select
                id="add-kind"
                className="field"
                value={adding.kind}
                onChange={(e) => setAdding({ ...adding, kind: e.target.value as Kind })}
              >
                <option value="model">Model</option>
                <option value="review">Review</option>
                <option value="tool">Tool</option>
                <option value="deterministic">Deterministic</option>
              </select>
            </div>
            <div>
              <label className="label" htmlFor="add-op">
                Operation
              </label>
              <input
                id="add-op"
                className="field"
                value={adding.operation}
                onChange={(e) => setAdding({ ...adding, operation: e.target.value })}
                maxLength={80}
                placeholder="e.g. tone_review"
              />
            </div>
            <button type="submit" className="btn btn-outline" disabled={!adding.label.trim()}>
              <Plus size={16} aria-hidden /> Add step
            </button>
          </form>
        )}
        <p className="text-xs text-muted">
          New steps are placed before the mandatory gates. Reordering relinks steps so each runs after the
          previous one; use “Runs after” to keep steps parallel.
        </p>
      </div>

      <aside className="space-y-4 lg:sticky lg:top-4 lg:self-start" aria-label="Validation and versions">
        <div className="sheet p-4" aria-live="polite">
          <p className="eyebrow">Validation</p>
          {issues === null ? (
            <p className="mt-2 text-sm text-muted">Checking…</p>
          ) : hasErrors ? (
            <ul className="mt-2 space-y-2">
              {issues.errors.map((e) => (
                <li key={e.code + e.message} className="flex items-start gap-2 text-sm">
                  <CircleX size={16} className="mt-0.5 shrink-0 text-danger" aria-label="Error" />
                  {e.message}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 flex items-center gap-2 text-sm">
              <CircleCheck size={16} className="text-success" aria-hidden /> Valid: acyclic, gates intact,
              within run limits.
            </p>
          )}
          {issues?.warnings.map((w) => (
            <p key={w.code + w.message} className="mt-2 flex items-start gap-2 text-sm text-muted">
              <TriangleAlert size={16} className="mt-0.5 shrink-0 text-warning" aria-label="Warning" />
              {w.message}
            </p>
          ))}
        </div>

        {canWrite && (
          <div className="sheet space-y-3 p-4">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={activate} onChange={(e) => setActivate(e.target.checked)} />
              Make the new version active
            </label>
            <button
              type="button"
              className="btn btn-primary w-full"
              disabled={busy !== null || hasErrors || !dirty}
              onClick={save}
            >
              {busy === 'save' ? (
                <LoaderCircle size={16} className="animate-spin" aria-hidden />
              ) : (
                <Save size={16} aria-hidden />
              )}{' '}
              Save as new version
            </button>
            {dirty && basedOn !== null && (
              <p className="text-xs text-muted">Unsaved edits based on version {basedOn}.</p>
            )}
            {error && <InlineError>{error}</InlineError>}
            {message && (
              <p className="text-sm text-success" role="status">
                {message}
              </p>
            )}
          </div>
        )}

        <div className="sheet p-4">
          <p className="eyebrow">Version history</p>
          <ul className="mt-2 divide-y divide-line">
            {versions.map((v) => (
              <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div>
                  <p className="text-sm font-semibold">
                    Version {v.version}{' '}
                    {v.id === activeVersionId && (
                      <span className="stamp stamp-success">
                        <CircleCheck size={12} aria-hidden /> Active
                      </span>
                    )}
                  </p>
                  <p className="font-mono text-[11px] text-muted">
                    {formatDate(v.createdAt)} · {v.nodes.length} steps
                  </p>
                </div>
                <div className="flex gap-1">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setNodes(v.nodes);
                      setPolicy(v.policy);
                      setBasedOn(v.version);
                      setDirty(false);
                      setMessage(`Loaded version ${v.version} into the editor.`);
                    }}
                  >
                    Load
                  </button>
                  {canWrite && v.id !== activeVersionId && (
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      disabled={busy !== null}
                      onClick={() => activateVersion(v.id)}
                    >
                      {busy === `act-${v.id}` && (
                        <LoaderCircle size={14} className="animate-spin" aria-hidden />
                      )}{' '}
                      Activate
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {builtin && (
            <p className="mt-2 text-xs text-muted">
              Built-in workflows keep their original version; edits are saved as new versions.
            </p>
          )}
        </div>

        <Note tone="info" title="Mandatory gates">
          {mandatory.map((m) => m.label).join(', ')} are enforced by the service layer as well as this graph.
        </Note>
      </aside>
    </div>
  );
}

function ConditionEditor({
  value,
  onChange,
  disabled,
  idPrefix,
}: {
  value: Extract<Condition, { path: string }> | null;
  onChange: (c: Extract<Condition, { path: string }> | null) => void;
  disabled?: boolean;
  idPrefix: string;
}) {
  const enabled = value !== null;
  const valueText =
    value?.value === undefined
      ? ''
      : Array.isArray(value.value)
        ? value.value.join(', ')
        : String(value.value);
  const set = (path: string, op: Extract<Condition, { path: string }>['op'], text: string) => {
    let parsed: unknown;
    if (op === 'exists') parsed = undefined;
    else if (op === 'in')
      parsed = text
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    else if (text !== '' && !Number.isNaN(Number(text))) parsed = Number(text);
    else if (text === 'true' || text === 'false') parsed = text === 'true';
    else parsed = text;
    onChange({ path, op, ...(parsed !== undefined ? { value: parsed } : {}) });
  };
  return (
    <div className="space-y-2">
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={enabled}
          disabled={disabled}
          onChange={(e) =>
            e.target.checked ? set('run.input.reviewDepth', 'eq', 'thorough') : onChange(null)
          }
        />
        Only run this step when a condition holds
      </label>
      {value && (
        <div className="grid gap-2 sm:grid-cols-3">
          <div>
            <label className="label" htmlFor={`cp-${idPrefix}`}>
              Value path
            </label>
            <input
              id={`cp-${idPrefix}`}
              className="field font-mono text-[13px]"
              value={value.path}
              disabled={disabled}
              onChange={(e) => set(e.target.value, value.op, valueText)}
              placeholder="run.input.reviewDepth"
            />
          </div>
          <div>
            <label className="label" htmlFor={`co-${idPrefix}`}>
              Comparison
            </label>
            <select
              id={`co-${idPrefix}`}
              className="field"
              value={value.op}
              disabled={disabled}
              onChange={(e) => set(value.path, e.target.value as typeof value.op, valueText)}
            >
              {OPS.map(([op, label]) => (
                <option key={op} value={op}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          {value.op !== 'exists' && (
            <div>
              <label className="label" htmlFor={`cv-${idPrefix}`}>
                Value
              </label>
              <input
                id={`cv-${idPrefix}`}
                className="field"
                value={valueText}
                disabled={disabled}
                onChange={(e) => set(value.path, value.op, e.target.value)}
              />
            </div>
          )}
          <p className="text-xs text-muted sm:col-span-3">
            Declarative only (no code). Paths start with run, job, candidate, profile, application, document,
            steps or policy.
          </p>
        </div>
      )}
    </div>
  );
}
