import { DomainError } from '@resume-studio/domain';
import { MAX_AUDIO_BYTES } from '@resume-studio/services';
import { readFormCapped, route } from '@/server/api';

/**
 * Multipart: `file` (webm/ogg/mp3/m4a/wav/flac, 25 MB max), `origin` (recording | upload), optional `durationMs`
 * and `offsetMs`. Rate limited (`transcription`); queues background transcription. 503 when no transcriber is set.
 */
export const POST = route(async ({ req, actor, services, params }) => {
  const type = req.headers.get('content-type') ?? '';
  if (!type.startsWith('multipart/form-data'))
    throw new DomainError('unsupported_media_type', 'Send the audio as multipart form data.');
  const cap = MAX_AUDIO_BYTES + 256 * 1024;
  if (Number(req.headers.get('content-length') ?? '0') > cap)
    throw new DomainError('payload_too_large', 'Audio files can be at most 25 MB.');
  const form = await readFormCapped(req, cap);
  const file = form.get('file');
  if (!(file instanceof File)) throw new DomainError('bad_request', 'Choose an audio file.');
  if (file.size > MAX_AUDIO_BYTES)
    throw new DomainError('payload_too_large', 'Audio files can be at most 25 MB.');
  const num = (k: string) => {
    const v = form.get(k);
    return typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))
      ? Math.round(Number(v))
      : undefined;
  };
  const origin = form.get('origin') === 'recording' ? 'recording' : 'upload';
  return services.voice.addAudio(
    actor,
    params.id!,
    { bytes: new Uint8Array(await file.arrayBuffer()), mimeType: file.type },
    { origin, durationMs: num('durationMs'), offsetMs: num('offsetMs') },
  );
});
