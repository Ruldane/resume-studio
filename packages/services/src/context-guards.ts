/**
 * Host rules for facts the model reads out of a learning or context document (course page, certificate, talk,
 * article, pasted text). Pure: no database, no provider. The model only proposes; a fact survives when
 *  - its quote is found verbatim (whitespace and case tolerant) in the document text, so it has an exact span;
 *  - the label it names appears in that quote (a skill is something the document names, never inferred);
 *  - it is not a personal or sensitive topic;
 *  - a credential is only accepted from a document the candidate marked as a certificate.
 * The stored wording is composed by the host from the label and the document title, so the model cannot add
 * "years of experience", metrics or "production use" to a course. Survivors become PROPOSED claims.
 */
import type { LearningExtractOutput } from '@resume-studio/ai';
import { detectTerms } from '@resume-studio/intelligence';
import type { ClaimDraft, Extraction, SpanDraft } from './evidence-extract';
import { EXTRACTOR_VERSION, slugKey } from './evidence-extract';
import { isSensitiveFact, quoteInText } from './voice-extract';

export const LEARNING_TYPES = ['course', 'certificate', 'talk', 'article', 'portfolio', 'other'] as const;
export type LearningType = (typeof LEARNING_TYPES)[number];

export const LEARNING_EXTRACTOR = 'learning-model';
export const MAX_LEARNING_FACTS = 40;
/** Document text sent to the model in one call (the rest is not read; the host says so). */
export const MAX_LEARNING_PROMPT_CHARS = 40_000;

const NOUN: Record<LearningType, string> = {
  course: 'the course',
  certificate: 'the certificate',
  talk: 'the talk',
  article: 'the article',
  portfolio: 'the page',
  other: 'the document',
};

export type LearningDropReason =
  | 'quote_not_found'
  | 'label_not_in_quote'
  | 'label_too_long'
  | 'certificate_not_allowed'
  | 'duplicate';

export interface KeptLearningFact {
  predicate: 'used_skill' | 'holds_certification';
  entityKey: string;
  entityLabel: string;
  valueText: string;
  quote: string;
  start: number;
  end: number;
  confidence: number;
}

