/**
 * Host rules for the simulated hiring committee (pure: no database, no provider). The reviewers propose; the host
 * keeps only what it can verify against the packet it assembled:
 *  - an objection survives only when its quote is found (case, accent and punctuation tolerant) in the named part of the
 *    packet (resume, letter, answers or the offer);
 *  - numbers and multi-word names in reviewer text must exist in the packet or in the candidate's confirmed claims
 *    (the same deterministic grounding check as letters and answers), so a reviewer cannot invent a fact about the
 *    candidate, an employer or a figure;
 *  - claim ids must be confirmed claims of THIS candidate;
 *  - the committee lean is computed from the three verdicts, never taken from the model, and is advice only.
 */
import type {
  CommitteeDebateOutput,
  CommitteePersona,
  CommitteeReviewOutput,
  CommitteeSource,
  CommitteeVerdict,
} from '@resume-studio/ai';
import { groundingFindings } from '@resume-studio/intelligence';
import { quoteInText } from './voice-extract';

export type PacketCorpus = Record<CommitteeSource, string>;

export interface GuardContext {
  corpus: PacketCorpus;
  /** Confirmed claim ids of this candidate -> short text. */
  claims: ReadonlyMap<string, string>;
  /** Names that may appear without being candidate facts (target role title, company, the candidate's name). */
  allow: readonly string[];
}

export interface GuardedObjection {
  point: string;
  source: CommitteeSource;
  quote: string;
  severity: 'high' | 'medium' | 'low';
  claimIds: string[];
}

export interface GuardedReview {
  persona: CommitteePersona;
  verdict: CommitteeVerdict;
  headline: string;
  objections: GuardedObjection[];
  wouldChangeMind: Array<{ change: string; claimIds: string[] }>;
  /** Host notes in plain English (UI copy). */
  notes: string[];
  dropped: { objections: number; changes: number; claimIds: number };
}

export interface GuardedDebate {
  turns: Array<{ persona: CommitteePersona; message: string }>;
  summary: string;
  priorityChanges: Array<{
    change: string;
    why: string;
    source?: CommitteeSource;
    quote?: string;
    claimIds: string[];
  }>;
  disagreements: string[];
  notes: string[];
  dropped: { turns: number; changes: number; quotes: number; claimIds: number };
}

const allText = (c: PacketCorpus) => `${c.resume}\n${c.letter}\n${c.answers}\n${c.offer}`;

/** True when the text invents a number or a multi-word name that neither the packet nor the claims contain. */
function ungrounded(text: string, ctx: GuardContext): boolean {
  const findings = groundingFindings(
    text,
    {
      claims: [...ctx.claims.values()],
      job: ctx.corpus.offer,
      userTexts: [ctx.corpus.resume, ctx.corpus.letter, ctx.corpus.answers],
      allow: [...ctx.allow],
    },
    { subject: 'committee', kind: 'answer' },
  );
  return findings.some(
    (f) => f.severity === 'blocker' && (f.code === 'ungrounded_number' || f.code === 'ungrounded_name'),
  );
}

const knownIds = (ids: readonly string[], ctx: GuardContext) => [
  ...new Set(ids.filter((id) => ctx.claims.has(id))),
];

