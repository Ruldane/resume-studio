'use client';

import { Link2, Lock, Plus, Trash2, Unlink } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import type { StepNode } from './workflow-editor';
import { layoutGraph, NODE_H, NODE_W, wouldCycle } from './workflow-graph-layout';

type Kind = StepNode['kind'];

export interface OperationCatalog {
  deterministic: string[];
  model: Array<{ operation: string; title: string }>;
  tool: Array<{ operation: string; title: string }>;
}

export interface ProviderOption {
  id: string;
  label: string;
  enabled: boolean;
  dataConsent: boolean;
}

interface Props {
  nodes: StepNode[];
  onChange: (next: StepNode[]) => void;
  gateOps: ReadonlySet<string>;
  errors: Array<{ code: string; message: string; stepId?: string }>;
  canWrite: boolean;
  catalog: OperationCatalog;
  providers: ProviderOption[];
  skillOptions: Array<{ versionId: string; name: string; status: string }>;
  maxConcurrency: number;
  onConcurrency: (n: number) => void;
}

const KIND_LABEL: Record<Kind, string> = {
  deterministic: 'Deterministic',
  model: 'Model',
  tool: 'Tool',
  review: 'Review',
  human: 'Your decision',
};
const KINDS = Object.keys(KIND_LABEL) as Kind[];

const newId = () => `step_${Math.random().toString(36).slice(2, 8)}`;

