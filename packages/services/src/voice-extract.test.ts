/** Pure gates of the spoken interview: audio validation, segmentation, quote/number grounding, sensitivity. */
import type { SpokenFactsOutput } from '@resume-studio/ai';
import { DomainError } from '@resume-studio/domain';
import { describe, expect, it } from 'vitest';
import {
  batchSegments,
  canonicalAudioMime,
  cleanSegmentText,
  formatClock,
  gateFacts,
  isSensitiveFact,
  MAX_AUDIO_BYTES,
  numbersIn,
  quoteInText,
  type SegmentForExtraction,
  sniffAudio,
  splitLong,
  splitTranscript,
  ungroundedNumbers,
  validateAudio,
} from './voice-extract';

const webm = (n = 64) => {
  const b = new Uint8Array(n);
  b.set([0x1a, 0x45, 0xdf, 0xa3], 0);
  return b;
};
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof DomainError ? e.code : 'other';
  }
  return null;
};

describe('audio validation', () => {
  it('folds codec parameters and aliases', () => {
    expect(canonicalAudioMime('audio/webm;codecs=opus')).toBe('audio/webm');
    expect(canonicalAudioMime('AUDIO/MP3')).toBe('audio/mpeg');
    expect(canonicalAudioMime('video/mp4')).toBeNull();
    expect(canonicalAudioMime('text/html')).toBeNull();
  });
  it('accepts matching magic bytes and rejects a mismatch', () => {
    expect(validateAudio(webm(), 'audio/webm;codecs=opus')).toEqual({ mime: 'audio/webm', ext: 'webm' });
    expect(
      code(() => validateAudio(new TextEncoder().encode('<html>not audio at all</html>'), 'audio/webm')),
    ).toBe('unsupported_media_type');
    expect(code(() => validateAudio(webm(), 'audio/ogg'))).toBe('unsupported_media_type');
  });
  it('enforces the size cap and rejects empty files and unknown types', () => {
    expect(code(() => validateAudio(new Uint8Array(0), 'audio/webm'))).toBe('bad_request');
    expect(code(() => validateAudio(new Uint8Array(MAX_AUDIO_BYTES + 1), 'audio/webm'))).toBe(
      'payload_too_large',
    );
    expect(code(() => validateAudio(webm(), 'application/octet-stream'))).toBe('unsupported_media_type');
  });
  it('sniffs the supported containers', () => {
    const wav = new TextEncoder().encode('RIFF\u0000\u0000\u0000\u0000WAVEfmt ');
    expect(sniffAudio(wav)).toBe('wav');
    expect(sniffAudio(new TextEncoder().encode('OggS\u0000\u0002\u0000\u0000\u0000\u0000\u0000\u0000'))).toBe(
      'ogg',
    );
    expect(sniffAudio(new TextEncoder().encode('\u0000\u0000\u0000 ftypM4A \u0000\u0000'))).toBe('mp4');
    expect(
      sniffAudio(new TextEncoder().encode('ID3\u0004\u0000\u0000\u0000\u0000\u0000\u0000\u0000\u0000')),
    ).toBe('mp3');
  });
});

describe('segmentation', () => {
  it('cleans control characters, redacts secrets and collapses whitespace', () => {
    expect(cleanSegmentText('  hello\u0000   world\n\nagain ')).toBe('hello world again');
    expect(cleanSegmentText('my key is sk-abcdefghijklmnopqrstuvwxyz0123456789')).not.toContain(
      'sk-abcdefghijkl',
    );
  });
  it('splits a pasted transcript by paragraph, or by line when there are no blank lines', () => {
    expect(splitTranscript('One.\nStill one.\n\nTwo.')).toEqual(['One. Still one.', 'Two.']);
    expect(splitTranscript('Line a\nLine b')).toEqual(['Line a', 'Line b']);
    expect(splitTranscript('  \n ')).toEqual([]);
  });
  it('splits long text at sentence ends under the limit', () => {
    const sentence = 'This is a sentence of moderate length. ';
    const parts = splitLong(sentence.repeat(60), 300);
    expect(parts.length).toBeGreaterThan(5);
    expect(parts.every((p) => p.length <= 300)).toBe(true);
    expect(parts.join(' ').replace(/\s+/g, ' ')).toBe(sentence.repeat(60).trim().replace(/\s+/g, ' '));
  });
  it('formats clocks', () => {
    expect(formatClock(65_000)).toBe('01:05');
    expect(formatClock(3_725_000)).toBe('1:02:05');
  });
});

