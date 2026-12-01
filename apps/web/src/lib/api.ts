/** Typed client for /api/v1 with the uniform error envelope (§16). */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly requestId?: string,
    public readonly details?: unknown,
    public readonly retryable = false,
  ) {
    super(message);
  }
}

export async function api<T = unknown>(
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string>; signal?: AbortSignal } = {},
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: { ...(init.body !== undefined && { 'content-type': 'application/json' }), ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: init.signal,
      credentials: 'same-origin',
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new ApiError(
      0,
      'offline',
      'You appear to be offline. Changes are kept locally until the connection returns.',
      undefined,
      undefined,
      true,
    );
  }
  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  if (res.status === 202 && json?.status === 'model_task_pending') {
    // The request was accepted but waits for an external agent; callers show <ModelTaskNotice>.
    throw new ApiError(
      202,
      'model_task_pending',
      json.message ?? 'Waiting for your external agent.',
      undefined,
      {
        taskIds: Array.isArray(json.taskIds) ? json.taskIds : [],
      },
    );
  }
  if (!res.ok) {
    const e = json.error ?? {};
    throw new ApiError(
      res.status,
      e.code ?? 'error',
      e.message ?? `Request failed (${res.status}).`,
      e.requestId,
      e.details,
      e.retryable,
    );
  }
  return json as T;
}

/** Task ids of a request that waits for an external agent, or null for any other outcome. */
export function pendingModelTasks(e: unknown): string[] | null {
  if (!(e instanceof ApiError) || e.code !== 'model_task_pending') return null;
  const ids = (e.details as { taskIds?: unknown } | undefined)?.taskIds;
  return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : [];
}