export interface LearningGateResult {
  kept: KeptLearningFact[];
  skippedSensitive: number;
  dropped: Array<{ reason: LearningDropReason; label: string }>;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Finds the quote in the text: exact, then case-insensitive, then tolerant of whitespace differences. */
export function locateQuote(text: string, quote: string): { start: number; end: number } | null {
  const q = quote.trim();
  if (q.length < 3) return null;
  const exact = text.indexOf(q);
  if (exact >= 0) return { start: exact, end: exact + q.length };
  const tokens = q.split(/\s+/).filter(Boolean).slice(0, 60).map(escapeRe);
  if (tokens.length === 0) return null;
  const m = new RegExp(tokens.join('\\s+'), 'i').exec(text);
  return m ? { start: m.index, end: m.index + m[0].length } : null;
}

/** The line that contains the quote (the readable span a claim points at), bounded to 500 characters. */
export function spanAround(text: string, start: number, end: number): SpanDraft {
  const ls = text.lastIndexOf('\n', start - 1) + 1;
  const leRaw = text.indexOf('\n', end);
  const le = leRaw < 0 ? text.length : leRaw;
  const useLine = le - ls <= 500 && le > ls;
  const s = useLine ? ls : start;
  const e = useLine ? le : end;
  const lineStart = text.slice(0, s).split('\n').length;
  return { start: s, end: e, lineStart, lineEnd: lineStart + text.slice(s, e).split('\n').length - 1 };
}

/** The canonical taxonomy spelling when the label is exactly one known term (e.g. "k8s" becomes "Kubernetes"). */
function canonicalLabel(label: string): string {
  const hit = detectTerms(label)[0];
  const compact = (s: string) => s.toLowerCase().replace(/[^a-z0-9+#]/g, '');
  return hit && compact(hit.matched) === compact(label) ? hit.canonical : label;
}

export function learningValueText(
  kind: 'skill' | 'certification',
  label: string,
  title: string,
  type: LearningType,
): string {
  if (kind === 'certification') return `Certificate: ${label} (document "${title}")`;
  return type === 'portfolio' || type === 'other'
    ? `${label}: named in ${NOUN[type]} "${title}"`
    : `${label}: covered in ${NOUN[type]} "${title}" (learning, not workplace experience)`;
}

export function gateLearningFacts(
  output: LearningExtractOutput,
  text: string,
  ctx: { title: string; learningType: LearningType },
): LearningGateResult {
  const kept: KeptLearningFact[] = [];
  const dropped: LearningGateResult['dropped'] = [];
  let skippedSensitive = 0;
  const seen = new Set<string>();
  for (const f of output.facts) {
    const label = f.label.replace(/\s+/g, ' ').trim();
    if (isSensitiveFact(`${label} ${f.quote}`)) {
      skippedSensitive++;
      continue;
    }
    if (f.kind === 'certification' && ctx.learningType !== 'certificate') {
      dropped.push({ reason: 'certificate_not_allowed', label });
      continue;
    }
    if (label.split(/\s+/).length > 8 || /https?:\/\//i.test(label)) {
      dropped.push({ reason: 'label_too_long', label });
      continue;
    }
    const at = locateQuote(text, f.quote);
    if (!at) {
      dropped.push({ reason: 'quote_not_found', label });
      continue;
    }
    // The label must be named in the text the quote points at (not only somewhere else in the document).
    if (!quoteInText(label, text.slice(at.start, at.end))) {
      dropped.push({ reason: 'label_not_in_quote', label });
      continue;
    }
    const entityLabel = f.kind === 'skill' ? canonicalLabel(label) : label;
    const predicate = f.kind === 'skill' ? 'used_skill' : 'holds_certification';
    const key = `${predicate}|${slugKey(entityLabel)}`;
    if (seen.has(key)) {
      dropped.push({ reason: 'duplicate', label });
      continue;
    }
    seen.add(key);
    if (kept.length >= MAX_LEARNING_FACTS) break;
    kept.push({
      predicate,
      entityKey: `${f.kind === 'skill' ? 'skill' : 'cert'}:${slugKey(entityLabel)}`,
      entityLabel,
      valueText: learningValueText(f.kind, entityLabel, ctx.title, ctx.learningType),
      quote: text.slice(at.start, at.end),
      start: at.start,
      end: at.end,
      confidence: Math.round(Math.min(100, Math.max(0, f.confidence))),
    });
  }
  return { kept, skippedSensitive, dropped };
}

/** Builds the extraction (one span per fact, anchored to the snapshot text) that evidence storage attaches. */
export function learningExtraction(
  kept: readonly KeptLearningFact[],
  text: string,
  ctx: { title: string; learningType: LearningType },
): Extraction {
  const spans: SpanDraft[] = [];
  const claims: ClaimDraft[] = [];
  for (const k of kept) {
    spans.push(spanAround(text, k.start, k.end));
    claims.push({
      entityKey: k.entityKey,
      entityLabel: k.entityLabel,
      predicate: k.predicate,
      value: {
        label: k.entityLabel,
        documentTitle: ctx.title,
        learningType: ctx.learningType,
        quote: k.quote.slice(0, 400),
        origin: 'context_document',
      },
      valueText: k.valueText,
      precision: 'unknown',
      verification: 'document_supported',
      confidenceHint: k.confidence,
      span: spans.length - 1,
    });
  }
  return {
    method: 'ai',
    extractor: LEARNING_EXTRACTOR,
    extractorVersion: `${EXTRACTOR_VERSION}+contract1`,
    spans,
    claims,
  };
}

export const LEARNING_DROP_TEXT: Record<LearningDropReason, string> = {
  quote_not_found: 'its quote is not in the document',
  label_not_in_quote: 'its quote does not name it',
  label_too_long: 'its name was too long to be a skill',
  certificate_not_allowed: 'it is a credential but this document is not marked as a certificate',
  duplicate: 'it repeated another item',
};
