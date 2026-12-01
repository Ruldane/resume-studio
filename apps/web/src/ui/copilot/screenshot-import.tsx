'use client';

import { Camera, ListPlus, LoaderCircle, X } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { InlineError, Note } from '@/ui/feedback';
import { ModelTaskNotice, useModelTaskWait } from '@/ui/model-task-notice';
import { errorText } from './common';
import type { QuestionView } from './types';

const MAX_BYTES = 4 * 1024 * 1024;
const ACCEPT = 'image/png,image/jpeg,image/webp,image/gif';

interface Extracted {
  stored: false;
  unreadable: boolean;
  text: string;
  notes?: string | null;
}

interface Stored {
  created: number;
  skippedDuplicates: number;
  items: QuestionView[];
}

/** Multipart POST. `api()` is JSON-only, so this reads the same error envelope by hand. */
async function extractFromImage(applicationId: string, file: File, consent: boolean): Promise<Extracted> {
  const form = new FormData();
  form.set('applicationId', applicationId);
  form.set('consent', consent ? 'true' : 'false');
  form.set('file', file);
  let res: Response;
  try {
    res = await fetch('/api/v1/questions/import-image', {
      method: 'POST',
      body: form,
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiError(0, 'offline', 'You appear to be offline. Nothing was uploaded.');
  }
  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  if (res.status === 202 && json?.status === 'model_task_pending') {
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
    throw new ApiError(res.status, e.code ?? 'error', e.message ?? `Request failed (${res.status}).`);
  }
  return json as Extracted;
}

/**
 * Consented screenshot import. Two explicit steps: (1) the image is sent once to the configured provider and the
 * wording comes back for review, nothing stored; (2) the user edits and confirms, and only then the text is stored
 * through the same pipeline as pasted questions.
 */
export function ScreenshotImport({
  applicationId,
  onStored,
}: {
  applicationId: string;
  onStored: (r: Stored) => void;
}) {
  const uid = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [consent, setConsent] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState<'read' | 'save' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [extracted, setExtracted] = useState<Extracted | null>(null);
  const [text, setText] = useState('');
  const agent = useModelTaskWait();

  const reset = () => {
    setConsent(false);
    setFile(null);
    setExtracted(null);
    setText('');
    setProblem(null);
    if (fileRef.current) fileRef.current.value = '';
  };

  function pick(f: File | null) {
    setProblem(null);
    if (f && f.size > MAX_BYTES) {
      setFile(null);
      if (fileRef.current) fileRef.current.value = '';
      setProblem('That screenshot is larger than 4 MB. Crop it or paste the questions as text.');
      return;
    }
    setFile(f);
  }

  async function read() {
    if (!file) return;
    setBusy('read');
    setProblem(null);
    try {
      const r = await extractFromImage(applicationId, file, consent);
      setExtracted(r);
      setText(r.text);
    } catch (e) {
      if (agent.catchPending(e)) return;
      setProblem(errorText(e, 'The screenshot could not be read. Paste the questions as text instead.'));
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    setBusy('save');
    setProblem(null);
    try {
      const r = await api<Stored>('/questions/import-image', { body: { applicationId, text } });
      onStored(r);
      reset();
      setOpen(false);
    } catch (e) {
      setProblem(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  if (!open) {
    return (
      <div className="mt-3">
        <button
          type="button"
          className="btn btn-outline btn-sm"
          onClick={() => setOpen(true)}
          aria-expanded={false}
        >
          <Camera size={14} aria-hidden /> Import from screenshot
        </button>
      </div>
    );
  }

  return (
    <section className="sheet mt-3 p-4 sm:p-5" aria-labelledby={`${uid}-h`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="eyebrow">Optional · uses your AI provider</p>
          <h3 id={`${uid}-h`} className="text-[18px] font-semibold">
            Import questions from a screenshot
          </h3>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-icon btn-sm"
          aria-label="Close screenshot import"
          onClick={() => {
            reset();
            setOpen(false);
          }}
        >
          <X size={16} aria-hidden />
        </button>
      </div>

      {!extracted ? (
        <div className="mt-3 space-y-3">
          <p className="max-w-[68ch] text-sm text-muted">
            The image is sent once to your default AI provider to read the wording. It is never stored, and
            nothing is saved until you review and confirm the text. A provider that accepts images and has
            data sharing enabled is required; otherwise paste the text instead.
          </p>
          <div>
            <label className="label" htmlFor={`${uid}-file`}>
              Screenshot (PNG, JPEG, WebP or GIF, up to 4 MB)
            </label>
            <input
              ref={fileRef}
              id={`${uid}-file`}
              type="file"
              accept={ACCEPT}
              className="field cursor-pointer file:mr-3 file:cursor-pointer file:rounded-sm file:border-0 file:bg-accent-soft file:px-3 file:py-1 file:text-sm file:font-semibold file:text-ink"
              onChange={(e) => pick(e.target.files?.[0] ?? null)}
            />
          </div>
          <label
            className="flex max-w-[68ch] cursor-pointer items-start gap-2.5 text-sm"
            htmlFor={`${uid}-consent`}
          >
            <input
              id={`${uid}-consent`}
              type="checkbox"
              className="mt-1 h-4 w-4 shrink-0 accent-[var(--accent)]"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
            />
            <span>
              I consent to sending this screenshot to my configured AI provider so it can read the question
              wording. I understand it will not be stored.
            </span>
          </label>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!consent || !file || busy !== null}
            onClick={() => void read()}
          >
            {busy === 'read' ? (
              <LoaderCircle size={16} className="animate-spin" aria-hidden />
            ) : (
              <Camera size={16} aria-hidden />
            )}
            Read screenshot
          </button>
        </div>
      ) : (
        <div className="mt-3 space-y-3">
          {extracted.unreadable && (
            <Note tone="warning" title="The text could not be read reliably">
              Nothing usable was found. Type or paste the questions below, or close this panel and paste them
              directly.
            </Note>
          )}
          {extracted.notes && <Note>{extracted.notes}</Note>}
          <div>
            <label className="label" htmlFor={`${uid}-text`}>
              Extracted wording — check it against the original and correct anything before saving
            </label>
            <textarea
              id={`${uid}-text`}
              className="field min-h-[140px]"
              maxLength={40000}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-primary"
              disabled={!text.trim() || busy !== null}
              onClick={() => void save()}
            >
              {busy === 'save' ? (
                <LoaderCircle size={16} className="animate-spin" aria-hidden />
              ) : (
                <ListPlus size={16} aria-hidden />
              )}
              Add these questions
            </button>
            <button type="button" className="btn btn-ghost" onClick={reset} disabled={busy !== null}>
              Discard and start over
            </button>
          </div>
        </div>
      )}

      <div aria-live="polite" className="mt-3 max-w-[70ch]">
        {agent.waiting && (
          <ModelTaskNotice
            taskIds={agent.waiting}
            onDone={(o) => {
              agent.clear();
              const r = o?.ok ? (o.result as Extracted | undefined) : undefined;
              if (r && typeof r.text === 'string') {
                setExtracted(r);
                setText(r.text);
              } else if (o && !o.ok) setProblem(o.message ?? 'The screenshot could not be read.');
              else setProblem('The result is no longer available. Read the screenshot again.');
            }}
          />
        )}
        {problem && <InlineError>{problem}</InlineError>}
      </div>
    </section>
  );
}
