'use client';

/**
 * "Waiting for your external agent" (ADR-0011). Shown wherever a request answered 202 `model_task_pending`: polls the
 * operation's progress, follows it to its next task, and calls `onDone` once nothing waits any more so the caller can
 * reload (or use a kept result such as questions read from a screenshot).
 */
import { Bot, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, pendingModelTasks } from '@/lib/api';

export interface ModelTaskOutcome {
  ok: boolean;
  code?: string;
  message?: string;
  result?: unknown;
}

interface Progress {
  done: boolean;
  pendingTaskIds: string[];
  outcome: ModelTaskOutcome | null;
}

export const EXTERNAL_AGENT_WAITING =
  'Waiting for your external agent — ask Claude Code or Codex to run the pending Resume Studio tasks.';

const POLL_MS = 3000;

export function ModelTaskNotice({
  taskIds,
  onDone,
  onCancelled,
  compact = false,
}: {
  taskIds: string[];
  /** Called once when the work no longer waits; `outcome` is the latest settled result, if any. */
  onDone: (outcome: ModelTaskOutcome | null) => void;
  /** Called after the user cancelled the waiting task. */
  onCancelled?: () => void;
  compact?: boolean;
}) {
  const [ids, setIds] = useState(taskIds);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  const key = taskIds.join(',');

  // biome-ignore lint/correctness/useExhaustiveDependencies: restart polling only when the waited tasks change.
  useEffect(() => {
    setIds(taskIds);
    let stop = false;
    let current = taskIds;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      try {
        const p = await api<Progress>(`/model-tasks/progress?ids=${encodeURIComponent(current.join(','))}`);
        if (stop) return;
        if (p.done) {
          doneRef.current(p.outcome);
          return;
        }
        if (p.pendingTaskIds.length > 0) {
          current = p.pendingTaskIds;
          setIds(p.pendingTaskIds);
        }
      } catch {
        // Transient: keep polling.
      }
      if (!stop) timer = setTimeout(tick, POLL_MS);
    };
    timer = setTimeout(tick, POLL_MS);
    return () => {
      stop = true;
      if (timer) clearTimeout(timer);
    };
  }, [key]);

  async function cancel() {
    setBusy(true);
    setError(null);
    try {
      for (const id of ids) await api(`/model-tasks/${id}/cancel`, { method: 'POST' });
      onCancelled?.();
      doneRef.current({ ok: false, code: 'cancelled', message: 'The model task was cancelled.' });
    } catch {
      setError('The task could not be cancelled.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`notice notice-wait ${compact ? '' : 'my-2'}`} role="status" aria-live="polite">
      <Bot size={18} className="mt-0.5 shrink-0 text-copper" aria-hidden />
      <div className="text-sm">
        <p className="font-semibold">Waiting for your external agent</p>
        <p className="text-muted">
          Ask Claude Code or Codex to run the pending Resume Studio tasks ({ids.length}{' '}
          {ids.length === 1 ? 'task' : 'tasks'}). This page updates on its own.
        </p>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <LoaderCircle size={14} className="animate-spin text-muted" aria-hidden />
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={() => void cancel()}
            disabled={busy}
          >
            Cancel
          </button>
          {error && <span className="text-sm text-danger">{error}</span>}
        </div>
      </div>
    </div>
  );
}

/** Small hook for callers: `catchPending(e)` returns true (and shows the notice) when the request waits for an agent. */
export function useModelTaskWait() {
  const [waiting, setWaiting] = useState<string[] | null>(null);
  return {
    waiting,
    clear: () => setWaiting(null),
    catchPending(e: unknown): boolean {
      const ids = pendingModelTasks(e);
      if (!ids) return false;
      setWaiting(ids);
      return true;
    },
  };
}
