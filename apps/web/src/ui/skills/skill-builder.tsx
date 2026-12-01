'use client';

import * as Dialog from '@radix-ui/react-dialog';
import { LoaderCircle, Sparkles, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { InlineError, Note } from '@/ui/feedback';
import { ModelTaskNotice, useModelTaskWait } from '@/ui/model-task-notice';

interface Built {
  skillId: string;
  name: string;
  test: {
    passed: boolean;
    validationErrors: number;
    blockingFindings: number;
    warnings: number;
    ai: { status: string; summary: string };
  };
  scriptProposals: Array<{ name: string; purpose: string }>;
  findings: Array<{ severity: string; code: string; message: string }>;
}

/** AI Skill Builder: describe the expertise, get a DISABLED local draft plus its deterministic test results. */
export function SkillBuilderButton() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [built, setBuilt] = useState<Built | null>(null);
  const agent = useModelTaskWait();

  async function submit(form: FormData) {
    setBusy(true);
    setError(null);
    setBuilt(null);
    try {
      setBuilt(
        await api<Built>('/skills/generate', {
          body: { description: String(form.get('description') ?? '') },
        }),
      );
      router.refresh();
    } catch (e) {
      if (agent.catchPending(e)) return;
      setError(e instanceof ApiError ? e.message : 'The skill could not be generated.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <button type="button" className="btn btn-outline">
          <Sparkles size={16} aria-hidden /> Draft with AI
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-ink/30" />
        <Dialog.Content className="sheet fixed left-1/2 top-1/2 z-50 max-h-[calc(100dvh-24px)] w-[min(600px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto p-5 shadow-[var(--shadow-paper)] rise sm:p-6">
          <div className="flex items-start justify-between">
            <div>
              <p className="eyebrow">AI Skill Builder</p>
              <Dialog.Title className="mt-1 font-display text-[24px] font-semibold">
                Describe the expertise you need
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-muted">
                The default AI provider drafts a SKILL.md package. It is saved as a disabled local draft:
                nothing is published, enabled or bound until you review it. Scripts are only listed as
                proposals.
              </Dialog.Description>
            </div>
            <Dialog.Close className="btn btn-ghost btn-icon btn-sm" aria-label="Close">
              <X size={17} aria-hidden />
            </Dialog.Close>
          </div>
          <form
            className="mt-4 space-y-3"
            action={(fd) => {
              void submit(fd);
            }}
          >
            <div>
              <label className="label" htmlFor="sb-desc">
                What should the skill help with?
              </label>
              <textarea
                id="sb-desc"
                name="description"
                required
                minLength={10}
                maxLength={4000}
                rows={5}
                className="field"
                placeholder="For example: explain employment gaps factually and without stigma, never inventing activities."
              />
              <p className="mt-1 text-xs text-muted">
                Only this description is sent to the provider, never candidate data.
              </p>
            </div>
            {agent.waiting && (
              <ModelTaskNotice
                taskIds={agent.waiting}
                onDone={(o) => {
                  agent.clear();
                  if (o?.ok && o.result) setBuilt(o.result as Built);
                  else if (o && !o.ok) setError(o.message ?? 'The skill could not be generated.');
                  router.refresh();
                }}
              />
            )}
            {error && <InlineError>{error}</InlineError>}
            <button type="submit" className="btn btn-primary" disabled={busy || !!agent.waiting}>
              {busy ? (
                <LoaderCircle size={16} className="animate-spin" aria-hidden />
              ) : (
                <Sparkles size={16} aria-hidden />
              )}{' '}
              Generate draft
            </button>
          </form>
          {built && (
            <div className="mt-5 space-y-3 border-t hairline pt-4" role="status">
              <p className="font-display text-[18px] font-semibold">Draft created: {built.name}</p>
              <p className="text-sm">
                Deterministic checks:{' '}
                {built.test.passed
                  ? 'passed'
                  : `${built.test.blockingFindings} blocking finding(s), ${built.test.validationErrors} validation error(s)`}
                . AI evaluation: {built.test.ai.status}. {built.test.ai.summary}
              </p>
              {built.findings.filter((f) => f.severity === 'block').length > 0 && (
                <Note tone="warning" title="This draft cannot be published as written">
                  {built.findings
                    .filter((f) => f.severity === 'block')
                    .map((f) => f.message)
                    .join(' ')}
                </Note>
              )}
              {built.scriptProposals.length > 0 && (
                <p className="text-sm text-muted">
                  Proposed scripts were not created and cannot run:{' '}
                  {built.scriptProposals.map((s) => s.name).join(', ')}.
                </p>
              )}
              <a className="btn btn-outline btn-sm" href={`/skills/${built.skillId}`}>
                Review the draft
              </a>
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
