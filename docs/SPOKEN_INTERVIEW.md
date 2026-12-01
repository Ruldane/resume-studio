# Spoken career interview

The candidate talks about their career out loud (or types it). The app turns it into **source evidence** and
**proposed claims**; the candidate confirms each one in the evidence vault. Nothing spoken ever reaches a resume
without that confirmation. Entry point: candidate atlas, "Spoken interview" (`/candidates/{id}/spoken`).

## How it works

1. **Consent.** Before anything is recorded or stored the user reads what happens (where audio goes, that the
   transcript becomes evidence, which topics are never extracted) and ticks the consent box. The session stores
   `consent_at` and `consent_version`. `POST /api/v1/candidates/{id}/spoken-interviews` without `consent: true`
   returns 403, and a non-local transcriber needs a second explicit acknowledgement.
2. **Capture** (any mix, per session): browser recording in one-minute parts (`MediaRecorder`, WebM/Opus where the
   browser supports it), an uploaded audio file (WebM, Ogg, MP3, M4A, WAV, FLAC; 25 MB each, magic bytes checked), or a
   typed/pasted transcript. The transcript path needs no transcriber and no model and is always available.
3. **Transcription** runs in the worker through the durable task queue (`voice.transcribe`, lease + heartbeat, safe to
   retry). It needs the worker process (`pnpm dev` starts it; Compose has a `worker` service). A failed part shows its
   reason and can be retried; saving without it needs an explicit acknowledgement.
4. **Review.** Segments (with timestamps) can be corrected or deleted until the interview is saved.
5. **Save as evidence.** One source (`kind: spoken_interview`) is created with a snapshot of the cleaned text (secrets
   redacted) and **one source span per segment** (offsets into the snapshot, timestamps in the span path). The source
   is then immutable, like every other imported source.
6. **Fact extraction** (`voice.extract`, background). If a model provider is configured, enabled and has data
   sharing turned on, the numbered transcript text (never the audio) is sent to it. The model only *proposes*. The host
   keeps a fact only if its quote appears in the cited segments, every number it states appears there (digits or
   spelled-out numbers, English and French), and the topic is not sensitive (work authorization, salary, availability,
   demographics, health are skipped and counted). Kept facts become `proposed` claims with verification
   `candidate_attested`, linked to their spans, deduplicated against existing claims (a rejected claim is not
   reopened). Without a usable model, extraction is reported as unavailable, the transcript is still saved, and the user
   can create a proposed claim from any segment by hand.

## Speech-to-text setup (optional)

The transcriber adapter is independent from the AI providers. It is configured only from the environment:

| Variable | Meaning |
|---|---|
| `TRANSCRIBER_URL` | Base URL of an OpenAI-compatible server (`http://127.0.0.1:8000`, `.../v1`, or the full `.../v1/audio/transcriptions`). Empty = no transcriber (typed/pasted transcripts only). |
| `TRANSCRIBER_MODEL` | Model name sent to the server. Not hardcoded; many local servers ignore it. |
| `TRANSCRIBER_ALLOW_REMOTE` | `false` by default. The host must resolve **only** to loopback or private-network addresses (checked on every call; public, link-local and metadata addresses are refused). Set `true` only if you accept sending audio to a remote service. |
| `TRANSCRIBER_TIMEOUT_MS` | Per-request timeout (default 10 minutes). |

The server must answer `POST /v1/audio/transcriptions` (multipart: `file`, `model`, `language`,
`response_format=verbose_json`) with `{ text, segments: [{ start, end, text }] }` (seconds). Redirects are never followed
and no credentials or cookies are sent. Use a local open-source Whisper server such as faster-whisper-server or the
whisper.cpp server; this project does not bundle, download or run one.

### Docker Compose

`docker-compose.yml` contains a **commented-out** `transcriber` service. No transcriber image is pulled or started by
default. Before enabling it: choose an image, audit it (source, license, how and when it downloads models, outbound
network access), pin it by digest, uncomment the service and the `whisper-models` volume, set
`TRANSCRIBER_URL=http://transcriber:8000` in `.env`, and start with `docker compose --profile app --profile transcriber up`.
The service name resolves to a private address on the Compose network, which the local-only check accepts.

## Privacy and data handling

- Audio is stored in object storage under `ws/{workspace}/cand/{candidate}/voice/{session}/`; the audio, transcript
  segments and session rows carry `candidate_id` with composite foreign keys, are registered in `CANDIDATE_OWNED_TABLES`,
  and are included in the candidate export (JSON tables; recordings as `files/voice/*` in the ZIP). Permanent candidate
  deletion removes the rows, the audio objects and queued voice tasks.
- "Delete audio, keep transcript" removes the recordings of a saved interview; "Discard interview" removes an unsaved one.
- Roles: viewers can read, owners and editors can write; another candidate's interview is `not_found`.
- Rate limit: `transcription` policy on audio upload and retry; extraction requests use `model_work`.

## API

| Method and path | Purpose |
|---|---|
| `GET /api/v1/candidates/{id}/spoken-interviews` | interviews plus capabilities (transcriber, extraction availability, limits) |
| `POST /api/v1/candidates/{id}/spoken-interviews` | `{ language: "en"\|"fr", consent: true, title?, acknowledgeRemote? }` |
| `GET` / `DELETE /api/v1/spoken-interviews/{id}` | view (audio parts, segments, linked claims) / discard an unsaved interview |
| `POST .../{id}/audio` | multipart `file`, `origin`, `durationMs?`, `offsetMs?`; 503 without a transcriber |
| `POST .../{id}/audio/{audioId}/retry` | re-queue a failed part |
| `POST .../{id}/transcript` | `{ text }` typed or pasted transcript |
| `PATCH` / `DELETE .../{id}/segments/{segmentId}` | correct or remove a segment before saving |
| `POST .../{id}/finalize` | `{ acknowledgeUntranscribed? }` save as one source with spans; queues extraction |
| `POST .../{id}/extract` | queue extraction again (never confirms anything) |
| `POST .../{id}/claims` | `{ segmentId, predicate, entityLabel, valueText }` proposed claim from a segment |
| `POST .../{id}/purge-audio` | delete stored audio, keep transcript |

## Limits and untested parts

- Browser recording, microphone permission handling and a real Whisper server are **not verified live**: automated tests
  use a fake transcriber, synthetic audio headers and a scripted model. Test with your own server before relying on it.
- Quality depends on the Whisper model and language; spoken transcripts contain errors, which is why segments are
  editable and every fact needs confirmation.
- Interviews longer than three model batches (about 70,000 characters of transcript) are only partly read by extraction.
- Extraction translates French speech into English claim text; the French quote stays attached as evidence.
