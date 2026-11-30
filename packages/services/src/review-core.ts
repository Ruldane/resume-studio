/**
 * Pure helpers behind the document review and the omission ledger (SPEC §11.4, §14). No I/O, no model calls, no
 * scores: findings are located, actionable and explain what was measured.
 */
import { listBlocks } from '@resume-studio/documents';
import type { AnyDocument, Locale, ReviewFinding } from '@resume-studio/domain';
import { buildOmissionLedger, type OmissionLedger } from '@resume-studio/intelligence';

// ───────────────────────────── english lint ─────────────────────────────

/** [US stem, GB stem, whether it is an -ize/-ise pair (Oxford spelling accepts -ize in en-GB)]. */
const SPELLING: ReadonlyArray<readonly [string, string, boolean]> = [
  ['color', 'colour', false],
  ['behavior', 'behaviour', false],
  ['center', 'centre', false],
  ['defense', 'defence', false],
  ['favor', 'favour', false],
  ['labor', 'labour', false],
  ['organiz', 'organis', true],
  ['optimiz', 'optimis', true],
  ['analyz', 'analys', true],
  ['summariz', 'summaris', true],
  ['specializ', 'specialis', true],
  ['prioritiz', 'prioritis', true],
  ['utiliz', 'utilis', true],
  ['recogniz', 'recognis', true],
  ['standardiz', 'standardis', true],
  ['minimiz', 'minimis', true],
  ['maximiz', 'maximis', true],
  ['customiz', 'customis', true],
  ['initializ', 'initialis', true],
  ['visualiz', 'visualis', true],
  ['normaliz', 'normalis', true],
  ['synchroniz', 'synchronis', true],
  ['centraliz', 'centralis', true],
  ['finaliz', 'finalis', true],
  ['categoriz', 'categoris', true],
];

const FILLER: readonly string[] = [
  'results-driven',
  'results-oriented',
  'team player',
  'hard-working',
  'hardworking',
  'detail-oriented',
  'passionate about',
  'self-starter',
  'go-getter',
  'think outside the box',
  'proven track record',
  'highly motivated',
  'seasoned professional',
  'dynamic professional',
  'synergy',
  'responsible for',
];

const FIRST_PERSON_UPPER = /\bI(?:'m|'ve|'ll|'d)?\b/;
const FIRST_PERSON = /\b(?:my|me|myself|mine)\b/i;
const REPEATED = /\b([A-Za-z]{3,})\s+\1\b/i;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const snippet = (text: string, at: number, len: number) =>
  text.slice(Math.max(0, at - 12), at + len + 12).trim();

/** Stems that are also prefixes of valid words in both variants (analysis, laboratory) need a stricter pattern. */
function stemPattern(stem: string): RegExp {
  if (stem === 'analys') return /\banalys(?:e|ed|es|ing|er|ers)\b/i;
  if (stem === 'labor') return /\blabor(?:s|ed|ing)?\b/i;
  return new RegExp(`\\b${esc(stem)}\\w*`, 'i');
}

export interface LintFinding {
  code: string;
  severity: 'warning' | 'info';
  message: string;
  blockId: string;
  sectionId?: string;
  entryId?: string;
  suggestion?: string;
}

/** Locale-aware deterministic lint. Reports findings only; never scores. */
export function lintEnglish(doc: AnyDocument, locale: Locale): LintFinding[] {
  const out: LintFinding[] = [];
  const blocks = listBlocks(doc);
  const seen = {
    us: new Set<string>(),
    gb: new Set<string>(),
  };
  const spelling: Array<{
    block: (typeof blocks)[number];
    variant: 'us' | 'gb';
    word: string;
    oize: boolean;
  }> = [];
  for (const b of blocks) {
    const text = b.block.text;
    for (const [us, gb, oize] of SPELLING) {
      for (const [variant, stem] of [
        ['us', us],
        ['gb', gb],
      ] as const) {
        const m = stemPattern(stem).exec(text);
        if (m) {
          seen[variant].add(stem);
          spelling.push({ block: b, variant, word: m[0], oize });
        }
      }
    }
    const loc = { blockId: b.block.id, sectionId: b.sectionId, entryId: b.entryId };
    if (b.block.kind === 'bullet') {
      const fp = FIRST_PERSON_UPPER.exec(text) ?? FIRST_PERSON.exec(text);
      if (fp) {
        out.push({
          code: 'first_person_in_bullet',
          severity: 'warning',
          message: `Bullet uses first person (“${snippet(text, fp.index, fp[0].length)}”). Resume bullets conventionally start with a verb and omit pronouns.`,
          suggestion: 'Rewrite the bullet without “I”, “my” or “me”, keeping the same facts.',
          ...loc,
        });
      }
    }
    const rep = REPEATED.exec(text);
    if (rep) {
      out.push({
        code: 'repeated_word',
        severity: 'warning',
        message: `The word “${rep[1]}” is repeated (“${snippet(text, rep.index, rep[0].length)}”).`,
        suggestion: 'Remove the duplicate word.',
        ...loc,
      });
    }
    const lower = text.toLowerCase();
    for (const phrase of FILLER) {
      const at = lower.indexOf(phrase);
      if (at >= 0) {
        out.push({
          code: 'generic_filler',
          severity: 'info',
          message: `“${text.slice(at, at + phrase.length)}” is a generic phrase that says little on its own.`,
          suggestion: 'Replace it with a specific, supported example of what you did.',
          ...loc,
        });
      }
    }
  }

  // Spelling: the document locale decides what counts as a mismatch; en-CA accepts either but not a mixture.
  const mixed = seen.us.size > 0 && seen.gb.size > 0;
  for (const s of spelling) {
    const wrong = locale === 'en-GB' ? s.variant === 'us' : locale === 'en-US' ? s.variant === 'gb' : mixed;
    if (!wrong) continue;
    const target = locale === 'en-CA' ? 'one spelling variant' : locale === 'en-GB' ? 'British' : 'American';
    out.push({
      code: 'locale_spelling',
      severity: s.oize ? 'info' : 'warning',
      message: `“${s.word}” is ${s.variant === 'us' ? 'an American' : 'a British'} spelling in a ${locale} document${s.oize && locale === 'en-GB' ? ' (Oxford spelling accepts -ize)' : ''}.`,
      suggestion: `Use ${target} spelling consistently.`,
      blockId: s.block.block.id,
      sectionId: s.block.sectionId,
      entryId: s.block.entryId,
    });
  }
  return out;
}

