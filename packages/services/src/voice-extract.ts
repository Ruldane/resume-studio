/**
 * Pure helpers for the spoken career interview: transcript segmentation, audio validation and the deterministic
 * gates between a model's proposed facts and the claims that are stored. Nothing here touches a database or a
 * provider. The model only proposes; a fact survives only when its quote and numbers are found in the cited segments
 * and its topic is not a sensitive personal one. Survivors are stored as PROPOSED claims, never confirmed.
 */
import { SPOKEN_FACT_PREDICATES, type SpokenFactsOutput } from '@resume-studio/ai';
import { DomainError } from '@resume-studio/domain';
import { classifyQuestionHeuristic } from '@resume-studio/intelligence';
import { redactSecrets } from '@resume-studio/security';
import { normalizeText, slugKey } from './evidence-extract';

export const VOICE_CONSENT_VERSION = 'voice-consent/1';
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
export const MAX_AUDIO_PARTS = 200;
export const MAX_SESSION_AUDIO_BYTES = 200 * 1024 * 1024;
export const MAX_SEGMENTS_PER_SESSION = 5_000;
export const MAX_SEGMENT_CHARS = 1_200;
export const MAX_FACTS_KEPT = 40;

// ───────────────────────────── audio validation ─────────────────────────────

export const AUDIO_TYPES = {
  'audio/webm': { ext: 'webm', label: 'WebM' },
  'audio/ogg': { ext: 'ogg', label: 'Ogg' },
  'audio/mpeg': { ext: 'mp3', label: 'MP3' },
  'audio/mp4': { ext: 'm4a', label: 'MP4 audio' },
  'audio/x-m4a': { ext: 'm4a', label: 'M4A' },
  'audio/wav': { ext: 'wav', label: 'WAV' },
  'audio/x-wav': { ext: 'wav', label: 'WAV' },
  'audio/flac': { ext: 'flac', label: 'FLAC' },
} as const;
export type AudioMime = keyof typeof AUDIO_TYPES;

/** `audio/webm;codecs=opus` becomes `audio/webm`; aliases fold to the canonical type. */
export function canonicalAudioMime(raw: string): AudioMime | null {
  const base = raw.split(';')[0]?.trim().toLowerCase() ?? '';
  const alias: Record<string, AudioMime> = {
    'audio/x-wav': 'audio/wav',
    'audio/wave': 'audio/wav',
    'audio/mp3': 'audio/mpeg',
    'audio/x-flac': 'audio/flac',
    'audio/m4a': 'audio/x-m4a',
    'audio/aac': 'audio/mp4',
  };
  const m = alias[base] ?? base;
  return Object.hasOwn(AUDIO_TYPES, m) ? (m as AudioMime) : null;
}

const ascii = (b: Uint8Array, from: number, len: number) => String.fromCharCode(...b.slice(from, from + len));

/** The claimed type must match the file's magic bytes; a renamed executable or text file is refused. */
export function sniffAudio(bytes: Uint8Array): 'webm' | 'ogg' | 'mp3' | 'mp4' | 'wav' | 'flac' | null {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return 'webm';
  if (ascii(bytes, 0, 4) === 'OggS') return 'ogg';
  if (ascii(bytes, 0, 4) === 'fLaC') return 'flac';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WAVE') return 'wav';
  if (ascii(bytes, 4, 4) === 'ftyp') return 'mp4';
  if (ascii(bytes, 0, 3) === 'ID3') return 'mp3';
  if (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0) return 'mp3';
  return null;
}

const FAMILY: Record<AudioMime, ReturnType<typeof sniffAudio>> = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'mp4',
  'audio/x-m4a': 'mp4',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/flac': 'flac',
};

export function validateAudio(bytes: Uint8Array, claimedMime: string): { mime: AudioMime; ext: string } {
  if (bytes.byteLength === 0) throw new DomainError('bad_request', 'The audio file is empty.');
  if (bytes.byteLength > MAX_AUDIO_BYTES)
    throw new DomainError('payload_too_large', 'Audio files can be at most 25 MB. Record in shorter parts.');
  const mime = canonicalAudioMime(claimedMime);
  if (!mime)
    throw new DomainError('unsupported_media_type', 'Use a WebM, Ogg, MP3, M4A, WAV or FLAC audio file.');
  if (sniffAudio(bytes) !== FAMILY[mime])
    throw new DomainError('unsupported_media_type', 'The file content does not match an audio format.');
  return { mime, ext: AUDIO_TYPES[mime].ext };
}

