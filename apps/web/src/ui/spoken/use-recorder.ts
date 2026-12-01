'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

export type RecorderState = 'idle' | 'requesting' | 'recording' | 'stopping' | 'error';

export interface RecordedPart {
  blob: Blob;
  durationMs: number;
  offsetMs: number;
}

/** True when the browser can record audio at all (secure context, getUserMedia and MediaRecorder). */
export function canRecordAudio(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof MediaRecorder !== 'undefined' &&
    !!navigator.mediaDevices?.getUserMedia
  );
}

function pickMime(): string | undefined {
  for (const m of ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']) {
    if (MediaRecorder.isTypeSupported(m)) return m;
  }
  return undefined;
}

/**
 * Records from the microphone as a series of standalone parts (default one per minute), so a long interview is
 * uploaded and transcribed as it goes and a crash loses at most one part. Parts are handed to `onPart` strictly in
 * order. Nothing leaves the browser except through that callback.
 */
export function useRecorder(onPart: (part: RecordedPart) => Promise<void>, partMs = 60_000) {
  const [state, setState] = useState<RecorderState>('idle');
  const [elapsedMs, setElapsedMs] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(0);
  const [partsSent, setPartsSent] = useState(0);

  const streamRef = useRef<MediaStream | null>(null);
  const recRef = useRef<MediaRecorder | null>(null);
  const activeRef = useRef(false);
  const startedAt = useRef(0);
  const partStart = useRef(0);
  const rotateTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tick = useRef<ReturnType<typeof setInterval> | null>(null);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const onPartRef = useRef(onPart);
  onPartRef.current = onPart;

  const release = useCallback(() => {
    if (rotateTimer.current) clearTimeout(rotateTimer.current);
    if (tick.current) clearInterval(tick.current);
    rotateTimer.current = null;
    tick.current = null;
    for (const t of streamRef.current?.getTracks() ?? []) t.stop();
    streamRef.current = null;
    recRef.current = null;
  }, []);

  const startPart = useCallback(() => {
    const stream = streamRef.current;
    if (!stream) return;
    const mime = pickMime();
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks: Blob[] = [];
    const begun = performance.now();
    const offsetMs = Math.max(0, Math.round(begun - startedAt.current));
    partStart.current = begun;
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    rec.onstop = () => {
      const durationMs = Math.round(performance.now() - begun);
      const blob = new Blob(chunks, { type: rec.mimeType || mime || 'audio/webm' });
      if (blob.size > 0) {
        setUploading((n) => n + 1);
        chain.current = chain.current
          .then(() => onPartRef.current({ blob, durationMs, offsetMs }))
          .then(() => setPartsSent((n) => n + 1))
          .catch((e: unknown) =>
            setError(e instanceof Error ? e.message : 'A recorded part could not be uploaded.'),
          )
          .finally(() => setUploading((n) => n - 1));
      }
      if (activeRef.current) startPart();
      else {
        release();
        setState('idle');
      }
    };
    recRef.current = rec;
    rec.start();
    rotateTimer.current = setTimeout(() => {
      if (activeRef.current && rec.state === 'recording') rec.stop();
    }, partMs);
  }, [partMs, release]);

  const start = useCallback(async () => {
    if (!canRecordAudio()) {
      setState('error');
      setError('This browser cannot record audio here. Upload a file or paste the transcript instead.');
      return;
    }
    setError(null);
    setState('requesting');
    try {
      streamRef.current = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setState('error');
      setError(
        'Microphone access was not allowed. You can upload an audio file or paste the transcript instead.',
      );
      return;
    }
    activeRef.current = true;
    startedAt.current = performance.now();
    setElapsedMs(0);
    setPartsSent(0);
    setState('recording');
    tick.current = setInterval(() => setElapsedMs(Math.round(performance.now() - startedAt.current)), 250);
    startPart();
  }, [startPart]);

  const stop = useCallback(() => {
    if (!activeRef.current) return;
    activeRef.current = false;
    setState('stopping');
    if (rotateTimer.current) clearTimeout(rotateTimer.current);
    const rec = recRef.current;
    if (rec && rec.state !== 'inactive') rec.stop();
    else {
      release();
      setState('idle');
    }
  }, [release]);

  useEffect(
    () => () => {
      activeRef.current = false;
      const rec = recRef.current;
      if (rec && rec.state !== 'inactive') {
        rec.onstop = null;
        rec.stop();
      }
      release();
    },
    [release],
  );

  return { state, elapsedMs, error, uploading, partsSent, start, stop, clearError: () => setError(null) };
}
