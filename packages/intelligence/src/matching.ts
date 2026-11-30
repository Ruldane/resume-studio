import {
  type AssertionStatus,
  isClaimUsableAsAssertion,
  type KeywordState,
  type MatchGrade,
  type RequirementType,
  type Verification,
} from '@resume-studio/domain';
import { detectTerms, findTermOccurrences, resolveRequirementTerm } from './keywords';
import { relationBetween } from './taxonomy';

/**
 * Deterministic requirement ↔ evidence matching (§7.3). Grades are evidence-gated:
 * - `direct` only from confirmed, usable claims (domain `isClaimUsableAsAssertion`) with an exact/alias match;
 * - repository-observed evidence alone is `partial` (a repo proves contents, not authorship or production use);
 * - related concepts are `semantic` keyword matches graded at most `transferable`/`partial`, never `direct`;
 * - `unknown` when nothing usable is found; `missing` ONLY when the candidate confirmed the absence;
 * - `conflicting` when a disputed claim speaks to the requirement.
 * Model-based semantic judgment (e.g. "designed the API" vs "used the API") is out of scope here.
 */

export type EntityKind =
  | 'employment'
  | 'internship'
  | 'freelance'
  | 'personal_project'
  | 'academic'
  | 'education'
  | 'volunteer'
  | 'repository'
  | 'certification'
  | 'other';

const NON_PROFESSIONAL: readonly EntityKind[] = [
  'personal_project',
  'academic',
  'education',
  'volunteer',
  'repository',
];

export type MatchClaim = {
  id: string;
  predicate: string;
  valueText: string;
  entityLabel: string;
  assertionStatus: AssertionStatus;
  verification: Verification;
  entityKind?: EntityKind;
};

export type MatchRequirementInput = {
  phrase: string;
  canonical: string;
  type?: RequirementType;
  termIds?: string[];
  yearsRequired?: number | null;
};

export type SuggestedAction =
  | 'include'
  | 'include_with_framing'
  | 'ask_candidate'
  | 'resolve_conflict'
  | 'acknowledge_gap';

export type MatchResult = {
  canonical: string;
  termId: string | null;
  grade: MatchGrade;
  /** Wording state of the candidate evidence, separate from competency grade. */
  keywordState: KeywordState;
  evidence: { claimId: string; why: string }[];
  rationale: string;
  suggestedAction: SuggestedAction;
  suggestedQuestion?: string;
  /** Entity where this evidence could be placed in the CV, if any. */
  placement: string | null;
};

export type MatchOptions = {
  /** The candidate explicitly confirmed they do not have this qualification. */
  confirmedAbsent?: boolean;
};

const PRODUCTION_WORDING =
  /\b(production|professional|commercial|industry|enterprise|customer[- ]facing|at scale|in a (company|team))\b/i;

type Lexical = { claim: MatchClaim; state: 'exact' | 'alias'; matched: string };
type Semantic = {
  claim: MatchClaim;
  relation: 'narrower' | 'broader' | 'related';
  matched: string;
  canonical: string;
};

const isNonProfessional = (c: MatchClaim) =>
  c.entityKind !== undefined && NON_PROFESSIONAL.includes(c.entityKind);
const isUsable = (c: MatchClaim) => isClaimUsableAsAssertion(c) && c.verification !== 'repository_observed';
const isRepoObserved = (c: MatchClaim) =>
  c.verification === 'repository_observed' &&
  (c.assertionStatus === 'confirmed' || c.assertionStatus === 'proposed');

function statusLabel(c: MatchClaim): string {
  if (isUsable(c)) return 'confirmed claim';
  if (isRepoObserved(c)) return 'repository observation';
  if (c.assertionStatus === 'disputed') return 'disputed claim';
  return `${c.assertionStatus} claim (${c.verification.replace('_', ' ')})`;
}

