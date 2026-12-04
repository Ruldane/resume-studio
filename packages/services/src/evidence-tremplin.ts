import { redactSecrets } from '@resume-studio/security';
import {
  type ClaimDraft,
  EXTRACTOR_NAME,
  EXTRACTOR_VERSION,
  type Extraction,
  MAX_SNAPSHOT_CHARS,
  normalizeText,
  type SpanDraft,
  slugKey,
} from './evidence-extract';

/**
 * Reads the user's own Tremplin learning record (what `skill_transfer_list_proofs` returns) into an evidence snapshot
 * and a deterministic extraction. Honesty rules:
 *  - `cv` rows are skipped: they were derived from the resume itself, so counting them back is circular.
 *  - A programme is learning in progress, never mastery: its claim says "currently following", not "knows".
 *  - Labels and skill names are kept verbatim (often French); nothing is translated or invented.
 *  - Every claim is PROPOSED by the evidence service; this module only reads and words facts.
 * The Tremplin payload is untrusted data: every string is normalised, secret-redacted and length-capped.
 */

export const TREMPLIN_SOURCE_KIND = 'tremplin_learning';

export interface TremplinItemCounts {
  quiz: number;
  study: number;
  program: number;
  skippedCv: number;
  /** Rows of a kind this version does not know, and malformed rows. */
  skippedOther: number;
}

export interface TremplinRead {
  text: string;
  extraction: Extraction;
  items: TremplinItemCounts;
  /** True when there is nothing to import (no quiz, study or programme row). */
  empty: boolean;
}

interface Row {
  kind: 'quiz' | 'study' | 'program';
  label: string;
  skill: string;
  date: string | null;
}

const MAX_LABEL = 240;
const MAX_SKILL = 80;
const MAX_PER_KIND = 200;
const MAX_PROGRAMMES = 80;
const MAX_PROGRAMME_SKILLS_IN_LINE = 40;
export const MAX_PROGRAMME_SKILLS_IN_CLAIM = 12;
const TEXT_BUDGET = MAX_SNAPSHOT_CHARS - 4_000;

const clean = (v: unknown, max: number): string => {
  if (typeof v !== 'string') return '';
  const t = normalizeText(redactSecrets(v)).replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};

/** `YYYY-MM-DD` of an ISO timestamp or date, or null. Uses the date part as given (no timezone shifting). */
export function proofDate(at: unknown): string | null {
  if (typeof at === 'string') {
    const m = /^(\d{4}-\d{2}-\d{2})/.exec(at.trim());
    if (m) return m[1]!;
    const t = Date.parse(at);
    return Number.isNaN(t) ? null : new Date(t).toISOString().slice(0, 10);
  }
  if (typeof at === 'number' && Number.isFinite(at)) {
    const d = new Date(at > 1e12 ? at : at * 1000);
    return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
  }
  return null;
}

/** Percentage written in a quiz label ("92 %", "92%"), 0-100, or null. */
export function parseScorePercent(label: string): number | null {
  const m = /(\d{1,3}(?:[.,]\d+)?)\s*%/.exec(label);
  if (!m) return null;
  const n = Number(m[1]!.replace(',', '.'));
  return Number.isFinite(n) && n >= 0 && n <= 100 ? Math.round(n * 10) / 10 : null;
}

const sortRows = (a: Row, b: Row) =>
  (a.date ?? '').localeCompare(b.date ?? '') ||
  a.label.localeCompare(b.label) ||
  a.skill.localeCompare(b.skill);