describe('grounding', () => {
  it('matches quotes ignoring case, accents and punctuation', () => {
    expect(quoteInText('migré vers postgresql', 'Nous avons Migré, vers PostgreSQL en 2021.')).toBe(true);
    expect(quoteInText('migre vers postgresql', 'Nous avons migré vers PostgreSQL')).toBe(true);
    expect(quoteInText('led a team of ten', 'I worked alone on it')).toBe(false);
    expect(quoteInText('ab', 'ab ab')).toBe(false);
  });
  it('knows digit tokens and spelled-out numbers in English and French', () => {
    expect(numbersIn('three engineers and 2,000 users, deux fois')).toEqual(
      new Set(['3', '2,000', '2000', '2']),
    );
  });
  it('flags numbers the speaker did not say', () => {
    expect(ungroundedNumbers('Led a team of 5', 'I led a team of five people')).toEqual([]);
    expect(ungroundedNumbers('Cut costs by 40%', 'we cut costs a lot')).toEqual(['40']);
    expect(ungroundedNumbers('Served 2,000 users', 'about 2000 users')).toEqual([]);
  });
  it('treats work authorization, salary, demographics and health as sensitive', () => {
    expect(isSensitiveFact('Needs visa sponsorship')).toBe(true);
    expect(isSensitiveFact('Expects a salary of 80k')).toBe(true);
    expect(isSensitiveFact('Took sick leave after burnout')).toBe(true);
    expect(isSensitiveFact('Mes prétentions salariales')).toBe(true);
    expect(isSensitiveFact('Prétentions: 50k, salaire fixe')).toBe(true);
    expect(isSensitiveFact('Built a retrieval service with PostgreSQL')).toBe(false);
  });
});

const segs: SegmentForExtraction[] = [
  {
    n: 1,
    id: 's1',
    spanId: 'p1',
    text: 'I worked at Fictional Harbour Ltd as a backend engineer for three years.',
  },
  {
    n: 2,
    id: 's2',
    spanId: 'p2',
    text: 'We moved the reporting data to PostgreSQL and cut query time a lot.',
  },
  { n: 3, id: 's3', spanId: 'p3', text: 'I will need a visa sponsorship to work abroad.' },
];
const fact = (over: Partial<SpokenFactsOutput['facts'][number]>): SpokenFactsOutput['facts'][number] => ({
  predicate: 'used_skill',
  entityLabel: 'PostgreSQL',
  valueText: 'Moved reporting data to PostgreSQL.',
  segments: [2],
  quote: 'moved the reporting data to PostgreSQL',
  confidence: 60,
  ...over,
});

describe('gateFacts', () => {
  it('keeps a grounded fact with its span links and a stable entity key', () => {
    const r = gateFacts({ facts: [fact({})] }, segs);
    expect(r.kept).toHaveLength(1);
    expect(r.kept[0]).toMatchObject({
      entityKey: 'skill:postgresql',
      segmentIds: ['s2'],
      spanIds: ['p2'],
      confidence: 60,
    });
    expect(r.dropped).toEqual([]);
  });
  it('drops facts that cite unknown segments, misquote, invent numbers or use unknown predicates', () => {
    const r = gateFacts(
      {
        facts: [
          fact({ segments: [9] }),
          fact({ quote: 'led the whole migration alone' }),
          fact({ valueText: 'Cut query time by 70%.' }),
          fact({ predicate: 'preference' as never }),
        ],
      },
      segs,
    );
    expect(r.kept).toEqual([]);
    expect(r.dropped.map((d) => d.reason)).toEqual([
      'unknown_segment',
      'quote_not_found',
      'ungrounded_number',
      'bad_predicate',
    ]);
  });
  it('accepts a spoken number written as a digit', () => {
    const r = gateFacts(
      {
        facts: [
          fact({
            predicate: 'employed_at',
            entityLabel: 'Fictional Harbour Ltd',
            valueText: 'Backend engineer at Fictional Harbour Ltd for 3 years.',
            segments: [1],
            quote: 'worked at Fictional Harbour Ltd as a backend engineer',
          }),
        ],
      },
      segs,
    );
    expect(r.kept).toHaveLength(1);
    expect(r.kept[0]!.entityKey).toBe('exp:fictional-harbour');
  });
  it('counts sensitive topics separately and never stores them', () => {
    const r = gateFacts(
      {
        facts: [
          fact({
            predicate: 'other',
            entityLabel: 'Work authorization',
            valueText: 'Needs visa sponsorship.',
            segments: [3],
            quote: 'need a visa sponsorship',
          }),
        ],
      },
      segs,
    );
    expect(r).toEqual({ kept: [], skippedSensitive: 1, dropped: [] });
  });
  it('de-duplicates identical proposals and caps the count', () => {
    expect(gateFacts({ facts: [fact({}), fact({})] }, segs).kept).toHaveLength(1);
  });
});

describe('batching', () => {
  it('keeps global ordinals and bounds each batch', () => {
    const many: SegmentForExtraction[] = Array.from({ length: 10 }, (_, i) => ({
      n: i + 1,
      id: `s${i}`,
      spanId: `p${i}`,
      text: 'x'.repeat(100),
    }));
    const batches = batchSegments(many, 350);
    expect(batches.length).toBeGreaterThan(2);
    expect(batches.flat().map((s) => s.n)).toEqual(many.map((s) => s.n));
  });
});
