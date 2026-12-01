'use client';

import * as Tabs from '@radix-ui/react-tabs';
import type { SkillService } from '@resume-studio/services';
import {
  Archive,
  CircleCheck,
  CircleX,
  GitFork,
  LoaderCircle,
  Lock,
  Play,
  Plus,
  Save,
  Trash2,
  Upload,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { InlineError, Note } from '@/ui/feedback';
import { ModelTaskNotice } from '@/ui/model-task-notice';
import {
  type Finding,
  FindingList,
  formatDate,
  MandatoryStamp,
  Section,
  StatusStamp,
  shortHash,
} from './common';
import { SkillUpdatePreview } from './skill-update-preview';

type SkillDetail = Awaited<ReturnType<SkillService['get']>>;
type ScopeOptions = Record<'candidate' | 'profile' | 'workflow', Array<{ id: string; label: string }>>;

interface Problem {
  message: string;
  findings?: Finding[];
  issues?: Array<{ message: string }>;
}

function useCall() {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  async function call<T>(
    key: string,
    fn: () => Promise<T>,
    success?: string,
    refresh = true,
  ): Promise<T | undefined> {
    setBusy(key);
    setProblem(null);
    setOk(null);
    try {
      const r = await fn();
      if (success) setOk(success);
      if (refresh) router.refresh();
      return r;
    } catch (e) {
      if (e instanceof ApiError) {
        const details = Array.isArray(e.details) ? (e.details as Array<Record<string, unknown>>) : [];
        setProblem({
          message: e.message,
          findings: details.filter((d) => typeof d.severity === 'string') as unknown as Finding[],
          issues: details.filter(
            (d) => typeof d.severity !== 'string' && typeof d.message === 'string',
          ) as Array<{
            message: string;
          }>,
        });
      } else setProblem({ message: 'That did not work. Try again.' });
      return undefined;
    } finally {
      setBusy(null);
    }
  }
  return { busy, problem, ok, call, setProblem, setOk };
}

function ProblemView({ problem }: { problem: Problem | null }) {
  if (!problem) return null;
  return (
    <div className="space-y-2" role="alert">
      <InlineError>{problem.message}</InlineError>
      {problem.issues && problem.issues.length > 0 && (
        <ul className="list-disc pl-9 text-sm text-danger">
          {problem.issues.map((i) => (
            <li key={i.message}>{i.message}</li>
          ))}
        </ul>
      )}
      {problem.findings && problem.findings.length > 0 && <FindingList findings={problem.findings} />}
    </div>
  );
}

function Spin({ on }: { on: boolean }) {
  return on ? <LoaderCircle size={16} className="animate-spin" aria-hidden /> : null;
}

export function SkillWorkspace({
  skill,
  scopes,
  canWrite,
}: {
  skill: SkillDetail;
  scopes: ScopeOptions;
  canWrite: boolean;
}) {
  const router = useRouter();
  const { busy, problem, ok, call } = useCall();
  const shown = skill.draft ?? skill.current;
  const name = skill.current?.name ?? skill.draft?.name ?? skill.slug;
  const description = shown?.description ?? '';
  const blocks = (skill.current?.findings ?? []).filter((f) => f.severity === 'block') as Finding[];
  const quarantinedNoBlocks = skill.status === 'quarantined' && blocks.length === 0;

  return (
    <>
      <header className="border-b hairline pb-5">
        <p className="eyebrow">
          {skill.namespace}/{skill.slug} ·{' '}
          {skill.origin === 'builtin' ? 'Built-in' : skill.origin === 'imported' ? 'Imported' : 'Local'}
          {skill.pack && ` · ${skill.pack.name}`}
        </p>
        <h1 className="mt-2 flex flex-wrap items-center gap-3 text-[34px] font-semibold leading-[1.1]">
          {name} <StatusStamp status={skill.status} />
          {skill.mandatory && <MandatoryStamp />}
        </h1>
        <p className="mt-2 max-w-[70ch] text-muted">{description}</p>
        <p className="mt-2 font-mono text-[11px] text-muted">
          {skill.current
            ? `v${skill.current.version} · ${shortHash(skill.current.contentHash)}`
            : 'unpublished'}
          {skill.current?.license && ` · license ${skill.current.license}`}
          {skill.current?.sourceUrl && ` · ${skill.current.sourceUrl.replace('https://', '')}`}
          {skill.pinned && ' · version pinned'}
        </p>
        {canWrite && (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {skill.status === 'enabled' ? (
              <button
                type="button"
                className="btn btn-outline"
                disabled={busy !== null || skill.mandatory}
                onClick={() =>
                  call('disable', () => api(`/skills/${skill.id}/disable`, { body: {} }), 'Skill disabled.')
                }
              >
                <Spin on={busy === 'disable'} /> Disable
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                disabled={
                  busy !== null ||
                  skill.status === 'quarantined' ||
                  skill.status === 'archived' ||
                  !skill.current
                }
                onClick={() =>
                  call('enable', () => api(`/skills/${skill.id}/enable`, { body: {} }), 'Skill enabled.')
                }
              >
                <Spin on={busy === 'enable'} /> Enable
              </button>
            )}
            {quarantinedNoBlocks && (
              <button
                type="button"
                className="btn btn-accent"
                disabled={busy !== null}
                onClick={() =>
                  call(
                    'ack',
                    () => api(`/skills/${skill.id}/acknowledge`, { body: {} }),
                    'Findings acknowledged. You can enable the skill now.',
                  )
                }
              >
                <Spin on={busy === 'ack'} /> Acknowledge findings
              </button>
            )}
            {skill.origin !== 'user' && (
              <button
                type="button"
                className="btn btn-outline"
                disabled={busy !== null}
                onClick={async () => {
                  const r = await call(
                    'fork',
                    () => api<{ skillId: string }>(`/skills/${skill.id}/fork`, { body: {} }),
                    undefined,
                    false,
                  );
                  if (r) router.push(`/skills/${r.skillId}`);
                }}
              >
                <GitFork size={16} aria-hidden /> Fork to edit
              </button>
            )}
            {skill.status !== 'archived' && !skill.mandatory && (
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy !== null}
                onClick={() =>
                  call('archive', () => api(`/skills/${skill.id}/archive`, { body: {} }), 'Skill archived.')
                }
              >
                <Archive size={16} aria-hidden /> Archive
              </button>
            )}
          </div>
        )}
        <div className="mt-3 space-y-2" aria-live="polite">
          <ProblemView problem={problem} />
          {ok && <p className="text-sm text-success">{ok}</p>}
        </div>
      </header>

      {skill.status === 'quarantined' && (
        <div className="mt-5">
          <Note
            tone="danger"
            title={
              blocks.length > 0 ? 'Quarantined: blocking policy findings' : 'Quarantined: review required'
            }
          >
            {blocks.length > 0
              ? 'This skill conflicts with Resume Studio policy and cannot be enabled. Fork it and fix the instructions to use an adapted copy.'
              : 'Review the findings and license below. Acknowledging them moves the skill to disabled; enabling is a separate step.'}
          </Note>
          {skill.current && skill.current.findings.length > 0 && (
            <div className="mt-3">
              <FindingList findings={skill.current.findings as Finding[]} />
            </div>
          )}
        </div>
      )}

      <Tabs.Root defaultValue="instructions" className="mt-6">
        <Tabs.List className="flex flex-wrap gap-1 border-b hairline" aria-label="Skill sections">
          {[
            ['instructions', skill.origin === 'user' ? 'Editor' : 'Instructions'],
            ['versions', `Versions (${skill.versions.length})`],
            ['test', 'Test'],
            ['bindings', `Bindings (${skill.bindings.length})`],
            ['permissions', 'Permissions'],
          ].map(([v, label]) => (
            <Tabs.Trigger key={v} value={v as string} className="paper-tab">
              {label}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        <div className="sheet rounded-t-none border-t-0 p-4 sm:p-5">
          <Tabs.Content value="instructions">
            <InstructionsPanel skill={skill} canWrite={canWrite} />
          </Tabs.Content>
          <Tabs.Content value="versions">
            <VersionsPanel skill={skill} canWrite={canWrite} />
          </Tabs.Content>
          <Tabs.Content value="test">
            <TestPanel skill={skill} canWrite={canWrite} />
          </Tabs.Content>
          <Tabs.Content value="bindings">
            <BindingsPanel skill={skill} scopes={scopes} canWrite={canWrite} />
          </Tabs.Content>
          <Tabs.Content value="permissions">
            <PermissionsPanel skill={skill} canWrite={canWrite} />
          </Tabs.Content>
        </div>
      </Tabs.Root>
    </>
  );
}

// ───────────────────────── instructions / editor ─────────────────────────

function InstructionsPanel({ skill, canWrite }: { skill: SkillDetail; canWrite: boolean }) {
  const { busy, problem, ok, call } = useCall();
  const initial = skill.source?.skillMd ?? '';
  const [markdown, setMarkdown] = useState(initial);
  const editable = skill.origin === 'user' && canWrite && skill.status !== 'archived';
  const dirty = markdown !== initial;
  const validation = skill.validation;
  const draftFindings = (skill.draft?.findings ?? []) as Finding[];

  if (!skill.source) return <p className="text-sm text-muted">This skill has no content yet.</p>;

  return (
    <div className="space-y-4">
      {skill.draft && (
        <Note tone="info" title={`Draft v${skill.draft.version} in progress`}>
          Drafts are never used by runs. Publishing freezes this version; later edits create a new one.
        </Note>
      )}
      {editable ? (
        <>
          <div>
            <label className="label" htmlFor="skill-md">
              SKILL.md (YAML frontmatter and Markdown instructions)
            </label>
            <textarea
              id="skill-md"
              className="field min-h-[360px] font-mono text-[13px] leading-relaxed"
              value={markdown}
              onChange={(e) => setMarkdown(e.target.value)}
              spellCheck={false}
              aria-describedby="skill-md-help"
            />
            <p id="skill-md-help" className="mt-1 text-xs text-muted">
              The name is fixed once created. Instructions must not ask for invented facts or estimated
              metrics.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn btn-outline"
              disabled={busy !== null || !dirty}
              onClick={() =>
                call(
                  'save',
                  () => api(`/skills/${skill.id}`, { method: 'PUT', body: { markdown } }),
                  'Draft saved.',
                )
              }
            >
              <Spin on={busy === 'save'} /> <Save size={16} aria-hidden /> Save draft
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy !== null || dirty || !skill.draft}
              title={dirty ? 'Save the draft before publishing' : undefined}
              onClick={() =>
                call(
                  'publish',
                  () => api(`/skills/${skill.id}/publish`, { body: {} }),
                  'Published as a new immutable version.',
                )
              }
            >
              <Spin on={busy === 'publish'} /> <Upload size={16} aria-hidden /> Publish
            </button>
            {dirty && <span className="text-sm text-muted">Unsaved changes</span>}
          </div>
          <div aria-live="polite" className="space-y-2">
            <ProblemView problem={problem} />
            {ok && <p className="text-sm text-success">{ok}</p>}
          </div>
          {validation && (validation.errors.length > 0 || validation.warnings.length > 0) && (
            <div>
              <h3 className="text-sm font-semibold">Validation of the saved draft</h3>
              <ul className="mt-1 space-y-1 text-sm">
                {validation.errors.map((e) => (
                  <li key={`e-${e.code}-${e.message}`} className="text-danger">
                    Error: {e.message}
                  </li>
                ))}
                {validation.warnings.map((e) => (
                  <li key={`w-${e.code}-${e.message}`} className="text-warning">
                    Warning: {e.message}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {draftFindings.length > 0 && (
            <div>
              <h3 className="text-sm font-semibold">Audit findings</h3>
              <div className="mt-2">
                <FindingList findings={draftFindings} />
              </div>
            </div>
          )}
        </>
      ) : (
        <>
          <section
            aria-label="Skill instructions"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable region must be keyboard-focusable to scroll
            tabIndex={0}
            className="max-h-[520px] overflow-auto rounded-sm border border-line bg-canvas"
          >
            <pre className="whitespace-pre-wrap break-words rounded-sm border border-line bg-canvas p-3 font-mono text-[13px] leading-relaxed">
              {skill.source.skillMd ?? skill.current?.instructions}
            </pre>
          </section>
          {skill.origin !== 'user' && (
            <p className="text-sm text-muted">
              Read-only. Fork the skill to edit a local copy; the original stays unchanged and the fork keeps
              attribution.
            </p>
          )}
        </>
      )}
      {skill.source.references.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold">Reference files ({skill.source.references.length})</h3>
          <div className="mt-2 space-y-2">
            {skill.source.references.map((r) => (
              <details key={r.path} className="border border-line">
                <summary className="cursor-pointer px-3 py-2 font-mono text-xs">{r.path}</summary>
                <pre className="max-h-[320px] overflow-auto whitespace-pre-wrap break-words border-t border-line bg-canvas p-3 font-mono text-xs">
                  {r.text}
                </pre>
              </details>
            ))}
          </div>
        </div>
      )}
      {skill.source.scripts.length > 0 && (
        <Note tone="warning" title="Scripts are stored but never executed">
          {skill.source.scripts.join(', ')}
        </Note>
      )}
    </div>
  );
}

// ───────────────────────── versions ─────────────────────────

interface DiffResult {
  from: { version: number };
  to: { version: number };
  lines: Array<{ type: 'same' | 'add' | 'del'; text: string }>;
  changes: {
    license: { from: string | null; to: string | null } | null;
    requestedTools: { added: string[]; removed: string[] };
    files: { added: string[]; removed: string[]; changed: string[] };
  };
}

function VersionsPanel({ skill, canWrite }: { skill: SkillDetail; canWrite: boolean }) {
  const { busy, problem, call } = useCall();
  const [from, setFrom] = useState(skill.versions[1]?.id ?? '');
  const [to, setTo] = useState(skill.versions[0]?.id ?? '');
  const [diff, setDiff] = useState<DiffResult | null>(null);
  const published = skill.versions.filter((v) => v.state === 'published');

  return (
    <div className="space-y-5">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] text-left text-sm">
          <caption className="sr-only">Versions of {skill.slug}</caption>
          <thead>
            <tr className="border-b hairline">
              <th scope="col" className="py-2 pr-3 eyebrow font-normal">
                Version
              </th>
              <th scope="col" className="py-2 pr-3 eyebrow font-normal">
                State
              </th>
              <th scope="col" className="py-2 pr-3 eyebrow font-normal">
                Hash
              </th>
              <th scope="col" className="py-2 pr-3 eyebrow font-normal">
                Created
              </th>
              <th scope="col" className="py-2 eyebrow font-normal">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {skill.versions.map((v) => {
              const current = v.id === skill.current?.id;
              return (
                <tr key={v.id} className="border-b border-line align-middle">
                  <td className="py-2 pr-3 font-mono">v{v.version}</td>
                  <td className="py-2 pr-3">
                    {current ? (
                      <span className="stamp stamp-success">
                        <CircleCheck size={12} aria-hidden /> Current
                      </span>
                    ) : v.state === 'draft' ? (
                      <span className="stamp stamp-copper">Draft</span>
                    ) : (
                      <span className="stamp stamp-muted">Published</span>
                    )}
                  </td>
                  <td className="py-2 pr-3 font-mono text-xs">{shortHash(v.contentHash)}</td>
                  <td className="py-2 pr-3">{formatDate(v.createdAt)}</td>
                  <td className="py-2 text-right">
                    {canWrite && v.state === 'published' && !current && (
                      <SkillUpdatePreview
                        skillId={skill.id}
                        versionId={v.id}
                        version={v.version}
                        canWrite={canWrite}
                      />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-sm text-muted">
        Published versions never change. Runs record the exact version they used, so earlier runs stay
        reproducible.
        {skill.pinned &&
          ' This skill is pinned: newly published versions do not become current until you pin them.'}
      </p>
      <ProblemView problem={problem} />

      {published.length > 1 && (
        <div className="space-y-3 border-t hairline pt-4">
          <h3 className="font-display text-[18px] font-semibold">Compare versions</h3>
          <div className="flex flex-wrap items-end gap-3">
            {(
              [
                ['From', from, setFrom],
                ['To', to, setTo],
              ] as const
            ).map(([label, value, set]) => (
              <div key={label}>
                <label className="label" htmlFor={`diff-${label}`}>
                  {label}
                </label>
                <select
                  id={`diff-${label}`}
                  className="field"
                  value={value}
                  onChange={(e) => set(e.target.value)}
                >
                  {skill.versions.map((v) => (
                    <option key={v.id} value={v.id}>
                      v{v.version} ({v.state})
                    </option>
                  ))}
                </select>
              </div>
            ))}
            <button
              type="button"
              className="btn btn-outline"
              disabled={busy !== null || !from || !to || from === to}
              onClick={async () => {
                const r = await call(
                  'diff',
                  () => api<DiffResult>(`/skills/${skill.id}/diff?from=${from}&to=${to}`),
                  undefined,
                  false,
                );
                if (r) setDiff(r);
              }}
            >
              <Spin on={busy === 'diff'} /> Show diff
            </button>
          </div>
          {diff && <DiffView diff={diff} />}
        </div>
      )}
    </div>
  );
}

function DiffView({ diff }: { diff: DiffResult }) {
  const CONTEXT = 2;
  const keep = diff.lines.map(
    (l, i) =>
      l.type !== 'same' ||
      diff.lines.slice(Math.max(0, i - CONTEXT), i + CONTEXT + 1).some((x) => x.type !== 'same'),
  );
  const rows: Array<{ type: string; text: string; gap?: boolean }> = [];
  diff.lines.forEach((l, i) => {
    if (keep[i]) rows.push(l);
    else if (rows.at(-1)?.gap !== true) rows.push({ type: 'same', text: '…', gap: true });
  });
  const c = diff.changes;
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted">
        Changes from v{diff.from.version} to v{diff.to.version}
        {c.license && ` · license ${c.license.from ?? 'none'} → ${c.license.to ?? 'none'}`}
        {c.requestedTools.added.length > 0 && ` · requests added: ${c.requestedTools.added.join(', ')}`}
        {c.requestedTools.removed.length > 0 && ` · requests removed: ${c.requestedTools.removed.join(', ')}`}
        {(c.files.added.length > 0 || c.files.removed.length > 0 || c.files.changed.length > 0) &&
          ` · files +${c.files.added.length} −${c.files.removed.length} ~${c.files.changed.length}`}
      </p>
      <pre className="max-h-[420px] overflow-auto rounded-sm border border-line bg-canvas font-mono text-[12.5px] leading-relaxed">
        {rows.map((r, i) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: diff rows are positional
            key={i}
            className={`whitespace-pre-wrap break-words px-3 ${r.type === 'add' ? 'bg-accent-soft' : r.type === 'del' ? 'bg-danger-soft' : ''}`}
          >
            <span aria-hidden className="mr-2 select-none text-muted">
              {r.type === 'add' ? '+' : r.type === 'del' ? '−' : ' '}
            </span>
            <span className="sr-only">
              {r.type === 'add' ? 'Added: ' : r.type === 'del' ? 'Removed: ' : ''}
            </span>
            {r.text || ' '}
          </div>
        ))}
      </pre>
    </div>
  );
}

// ───────────────────────── test ─────────────────────────

interface TestResult {
  version: number;
  passed: boolean;
  validation: { valid: boolean; errors: Array<{ message: string }>; warnings: Array<{ message: string }> };
  audit: { blocking: number; warnings: number; findings: Finding[] };
  cases: { present: boolean; valid?: boolean; count?: number; issues?: string[] };
  permissions: {
    requested: string[];
    granted: string[];
    effective: string[];
    denied: Array<{ permission: string; reason: string }>;
  };
  relevance: { selected: boolean; reason: string };
  contextPreview: { text: string; approxTokens: number; truncated: boolean };
  ai: { status: string; summary: string; details?: { pendingModelTaskIds?: string[] } | null };
}

function Check({ ok, label, detail }: { ok: boolean; label: string; detail?: string }) {
  return (
    <li className="flex items-start gap-2 text-sm">
      {ok ? (
        <CircleCheck size={16} className="mt-0.5 shrink-0 text-success" aria-label="Passed" />
      ) : (
        <CircleX size={16} className="mt-0.5 shrink-0 text-danger" aria-label="Failed" />
      )}
      <span>
        <span className="font-semibold">{label}</span>
        {detail && <span className="text-muted"> — {detail}</span>}
      </span>
    </li>
  );
}

function TestPanel({ skill, canWrite }: { skill: SkillDetail; canWrite: boolean }) {
  const { busy, problem, call } = useCall();
  const [request, setRequest] = useState('Tailor my resume for a backend role that uses LLM evaluation.');
  const [operation, setOperation] = useState('resume_draft');
  const [result, setResult] = useState<TestResult | null>(null);
  const target = skill.draft ?? skill.current;
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        Deterministic checks only: validation, policy audit, test-case shape, permission requests and the
        exact context a run would receive.{' '}
        {target && `Testing ${skill.draft ? 'the draft' : 'the current version'} (v${target.version}).`}
      </p>
      <div className="grid gap-3 sm:grid-cols-[1fr_220px]">
        <div>
          <label className="label" htmlFor="t-req">
            Sample request
          </label>
          <textarea
            id="t-req"
            className="field"
            rows={2}
            value={request}
            onChange={(e) => setRequest(e.target.value)}
            maxLength={2000}
          />
        </div>
        <div>
          <label className="label" htmlFor="t-op">
            Operation
          </label>
          <input
            id="t-op"
            className="field"
            value={operation}
            onChange={(e) => setOperation(e.target.value)}
            maxLength={60}
          />
        </div>
      </div>
      <button
        type="button"
        className="btn btn-primary"
        disabled={busy !== null || !canWrite || !target}
        onClick={async () => {
          const r = await call(
            'test',
            () => api<TestResult>(`/skills/${skill.id}/test`, { body: { request, operation } }),
            undefined,
            false,
          );
          if (r) setResult(r);
        }}
      >
        <Spin on={busy === 'test'} /> <Play size={16} aria-hidden /> Run checks
      </button>
      <ProblemView problem={problem} />
      {result && (
        <div className="space-y-4" aria-live="polite">
          <p className="font-display text-[20px] font-semibold">
            {result.passed ? 'All deterministic checks passed' : 'Some checks failed'}{' '}
            <span className="font-mono text-xs text-muted">v{result.version}</span>
          </p>
          <ul className="space-y-2">
            <Check
              ok={result.validation.valid}
              label="Agent Skills format"
              detail={
                result.validation.errors[0]?.message ?? `${result.validation.warnings.length} warning(s)`
              }
            />
            <Check
              ok={result.audit.blocking === 0}
              label="Policy audit"
              detail={`${result.audit.blocking} blocking, ${result.audit.warnings} warning(s)`}
            />
            <Check
              ok={!result.cases.present || result.cases.valid === true}
              label="Test cases (tests/cases.json)"
              detail={
                result.cases.present
                  ? result.cases.valid
                    ? `${result.cases.count} well-formed case(s)`
                    : (result.cases.issues ?? []).join(' ')
                  : 'none provided'
              }
            />
            <Check
              ok={result.relevance.selected}
              label="Selected for the sample request"
              detail={result.relevance.reason}
            />
            <Check
              ok={result.permissions.denied.length === 0}
              label="Permissions"
              detail={`effective: ${result.permissions.effective.join(', ') || 'none requested'}${result.permissions.denied.length ? `; denied: ${result.permissions.denied.map((d) => d.permission).join(', ')}` : ''}`}
            />
          </ul>
          <Note
            tone={result.ai.status === 'passed' ? 'success' : 'info'}
            title={`AI-run evaluation: ${result.ai.status}`}
          >
            {result.ai.summary}
          </Note>
          {result.ai.details?.pendingModelTaskIds?.length ? (
            <ModelTaskNotice
              taskIds={result.ai.details.pendingModelTaskIds}
              onDone={(o) => {
                const ai = o?.ok ? (o.result as TestResult['ai'] | undefined) : undefined;
                setResult((r) =>
                  r
                    ? {
                        ...r,
                        ai:
                          ai && typeof ai.status === 'string'
                            ? ai
                            : {
                                status: 'unavailable',
                                summary:
                                  o?.message ?? 'The AI evaluation did not complete. Run the checks again.',
                              },
                      }
                    : r,
                );
              }}
            />
          ) : null}
          {result.audit.findings.length > 0 && (
            <details>
              <summary className="cursor-pointer text-sm font-semibold">
                Audit findings ({result.audit.findings.length})
              </summary>
              <div className="mt-2">
                <FindingList findings={result.audit.findings} />
              </div>
            </details>
          )}
          <details>
            <summary className="cursor-pointer text-sm font-semibold">
              Context preview (about {result.contextPreview.approxTokens} tokens
              {result.contextPreview.truncated ? ', truncated' : ''})
            </summary>
            <pre className="mt-2 max-h-[360px] overflow-auto whitespace-pre-wrap break-words rounded-sm border border-line bg-canvas p-3 font-mono text-xs">
              {result.contextPreview.text}
            </pre>
          </details>
        </div>
      )}
    </div>
  );
}

// ───────────────────────── bindings ─────────────────────────

const SCOPE_LABEL: Record<string, string> = {
  workspace: 'Whole workspace',
  candidate: 'Candidate',
  profile: 'Career profile',
  workflow: 'Workflow',
  application: 'Application',
};
const MODE_HELP: Record<string, string> = {
  include: 'Always included when this scope is active',
  available: 'Chosen only when relevant to the request',
  exclude: 'Never used in this scope',
};

function BindingsPanel({
  skill,
  scopes,
  canWrite,
}: {
  skill: SkillDetail;
  scopes: ScopeOptions;
  canWrite: boolean;
}) {
  const { busy, problem, call } = useCall();
  const [scopeType, setScopeType] = useState<'workspace' | 'candidate' | 'profile' | 'workflow'>('workspace');
  const [scopeId, setScopeId] = useState('');
  const [mode, setMode] = useState<'include' | 'available' | 'exclude'>('include');
  const [pinned, setPinned] = useState('');
  const options = scopeType === 'workspace' ? [] : scopes[scopeType];
  const labelFor = (type: string, id: string | null) =>
    type === 'workspace'
      ? 'This workspace'
      : ((scopes as Record<string, Array<{ id: string; label: string }>>)[type]?.find((o) => o.id === id)
          ?.label ??
        id ??
        '');
  return (
    <div className="space-y-5">
      <p className="text-sm text-muted">
        A more specific binding (profile over candidate over workflow over workspace) can change which skills
        are used and which version, never policy. Mandatory gates cannot be excluded.
      </p>
      {skill.bindings.length === 0 ? (
        <p className="text-sm">
          Not bound anywhere. Built-in and enabled skills are still offered when relevant.
        </p>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {skill.bindings.map((b) => (
            <li key={b.id} className="flex flex-wrap items-center gap-3 py-2">
              <div className="min-w-0 flex-1 basis-[240px]">
                <p className="text-sm font-semibold">
                  {SCOPE_LABEL[b.scopeType]}: {labelFor(b.scopeType, b.scopeId)}
                </p>
                <p className="font-mono text-[11px] text-muted">
                  {b.mode} ·{' '}
                  {b.pinnedVersionId ? `pinned ${shortHash(b.pinnedVersionId)}` : 'latest published'}
                </p>
              </div>
              {canWrite && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  aria-label={`Remove binding for ${labelFor(b.scopeType, b.scopeId)}`}
                  disabled={busy !== null}
                  onClick={() =>
                    call(`rm-${b.id}`, () => api(`/skills/bindings/${b.id}`, { method: 'DELETE' }))
                  }
                >
                  <Trash2 size={14} aria-hidden /> Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canWrite && (
        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            call('bind', () =>
              api(`/skills/${skill.id}/bindings`, {
                body: {
                  scopeType,
                  ...(scopeType === 'workspace' ? {} : { scopeId }),
                  mode,
                  pinnedVersionId: pinned || null,
                },
              }),
            );
          }}
        >
          <div>
            <label className="label" htmlFor="b-type">
              Scope
            </label>
            <select
              id="b-type"
              className="field"
              value={scopeType}
              onChange={(e) => {
                setScopeType(e.target.value as typeof scopeType);
                setScopeId('');
              }}
            >
              <option value="workspace">Whole workspace</option>
              <option value="candidate">Candidate</option>
              <option value="profile">Career profile</option>
              <option value="workflow">Workflow</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor="b-scope">
              Target
            </label>
            <select
              id="b-scope"
              className="field"
              value={scopeId}
              onChange={(e) => setScopeId(e.target.value)}
              disabled={scopeType === 'workspace'}
              required={scopeType !== 'workspace'}
            >
              <option value="">{scopeType === 'workspace' ? 'This workspace' : 'Choose…'}</option>
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="b-mode">
              Mode
            </label>
            <select
              id="b-mode"
              className="field"
              value={mode}
              onChange={(e) => setMode(e.target.value as typeof mode)}
              aria-describedby="b-mode-help"
            >
              <option value="include">Include</option>
              <option value="available">Available</option>
              <option value="exclude">Exclude</option>
            </select>
            <p id="b-mode-help" className="mt-1 text-xs text-muted">
              {MODE_HELP[mode]}
            </p>
          </div>
          <div>
            <label className="label" htmlFor="b-ver">
              Version
            </label>
            <select id="b-ver" className="field" value={pinned} onChange={(e) => setPinned(e.target.value)}>
              <option value="">Latest published</option>
              {skill.versions
                .filter((v) => v.state === 'published')
                .map((v) => (
                  <option key={v.id} value={v.id}>
                    Pin v{v.version}
                  </option>
                ))}
            </select>
          </div>
          <div className="sm:col-span-2">
            <button
              type="submit"
              className="btn btn-primary"
              disabled={busy !== null || (scopeType !== 'workspace' && !scopeId)}
            >
              <Spin on={busy === 'bind'} /> <Plus size={16} aria-hidden /> Add binding
            </button>
          </div>
        </form>
      )}
      <ProblemView problem={problem} />
    </div>
  );
}

// ───────────────────────── permissions ─────────────────────────

const PERMISSION_LABELS: Record<string, string> = {
  'candidate:read': 'Read the selected candidate context',
  'job:read': 'Read the selected job and company snapshot',
  'proposal:write': 'Write proposals for human review (never direct edits)',
  'web:fetch': 'Fetch public web pages through the URL-safety broker',
  'github:read': 'Read authorised GitHub repositories',
  renderer: 'Render document previews and exports',
  'mcp:external': 'Call external MCP tools',
  'script:execute': 'Execute packaged scripts (disabled: no sandbox available)',
};

function PermissionsPanel({ skill, canWrite }: { skill: SkillDetail; canWrite: boolean }) {
  const { busy, problem, ok, call } = useCall();
  const shown = skill.draft ?? skill.current;
  const requested = skill.permissions.requested as string[];
  const granted = skill.permissions.granted as string[];
  const grantable = [...new Set([...requested, 'candidate:read', 'job:read'])].filter(
    (p) => p !== 'script:execute',
  );
  const [picked, setPicked] = useState<Set<string>>(new Set(granted));
  const editable = canWrite && skill.origin !== 'builtin' && Boolean(shown);
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        Skills request permissions; only the host grants them. Imported skills start with read-only access to
        the selected candidate and job context. Script execution is disabled in this release.
      </p>
      <Section title="Requested by the skill">
        {requested.length === 0 ? (
          <p className="text-sm">No tool permissions requested.</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {requested.map((p) => (
              <li key={p}>
                <span className="font-mono text-xs">{p}</span> — {PERMISSION_LABELS[p] ?? p}
              </li>
            ))}
          </ul>
        )}
        {shown && shown.host.unmappedTools.length > 0 && (
          <p className="mt-2 text-xs text-muted">
            Unrecognised tool names (ignored): {shown.host.unmappedTools.join(', ')}
          </p>
        )}
      </Section>
      <Section title="Granted by the host">
        {editable ? (
          <fieldset className="space-y-2">
            <legend className="sr-only">Granted permissions</legend>
            {grantable.map((p) => (
              <label key={p} className="flex min-h-[32px] items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-1 size-4"
                  checked={picked.has(p)}
                  onChange={(e) => {
                    const next = new Set(picked);
                    if (e.target.checked) next.add(p);
                    else next.delete(p);
                    setPicked(next);
                  }}
                />
                <span>
                  <span className="font-mono text-xs">{p}</span> — {PERMISSION_LABELS[p] ?? p}
                </span>
              </label>
            ))}
            <button
              type="button"
              className="btn btn-outline"
              disabled={busy !== null || !shown}
              onClick={() =>
                shown &&
                call(
                  'grants',
                  () =>
                    api(`/skills/${skill.id}/grants`, {
                      body: { versionId: shown.id, granted: [...picked] },
                    }),
                  'Grants saved.',
                )
              }
            >
              <Spin on={busy === 'grants'} /> Save grants
            </button>
          </fieldset>
        ) : (
          <ul className="space-y-1 text-sm">
            {granted.length === 0 ? (
              <li>None.</li>
            ) : (
              granted.map((p) => (
                <li key={p}>
                  <span className="font-mono text-xs">{p}</span> — {PERMISSION_LABELS[p] ?? p}
                </li>
              ))
            )}
          </ul>
        )}
        {skill.origin === 'builtin' && (
          <p className="mt-2 flex items-center gap-1 text-xs text-muted">
            <Lock size={12} aria-hidden /> Built-in permissions are managed by the host.
          </p>
        )}
      </Section>
      {skill.permissions.denied.length > 0 && (
        <Section title="Denied">
          <ul className="space-y-1 text-sm">
            {skill.permissions.denied.map((d) => (
              <li key={d.permission}>
                <span className="font-mono text-xs">{d.permission}</span> — {d.reason}
              </li>
            ))}
          </ul>
        </Section>
      )}
      <ProblemView problem={problem} />
      {ok && <p className="text-sm text-success">{ok}</p>}
    </div>
  );
}
