'use client';

/**
 * Gap to real proof of work. `ProofProjectButton` sits next to a requirement the evidence does not cover and plans a weekend
 * mini-project; `ProofProjectsPanel` (Profile page) lists the plans, links the GitHub repository the candidate built and lets
 * them confirm the skill once the repository has commits. A plan never credits a skill.
 */
import { CircleCheck, CircleDashed, FlaskConical, GitBranch, LoaderCircle, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { api, pendingModelTasks } from '@/lib/api';
import { errorText, useApiData } from '@/ui/copilot/common';
import { InlineError, Note } from '@/ui/feedback';
import { ModelTaskNotice } from '@/ui/model-task-notice';

interface Plan {
  title: string;
  goal: string;
  scope: { included: string[]; excluded: string[] };
  steps: Array<{ title: string; detail: string; hours: number }>;
  estimatedHours: number;
  repoName: string;
  repoTree: string[];
  readmeOutline: Array<{ heading: string; points: string[] }>;
  doneCriteria: string[];
  demonstrates: string;
  buildsOn: Array<{ id: string; label: string }>;
  notes: string[];
}

interface Repo {
  url: string | null;
  repository: string | null;
  hasCommits: boolean;
  isFork: boolean;
  proposedClaimIds: string[];
  confirmedClaimIds: string[];
  canConfirm: boolean;
  blockedBy: string | null;
}

interface Project {
  id: string;
  skillLabel: string;
  status: 'planned' | 'repo_linked' | 'evidenced' | 'dropped';
  origin: { applicationId?: string; jobTitle?: string; company?: string };
  plan: Plan;
  revision: number;
  repo: Repo | null;
  updatedAt: string;
}

const STATUS: Record<Project['status'], { label: string; cls: string }> = {
  planned: { label: 'Planned', cls: 'stamp-muted' },
  repo_linked: { label: 'Repository linked', cls: 'stamp-copper' },
  evidenced: { label: 'Evidence confirmed', cls: 'stamp-success' },
  dropped: { label: 'Dropped', cls: 'stamp-muted' },
};

/** "Plan a proof project" for one requirement (application workbench). */
export function ProofProjectButton({
  candidateId,
  applicationId,
  requirementId,
  skill,
}: {
  candidateId: string;
  applicationId: string;
  requirementId: string;
  skill: string;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [waiting, setWaiting] = useState<string[] | null>(null);
  const [planned, setPlanned] = useState<Project | null>(null);

  async function plan() {
    setBusy(true);
    setProblem(null);
    try {
      const r = await api<{ project: Project }>(`/candidates/${candidateId}/proof-projects`, {
        body: { applicationId, requirementId },
      });
      setPlanned(r.project);
      setWaiting(null);
    } catch (e) {
      const ids = pendingModelTasks(e);
      if (ids) setWaiting(ids);
      else setProblem(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-[var(--radius-sm)] border border-dashed border-line-strong p-3">
      <p className="eyebrow">If you really lack this</p>
      <p className="mt-1 text-sm text-muted">
        Get a realistic weekend project that would give you real proof of {skill}. Nothing is added to your
        profile until you have built it.
      </p>
      <button
        type="button"
        className="btn btn-outline btn-sm mt-2"
        disabled={busy}
        onClick={() => void plan()}
      >
        {busy ? (
          <LoaderCircle size={14} className="animate-spin" aria-hidden />
        ) : (
          <FlaskConical size={14} aria-hidden />
        )}
        Plan a proof project
      </button>
      <div aria-live="polite">
        {waiting && (
          <div className="mt-2">
            <ModelTaskNotice taskIds={waiting} compact onDone={() => void plan()} />
          </div>
        )}
        {problem && (
          <div className="mt-2">
            <InlineError>{problem}</InlineError>
          </div>
        )}
        {planned && (
          <p className="mt-2 text-sm">
            <span className="font-semibold">{planned.plan.title}</span>{' '}
            <span className="text-muted">· about {planned.plan.estimatedHours} h.</span>{' '}
            <Link
              href={`/candidates/${candidateId}/profile#proof-projects`}
              className="underline underline-offset-2"
            >
              Open the plan on your profile
            </Link>
          </p>
        )}
      </div>
    </div>
  );
}

/** The plans of one candidate (Profile page). */
export function ProofProjectsPanel({ candidateId, canWrite }: { candidateId: string; canWrite: boolean }) {
  const { data, error, loading, reload } = useApiData<{ items: Project[] }>(
    `/candidates/${candidateId}/proof-projects`,
  );
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [waiting, setWaiting] = useState<string[] | null>(null);
  const [summary, setSummary] = useState<string[] | null>(null);

  async function act<T>(key: string, fn: () => Promise<T>, after?: (r: T) => void) {
    setBusy(key);
    setProblem(null);
    try {
      const r = await fn();
      after?.(r);
      await reload();
      router.refresh();
    } catch (e) {
      const ids = pendingModelTasks(e);
      if (ids) setWaiting(ids);
      else setProblem(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  const items = (data?.items ?? []).filter((p) => p.status !== 'dropped');

  return (
    <section id="proof-projects" aria-labelledby="proof-h" className="sheet p-5 sm:p-6">
      <p className="eyebrow">From a gap to real proof</p>
      <h2 id="proof-h" className="mt-1 font-display text-[22px] font-semibold leading-tight">
        Proof projects
      </h2>
      <p className="mt-1 max-w-[70ch] text-sm text-muted">
        Plans for skills an offer asks for and you cannot show yet. Build the project, publish the repository,
        link it here: once it has commits you can confirm the skill. A plan never adds a skill by itself.
        Start one from a requirement in an application.
      </p>
      {error && !data && (
        <div className="mt-3">
          <InlineError>{error}</InlineError>
        </div>
      )}
      {problem && (
        <div className="mt-3">
          <InlineError>{problem}</InlineError>
        </div>
      )}
      <div aria-live="polite">
        {waiting && (
          <div className="mt-3 max-w-[70ch]">
            <ModelTaskNotice
              taskIds={waiting}
              onDone={() => {
                setWaiting(null);
                void reload();
              }}
            />
          </div>
        )}
        {summary && (
          <ul className="mt-3 space-y-1 text-sm">
            {summary.map((l) => (
              <li key={l} className="flex gap-2">
                <CircleCheck size={15} className="mt-0.5 shrink-0 text-success" aria-hidden />
                {l}
              </li>
            ))}
          </ul>
        )}
      </div>
      {loading && !data && <p className="mt-3 text-sm text-muted">Loading…</p>}
      {data && items.length === 0 && <p className="mt-3 text-sm text-muted">No proof project yet.</p>}
      <ul className="mt-4 space-y-4">
        {items.map((p) => (
          <ProjectCard
            key={p.id}
            candidateId={candidateId}
            p={p}
            canWrite={canWrite}
            busy={busy}
            act={act}
            onSummary={setSummary}
          />
        ))}
      </ul>
    </section>
  );
}

function ProjectCard({
  candidateId,
  p,
  canWrite,
  busy,
  act,
  onSummary,
}: {
  candidateId: string;
  p: Project;
  canWrite: boolean;
  busy: string | null;
  act: <T>(key: string, fn: () => Promise<T>, after?: (r: T) => void) => Promise<void>;
  onSummary: (s: string[] | null) => void;
}) {
  const uid = useId();
  const [repoUrl, setRepoUrl] = useState(p.repo?.url ?? '');
  const [sure, setSure] = useState(false);
  const st = STATUS[p.status];
  return (
    <li className="rounded-[var(--radius-sm)] border border-line bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="eyebrow">{p.skillLabel}</p>
          <h3 className="text-[18px] font-semibold leading-snug">{p.plan.title}</h3>
          <p className="mt-0.5 text-xs text-muted">
            About {p.plan.estimatedHours} hours
            {p.origin.jobTitle
              ? ` · found in ${p.origin.jobTitle}${p.origin.company ? `, ${p.origin.company}` : ''}`
              : ''}
          </p>
        </div>
        <span className={`stamp ${st.cls}`}>{st.label}</span>
      </div>
      <p className="mt-2 max-w-[70ch] text-sm [overflow-wrap:anywhere]">{p.plan.goal}</p>

      <details className="mt-3">
        <summary className="cursor-pointer text-sm font-semibold underline-offset-2 hover:underline">
          Plan: scope, steps, repository skeleton, README, done criteria
        </summary>
        <div className="mt-3 grid gap-5 text-sm md:grid-cols-2">
          <div>
            <h4 className="eyebrow">In scope</h4>
            <ul className="mt-1 list-disc space-y-0.5 pl-5">
              {p.plan.scope.included.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
            {p.plan.scope.excluded.length > 0 && (
              <>
                <h4 className="eyebrow mt-3">Out of scope</h4>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted">
                  {p.plan.scope.excluded.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>
              </>
            )}
            <h4 className="eyebrow mt-3">Steps</h4>
            <ol className="mt-1 list-decimal space-y-1.5 pl-5">
              {p.plan.steps.map((s) => (
                <li key={s.title}>
                  <span className="font-semibold">{s.title}</span>{' '}
                  <span className="text-muted">({s.hours} h)</span>
                  <br />
                  <span className="text-muted">{s.detail}</span>
                </li>
              ))}
            </ol>
          </div>
          <div>
            <h4 className="eyebrow">Repository skeleton: {p.plan.repoName}</h4>
            <pre className="mt-1 max-h-[260px] overflow-auto border border-line bg-canvas p-2 font-mono text-xs scroll-quiet">
              {p.plan.repoTree.join('\n')}
            </pre>
            <h4 className="eyebrow mt-3">README outline</h4>
            <ul className="mt-1 space-y-1">
              {p.plan.readmeOutline.map((o) => (
                <li key={o.heading}>
                  <span className="font-semibold">{o.heading}</span>
                  {o.points.length > 0 && <span className="text-muted">: {o.points.join('; ')}</span>}
                </li>
              ))}
            </ul>
            <h4 className="eyebrow mt-3">Done when</h4>
            <ul className="mt-1 list-disc space-y-0.5 pl-5">
              {p.plan.doneCriteria.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          </div>
          <div className="md:col-span-2">
            <h4 className="eyebrow">How it shows the skill</h4>
            <p className="mt-1 max-w-[70ch]">{p.plan.demonstrates}</p>
            {p.plan.buildsOn.length > 0 && (
              <p className="mt-2 text-muted">
                Builds on your confirmed skills: {p.plan.buildsOn.map((b) => b.label).join(', ')}.
              </p>
            )}
            {p.plan.notes.map((n) => (
              <p key={n} className="mt-1 text-xs text-muted">
                {n}
              </p>
            ))}
          </div>
        </div>
      </details>

      <div className="mt-4 border-t hairline pt-3">
        <h4 className="eyebrow">Your repository</h4>
        {canWrite && p.status !== 'evidenced' && (
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <div className="min-w-[220px] flex-1">
              <label className="label" htmlFor={`${uid}-repo`}>
                Public GitHub repository you built
              </label>
              <input
                id={`${uid}-repo`}
                className="field"
                type="url"
                placeholder="https://github.com/you/project"
                value={repoUrl}
                onChange={(e) => setRepoUrl(e.target.value)}
              />
            </div>
            <button
              type="button"
              className="btn btn-outline"
              disabled={busy !== null || !repoUrl.trim()}
              onClick={() =>
                void act(`link-${p.id}`, () =>
                  api(`/proof-projects/${p.id}/repository`, { body: { url: repoUrl.trim() } }),
                )
              }
            >
              {busy === `link-${p.id}` ? (
                <LoaderCircle size={14} className="animate-spin" aria-hidden />
              ) : (
                <GitBranch size={14} aria-hidden />
              )}
              {p.repo ? 'Link again' : 'Link repository'}
            </button>
            {p.repo && (
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy !== null}
                onClick={() =>
                  void act(`refresh-${p.id}`, () => api(`/proof-projects/${p.id}/repository`, { body: {} }))
                }
              >
                <RefreshCw size={14} aria-hidden /> Refresh
              </button>
            )}
          </div>
        )}
        {p.repo ? (
          <div className="mt-3 space-y-1 text-sm">
            <p>
              <span className="font-semibold">{p.repo.repository}</span>{' '}
              <span className="text-muted">
                · {p.repo.hasCommits ? 'has commits' : 'no commits yet'}
                {p.repo.isFork ? ' · fork' : ''}
              </span>
            </p>
            {p.repo.blockedBy && p.status !== 'evidenced' && (
              <p className="flex gap-2 text-muted">
                <CircleDashed size={15} className="mt-0.5 shrink-0" aria-hidden /> {p.repo.blockedBy}
              </p>
            )}
            {p.status === 'evidenced' ? (
              <div className="mt-2 max-w-[70ch]">
                <Note tone="success" title="Skill confirmed from your repository">
                  Matching treats repository evidence as partial: it shows what the code uses, not your role.
                  Add what you built in your own words on your profile to cover requirements in full.
                </Note>
              </div>
            ) : (
              p.repo.canConfirm &&
              canWrite && (
                <div className="mt-2 max-w-[70ch] space-y-2">
                  <label className="flex items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="mt-1 h-4 w-4 accent-[var(--accent)]"
                      checked={sure}
                      onChange={(e) => setSure(e.target.checked)}
                    />
                    <span>I built this repository myself and it really uses {p.skillLabel}.</span>
                  </label>
                  <button
                    type="button"
                    className="btn btn-accent"
                    disabled={!sure || busy !== null}
                    onClick={() =>
                      void act(
                        `confirm-${p.id}`,
                        () =>
                          api<{ impact: { summary: string[] } | null }>(`/proof-projects/${p.id}/confirm`, {
                            body: {},
                          }),
                        (r) => onSummary(r.impact?.summary ?? null),
                      )
                    }
                  >
                    {busy === `confirm-${p.id}` ? (
                      <LoaderCircle size={14} className="animate-spin" aria-hidden />
                    ) : null}
                    Confirm {p.skillLabel} as my skill
                  </button>
                </div>
              )
            )}
          </div>
        ) : (
          <p className="mt-2 text-sm text-muted">
            No repository linked yet. Build it first, then link it here.
          </p>
        )}
      </div>

      {canWrite && p.status !== 'evidenced' && (
        <div className="mt-3 flex flex-wrap gap-2 border-t hairline pt-3">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={busy !== null}
            onClick={() =>
              void act(`regen-${p.id}`, () =>
                api(`/candidates/${candidateId}/proof-projects`, {
                  body: { skill: p.skillLabel, regenerate: true },
                }),
              )
            }
          >
            Plan again
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={busy !== null}
            onClick={() =>
              void act(`drop-${p.id}`, () => api(`/proof-projects/${p.id}`, { method: 'DELETE' }))
            }
          >
            Drop this plan
          </button>
        </div>
      )}
    </li>
  );
}
