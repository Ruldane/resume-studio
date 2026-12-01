'use client';

import {
  CircleCheck,
  Clock,
  FileAudio,
  FileText,
  LoaderCircle,
  Mic,
  OctagonAlert,
  Pencil,
  Plus,
  RotateCw,
  ShieldCheck,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { EmptyState, InlineError, Note } from '@/ui/feedback';
import { canRecordAudio, useRecorder } from './use-recorder';

// ───────────────────────────── types (mirror the service views) ─────────────────────────────

export interface Capabilities {
  transcriber: { kind: 'none' | 'http' | 'fake'; available: boolean; local: boolean; host: string | null };
  extraction: { available: boolean; message: string | null };
  limits: { maxAudioBytes: number };
}
export interface ExtractionInfo {
  state: 'none' | 'queued' | 'running' | 'awaiting_agent' | 'done' | 'unavailable' | 'failed';
  message?: string;
  proposed?: number;
  linked?: number;
  skippedSensitive?: number;
  dropped?: number;
}
export interface SessionListItem {
  id: string;
  title: string;
  language: 'en' | 'fr';
  status: 'collecting' | 'finalized';
  createdAt: string;
  segmentCount: number;
  audioCount: number;
  extraction: ExtractionInfo;
}
interface Segment {
  id: string;
  part: number;
  idx: number;
  startMs: number | null;
  endMs: number | null;
  text: string;
  origin: 'transcriber' | 'manual';
  edited: boolean;
  spanId: string | null;
}
interface AudioPart {
  id: string;
  part: number;
  status: 'queued' | 'transcribing' | 'transcribed' | 'failed';
  error: string | null;
  durationMs: number | null;
  origin: 'recording' | 'upload';
}
interface ClaimItem {
  id: string;
  predicate: string;
  entityLabel: string;
  valueText: string;
  assertionStatus: string;
  segmentIds: string[];
}
export interface SessionView {
  session: {
    id: string;
    title: string;
    language: 'en' | 'fr';
    status: 'collecting' | 'finalized';
    consentAt: string;
    sourceId: string | null;
    extraction: ExtractionInfo;
  };
  audio: AudioPart[];
  segments: Segment[];
  claims: ClaimItem[];
  pendingAudio: number;
  failedAudio: number;
}

const PREDICATES: Array<[string, string]> = [
  ['employed_at', 'Employment'],
  ['held_title', 'Title'],
  ['worked_on_project', 'Project'],
  ['used_skill', 'Skill'],
  ['achieved', 'Achievement'],
  ['responsible_for', 'Responsibility'],
  ['earned_degree', 'Education'],
  ['holds_certification', 'Certification'],
  ['speaks_language', 'Language'],
  ['published', 'Publication'],
  ['other', 'Other observation'],
];
const PREDICATE_LABEL = Object.fromEntries(PREDICATES);

const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

const clock = (ms: number) => {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};

const EXTRACTION_TEXT: Record<ExtractionInfo['state'], string> = {
  none: 'Not started',
  queued: 'Waiting for the background worker',
  running: 'Reading the transcript',
  awaiting_agent: 'Waiting for your external agent (Claude Code or Codex)',
  done: 'Finished',
  unavailable: 'Not available',
  failed: 'Failed',
};

// ───────────────────────────── top level ─────────────────────────────

export function SpokenInterviewWorkbench({
  candidateId,
  candidateName,
  canWrite,
  capabilities,
  sessions,
  selected,
}: {
  candidateId: string;
  candidateName: string;
  canWrite: boolean;
  capabilities: Capabilities;
  sessions: SessionListItem[];
  selected: SessionView | null;
}) {
  const [creating, setCreating] = useState(sessions.length === 0 && canWrite);
  return (
    <div className="mt-8 grid gap-10 lg:grid-cols-[260px_minmax(0,1fr)]">
      <aside aria-labelledby="sessions-h">
        <h2 id="sessions-h" className="eyebrow">
          Interviews
        </h2>
        {sessions.length === 0 ? (
          <p className="mt-3 text-sm text-muted">None yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-line border-y hairline">
            {sessions.map((s) => (
              <li key={s.id}>
                <Link
                  href={`/candidates/${candidateId}/spoken?s=${s.id}`}
                  aria-current={selected?.session.id === s.id ? 'page' : undefined}
                  className={`block px-2 py-2.5 text-sm ${selected?.session.id === s.id ? 'bg-accent-soft font-semibold' : ''}`}
                >
                  <span className="block truncate">{s.title}</span>
                  <span className="numeral block text-xs text-muted">
                    {new Date(s.createdAt).toLocaleDateString('en-GB')} ·{' '}
                    {s.language === 'fr' ? 'French' : 'English'} ·{' '}
                    {s.status === 'finalized' ? 'saved as evidence' : 'in progress'}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {canWrite && !creating && (
          <button type="button" className="btn btn-outline btn-sm mt-4" onClick={() => setCreating(true)}>
            <Plus size={15} aria-hidden /> New interview
          </button>
        )}
      </aside>

      <div className="min-w-0">
        {creating && canWrite ? (
          <ConsentForm
            candidateId={candidateId}
            candidateName={candidateName}
            capabilities={capabilities}
            onCancel={sessions.length > 0 ? () => setCreating(false) : undefined}
          />
        ) : selected ? (
          <SessionPanel
            key={selected.session.id}
            candidateId={candidateId}
            canWrite={canWrite}
            capabilities={capabilities}
            initial={selected}
          />
        ) : (
          <EmptyState eyebrow="Spoken interview" title="Pick an interview">
            Choose one on the left, or start a new one.
          </EmptyState>
        )}
      </div>
    </div>
  );
}

// ───────────────────────────── consent ─────────────────────────────

function ConsentForm({
  candidateId,
  candidateName,
  capabilities,
  onCancel,
}: {
  candidateId: string;
  candidateName: string;
  capabilities: Capabilities;
  onCancel?: () => void;
}) {
  const router = useRouter();
  const uid = useId();
  const [consent, setConsent] = useState(false);
  const [remoteOk, setRemoteOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const t = capabilities.transcriber;
  const remote = t.kind !== 'none' && t.available && !t.local;

  async function submit(form: FormData) {
    setBusy(true);
    setError(null);
    try {
      const s = await api<{ id: string }>(`/candidates/${candidateId}/spoken-interviews`, {
        body: {
          title: String(form.get('title') ?? '').trim() || undefined,
          language: String(form.get('language') ?? 'en'),
          consent,
          acknowledgeRemote: remote ? remoteOk : undefined,
        },
      });
      router.push(`/candidates/${candidateId}/spoken?s=${s.id}`);
      router.refresh();
    } catch (e) {
      setError(errText(e, 'Could not start the interview.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form action={submit} className="sheet grid gap-5 p-4 sm:p-6" aria-labelledby={`${uid}-h`}>
      <div>
        <p className="eyebrow">Step 1 · Consent</p>
        <h2 id={`${uid}-h`} className="font-display text-[26px] font-semibold">
          Before you speak
        </h2>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor={`${uid}-title`}>
            Title (optional)
          </label>
          <input
            id={`${uid}-title`}
            name="title"
            maxLength={160}
            className="field"
            placeholder="Spoken interview"
          />
        </div>
        <div>
          <label className="label" htmlFor={`${uid}-lang`}>
            Interview language
          </label>
          <select id={`${uid}-lang`} name="language" className="field" defaultValue="en">
            <option value="en">English</option>
            <option value="fr">French</option>
          </select>
          <p className="mt-1 text-xs text-muted">
            The app stays in English. Proposed facts are written in English from what you said in French.
          </p>
        </div>
      </div>

      <div className="border-l-2 border-line pl-4 text-sm leading-relaxed">
        <p className="font-semibold">
          <ShieldCheck size={15} className="mr-1.5 inline align-[-2px]" aria-hidden />
          What happens to this interview
        </p>
        <ul className="mt-2 list-disc space-y-1.5 pl-5 text-muted">
          <li>
            Anything you say or type here is saved with {candidateName} and is visible to people with access
            to this workspace.
          </li>
          <li>
            {t.available
              ? t.local
                ? `Audio is transcribed on this machine or network (${t.host}) and is not sent to a cloud service.`
                : `Audio is sent to the transcription service at ${t.host}, which is not on this machine or network.`
              : 'No transcriber is configured on this server, so only typed or pasted transcripts can be used. Nothing is recorded.'}
          </li>
          <li>
            Audio files are kept in this workspace until you delete them; you can delete the audio and keep
            the transcript.
          </li>
          <li>
            The transcript becomes source evidence. Facts proposed from it stay unconfirmed until you confirm
            each one. Personal topics such as salary, work authorization, health and demographics are never
            extracted automatically.
          </li>
          <li>
            {capabilities.extraction.available
              ? 'The transcript text (never the audio) is sent to your configured AI provider to propose facts.'
              : 'No AI provider is usable, so no facts will be proposed automatically; you can create them from the transcript yourself.'}
          </li>
        </ul>
      </div>

      <div className="grid gap-2">
        <label className="flex items-start gap-2.5 text-sm">
          <input
            type="checkbox"
            className="mt-1 h-4 w-4"
            checked={consent}
            onChange={(e) => setConsent(e.target.checked)}
          />
          <span>I understand this and agree to record, transcribe and save this interview as described.</span>
        </label>
        {remote && (
          <label className="flex items-start gap-2.5 text-sm">
            <input
              type="checkbox"
              className="mt-1 h-4 w-4"
              checked={remoteOk}
              onChange={(e) => setRemoteOk(e.target.checked)}
            />
            <span>I accept that audio is sent to {t.host}.</span>
          </label>
        )}
      </div>

      {error && <InlineError>{error}</InlineError>}
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          className="btn btn-primary"
          disabled={busy || !consent || (remote && !remoteOk)}
        >
          {busy && <LoaderCircle size={16} className="animate-spin" aria-hidden />} Start interview
        </button>
        {onCancel && (
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

// ───────────────────────────── one session ─────────────────────────────

function SessionPanel({
  candidateId,
  canWrite,
  capabilities,
  initial,
}: {
  candidateId: string;
  canWrite: boolean;
  capabilities: Capabilities;
  initial: SessionView;
}) {
  const router = useRouter();
  const [view, setView] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const id = view.session.id;

  const reload = useCallback(async () => {
    try {
      setView(await api<SessionView>(`/spoken-interviews/${id}`));
    } catch (e) {
      setError(errText(e, 'Could not refresh the interview.'));
    }
  }, [id]);

  // Transcription and extraction run in the background worker: poll while something is waiting.
  const waiting =
    view.pendingAudio > 0 || ['queued', 'running', 'awaiting_agent'].includes(view.session.extraction.state);
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(reload, 2500);
    return () => clearInterval(t);
  }, [waiting, reload]);

  const collecting = view.session.status === 'collecting';
  return (
    <section aria-labelledby="session-h">
      <p className="eyebrow">
        {collecting ? 'Step 2 · Capture' : 'Saved as evidence'} ·{' '}
        {view.session.language === 'fr' ? 'French' : 'English'}
      </p>
      <h2 id="session-h" className="font-display text-[28px] font-semibold">
        {view.session.title}
      </h2>
      <p className="numeral text-xs text-muted">
        Consent given {new Date(view.session.consentAt).toLocaleString('en-GB')}
      </p>

      <div className="mt-4 grid gap-3" aria-live="polite">
        {error && <InlineError>{error}</InlineError>}
        {notice && <Note tone="success">{notice}</Note>}
      </div>

      {collecting ? (
        <CollectingView
          view={view}
          canWrite={canWrite}
          capabilities={capabilities}
          reload={reload}
          setError={setError}
          setNotice={setNotice}
          onDiscarded={() => {
            router.push(`/candidates/${candidateId}/spoken`);
            router.refresh();
          }}
          onSaved={() => {
            router.refresh();
            void reload();
          }}
        />
      ) : (
        <SavedView
          candidateId={candidateId}
          view={view}
          canWrite={canWrite}
          reload={reload}
          setError={setError}
          setNotice={setNotice}
        />
      )}
    </section>
  );
}

// ───────────────────────────── collecting ─────────────────────────────

function CollectingView({
  view,
  canWrite,
  capabilities,
  reload,
  setError,
  setNotice,
  onDiscarded,
  onSaved,
}: {
  view: SessionView;
  canWrite: boolean;
  capabilities: Capabilities;
  reload: () => Promise<void>;
  setError: (s: string | null) => void;
  setNotice: (s: string | null) => void;
  onDiscarded: () => void;
  onSaved: () => void;
}) {
  const id = view.session.id;
  const uid = useId();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [ack, setAck] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const hasTranscriber = capabilities.transcriber.available;
  const maxMb = Math.round(capabilities.limits.maxAudioBytes / (1024 * 1024));

  const sendAudio = useCallback(
    async (
      blob: Blob,
      meta: { origin: 'recording' | 'upload'; durationMs?: number; offsetMs?: number },
      name: string,
    ) => {
      const form = new FormData();
      form.set('file', blob, name);
      form.set('origin', meta.origin);
      if (meta.durationMs !== undefined) form.set('durationMs', String(meta.durationMs));
      if (meta.offsetMs !== undefined) form.set('offsetMs', String(meta.offsetMs));
      const res = await fetch(`/api/v1/spoken-interviews/${id}/audio`, {
        method: 'POST',
        body: form,
        credentials: 'same-origin',
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        throw new Error(j.error?.message ?? `Upload failed (${res.status}).`);
      }
      await reload();
    },
    [id, reload],
  );

  const rec = useRecorder(
    (p) =>
      sendAudio(p.blob, { origin: 'recording', durationMs: p.durationMs, offsetMs: p.offsetMs }, 'part.webm'),
    60_000,
  );
  const recording = rec.state === 'recording' || rec.state === 'stopping' || rec.state === 'requesting';

  async function run(label: string, fn: () => Promise<unknown>, done?: string) {
    setBusy(label);
    setError(null);
    setNotice(null);
    try {
      await fn();
      if (done) setNotice(done);
      await reload();
    } catch (e) {
      setError(errText(e, 'That did not work.'));
    } finally {
      setBusy(null);
    }
  }

  const onFile = (f: File | undefined) => {
    if (!f) return;
    if (f.size > capabilities.limits.maxAudioBytes) {
      setError(`That file is larger than ${maxMb} MB. Split the recording or paste the transcript.`);
      return;
    }
    void run(
      'upload',
      () => sendAudio(f, { origin: 'upload' }, f.name),
      'Audio uploaded. Transcription runs in the background.',
    );
    if (fileRef.current) fileRef.current.value = '';
  };

  const canSave =
    canWrite &&
    view.segments.length > 0 &&
    view.pendingAudio === 0 &&
    !recording &&
    rec.uploading === 0 &&
    (view.failedAudio === 0 || ack);

  return (
    <div className="mt-6 grid gap-6">
      {canWrite && (
        <div className="grid gap-4 md:grid-cols-2">
          {/* Record */}
          <div className="sheet p-4">
            <h3 className="flex items-center gap-2 font-display text-[19px] font-semibold">
              <Mic size={17} aria-hidden /> Record
            </h3>
            {!hasTranscriber ? (
              <p className="mt-2 text-sm text-muted">
                Recording needs a transcriber, and none is configured on this server. Use the transcript box
                below.
              </p>
            ) : !canRecordAudio() ? (
              <p className="mt-2 text-sm text-muted">
                This browser cannot record here (it needs a secure page and microphone support). Upload a file
                or use the transcript box instead.
              </p>
            ) : (
              <>
                <p className="mt-2 text-sm text-muted">
                  Recorded in one-minute parts that upload as you go. Speak naturally about roles, projects,
                  tools and results.
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  {!recording ? (
                    <button type="button" className="btn btn-primary" onClick={() => void rec.start()}>
                      <Mic size={16} aria-hidden /> Start recording
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-danger"
                      onClick={rec.stop}
                      disabled={rec.state !== 'recording'}
                    >
                      <Square size={16} aria-hidden /> Stop recording
                    </button>
                  )}
                  <p role="timer" aria-live="off" className="numeral text-[22px] font-semibold">
                    {clock(rec.elapsedMs)}
                  </p>
                </div>
                <p role="status" className="mt-2 text-sm">
                  {rec.state === 'requesting' && 'Waiting for microphone permission…'}
                  {rec.state === 'recording' &&
                    `Recording. ${rec.partsSent} part${rec.partsSent === 1 ? '' : 's'} uploaded${rec.uploading ? ', uploading…' : ''}.`}
                  {rec.state === 'stopping' && 'Finishing the last part…'}
                  {rec.state === 'idle' &&
                    rec.partsSent > 0 &&
                    `Stopped. ${rec.partsSent} part${rec.partsSent === 1 ? '' : 's'} uploaded.`}
                  {rec.state === 'idle' && rec.partsSent === 0 && 'Not recording.'}
                </p>
                {rec.error && (
                  <div className="mt-2">
                    <InlineError>{rec.error}</InlineError>
                  </div>
                )}
              </>
            )}
          </div>

          {/* Upload */}
          <div className="sheet p-4">
            <h3 className="flex items-center gap-2 font-display text-[19px] font-semibold">
              <Upload size={17} aria-hidden /> Upload audio
            </h3>
            {!hasTranscriber ? (
              <p className="mt-2 text-sm text-muted">
                Uploading audio needs a transcriber, and none is configured.
              </p>
            ) : (
              <>
                <p className="mt-2 text-sm text-muted">
                  WebM, Ogg, MP3, M4A, WAV or FLAC, up to {maxMb} MB per file.
                </p>
                <label className="label mt-3" htmlFor={`${uid}-file`}>
                  Audio file
                </label>
                <input
                  id={`${uid}-file`}
                  ref={fileRef}
                  type="file"
                  accept="audio/webm,audio/ogg,audio/mpeg,audio/mp4,audio/x-m4a,audio/wav,audio/flac,.webm,.ogg,.mp3,.m4a,.wav,.flac"
                  className="field"
                  disabled={busy !== null || recording}
                  onChange={(e) => onFile(e.target.files?.[0])}
                />
                {busy === 'upload' && (
                  <p role="status" className="mt-2 flex items-center gap-2 text-sm">
                    <LoaderCircle size={15} className="animate-spin" aria-hidden /> Uploading…
                  </p>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {canWrite && (
        <div className="sheet p-4">
          <h3 className="flex items-center gap-2 font-display text-[19px] font-semibold">
            <FileText size={17} aria-hidden /> Type or paste a transcript
          </h3>
          <p className="mt-1 text-sm text-muted">
            Always available, with or without a transcriber. One segment is made per paragraph.
          </p>
          <label className="label mt-3" htmlFor={`${uid}-text`}>
            Transcript text
          </label>
          <textarea
            id={`${uid}-text`}
            rows={6}
            className="field leading-relaxed"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="I joined the platform team in 2021 and mostly worked on…"
          />
          <button
            type="button"
            className="btn btn-outline mt-3"
            disabled={busy !== null || !text.trim()}
            onClick={() =>
              void run(
                'text',
                async () => {
                  await api(`/spoken-interviews/${id}/transcript`, { body: { text } });
                  setText('');
                },
                'Transcript added.',
              )
            }
          >
            {busy === 'text' && <LoaderCircle size={16} className="animate-spin" aria-hidden />} Add
            transcript
          </button>
        </div>
      )}

      <AudioList view={view} canWrite={canWrite} run={run} id={id} />
      <SegmentList view={view} canWrite={canWrite} editable run={run} reload={reload} id={id} />

      {canWrite && (
        <div className="sheet p-4">
          <h3 className="font-display text-[19px] font-semibold">Step 3 · Save as evidence</h3>
          <p className="mt-1 max-w-[70ch] text-sm text-muted">
            Saving makes this transcript one source in the evidence vault, with a line for every segment.
            After that it cannot be edited.{' '}
            {capabilities.extraction.available
              ? 'A background step then proposes facts for you to review.'
              : (capabilities.extraction.message ?? 'No facts will be proposed automatically.')}
          </p>
          {view.failedAudio > 0 && (
            <label className="mt-3 flex items-start gap-2.5 text-sm">
              <input
                type="checkbox"
                className="mt-1 h-4 w-4"
                checked={ack}
                onChange={(e) => setAck(e.target.checked)}
              />
              <span>
                Save without the {view.failedAudio} audio part{view.failedAudio === 1 ? '' : 's'} that could
                not be transcribed.
              </span>
            </label>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-primary"
              disabled={!canSave || busy !== null}
              onClick={async () => {
                setBusy('save');
                setError(null);
                try {
                  await api(`/spoken-interviews/${id}/finalize`, { body: { acknowledgeUntranscribed: ack } });
                  onSaved();
                } catch (e) {
                  setError(errText(e, 'Could not save the interview.'));
                } finally {
                  setBusy(null);
                }
              }}
            >
              {busy === 'save' && <LoaderCircle size={16} className="animate-spin" aria-hidden />} Save as
              evidence
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy !== null || recording}
              onClick={async () => {
                if (
                  !window.confirm(
                    'Discard this interview, its transcript and its audio? This cannot be undone.',
                  )
                )
                  return;
                try {
                  await api(`/spoken-interviews/${id}`, { method: 'DELETE' });
                  onDiscarded();
                } catch (e) {
                  setError(errText(e, 'Could not discard the interview.'));
                }
              }}
            >
              <Trash2 size={16} aria-hidden /> Discard interview
            </button>
          </div>
          {!canSave && (
            <p className="mt-2 text-xs text-muted" role="status">
              {view.segments.length === 0
                ? 'Add some transcript text first.'
                : view.pendingAudio > 0 || rec.uploading > 0
                  ? 'Waiting for transcription to finish.'
                  : recording
                    ? 'Stop recording first.'
                    : view.failedAudio > 0 && !ack
                      ? 'Retry the failed audio, or tick the box above.'
                      : ''}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

const AUDIO_STATUS = {
  queued: { cls: 'stamp-muted', label: 'Waiting for worker', Icon: Clock },
  transcribing: { cls: 'stamp-accent', label: 'Transcribing', Icon: LoaderCircle },
  transcribed: { cls: 'stamp-success', label: 'Transcribed', Icon: CircleCheck },
  failed: { cls: 'stamp-danger', label: 'Failed', Icon: OctagonAlert },
} as const;

function AudioList({
  view,
  canWrite,
  run,
  id,
}: {
  view: SessionView;
  canWrite: boolean;
  run: (label: string, fn: () => Promise<unknown>, done?: string) => Promise<void>;
  id: string;
}) {
  if (view.audio.length === 0) return null;
  return (
    <section aria-labelledby="audio-h">
      <h3 id="audio-h" className="eyebrow">
        Audio parts
      </h3>
      <ol className="mt-2 divide-y divide-line border-y hairline">
        {view.audio.map((a) => {
          const s = AUDIO_STATUS[a.status];
          return (
            <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
              <FileAudio size={15} className="text-muted" aria-hidden />
              <span className="numeral">
                Part {a.part} · {a.origin === 'recording' ? 'recorded' : 'uploaded'}
                {a.durationMs ? ` · ${clock(a.durationMs)}` : ''}
              </span>
              <span className={`stamp ${s.cls}`}>
                <s.Icon size={12} className={a.status === 'transcribing' ? 'animate-spin' : ''} aria-hidden />{' '}
                {s.label}
              </span>
              {a.error && <span className="min-w-0 flex-1 text-danger">{a.error}</span>}
              {a.status === 'failed' && canWrite && (
                <button
                  type="button"
                  className="btn btn-outline btn-sm ml-auto"
                  onClick={() =>
                    void run(
                      'retry',
                      () => api(`/spoken-interviews/${id}/audio/${a.id}/retry`, { body: {} }),
                      'Queued again.',
                    )
                  }
                >
                  <RotateCw size={14} aria-hidden /> Retry
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

// ───────────────────────────── segments ─────────────────────────────

function SegmentList({
  view,
  canWrite,
  editable,
  run,
  reload,
  id,
}: {
  view: SessionView;
  canWrite: boolean;
  editable: boolean;
  run: (label: string, fn: () => Promise<unknown>, done?: string) => Promise<void>;
  reload: () => Promise<void>;
  id: string;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  if (view.segments.length === 0)
    return (
      <p className="text-sm text-muted">
        {editable
          ? 'The transcript will appear here, segment by segment, with its timestamps.'
          : 'This transcript has no segments.'}
      </p>
    );
  return (
    <section aria-labelledby="seg-h">
      <h3 id="seg-h" className="eyebrow">
        Transcript · <span className="numeral">{view.segments.length}</span> segment
        {view.segments.length === 1 ? '' : 's'}
      </h3>
      <ol className="mt-2 divide-y divide-line border-y hairline">
        {view.segments.map((s) => {
          const claimsHere = view.claims.filter((c) => c.segmentIds.includes(s.id)).length;
          return (
            <li key={s.id} className="grid gap-1 py-2.5 sm:grid-cols-[84px_minmax(0,1fr)_auto] sm:gap-3">
              <span className="numeral text-xs text-muted">
                {s.startMs === null ? 'typed' : clock(s.startMs)}
                {s.edited && <span className="ml-1">(edited)</span>}
              </span>
              <div className="min-w-0">
                {editing === s.id ? (
                  <>
                    <label className="sr-only" htmlFor={`seg-${s.id}`}>
                      Edit segment text
                    </label>
                    <textarea
                      id={`seg-${s.id}`}
                      className="field"
                      rows={3}
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                    />
                    <div className="mt-2 flex gap-2">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={!draft.trim()}
                        onClick={() =>
                          void run('edit', async () => {
                            await api(`/spoken-interviews/${id}/segments/${s.id}`, {
                              method: 'PATCH',
                              body: { text: draft },
                            });
                            setEditing(null);
                          })
                        }
                      >
                        Save change
                      </button>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(null)}>
                        Cancel
                      </button>
                    </div>
                  </>
                ) : (
                  <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{s.text}</p>
                )}
                {claimsHere > 0 && (
                  <p className="mt-1 text-xs text-muted">
                    {claimsHere} proposed fact{claimsHere === 1 ? '' : 's'} cite this line.
                  </p>
                )}
                {!editable && canWrite && <ClaimFromSegment id={id} segmentId={s.id} reload={reload} />}
              </div>
              {editable && canWrite && editing !== s.id && (
                <div className="flex gap-1">
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon btn-sm"
                    aria-label={`Edit segment at ${s.startMs === null ? 'typed text' : clock(s.startMs)}`}
                    onClick={() => {
                      setEditing(s.id);
                      setDraft(s.text);
                    }}
                  >
                    <Pencil size={14} aria-hidden />
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon btn-sm"
                    aria-label={`Delete segment at ${s.startMs === null ? 'typed text' : clock(s.startMs)}`}
                    onClick={() =>
                      void run('del', () =>
                        api(`/spoken-interviews/${id}/segments/${s.id}`, { method: 'DELETE' }),
                      )
                    }
                  >
                    <Trash2 size={14} aria-hidden />
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function ClaimFromSegment({
  id,
  segmentId,
  reload,
}: {
  id: string;
  segmentId: string;
  reload: () => Promise<void>;
}) {
  const uid = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!open)
    return (
      <button
        type="button"
        className="mt-1 text-xs underline underline-offset-2"
        onClick={() => setOpen(true)}
      >
        Create a fact from this line
      </button>
    );
  async function submit(form: FormData) {
    setBusy(true);
    setError(null);
    try {
      await api(`/spoken-interviews/${id}/claims`, {
        body: {
          segmentId,
          predicate: String(form.get('predicate')),
          entityLabel: String(form.get('entityLabel') ?? ''),
          valueText: String(form.get('valueText') ?? ''),
        },
      });
      setOpen(false);
      await reload();
    } catch (e) {
      setError(errText(e, 'Could not create the fact.'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form action={submit} className="mt-2 grid gap-2 border-l-2 border-line pl-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor={`${uid}-p`}>
            Kind of fact
          </label>
          <select id={`${uid}-p`} name="predicate" className="field" defaultValue="responsible_for">
            {PREDICATES.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label" htmlFor={`${uid}-e`}>
            About (employer, project, tool…)
          </label>
          <input id={`${uid}-e`} name="entityLabel" required maxLength={200} className="field" />
        </div>
      </div>
      <div>
        <label className="label" htmlFor={`${uid}-v`}>
          Statement, in your words
        </label>
        <textarea id={`${uid}-v`} name="valueText" required maxLength={2000} rows={2} className="field" />
      </div>
      <p className="text-xs text-muted">
        It is added as a proposal linked to this line. You confirm it in the evidence vault.
      </p>
      {error && <InlineError>{error}</InlineError>}
      <div className="flex gap-2">
        <button type="submit" className="btn btn-outline btn-sm" disabled={busy}>
          {busy && <LoaderCircle size={14} className="animate-spin" aria-hidden />} Propose fact
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

// ───────────────────────────── saved ─────────────────────────────

function SavedView({
  candidateId,
  view,
  canWrite,
  reload,
  setError,
  setNotice,
}: {
  candidateId: string;
  view: SessionView;
  canWrite: boolean;
  reload: () => Promise<void>;
  setError: (s: string | null) => void;
  setNotice: (s: string | null) => void;
}) {
  const id = view.session.id;
  const ex = view.session.extraction;
  const [busy, setBusy] = useState<string | null>(null);

  async function act(label: string, fn: () => Promise<unknown>, done: string) {
    setBusy(label);
    setError(null);
    setNotice(null);
    try {
      await fn();
      setNotice(done);
      await reload();
    } catch (e) {
      setError(errText(e, 'That did not work.'));
      await reload();
    } finally {
      setBusy(null);
    }
  }
  const run = async (label: string, fn: () => Promise<unknown>, done?: string) =>
    act(label, fn, done ?? 'Done.');

  return (
    <div className="mt-6 grid gap-8">
      <section aria-labelledby="facts-h" className="sheet p-4 sm:p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 id="facts-h" className="font-display text-[22px] font-semibold">
            Proposed facts
          </h3>
          <p role="status" className="text-sm">
            <span className="eyebrow mr-2">Extraction</span>
            {EXTRACTION_TEXT[ex.state]}
            {(ex.state === 'queued' || ex.state === 'running' || ex.state === 'awaiting_agent') && (
              <LoaderCircle size={14} className="ml-1.5 inline animate-spin" aria-hidden />
            )}
          </p>
        </div>
        {ex.message && <p className="mt-2 text-sm text-muted">{ex.message}</p>}
        {ex.state === 'done' && (
          <p className="mt-2 text-sm text-muted">
            {ex.proposed ?? 0} new, {ex.linked ?? 0} already known
            {ex.skippedSensitive
              ? `, ${ex.skippedSensitive} sensitive topic${ex.skippedSensitive === 1 ? '' : 's'} left out on purpose`
              : ''}
            {ex.dropped
              ? `, ${ex.dropped} suggestion${ex.dropped === 1 ? '' : 's'} discarded because the transcript did not support them`
              : ''}
            .
          </p>
        )}
        {view.claims.length === 0 ? (
          <p className="mt-3 text-sm text-muted">
            No facts linked to this interview yet.{' '}
            {canWrite && 'Use “Create a fact from this line” below to propose one yourself.'}
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-line border-y hairline">
            {view.claims.map((c) => (
              <li key={c.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="eyebrow">
                    {PREDICATE_LABEL[c.predicate] ?? 'Observation'} · {c.entityLabel}
                  </p>
                  <p className="break-words text-sm">{c.valueText}</p>
                </div>
                <span
                  className={`stamp ${c.assertionStatus === 'confirmed' ? 'stamp-success' : c.assertionStatus === 'rejected' ? 'stamp-danger' : 'stamp-copper'}`}
                >
                  {c.assertionStatus === 'proposed' ? 'To confirm' : c.assertionStatus}
                </span>
                <Link
                  href={`/candidates/${candidateId}/evidence?claim=${c.id}`}
                  className="btn btn-outline btn-sm"
                >
                  {c.assertionStatus === 'proposed' ? 'Review and confirm' : 'Open in vault'}
                </Link>
              </li>
            ))}
          </ul>
        )}
        {canWrite && (
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-outline btn-sm"
              disabled={
                busy !== null ||
                ex.state === 'queued' ||
                ex.state === 'running' ||
                ex.state === 'awaiting_agent'
              }
              onClick={() =>
                void act(
                  'extract',
                  () => api(`/spoken-interviews/${id}/extract`, { body: {} }),
                  'Extraction queued. It never confirms anything.',
                )
              }
            >
              {busy === 'extract' && <LoaderCircle size={14} className="animate-spin" aria-hidden />}{' '}
              {ex.state === 'none' || ex.state === 'unavailable'
                ? 'Propose facts with AI'
                : 'Run extraction again'}
            </button>
            <Link href={`/candidates/${candidateId}/evidence`} className="btn btn-ghost btn-sm">
              Open the evidence vault
            </Link>
          </div>
        )}
      </section>

      <SegmentList view={view} canWrite={canWrite} editable={false} run={run} reload={reload} id={id} />

      {canWrite && (
        <section aria-labelledby="audio-keep-h" className="sheet p-4">
          <h3 id="audio-keep-h" className="font-display text-[19px] font-semibold">
            Audio
          </h3>
          {view.audio.length === 0 ? (
            <p className="mt-1 text-sm text-muted">No audio is stored for this interview.</p>
          ) : (
            <>
              <p className="mt-1 text-sm text-muted">
                {view.audio.length} audio part{view.audio.length === 1 ? ' is' : 's are'} stored in this
                workspace. You can delete the audio and keep the transcript.
              </p>
              <button
                type="button"
                className="btn btn-danger btn-sm mt-3"
                disabled={busy !== null}
                onClick={() => {
                  if (!window.confirm('Delete the stored audio? The transcript and facts stay.')) return;
                  void act(
                    'purge',
                    () => api(`/spoken-interviews/${id}/purge-audio`, { body: {} }),
                    'Audio deleted.',
                  );
                }}
              >
                <Trash2 size={14} aria-hidden /> Delete audio, keep transcript
              </button>
            </>
          )}
        </section>
      )}
    </div>
  );
}