export function readTremplinLearning(proofs: unknown, opts: { now?: Date } = {}): TremplinRead {
  const items: TremplinItemCounts = { quiz: 0, study: 0, program: 0, skippedCv: 0, skippedOther: 0 };
  const list = Array.isArray(proofs) ? proofs : [];
  const seen = new Set<string>();
  const quiz: Row[] = [];
  const study: Row[] = [];
  const programRows: Row[] = [];
  for (const raw of list) {
    const p = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const kind = typeof p.kind === 'string' ? p.kind.toLowerCase() : '';
    if (kind === 'cv') {
      items.skippedCv++;
      continue;
    }
    if (kind !== 'quiz' && kind !== 'study' && kind !== 'program') {
      items.skippedOther++;
      continue;
    }
    const label = clean(p.label, MAX_LABEL);
    const skill = clean(p.skill_name, MAX_SKILL);
    if (!label || (kind !== 'program' && !skill)) {
      items.skippedOther++;
      continue;
    }
    const row: Row = { kind, label, skill, date: proofDate(p.at) };
    const key = `${kind}|${label}|${skill}|${row.date ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    (kind === 'quiz' ? quiz : kind === 'study' ? study : programRows).push(row);
  }
  quiz.sort(sortRows);
  study.sort(sortRows);

  // One entry per programme label: the earliest date and the skills it covers.
  const byLabel = new Map<string, { label: string; date: string | null; skills: string[] }>();
  for (const r of [...programRows].sort(sortRows)) {
    const g = byLabel.get(r.label) ?? { label: r.label, date: null, skills: [] };
    if (r.date && (!g.date || r.date < g.date)) g.date = r.date;
    if (r.skill && !g.skills.some((s) => s.toLowerCase() === r.skill.toLowerCase())) g.skills.push(r.skill);
    byLabel.set(r.label, g);
  }
  const programmes = [...byLabel.values()].sort(
    (a, b) => (a.date ?? '').localeCompare(b.date ?? '') || a.label.localeCompare(b.label),
  );
  for (const g of programmes) g.skills.sort((a, b) => a.localeCompare(b));

  const day = (opts.now ?? new Date()).toISOString().slice(0, 10);
  let text = '';
  let lineNo = 0;
  const spans: SpanDraft[] = [];
  const claims: ClaimDraft[] = [];
  const push = (line: string) => {
    text += `${line}\n`;
    lineNo++;
  };
  /** Appends `- <body>` and returns the span index covering the body, or null when the snapshot is full. */
  const item = (body: string): number | null => {
    if (text.length + body.length + 3 > TEXT_BUDGET) return null;
    const start = text.length + 2;
    push(`- ${body}`);
    spans.push({ start, end: start + body.length, lineStart: lineNo, lineEnd: lineNo });
    return spans.length - 1;
  };
  const on = (d: string | null) => (d ? ` on ${d}` : '');
  const base = {
    predicate: 'other',
    verification: 'document_supported' as const,
    precision: 'exact' as const,
  };
  const unconfirmed = { proficiency: 'unconfirmed', needsConfirmation: ['skill level'] };
  let omitted = 0;

  push(`Tremplin learning record (imported ${day})`);
  push("Source: the candidate's own Tremplin account (learning and assessment record).");

  if (quiz.length) {
    push('');
    push('Assessments:');
    for (const r of quiz.slice(0, MAX_PER_KIND)) {
      const span = item(`${r.label} | skill: ${r.skill}${r.date ? ` | ${r.date}` : ''}`);
      if (span === null) {
        omitted++;
        continue;
      }
      const score = parseScorePercent(r.label);
      claims.push({
        ...base,
        entityKey: `tremplin:quiz:${slugKey(r.skill)}:${slugKey(r.label)}`,
        entityLabel: r.skill,
        value: {
          kind: 'tremplin_assessment',
          label: r.label,
          skill: r.skill,
          score,
          date: r.date,
          ...unconfirmed,
        },
        valueText: `Completed the Tremplin assessment "${r.label}" for the skill "${r.skill}"${
          score !== null ? ` with a score of ${score}%` : ''
        }${on(r.date)}.`,
        confidenceHint: 50,
        span,
      });
      items.quiz++;
    }
    omitted += Math.max(0, quiz.length - MAX_PER_KIND);
  }

  if (study.length) {
    push('');
    push('Guided study sessions:');
    for (const r of study.slice(0, MAX_PER_KIND)) {
      const span = item(`${r.label} | skill: ${r.skill}${r.date ? ` | ${r.date}` : ''}`);
      if (span === null) {
        omitted++;
        continue;
      }
      claims.push({
        ...base,
        entityKey: `tremplin:study:${slugKey(r.skill)}:${slugKey(r.label)}`,
        entityLabel: r.skill,
        value: {
          kind: 'tremplin_study_session',
          label: r.label,
          skill: r.skill,
          date: r.date,
          ...unconfirmed,
        },
        valueText: `Completed the guided study session "${r.label}" (skill: "${r.skill}") in Tremplin${on(r.date)}.`,
        confidenceHint: 45,
        span,
      });
      items.study++;
    }
    omitted += Math.max(0, study.length - MAX_PER_KIND);
  }

  if (programmes.length) {
    push('');
    push('Learning programmes:');
    for (const g of programmes.slice(0, MAX_PROGRAMMES)) {
      const inLine = g.skills.slice(0, MAX_PROGRAMME_SKILLS_IN_LINE);
      const span = item(
        `${g.label}${g.date ? ` | started ${g.date}` : ''}${inLine.length ? ` | skills: ${inLine.join('; ')}` : ''}`,
      );
      if (span === null) {
        omitted++;
        continue;
      }
      const shown = g.skills.slice(0, MAX_PROGRAMME_SKILLS_IN_CLAIM);
      const more = g.skills.length - shown.length;
      const covering = shown.length
        ? `, covering: ${shown.join(', ')}${more > 0 ? `, and ${more} more` : ''}`
        : '';
      claims.push({
        ...base,
        precision: 'unknown',
        entityKey: `tremplin:program:${slugKey(g.label)}`,
        entityLabel: g.label,
        value: {
          kind: 'tremplin_programme',
          label: g.label,
          started: g.date,
          skills: g.skills.slice(0, 60),
          status: 'learning_in_progress',
          ...unconfirmed,
        },
        valueText: `Currently following the Tremplin learning programme "${g.label}"${
          g.date ? ` (started ${g.date})` : ''
        }${covering}.`,
        confidenceHint: 35,
        span,
      });
      items.program++;
    }
    omitted += Math.max(0, programmes.length - MAX_PROGRAMMES);
  }
  if (omitted > 0) {
    push('');
    push(`(${omitted} more rows were not included in this snapshot.)`);
  }

  return {
    text,
    extraction: {
      method: 'heuristic',
      extractor: `${EXTRACTOR_NAME}-tremplin`,
      extractorVersion: EXTRACTOR_VERSION,
      spans,
      claims,
    },
    items,
    empty: claims.length === 0,
  };
}
