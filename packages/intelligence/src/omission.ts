import { detectTerms, normalizeKeyword } from './keywords';

/**
 * Omission ledger (§11.4): tracks every distinct relevant claim between a base document and a draft, so a
 * tailored version can never silently drop or genericize grounded detail. Word/page counts are not quality
 * signals and are deliberately absent.
 */

export type LedgerStatus =
  | 'retained'
  | 'rephrased'
  | 'moved'
  | 'added'
  | 'omitted_justified'
  | 'omitted_needs_review'
  | 'condensed_lost_detail';

export type TermRef = { termId: string; canonical: string };

export type SpecificityLoss = {
  specificityLost: boolean;
  lostTerms: TermRef[];
  retainedTerms: TermRef[];
  addedTerms: TermRef[];
  /** Numbers/metrics present before and absent after (e.g. "30%"). */
  lostNumbers: string[];
  /** Vague phrases introduced by the rewrite (e.g. "AI solutions"). */
  genericPhrases: string[];
  suggestion: string | null;
};

const GENERIC_PHRASES = [
  'AI solutions',
  'innovative solutions',
  'technical solutions',
  'software solutions',
  'data solutions',
  'scalable solutions',
  'end-to-end solutions',
  'cutting-edge technologies',
  'cutting-edge technology',
  'modern technologies',
  'various technologies',
  'various tools',
  'multiple technologies',
  'different technologies',
  'various projects',
  'state-of-the-art',
  'best practices',
  'emerging technologies',
];

/** Standalone numbers/metrics; digits embedded in names such as k8s, S3 or EC2 are not numbers. */
const NUMBER = /(?<![\p{L}\p{N}])(?:[$€£])?\d[\d,.]*(?:\s?%|x\b|k\b|m\b|\+)?(?!\p{L})/giu;

function uniqueTerms(text: string): TermRef[] {
  const seen = new Map<string, TermRef>();
  for (const t of detectTerms(text))
    if (!seen.has(t.termId)) seen.set(t.termId, { termId: t.termId, canonical: t.canonical });
  return [...seen.values()];
}

function numbersIn(text: string): string[] {
  return [...text.matchAll(NUMBER)].map((m) => m[0].replace(/[.,]+$/, '').replace(/\s/g, ''));
}

export function detectSpecificityLoss(beforeText: string, afterText: string): SpecificityLoss {
  const before = uniqueTerms(beforeText);
  const after = uniqueTerms(afterText);
  const afterIds = new Set(after.map((t) => t.termId));
  const beforeIds = new Set(before.map((t) => t.termId));
  const lostTerms = before.filter((t) => !afterIds.has(t.termId));
  const retainedTerms = before.filter((t) => afterIds.has(t.termId));
  const addedTerms = after.filter((t) => !beforeIds.has(t.termId));
  const afterNumbers = new Set(numbersIn(afterText));
  const lostNumbers = [...new Set(numbersIn(beforeText))].filter((n) => !afterNumbers.has(n));
  const beforeNorm = normalizeKeyword(beforeText);
  const afterNorm = normalizeKeyword(afterText);
  const genericPhrases: string[] = [];
  for (const phrase of GENERIC_PHRASES) {
    const key = normalizeKeyword(phrase);
    const idx = afterNorm.indexOf(key);
    if (idx >= 0 && !beforeNorm.includes(key)) {
      const m = new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[- ]/g, '[- ]'), 'i').exec(
        afterText,
      );
      genericPhrases.push(m ? m[0] : phrase);
    }
  }
  const specificityLost = lostTerms.length > 0 || lostNumbers.length > 0;
  const details = [...lostTerms.map((t) => t.canonical), ...lostNumbers];
  return {
    specificityLost,
    lostTerms,
    retainedTerms,
    addedTerms,
    lostNumbers,
    genericPhrases,
    suggestion: specificityLost
      ? `Restore grounded detail that the rewrite dropped: ${details.join(', ')}${genericPhrases.length ? ` (replacing vague wording such as "${genericPhrases[0]}")` : ''}.`
      : null,
  };
}

export type LedgerClaimRef = { claimId: string; sectionId?: string };

export type LedgerEntry = {
  claimId: string;
  status: LedgerStatus;
  critical: boolean;
  fromSection: string | null;
  toSection: string | null;
  justification: string | null;
  lostTerms: string[];
  lostNumbers: string[];
  note: string;
};

export type LedgerIssue = { claimId: string; code: string; message: string };

export type OmissionLedger = {
  entries: LedgerEntry[];
  counts: Record<LedgerStatus, number>;
  /** Critical requirement support removed without alternate coverage. Cannot be waived by justification. */
  blockers: LedgerIssue[];
  warnings: LedgerIssue[];
};