export function guardReview(
  persona: CommitteePersona,
  out: CommitteeReviewOutput,
  ctx: GuardContext,
): GuardedReview {
  const notes: string[] = [];
  let droppedClaimIds = 0;
  const claimsOf = (ids: readonly string[]) => {
    const ok = knownIds(ids, ctx);
    droppedClaimIds += ids.length - ids.filter((id) => ctx.claims.has(id)).length;
    return ok;
  };
  const objections: GuardedObjection[] = [];
  let droppedObjections = 0;
  for (const o of out.objections) {
    const section = ctx.corpus[o.source];
    const ok = section.trim().length > 0 && quoteInText(o.quote, section) && !ungrounded(`${o.point}`, ctx);
    if (!ok) {
      droppedObjections++;
      continue;
    }
    objections.push({
      point: o.point.trim(),
      source: o.source,
      quote: o.quote.trim(),
      severity: o.severity,
      claimIds: claimsOf(o.claimIds),
    });
  }
  if (droppedObjections > 0)
    notes.push(
      `${droppedObjections} objection${droppedObjections === 1 ? ' was' : 's were'} dropped because the quote is not in the packet or the text states something the packet does not support.`,
    );
  let droppedChanges = 0;
  const wouldChangeMind: GuardedReview['wouldChangeMind'] = [];
  for (const c of out.wouldChangeMind) {
    if (ungrounded(c.change, ctx)) {
      droppedChanges++;
      continue;
    }
    wouldChangeMind.push({ change: c.change.trim(), claimIds: claimsOf(c.claimIds) });
  }
  const headlineBad = ungrounded(out.headline, ctx);
  if (headlineBad)
    notes.push('The reviewer headline mentioned something outside the packet and was replaced.');
  if (out.verdict === 'reject' && objections.length === 0)
    notes.push(
      'This reviewer rejected without an objection that could be tied to a quote from the packet. Treat the verdict with caution.',
    );
  return {
    persona,
    verdict: out.verdict,
    headline: headlineBad ? 'The reviewer gave a verdict; see the objections below.' : out.headline.trim(),
    objections,
    wouldChangeMind,
    notes,
    dropped: { objections: droppedObjections, changes: droppedChanges, claimIds: droppedClaimIds },
  };
}

export function guardDebate(out: CommitteeDebateOutput, ctx: GuardContext): GuardedDebate {
  const notes: string[] = [];
  let droppedClaimIds = 0;
  let droppedQuotes = 0;
  const turns = out.turns
    .filter((t) => !ungrounded(t.message, ctx))
    .map((t) => ({
      persona: t.persona,
      message: t.message.trim(),
    }));
  const droppedTurns = out.turns.length - turns.length;
  if (droppedTurns > 0)
    notes.push(
      `${droppedTurns} debate line${droppedTurns === 1 ? ' was' : 's were'} dropped because they stated facts outside the packet.`,
    );
  const priorityChanges: GuardedDebate['priorityChanges'] = [];
  let droppedChanges = 0;
  for (const c of out.priorityChanges) {
    if (ungrounded(`${c.change} ${c.why}`, ctx)) {
      droppedChanges++;
      continue;
    }
    const ids = knownIds(c.claimIds, ctx);
    droppedClaimIds += c.claimIds.length - c.claimIds.filter((id) => ctx.claims.has(id)).length;
    // A quote is shown only when it really is in the named part of the packet.
    const verified =
      c.source && c.quote && ctx.corpus[c.source].trim() && quoteInText(c.quote, ctx.corpus[c.source]);
    if ((c.quote || c.source) && !verified) droppedQuotes++;
    priorityChanges.push({
      change: c.change.trim(),
      why: c.why.trim(),
      ...(verified && { source: c.source as CommitteeSource, quote: (c.quote as string).trim() }),
      claimIds: ids,
    });
  }
  if (droppedQuotes > 0) notes.push('A quote that is not in the packet was removed from a suggested change.');
  const summaryBad = ungrounded(out.summary, ctx);
  return {
    turns,
    summary: summaryBad
      ? 'The reviewers disagreed on several points; read their objections and the suggested changes.'
      : out.summary.trim(),
    priorityChanges,
    disagreements: out.disagreements.filter((d) => !ungrounded(d, ctx)).map((d) => d.trim()),
    notes: summaryBad
      ? [...notes, 'The synthesis mentioned something outside the packet and was replaced.']
      : notes,
    dropped: {
      turns: droppedTurns,
      changes: droppedChanges,
      quotes: droppedQuotes,
      claimIds: droppedClaimIds,
    },
  };
}

/** The lean of the three verdicts. Deterministic and advisory: two of three decide, anything else is "hold". */
export function committeeLean(verdicts: readonly CommitteeVerdict[]): CommitteeVerdict {
  const n = (v: CommitteeVerdict) => verdicts.filter((x) => x === v).length;
  if (n('advance') >= 2) return 'advance';
  if (n('reject') >= 2) return 'reject';
  return 'hold';
}

export { allText as packetText };
