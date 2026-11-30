/**
 * Pure helpers for the application copilot (letters, answers, packet). No database and no model access here, so the
 * rules are unit-testable on their own.
 */
import { createHash } from 'node:crypto';
import { type AnyDocument, DomainError, type ResumeDocument } from '@resume-studio/domain';
import type { ResumeFacts } from '@resume-studio/intelligence';
import { renderPlainText } from '@resume-studio/renderer';
import { hashOf } from './run-plan';

export { hashOf };

export const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

// ───────────────────────────── statuses ─────────────────────────────

export type AnswerStatus = 'draft' | 'needs_confirmation' | 'invalid' | 'ready' | 'approved';
export const ANSWER_STATUSES: readonly AnswerStatus[] = [
  'draft',
  'needs_confirmation',
  'invalid',
  'ready',
  'approved',
];

/** Packet checklist states shown to the user. */
export type ArtifactState =
  | 'approved'
  | 'unapproved'
  | 'changed'
  | 'stale'
  | 'inconsistent'
  | 'needs_confirmation'
  | 'invalid'
  | 'unanswered'
  | 'missing'
  | 'skipped';

// ───────────────────────────── letter basis (staleness) ─────────────────────────────

/** What a letter was generated from. Stored on the document; staleness is computed against the live context. */
export interface LetterBasis {
  contextHash: string;
  resumeDocumentId: string | null;
  resumeHash: string | null;
  jobSnapshotId: string | null;
  /** claim id -> "<revision>:<status>" at generation time. */
  claimStamps: Record<string, string>;
  claimIds: string[];
  /** The user's own words and confirmed facts: allowed sources for the grounding check. */
  userTexts: string[];
  hasMotivation: boolean;
  generatedAt: string | null;
  contracts: string[];
  model: string | null;
  openQuestions: string[];
}

export interface ContextParts {
  resumeDocumentId: string | null;
  resumeHash: string | null;
  jobSnapshotId: string | null;
  claimStamps: Record<string, string>;
}

export const contextHashOf = (p: ContextParts) =>
  hashOf({
    resumeDocumentId: p.resumeDocumentId,
    resumeHash: p.resumeHash,
    jobSnapshotId: p.jobSnapshotId,
    claimStamps: Object.fromEntries(Object.entries(p.claimStamps).sort(([a], [b]) => a.localeCompare(b))),
  });

/** Human-readable reasons a basis no longer matches the live context. Empty = fresh. */
export function staleReasons(basis: Pick<LetterBasis, keyof ContextParts>, live: ContextParts): string[] {
  const reasons: string[] = [];
  if (basis.resumeDocumentId !== live.resumeDocumentId)
    reasons.push('The resume used for this draft was replaced.');
  else if (basis.resumeHash !== live.resumeHash) reasons.push('The resume changed after this was written.');
  if (basis.jobSnapshotId !== live.jobSnapshotId)
    reasons.push('The job posting was refreshed after this was written.');
  const changed = Object.keys(basis.claimStamps).filter(
    (id) => basis.claimStamps[id] !== live.claimStamps[id],
  );
  if (changed.length > 0)
    reasons.push(
      `${changed.length} piece${changed.length === 1 ? '' : 's'} of cited evidence changed or is no longer confirmed.`,
    );
  return reasons;
}

// ───────────────────────────── resume facts ─────────────────────────────

const NON_PRODUCTION =
  /\b(personal|side project|hackathon|prototype|not deployed|not a production|coursework|academic)\b/i;

export function resumeFacts(doc: ResumeDocument): ResumeFacts {
  const roles: ResumeFacts['roles'] = [];
  const projects: ResumeFacts['projects'] = [];
  for (const s of doc.sections) {
    for (const e of s.entries) {
      if (e.kind === 'experience') {
        roles.push({
          organization: e.organization ?? '',
          title: e.title,
          startYear: e.start?.year ?? null,
          endYear: e.end?.year ?? null,
        });
      } else if (e.kind === 'project') {
        const body = [
          e.title,
          e.subtitle ?? '',
          ...e.bullets.map((b) => b.text),
          ...e.description.map((b) => b.text),
        ];
        projects.push({
          name: e.title.split(/\s+[—–-]\s+/)[0]!.trim(),
          nonProduction: NON_PRODUCTION.test(body.join(' ')),
        });
      }
    }
  }
  return { roles, projects, text: renderPlainText(doc) };
}

export function letterText(doc: AnyDocument): string {
  if (doc.kind !== 'letter') return '';
  return doc.body.map((b) => b.text).join('\n\n');
}

// ───────────────────────────── employer-facing text ─────────────────────────────

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** Employer-facing files never carry internal ids (claim, source, document or run ids). */
export function assertEmployerSafe(text: string, label: string) {
  if (UUID_RE.test(text))
    throw new DomainError(
      'policy_blocked',
      `${label} contains an internal identifier and cannot be included in an employer packet.`,
    );
}

export interface PacketAnswer {
  number: number;
  question: string;
  answer: string;
}

/** Formats a stored answer value as plain text (option ids become their labels). */
export function formatAnswerValue(
  value: unknown,
  options?: ReadonlyArray<{ id: string; label: string }> | null,
): string {
  const label = (v: string) => options?.find((o) => o.id === v)?.label ?? v;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map((v) => label(String(v))).join('; ');
  if (typeof value === 'string') return label(value);
  return '';
}

export function answersPlainText(items: readonly PacketAnswer[]): string {
  return `${items.map((a) => `${a.number}. ${a.question}\n\n${a.answer}`).join('\n\n---\n\n')}\n`;
}

export function answersMarkdown(items: readonly PacketAnswer[]): string {
  return `${items.map((a) => `## ${a.number}. ${a.question}\n\n${a.answer}`).join('\n\n')}\n`;
}

/** Copy-all text for approved answers (headings, no ids). */
export const copyAllText = answersPlainText;