export type OmissionLedgerInput = {
  baseClaims: readonly LedgerClaimRef[];
  draftClaims: readonly LedgerClaimRef[];
  criticalClaimIds: readonly string[];
  justifications: Readonly<Record<string, string>>;
  baseTexts: Readonly<Record<string, string>>;
  draftTexts: Readonly<Record<string, string>>;
  /** requirementId -> supporting claim ids; lets another retained claim provide alternate coverage. */
  requirementSupport?: Readonly<Record<string, readonly string[]>>;
};

const sameText = (a: string | undefined, b: string | undefined) =>
  normalizeKeyword(a ?? '').replace(/[.;,]+$/, '') === normalizeKeyword(b ?? '').replace(/[.;,]+$/, '');

export function buildOmissionLedger(input: OmissionLedgerInput): OmissionLedger {
  const critical = new Set(input.criticalClaimIds);
  const draft = new Map(input.draftClaims.map((c) => [c.claimId, c]));
  const base = new Map(input.baseClaims.map((c) => [c.claimId, c]));
  const entries: LedgerEntry[] = [];
  const blockers: LedgerIssue[] = [];
  const warnings: LedgerIssue[] = [];

  const hasAlternateCoverage = (claimId: string) =>
    Object.values(input.requirementSupport ?? {}).some(
      (ids) => ids.includes(claimId) && ids.some((other) => other !== claimId && draft.has(other)),
    );

  for (const b of base.values()) {
    const d = draft.get(b.claimId);
    const isCritical = critical.has(b.claimId);
    const fromSection = b.sectionId ?? null;
    if (d) {
      const toSection = d.sectionId ?? null;
      const moved = fromSection !== null && toSection !== null && fromSection !== toSection;
      const changed = !sameText(input.baseTexts[b.claimId], input.draftTexts[b.claimId]);
      const loss = changed
        ? detectSpecificityLoss(input.baseTexts[b.claimId] ?? '', input.draftTexts[b.claimId] ?? '')
        : null;
      const status: LedgerStatus = loss?.specificityLost
        ? 'condensed_lost_detail'
        : moved
          ? 'moved'
          : changed
            ? 'rephrased'
            : 'retained';
      const notes: string[] = [];
      if (moved) notes.push(`moved from "${fromSection}" to "${toSection}"`);
      if (loss?.suggestion) notes.push(loss.suggestion);
      else if (changed) notes.push('reworded without losing detected technical terms or numbers');
      entries.push({
        claimId: b.claimId,
        status,
        critical: isCritical,
        fromSection,
        toSection,
        justification: null,
        lostTerms: loss?.lostTerms.map((t) => t.canonical) ?? [],
        lostNumbers: loss?.lostNumbers ?? [],
        note: notes.join('; ') || 'unchanged',
      });
      if (loss?.specificityLost) {
        warnings.push({
          claimId: b.claimId,
          code: 'specificity_lost',
          message: loss.suggestion ?? 'Technical detail was lost in the rewrite.',
        });
      }
      continue;
    }
    const justification = input.justifications[b.claimId] ?? null;
    const status: LedgerStatus = justification ? 'omitted_justified' : 'omitted_needs_review';
    entries.push({
      claimId: b.claimId,
      status,
      critical: isCritical,
      fromSection,
      toSection: null,
      justification,
      lostTerms: [],
      lostNumbers: [],
      note: justification
        ? `omitted: ${justification}`
        : 'omitted without a justification; review before approval',
    });
    if (isCritical && !hasAlternateCoverage(b.claimId)) {
      blockers.push({
        claimId: b.claimId,
        code: 'critical_support_removed',
        message: `Critical requirement support "${input.baseTexts[b.claimId] ?? b.claimId}" was removed without alternate coverage. Restore it or explicitly revise the strategy or requirement priority.`,
      });
    } else if (!justification) {
      warnings.push({
        claimId: b.claimId,
        code: 'omission_needs_review',
        message: `"${input.baseTexts[b.claimId] ?? b.claimId}" was omitted without a justification.`,
      });
    }
  }

  for (const d of draft.values()) {
    if (base.has(d.claimId)) continue;
    entries.push({
      claimId: d.claimId,
      status: 'added',
      critical: critical.has(d.claimId),
      fromSection: null,
      toSection: d.sectionId ?? null,
      justification: null,
      lostTerms: [],
      lostNumbers: [],
      note: 'new in draft; must be backed by confirmed evidence',
    });
  }

  const counts: Record<LedgerStatus, number> = {
    retained: 0,
    rephrased: 0,
    moved: 0,
    added: 0,
    omitted_justified: 0,
    omitted_needs_review: 0,
    condensed_lost_detail: 0,
  };
  for (const e of entries) counts[e.status]++;
  return { entries, counts, blockers, warnings };
}