export function WorkflowGraph({
  nodes,
  onChange,
  gateOps,
  errors,
  canWrite,
  catalog,
  providers,
  skillOptions,
  maxConcurrency,
  onConcurrency,
}: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(nodes[0]?.id ?? null);
  const [adding, setAdding] = useState({ label: '', kind: 'model' as Kind, operation: '', after: '' });
  const [link, setLink] = useState({ from: '', to: '' });
  const [notice, setNotice] = useState<string | null>(null);
  const refs = useRef(new Map<string, SVGGElement>());
  const { pos, cols, width, height } = useMemo(() => layoutGraph(nodes), [nodes]);
  const selected = nodes.find((n) => n.id === selectedId) ?? null;
  const labelOf = (id: string) => {
    const n = nodes.find((x) => x.id === id);
    return n?.label || n?.operation || id;
  };
  const errorsOf = (id: string) => errors.filter((e) => e.stepId === id);
  const isGate = (n: StepNode) => gateOps.has(n.operation);

  const patch = (id: string, change: Partial<StepNode>) =>
    onChange(nodes.map((n) => (n.id === id ? { ...n, ...change } : n)));

  function remove(id: string) {
    const target = nodes.find((n) => n.id === id);
    if (!target || isGate(target)) return;
    // Dependents inherit the removed step's own dependencies so the graph stays connected.
    onChange(
      nodes
        .filter((n) => n.id !== id)
        .map((n) =>
          n.dependsOn.includes(id)
            ? { ...n, dependsOn: [...new Set([...n.dependsOn.filter((d) => d !== id), ...target.dependsOn])] }
            : n,
        ),
    );
    setSelectedId(nodes.find((n) => n.id !== id)?.id ?? null);
    setNotice(`Removed "${labelOf(id)}".`);
  }

  function connect(from: string, to: string) {
    if (!from || !to) return;
    if (wouldCycle(nodes, from, to)) {
      setNotice('That connection would create a cycle, so it was not added.');
      return;
    }
    const target = nodes.find((n) => n.id === to);
    if (!target || target.dependsOn.includes(from)) {
      setNotice('Those steps are already connected.');
      return;
    }
    patch(to, { dependsOn: [...target.dependsOn, from] });
    setNotice(`"${labelOf(to)}" now runs after "${labelOf(from)}".`);
  }

  function disconnect(from: string, to: string) {
    const target = nodes.find((n) => n.id === to);
    if (target) patch(to, { dependsOn: target.dependsOn.filter((d) => d !== from) });
  }

  function addStep() {
    const label = adding.label.trim();
    if (!label) {
      setNotice('Give the new step a label.');
      return;
    }
    const operation =
      adding.operation.trim() ||
      (adding.kind === 'human' ? 'ask_user' : adding.kind === 'deterministic' ? '' : '');
    if (!operation) {
      setNotice('Choose the operation this step runs.');
      return;
    }
    const fact = nodes.find((n) => n.operation === 'fact_review');
    const after = adding.after || [...nodes].reverse().find((n) => !isGate(n))?.id || '';
    const step: StepNode = {
      id: newId(),
      kind: adding.kind,
      operation,
      label,
      skillVersionIds: [],
      dependsOn: after ? [after] : [],
      inputMapping: {},
      timeoutMs: adding.kind === 'deterministic' ? 30_000 : 60_000,
      maxAttempts: adding.kind === 'deterministic' ? 1 : 2,
      optional: false,
      onFailure: 'stop',
    };
    // New steps feed the factual gate so nothing is left dangling or able to bypass the mandatory gates.
    const next = nodes.map((n) =>
      fact && n.id === fact.id ? { ...n, dependsOn: [...n.dependsOn, step.id] } : n,
    );
    onChange([...next, step]);
    setSelectedId(step.id);
    setAdding({ label: '', kind: 'model', operation: '', after: '' });
    setNotice(`Added "${label}".`);
  }

  function moveFocus(id: string, dx: number, dy: number) {
    const p = pos.get(id);
    if (!p) return;
    let best: string | null = null;
    let bestScore = Number.POSITIVE_INFINITY;
    for (const [other, q] of pos) {
      if (other === id) continue;
      const cdx = q.col - p.col;
      const cdy = q.row - p.row;
      if ((dx !== 0 && Math.sign(cdx) !== dx) || (dy !== 0 && (cdx !== 0 || Math.sign(cdy) !== dy))) continue;
      const score = Math.abs(cdx) * 10 + Math.abs(cdy);
      if (score < bestScore) {
        bestScore = score;
        best = other;
      }
    }
    if (best) refs.current.get(best)?.focus();
  }

  const opChoices =
    adding.kind === 'model' || adding.kind === 'review'
      ? catalog.model.map((m) => ({ value: m.operation, label: `${m.title} (${m.operation})` }))
      : adding.kind === 'tool'
        ? catalog.tool.map((m) => ({ value: m.operation, label: `${m.title} (${m.operation})` }))
        : adding.kind === 'deterministic'
          ? catalog.deterministic.map((o) => ({ value: o, label: o }))
          : [];

  const edges = nodes.flatMap((n) =>
    n.dependsOn.flatMap((d) => {
      const a = pos.get(d);
      const b = pos.get(n.id);
      return a && b ? [{ from: d, to: n.id, a, b }] : [];
    }),
  );

  return (
    <section aria-labelledby="graph-h" className="sheet p-3 sm:p-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="graph-h" className="font-display text-[20px] font-semibold">
            Workflow graph
          </h2>
          <p className="mt-1 max-w-[70ch] text-sm text-muted">
            Columns run left to right. Steps in the same column are independent: model and review steps there
            can run in parallel, at most {maxConcurrency} at a time, and their results are recorded in a fixed
            order. Saving always creates a new version.
          </p>
        </div>
        <div>
          <label className="label" htmlFor="graph-conc">
            Max parallel steps
          </label>
          <select
            id="graph-conc"
            className="field"
            value={maxConcurrency}
            disabled={!canWrite}
            onChange={(e) => onConcurrency(Number(e.target.value))}
          >
            {[1, 2, 3, 4].map((n) => (
              <option key={n} value={n}>
                {n === 1 ? '1 (sequential)' : n}
              </option>
            ))}
          </select>
        </div>
      </div>

      <p className="mt-3 text-xs text-muted" id="graph-help">
        Keyboard: Tab to a step, arrow keys move between steps, Enter selects it, Delete removes it (mandatory
        gates cannot be removed). Use the forms below to add steps and connections.
      </p>
      <section
        aria-label="Workflow steps and dependencies"
        className="mt-2 overflow-auto rounded border hairline bg-surface"
      >
        <svg aria-describedby="graph-help" width={width} height={height} className="block">
          <title>Workflow steps and their dependencies</title>
          <defs>
            <marker
              id="wf-arrow"
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto"
            >
              <path d="M0 0L10 5L0 10z" className="fill-muted" />
            </marker>
          </defs>
          {edges.map((e) => {
            const x1 = e.a.x + NODE_W;
            const y1 = e.a.y + NODE_H / 2;
            const x2 = e.b.x;
            const y2 = e.b.y + NODE_H / 2;
            const mid = Math.max(24, (x2 - x1) / 2);
            return (
              <path
                key={`${e.from}>${e.to}`}
                d={`M${x1} ${y1} C${x1 + mid} ${y1} ${x2 - mid} ${y2} ${x2} ${y2}`}
                className="fill-none stroke-muted"
                strokeWidth={1.5}
                markerEnd="url(#wf-arrow)"
                aria-hidden
              />
            );
          })}
          {nodes.map((n) => {
            const p = pos.get(n.id);
            if (!p) return null;
            const bad = errorsOf(n.id).length > 0;
            const sel = n.id === selectedId;
            const lbl = n.label || n.operation;
            const shown = lbl.length > 24 ? `${lbl.slice(0, 23)}…` : lbl;
            return (
              // biome-ignore lint/a11y/useSemanticElements: SVG nodes cannot be <button>; role, tabindex and key handling are provided
              <g
                key={n.id}
                ref={(el) => {
                  if (el) refs.current.set(n.id, el);
                  else refs.current.delete(n.id);
                }}
                role="button"
                tabIndex={0}
                aria-pressed={sel}
                aria-label={`${KIND_LABEL[n.kind]}${n.providerId ? ' · own provider' : ''}${isGate(n) ? ' · gate' : ''} ${shown}${shown !== lbl ? `. Full name: ${lbl}` : ''}${isGate(n) ? '. Mandatory gate' : ''}${n.optional ? '. Optional step' : ''}${bad ? `. ${errorsOf(n.id).length} problem${errorsOf(n.id).length === 1 ? '' : 's'}` : ''}. Runs after ${n.dependsOn.length ? n.dependsOn.map(labelOf).join(', ') : 'nothing'}.`}
                transform={`translate(${p.x} ${p.y})`}
                className="group cursor-pointer outline-none"
                onClick={() => setSelectedId(n.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setSelectedId(n.id);
                  } else if (e.key === 'ArrowRight') moveFocus(n.id, 1, 0);
                  else if (e.key === 'ArrowLeft') moveFocus(n.id, -1, 0);
                  else if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    moveFocus(n.id, 0, 1);
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    moveFocus(n.id, 0, -1);
                  } else if ((e.key === 'Delete' || e.key === 'Backspace') && canWrite && !isGate(n)) {
                    e.preventDefault();
                    remove(n.id);
                  }
                }}
              >
                <rect
                  width={NODE_W}
                  height={NODE_H}
                  rx={6}
                  className={`fill-surface ${bad ? 'stroke-danger' : sel ? 'stroke-accent' : 'stroke-line-strong'} group-focus-visible:stroke-accent`}
                  strokeWidth={sel || bad ? 2.5 : 1.25}
                  strokeDasharray={n.optional ? '5 3' : undefined}
                />
                <rect
                  width={NODE_W}
                  height={NODE_H}
                  rx={6}
                  fill="none"
                  className="stroke-accent opacity-0 group-focus-visible:opacity-100"
                  strokeWidth={3}
                  transform="translate(-3 -3) scale(1.03 1.12)"
                />
                <text x={10} y={20} className="fill-muted font-mono text-[10px] uppercase tracking-wide">
                  {KIND_LABEL[n.kind]}
                  {n.providerId ? ' · own provider' : ''}
                  {isGate(n) ? ' · gate' : ''}
                </text>{' '}
                <text x={10} y={40} className="fill-ink text-[13px] font-semibold">
                  {shown}
                </text>
                {isGate(n) && <Lock x={NODE_W - 22} y={8} size={12} className="text-copper" aria-hidden />}
              </g>
            );
          })}
        </svg>
      </section>
      <ul className="sr-only" aria-label="Dependencies as a list">
        {nodes.map((n) => (
          <li key={n.id}>
            {labelOf(n.id)} runs after {n.dependsOn.length ? n.dependsOn.map(labelOf).join(', ') : 'nothing'}.
          </li>
        ))}
      </ul>
      <p className="sr-only" role="status" aria-live="polite">
        {notice ?? ''}
      </p>
      {notice && <p className="mt-2 text-sm text-muted">{notice}</p>}
      {cols.length > 0 && (
        <p className="mt-1 text-xs text-muted">
          {nodes.length} steps in {cols.length} columns.
        </p>
      )}

      {selected && (
        <section className="mt-4 grid gap-3 border-t hairline pt-4 sm:grid-cols-2" aria-label="Selected step">
          <div className="sm:col-span-2">
            <p className="eyebrow">Selected step</p>
            {errorsOf(selected.id).map((e) => (
              <p key={e.code + e.message} className="mt-1 text-sm text-danger" role="alert">
                {e.message}
              </p>
            ))}
          </div>
          <div>
            <label className="label" htmlFor="gs-label">
              Label
            </label>
            <input
              id="gs-label"
              className="field"
              maxLength={120}
              value={selected.label ?? ''}
              disabled={!canWrite}
              onChange={(e) => patch(selected.id, { label: e.target.value })}
            />
          </div>
          <div>
            <label className="label" htmlFor="gs-kind">
              Kind
            </label>
            <select
              id="gs-kind"
              className="field"
              value={selected.kind}
              disabled={!canWrite || isGate(selected)}
              onChange={(e) => patch(selected.id, { kind: e.target.value as Kind })}
            >
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {KIND_LABEL[k]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="gs-op">
              Operation
            </label>
            <input
              id="gs-op"
              className="field font-mono text-sm"
              value={selected.operation}
              readOnly={!canWrite || isGate(selected)}
              onChange={(e) =>
                patch(selected.id, { operation: e.target.value.replace(/[^A-Za-z0-9_.-]/g, '') })
              }
            />
            <p className="mt-1 text-xs text-muted">
              Must be an operation the engine can run; saving is refused otherwise.
            </p>
          </div>
          {(selected.kind === 'model' || selected.kind === 'review') && !isGate(selected) && (
            <div>
              <label className="label" htmlFor="gs-provider">
                Provider for this step
              </label>
              <select
                id="gs-provider"
                className="field"
                value={selected.providerId ?? ''}
                disabled={!canWrite}
                onChange={(e) => patch(selected.id, { providerId: e.target.value || undefined })}
              >
                <option value="">Run default provider</option>
                {providers.map((p) => (
                  <option key={p.id} value={p.id} disabled={!p.enabled || !p.dataConsent}>
                    {p.label}
                    {!p.enabled ? ' (disabled)' : !p.dataConsent ? ' (data sharing off)' : ''}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-xs text-muted">Never a silent fallback: this exact provider is used.</p>
            </div>
          )}
          <fieldset className="sm:col-span-2">
            <legend className="label">Runs after</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {nodes
                .filter((o) => o.id !== selected.id)
                .map((o) => {
                  const checked = selected.dependsOn.includes(o.id);
                  const cyc = !checked && wouldCycle(nodes, o.id, selected.id);
                  return (
                    <label key={o.id} className="flex items-center gap-1.5 text-sm">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!canWrite || cyc}
                        onChange={() =>
                          checked ? disconnect(o.id, selected.id) : connect(o.id, selected.id)
                        }
                      />
                      {labelOf(o.id)}
                      {cyc && <span className="text-xs text-muted">(would form a cycle)</span>}
                    </label>
                  );
                })}
            </div>
          </fieldset>
          <fieldset className="sm:col-span-2">
            <legend className="label">Skills for this step</legend>
            {skillOptions.length === 0 ? (
              <p className="text-sm text-muted">No skills available.</p>
            ) : (
              <div className="flex max-h-32 flex-wrap gap-x-4 gap-y-1 overflow-y-auto">
                {skillOptions.map((s) => {
                  const on = selected.skillVersionIds.includes(s.versionId);
                  return (
                    <label key={s.versionId} className="flex items-center gap-1.5 text-sm">
                      <input
                        type="checkbox"
                        checked={on}
                        disabled={!canWrite}
                        onChange={() =>
                          patch(selected.id, {
                            skillVersionIds: on
                              ? selected.skillVersionIds.filter((v) => v !== s.versionId)
                              : [...selected.skillVersionIds, s.versionId],
                          })
                        }
                      />
                      {s.name}
                      {s.status !== 'enabled' && <span className="text-xs text-muted">({s.status})</span>}
                    </label>
                  );
                })}
              </div>
            )}
          </fieldset>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={selected.optional}
              disabled={!canWrite || isGate(selected)}
              onChange={(e) =>
                patch(selected.id, {
                  optional: e.target.checked,
                  onFailure: e.target.checked ? 'skip_optional' : 'stop',
                })
              }
            />
            Optional step (skipped on failure)
          </label>
          {canWrite && (
            <div className="flex items-end justify-end">
              <button
                type="button"
                className="btn btn-outline btn-sm"
                disabled={isGate(selected)}
                onClick={() => remove(selected.id)}
              >
                <Trash2 size={15} aria-hidden /> {isGate(selected) ? 'Mandatory gate' : 'Remove step'}
              </button>
            </div>
          )}
        </section>
      )}

      {canWrite && (
        <div className="mt-4 grid gap-4 border-t hairline pt-4 lg:grid-cols-2">
          <form
            className="grid gap-2 sm:grid-cols-2"
            aria-label="Add a step"
            onSubmit={(e) => {
              e.preventDefault();
              addStep();
            }}
          >
            <p className="eyebrow sm:col-span-2">Add a step</p>
            <div>
              <label className="label" htmlFor="ga-label">
                Label
              </label>
              <input
                id="ga-label"
                className="field"
                maxLength={120}
                value={adding.label}
                onChange={(e) => setAdding({ ...adding, label: e.target.value })}
              />
            </div>
            <div>
              <label className="label" htmlFor="ga-kind">
                Kind
              </label>
              <select
                id="ga-kind"
                className="field"
                value={adding.kind}
                onChange={(e) => setAdding({ ...adding, kind: e.target.value as Kind, operation: '' })}
              >
                {KINDS.map((k) => (
                  <option key={k} value={k}>
                    {KIND_LABEL[k]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="ga-op">
                Operation
              </label>
              {opChoices.length > 0 ? (
                <select
                  id="ga-op"
                  className="field"
                  value={adding.operation}
                  onChange={(e) => setAdding({ ...adding, operation: e.target.value })}
                >
                  <option value="">Choose…</option>
                  {opChoices.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id="ga-op"
                  className="field font-mono text-sm"
                  placeholder="ask_user"
                  value={adding.operation}
                  onChange={(e) =>
                    setAdding({ ...adding, operation: e.target.value.replace(/[^A-Za-z0-9_.-]/g, '') })
                  }
                />
              )}
            </div>
            <div>
              <label className="label" htmlFor="ga-after">
                Runs after
              </label>
              <select
                id="ga-after"
                className="field"
                value={adding.after}
                onChange={(e) => setAdding({ ...adding, after: e.target.value })}
              >
                <option value="">The last non-gate step</option>
                {nodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {labelOf(n.id)}
                  </option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-2">
              <button type="submit" className="btn btn-outline btn-sm">
                <Plus size={15} aria-hidden /> Add step
              </button>
            </div>
          </form>

          <form
            className="grid content-start gap-2 sm:grid-cols-2"
            aria-label="Connect two steps"
            onSubmit={(e) => {
              e.preventDefault();
              connect(link.from, link.to);
            }}
          >
            <p className="eyebrow sm:col-span-2">Connect steps</p>
            <div>
              <label className="label" htmlFor="gl-from">
                From (runs first)
              </label>
              <select
                id="gl-from"
                className="field"
                value={link.from}
                onChange={(e) => setLink({ ...link, from: e.target.value })}
              >
                <option value="">Choose…</option>
                {nodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {labelOf(n.id)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="gl-to">
                To (runs after)
              </label>
              <select
                id="gl-to"
                className="field"
                value={link.to}
                onChange={(e) => setLink({ ...link, to: e.target.value })}
              >
                <option value="">Choose…</option>
                {nodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {labelOf(n.id)}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-wrap gap-2 sm:col-span-2">
              <button type="submit" className="btn btn-outline btn-sm" disabled={!link.from || !link.to}>
                <Link2 size={15} aria-hidden /> Connect
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={!link.from || !link.to}
                onClick={() => disconnect(link.from, link.to)}
              >
                <Unlink size={15} aria-hidden /> Disconnect
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}