// ───────────────────────────── text segmentation ─────────────────────────────

/** One line of clean text: control characters out, secrets redacted, whitespace collapsed. */
export function cleanSegmentText(raw: string): string {
  return redactSecrets(normalizeText(raw)).replace(/\s+/g, ' ').trim();
}

/** Splits at sentence ends (or spaces) so no piece exceeds `max` characters. */
export function splitLong(text: string, max = MAX_SEGMENT_CHARS): string[] {
  const t = text.trim();
  if (t.length <= max) return t ? [t] : [];
  const out: string[] = [];
  let rest = t;
  while (rest.length > max) {
    const window = rest.slice(0, max);
    let cut = Math.max(window.lastIndexOf('. '), window.lastIndexOf('? '), window.lastIndexOf('! '));
    cut = cut > max * 0.4 ? cut + 1 : window.lastIndexOf(' ');
    if (cut <= 0) cut = max;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

/** A pasted transcript becomes one segment per paragraph (blank-line separated, or per line when no blanks). */
export function splitTranscript(text: string): string[] {
  const norm = text.replace(/\r\n?/g, '\n');
  const paragraphs = /\n\s*\n/.test(norm) ? norm.split(/\n\s*\n/) : norm.split('\n');
  return paragraphs.flatMap((p) => splitLong(p.replace(/\s+/g, ' ').trim()));
}

export const formatClock = (ms: number) => {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const mm = String(m).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};

// ───────────────────────────── fact gates ─────────────────────────────

const NUMBER_WORDS: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
  hundred: 100,
  un: 1,
  une: 1,
  deux: 2,
  trois: 3,
  quatre: 4,
  cinq: 5,
  sept: 7,
  huit: 8,
  neuf: 9,
  dix: 10,
  onze: 11,
  douze: 12,
  treize: 13,
  quatorze: 14,
  quinze: 15,
  seize: 16,
  vingt: 20,
  trente: 30,
  quarante: 40,
  cinquante: 50,
  soixante: 60,
  cent: 100,
};

const strip = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Digit tokens (separator variants included) and spelled-out small numbers found in a text. */
export function numbersIn(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/\d[\d.,]*\d|\d/g)) {
    out.add(m[0]);
    out.add(m[0].replace(/[.,]/g, ''));
  }
  for (const w of strip(text).split(/[^a-z]+/)) {
    const n = NUMBER_WORDS[w];
    if (n !== undefined) out.add(String(n));
  }
  return out;
}

/** Numbers the fact states that the cited segments do not. Empty means every number is grounded. */
export function ungroundedNumbers(factText: string, citedText: string): string[] {
  const cited = numbersIn(citedText);
  const bad: string[] = [];
  for (const m of factText.matchAll(/\d[\d.,]*\d|\d/g)) {
    const raw = m[0];
    if (!cited.has(raw) && !cited.has(raw.replace(/[.,]/g, ''))) bad.push(raw);
  }
  return bad;
}

const matchForm = (s: string) =>
  strip(s)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** True when `quote` appears in `text` ignoring case, accents, punctuation and spacing. */
export function quoteInText(quote: string, text: string): boolean {
  const q = matchForm(quote);
  return q.length >= 3 && matchForm(text).includes(q);
}

const SENSITIVE_EXTRA =
  /\b(health|illness|medical|diagnos\w*|sick leave|burn-?out|therapy|divorc\w*|pregnan\w*|santé|maladie|handicap|enceinte|salaire|prétentions|titre de séjour|permis de travail|nationalité|religion|orientation sexuelle)\b/i;

/** Personal topics that are never extracted automatically (work authorization, salary, demographics, health). */
export function isSensitiveFact(text: string): boolean {
  const t = classifyQuestionHeuristic(text).type;
  return t === 'demographic' || t === 'work_authorization' || t === 'salary' || t === 'availability'
    ? true
    : SENSITIVE_EXTRA.test(text);
}

export type DropReason = 'unknown_segment' | 'quote_not_found' | 'ungrounded_number' | 'bad_predicate';