export function matchRequirement(
  requirement: MatchRequirementInput,
  claims: readonly MatchClaim[],
  options: MatchOptions = {},
): MatchResult {
  const { term, surface } = resolveRequirementTerm(requirement);
  const canonical = term?.canonical ?? requirement.canonical;
  const termId = term?.id ?? null;
  const lexical: Lexical[] = [];
  const semantic: Semantic[] = [];

  for (const claim of claims) {
    if (claim.assertionStatus === 'rejected' || claim.assertionStatus === 'superseded') continue;
    const text = `${claim.valueText}\n${claim.entityLabel}`;
    const hits = findTermOccurrences(text, surface);
    if (hits.length) {
      const exact = hits.find((h) => h.state === 'exact');
      lexical.push({ claim, state: exact ? 'exact' : 'alias', matched: (exact ?? hits[0]!).matched });
      continue;
    }
    if (!term) continue;
    for (const found of detectTerms(text)) {
      const relation = relationBetween(term.id, found.termId);
      if (relation === 'narrower' || relation === 'broader' || relation === 'related') {
        semantic.push({ claim, relation, matched: found.matched, canonical: found.canonical });
        break;
      }
    }
  }

  const keywordState: KeywordState = lexical.some((l) => l.state === 'exact')
    ? 'exact'
    : lexical.length
      ? 'alias'
      : semantic.length
        ? 'semantic'
        : 'absent';

  const base = { canonical, termId, keywordState };
  const lexWhy = (l: Lexical) =>
    `${l.state === 'exact' ? 'exact mention' : 'alias'} "${l.matched}" in ${statusLabel(l.claim)} (${l.claim.entityLabel})`;

  // 1. Conflicts must be resolved before anything else.
  const disputed = lexical.filter((l) => l.claim.assertionStatus === 'disputed');
  if (disputed.length) {
    return {
      ...base,
      grade: 'conflicting',
      evidence: lexical.map((l) => ({ claimId: l.claim.id, why: lexWhy(l) })),
      rationale: `Evidence about ${canonical} is disputed; resolve the conflicting sources before using it.`,
      suggestedAction: 'resolve_conflict',
      suggestedQuestion: `Two sources disagree about your ${canonical} experience. Which version is accurate?`,
      placement: null,
    };
  }

  // 2. Direct evidence from usable claims, professional evidence ranked first.
  const usable = lexical
    .filter((l) => isUsable(l.claim))
    .sort((a, b) => Number(isNonProfessional(a.claim)) - Number(isNonProfessional(b.claim)));
  if (usable.length) {
    const evidence = usable.map((l) => ({ claimId: l.claim.id, why: lexWhy(l) }));
    const best = usable[0]!;
    const onlyNonProfessional = usable.every((l) => isNonProfessional(l.claim));
    const kindLabel = (best.claim.entityKind ?? 'other').replace('_', ' ');
    const caveat = onlyNonProfessional
      ? ` The evidence comes from a ${kindLabel} (${best.claim.entityLabel}); present it as a ${kindLabel}, not as professional experience.`
      : '';
    if (onlyNonProfessional && PRODUCTION_WORDING.test(requirement.phrase)) {
      return {
        ...base,
        grade: 'partial',
        evidence,
        rationale: `${canonical} is confirmed, but the requirement asks for production or professional use and the only evidence is a ${kindLabel}.${caveat}`,
        suggestedAction: 'ask_candidate',
        suggestedQuestion: `Was ${best.claim.entityLabel} deployed in production or used by real users? If so, by whom and at what scale?`,
        placement: best.claim.entityLabel,
      };
    }
    if (requirement.yearsRequired) {
      return {
        ...base,
        grade: 'partial',
        evidence,
        rationale: `${canonical} is confirmed, but the requirement asks for ${requirement.yearsRequired} years and keyword evidence does not establish duration; calculate it from confirmed dates.${caveat}`,
        suggestedAction: 'ask_candidate',
        suggestedQuestion: `How many years have you used ${canonical} professionally? Confirm the roles and dates so the total can be calculated.`,
        placement: best.claim.entityLabel,
      };
    }
    return {
      ...base,
      grade: 'direct',
      evidence,
      rationale: `Confirmed evidence mentions ${canonical} (${best.state === 'exact' ? 'exact wording' : 'equivalent alias'}).${caveat}`,
      suggestedAction: onlyNonProfessional ? 'include_with_framing' : 'include',
      placement: best.claim.entityLabel,
    };
  }

  // 3. Repository observation only.
  const repo = lexical.filter((l) => isRepoObserved(l.claim));
  if (repo.length) {
    return {
      ...base,
      grade: 'partial',
      evidence: repo.map((l) => ({ claimId: l.claim.id, why: lexWhy(l) })),
      rationale: `A repository contains ${canonical}, which shows what the code uses, not the candidate's authorship, role or production use.`,
      suggestedAction: 'ask_candidate',
      suggestedQuestion: `The repository ${repo[0]!.claim.entityLabel} uses ${canonical}. Did you author or contribute that part yourself, and was it used in production?`,
      placement: null,
    };
  }

  // 4. Unconfirmed mentions (proposed / inferred / unknown verification).
  if (lexical.length) {
    return {
      ...base,
      grade: 'unknown',
      evidence: lexical.map((l) => ({ claimId: l.claim.id, why: lexWhy(l) })),
      rationale: `${canonical} appears only in unconfirmed claims, which cannot be used as resume assertions until confirmed.`,
      suggestedAction: 'ask_candidate',
      suggestedQuestion: `Can you confirm your ${canonical} experience and where you used it?`,
      placement: null,
    };
  }

  // 5. Related concepts only: never equivalent.
  const semanticUsable = semantic.filter((s) => isUsable(s.claim) || isRepoObserved(s.claim));
  if (semanticUsable.length) {
    const transferable = semanticUsable.some((s) => s.relation === 'narrower' && isUsable(s.claim));
    const names = [...new Set(semanticUsable.map((s) => s.canonical))].join(', ');
    return {
      ...base,
      grade: transferable ? 'transferable' : 'partial',
      evidence: semanticUsable.map((s) => ({
        claimId: s.claim.id,
        why: `${s.relation === 'narrower' ? 'more specific' : s.relation} concept "${s.matched}" is related to ${canonical}, not equivalent`,
      })),
      rationale: transferable
        ? `Confirmed experience with ${names} is a more specific form of ${canonical}; frame it explicitly as such.`
        : `Confirmed experience with ${names} is related but does not establish ${canonical}. Do not claim ${canonical} without confirmation.`,
      suggestedAction: transferable ? 'include_with_framing' : 'ask_candidate',
      suggestedQuestion: `Have you used ${canonical} yourself (not only ${names})? If so, where and what did you do with it?`,
      placement: transferable ? semanticUsable[0]!.claim.entityLabel : null,
    };
  }

  if (options.confirmedAbsent) {
    return {
      ...base,
      grade: 'missing',
      evidence: [],
      rationale: `The candidate confirmed they do not have ${canonical}. Do not add it; consider truthful adjacent experience instead.`,
      suggestedAction: 'acknowledge_gap',
      placement: null,
    };
  }
  return {
    ...base,
    grade: 'unknown',
    evidence: [],
    rationale: `No candidate evidence mentions ${canonical} or a related concept yet; this is unknown, not confirmed missing.`,
    suggestedAction: 'ask_candidate',
    suggestedQuestion: `Do you have experience with ${canonical}? If yes, where did you use it and what did you do?`,
    placement: null,
  };
}
