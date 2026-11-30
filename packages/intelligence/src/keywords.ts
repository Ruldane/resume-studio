import type { KeywordState } from '@resume-studio/domain';
import { findKeyInText, keywordKey, toKeyedText } from './normalize';
import { lookupTerm, TAXONOMY, type TaxonomyTerm } from './taxonomy';

export { keywordKey, normalizeKeyword } from './normalize';

export type TermOccurrence = {
  /** UTF-16 offsets into the original text. */
  start: number;
  end: number;
  /** Exact source slice. */
  matched: string;
  /** `exact` = same surface form as requested; `alias` = an equivalent form from the same cluster. */
  state: Extract<KeywordState, 'exact' | 'alias'>;
  termId: string | null;
};

type Form = { key: string; caseSensitive: boolean };

function formsFor(term: TaxonomyTerm): Form[] {
  const seen = new Set<string>();
  const forms: Form[] = [];
  for (const surface of [term.canonical, ...term.aliases]) {
    const caseSensitive = term.caseSensitive.includes(surface);
    const key = keywordKey(surface, { preserveCase: caseSensitive });
    const dedupe = `${caseSensitive ? 'C' : 'i'}:${key}`;
    if (!key || seen.has(dedupe)) continue;
    seen.add(dedupe);
    forms.push({ key, caseSensitive });
  }
  return forms;
}

const FORMS_BY_TERM = new Map(TAXONOMY.map((t) => [t.id, formsFor(t)]));

type RawHit = { start: number; end: number; termId: string | null; formKey: string };

function longestNonOverlapping<T extends { start: number; end: number }>(hits: T[]): T[] {
  const sorted = [...hits].sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start);
  const chosen: T[] = [];
  for (const h of sorted) {
    if (chosen.every((c) => h.end <= c.start || h.start >= c.end)) chosen.push(h);
  }
  return chosen.sort((a, b) => a.start - b.start);
}

/**
 * Finds occurrences of `term` (a phrase, canonical name or taxonomy id) in `text`. Taxonomy terms also match
 * their aliases, reported with state `alias`; free phrases match only themselves. Offsets index the original text.
 */
export function findTermOccurrences(text: string, term: string): TermOccurrence[] {
  const keyed = toKeyedText(text);
  const taxonomyTerm = lookupTerm(term);
  const requestedKey = keywordKey(term);
  const forms: Form[] = taxonomyTerm
    ? (FORMS_BY_TERM.get(taxonomyTerm.id) ?? [])
    : [{ key: requestedKey, caseSensitive: false }];
  const requestedIsId = taxonomyTerm?.id === term;
  const exactKey = requestedIsId && taxonomyTerm ? keywordKey(taxonomyTerm.canonical) : requestedKey;
  const hits: RawHit[] = [];
  for (const form of forms) {
    for (const span of findKeyInText(keyed, form.key, {
      caseSensitive: form.caseSensitive,
      originalText: text,
    })) {
      hits.push({ ...span, termId: taxonomyTerm?.id ?? null, formKey: form.key.toLowerCase() });
    }
  }
  return longestNonOverlapping(hits).map((h) => ({
    start: h.start,
    end: h.end,
    matched: text.slice(h.start, h.end),
    state: h.formKey === exactKey ? 'exact' : 'alias',
    termId: h.termId,
  }));
}

export type DetectedTerm = { termId: string; canonical: string; start: number; end: number; matched: string };

/** Detects every taxonomy term in `text` (multiword aware, longest non-overlapping match wins). */
export function detectTerms(text: string): DetectedTerm[] {
  if (!text.trim()) return [];
  const keyed = toKeyedText(text);
  const hits: (RawHit & { termId: string })[] = [];
  for (const term of TAXONOMY) {
    for (const form of FORMS_BY_TERM.get(term.id) ?? []) {
      if (!(form.caseSensitive ? keyed.cased : keyed.lower).includes(form.key)) continue;
      for (const span of findKeyInText(keyed, form.key, {
        caseSensitive: form.caseSensitive,
        originalText: text,
      })) {
        hits.push({ ...span, termId: term.id, formKey: form.key });
      }
    }
  }
  return longestNonOverlapping(hits).map((h) => ({
    termId: h.termId,
    canonical: lookupTerm(h.termId)!.canonical,
    start: h.start,
    end: h.end,
    matched: text.slice(h.start, h.end),
  }));
}

export type KeywordCluster = {
  /** Taxonomy id, or `custom:<normalized key>` for phrases outside the taxonomy. */
  clusterId: string;
  termId: string | null;
  canonical: string;
  /** Original phrases in input order. */
  phrases: string[];
  count: number;
};

/** Groups phrases into alias clusters. Repetition of a concept is one cluster, not several requirements. */
export function clusterKeywords(phrases: readonly string[]): KeywordCluster[] {
  const clusters = new Map<string, KeywordCluster>();
  for (const phrase of phrases) {
    const key = keywordKey(phrase);
    if (!key) continue;
    const term = lookupTerm(phrase);
    const clusterId = term ? term.id : `custom:${key}`;
    let cluster = clusters.get(clusterId);
    if (!cluster) {
      cluster = {
        clusterId,
        termId: term?.id ?? null,
        canonical: term?.canonical ?? phrase.trim().replace(/\s+/g, ' '),
        phrases: [],
        count: 0,
      };
      clusters.set(clusterId, cluster);
    }
    cluster.phrases.push(phrase);
    cluster.count++;
  }
  return [...clusters.values()];
}

/** Cluster id for a phrase (taxonomy id or `custom:<key>`). */
export function clusterIdFor(phrase: string): string {
  return lookupTerm(phrase)?.id ?? `custom:${keywordKey(phrase)}`;
}

/**
 * Resolves the taxonomy term a requirement refers to and the surface form the job used for it (the reference
 * for `exact` vs `alias` states). Free-text requirements resolve to `term: null` with the canonical as surface.
 */
export function resolveRequirementTerm(req: {
  phrase: string;
  canonical: string;
  termIds?: readonly string[];
}): {
  term: TaxonomyTerm | null;
  surface: string;
} {
  const fromPhrase = lookupTerm(req.phrase);
  if (fromPhrase) return { term: fromPhrase, surface: req.phrase };
  const detected = detectTerms(req.phrase);
  const term =
    lookupTerm(req.canonical) ??
    (req.termIds?.[0] ? lookupTerm(req.termIds[0]) : null) ??
    (detected[0] ? lookupTerm(detected[0].termId) : null);
  if (!term) return { term: null, surface: req.canonical };
  const inPhrase = detected.find((d) => d.termId === term.id);
  return { term, surface: inPhrase?.matched ?? req.canonical };
}