export interface SegmentForExtraction {
  /** 1-based ordinal shown to the model. */
  n: number;
  id: string;
  spanId: string;
  text: string;
}

export interface KeptFact {
  predicate: string;
  entityLabel: string;
  entityKey: string;
  valueText: string;
  confidence: number;
  segmentIds: string[];
  spanIds: string[];
  quote: string;
}

export interface FactGateResult {
  kept: KeptFact[];
  skippedSensitive: number;
  dropped: Array<{ reason: DropReason; valueText: string }>;
}

const KEY_PREFIX: Record<string, string> = {
  held_title: 'exp',
  employed_at: 'exp',
  responsible_for: 'exp',
  achieved: 'exp',
  worked_on_project: 'project',
  used_skill: 'skill',
  earned_degree: 'edu',
  holds_certification: 'cert',
  speaks_language: 'lang',
  published: 'pub',
};

export const entityKeyFor = (predicate: string, label: string) =>
  `${KEY_PREFIX[predicate] ?? 'spoken'}:${slugKey(label)}`;

/**
 * Applies the host gates to a model's proposals. Order matters for reporting only: sensitive topics are counted
 * separately and never stored; everything else that fails a check is dropped with its reason.
 */
export function gateFacts(
  output: SpokenFactsOutput,
  segments: readonly SegmentForExtraction[],
): FactGateResult {
  const byN = new Map(segments.map((s) => [s.n, s]));
  const kept: KeptFact[] = [];
  const dropped: FactGateResult['dropped'] = [];
  let skippedSensitive = 0;
  const seen = new Set<string>();
  for (const f of output.facts) {
    if (!(SPOKEN_FACT_PREDICATES as readonly string[]).includes(f.predicate)) {
      dropped.push({ reason: 'bad_predicate', valueText: f.valueText });
      continue;
    }
    const cited = [...new Set(f.segments)].map((n) => byN.get(n));
    if (cited.length === 0 || cited.some((c) => !c)) {
      dropped.push({ reason: 'unknown_segment', valueText: f.valueText });
      continue;
    }
    const segs = cited as SegmentForExtraction[];
    const citedText = segs.map((s) => s.text).join(' ');
    if (isSensitiveFact(`${f.entityLabel} ${f.valueText} ${f.quote}`)) {
      skippedSensitive++;
      continue;
    }
    if (!segs.some((s) => quoteInText(f.quote, s.text))) {
      dropped.push({ reason: 'quote_not_found', valueText: f.valueText });
      continue;
    }
    if (ungroundedNumbers(`${f.entityLabel} ${f.valueText}`, citedText).length > 0) {
      dropped.push({ reason: 'ungrounded_number', valueText: f.valueText });
      continue;
    }
    const valueText = f.valueText.replace(/\s+/g, ' ').trim();
    const entityLabel = f.entityLabel.replace(/\s+/g, ' ').trim();
    const dedupe = `${f.predicate}|${slugKey(entityLabel)}|${valueText.toLowerCase()}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    if (kept.length >= MAX_FACTS_KEPT) break;
    kept.push({
      predicate: f.predicate,
      entityLabel,
      entityKey: entityKeyFor(f.predicate, entityLabel),
      valueText,
      confidence: Math.round(Math.min(100, Math.max(0, f.confidence))),
      segmentIds: segs.map((s) => s.id),
      spanIds: segs.map((s) => s.spanId),
      quote: f.quote,
    });
  }
  return { kept, skippedSensitive, dropped };
}

/** Numbered transcript lines for the prompt. */
export function numberedTranscript(segments: readonly SegmentForExtraction[]): string {
  return segments.map((s) => `[${s.n}] ${s.text}`).join('\n');
}

/** Batches keep each model call bounded; ordinals stay global so citations map back unambiguously. */
export function batchSegments(
  segments: readonly SegmentForExtraction[],
  maxChars = 24_000,
): SegmentForExtraction[][] {
  const out: SegmentForExtraction[][] = [];
  let cur: SegmentForExtraction[] = [];
  let size = 0;
  for (const s of segments) {
    const len = s.text.length + 8;
    if (cur.length > 0 && size + len > maxChars) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(s);
    size += len;
  }
  if (cur.length > 0) out.push(cur);
  return out;
}