export function lintToFindings(lint: readonly LintFinding[]): ReviewFinding[] {
  return lint.map((f, i) => ({
    id: `english:${f.code}:${f.blockId}:${i}`,
    dimension: 'english' as const,
    severity: f.severity,
    code: f.code,
    message: f.message,
    blockId: f.blockId,
    ...(f.sectionId && { sectionId: f.sectionId }),
    ...(f.entryId && { entryId: f.entryId }),
    ...(f.suggestion && { suggestion: f.suggestion }),
  }));
}

// ───────────────────────────── factual structure ─────────────────────────────

const HAS_NUMBER = /\d/;
const HAS_TITLE =
  /\b(?:Senior|Staff|Principal|Lead|Head of|Director|Manager|VP|Vice President|Chief|CTO|CEO|Architect)\b/;

/** Blocks that state numbers, dates or titles but cite no claim (they cannot be traced to evidence). */
export function unreferencedFactBlocks(doc: AnyDocument) {
  return listBlocks(doc).filter(
    (b) =>
      b.block.claimIds.length === 0 &&
      (b.block.kind === 'bullet' || b.block.kind === 'paragraph' || b.block.kind === 'field') &&
      (HAS_NUMBER.test(b.block.text) || HAS_TITLE.test(b.block.text)),
  );
}

export interface DocumentClaimRef {
  claimId: string;
  blockId?: string;
  sectionId?: string;
  entryId?: string;
}

/** Every claim reference in the document (blocks and entries), with where it appears. */
export function documentClaimRefs(doc: AnyDocument): DocumentClaimRef[] {
  const out: DocumentClaimRef[] = [];
  for (const b of listBlocks(doc)) {
    for (const claimId of b.block.claimIds)
      out.push({ claimId, blockId: b.block.id, sectionId: b.sectionId, entryId: b.entryId });
  }
  if (doc.kind === 'resume') {
    for (const s of doc.sections)
      for (const e of s.entries)
        for (const claimId of e.claimIds) out.push({ claimId, sectionId: s.id, entryId: e.id });
  }
  return out;
}

// ───────────────────────────── omission ledger ─────────────────────────────

interface ClaimPlacement {
  sectionId: string;
  text: string;
}

/** claimId -> where it first appears and the text that cites it (blocks, plus entry title for entry-level refs). */
export function collectClaimPlacements(doc: AnyDocument): Map<string, ClaimPlacement> {
  const out = new Map<string, ClaimPlacement>();
  const add = (claimId: string, sectionId: string, text: string) => {
    const cur = out.get(claimId);
    if (!cur) out.set(claimId, { sectionId, text });
    else if (text && !cur.text.includes(text)) cur.text = `${cur.text}\n${text}`;
  };
  if (doc.kind === 'letter') {
    for (const b of doc.body) for (const id of b.claimIds) add(id, 'letter_body', b.text);
    return out;
  }
  if (doc.headline) for (const id of doc.headline.claimIds) add(id, 'headline', doc.headline.text);
  for (const b of doc.summary) for (const id of b.claimIds) add(id, 'summary', b.text);
  for (const s of doc.sections) {
    for (const e of s.entries) {
      const head = [e.title, e.organization].filter(Boolean).join(' ');
      for (const id of e.claimIds) add(id, s.id, head);
      for (const b of [...e.description, ...e.bullets]) for (const id of b.claimIds) add(id, s.id, b.text);
    }
  }
  return out;
}

export interface LedgerContext {
  /** Claims that support must-have requirements of the linked application. */
  criticalClaimIds: readonly string[];
  /** requirementId -> claim ids that support it (alternate coverage). */
  requirementSupport?: Readonly<Record<string, readonly string[]>>;
  /** claimId -> why it was removed (rationale of accepted removal operations). */
  justifications?: Readonly<Record<string, string>>;
}

export function computeLedger(base: AnyDocument, draft: AnyDocument, ctx: LedgerContext): OmissionLedger {
  const b = collectClaimPlacements(base);
  const d = collectClaimPlacements(draft);
  const refs = (m: Map<string, ClaimPlacement>) =>
    [...m].map(([claimId, v]) => ({ claimId, sectionId: v.sectionId }));
  const texts = (m: Map<string, ClaimPlacement>) => Object.fromEntries([...m].map(([k, v]) => [k, v.text]));
  return buildOmissionLedger({
    baseClaims: refs(b),
    draftClaims: refs(d),
    criticalClaimIds: ctx.criticalClaimIds,
    justifications: ctx.justifications ?? {},
    baseTexts: texts(b),
    draftTexts: texts(d),
    requirementSupport: ctx.requirementSupport,
  });
}
