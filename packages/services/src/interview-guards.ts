/**
 * Host rules for the interview simulator (pure, no database, no provider). The model proposes an evaluation; this
 * module decides what is kept:
 *  - a "supported" statement stays supported only if every cited claim id is a confirmed claim of THIS candidate and
 *    every number in the statement appears in the cited claims; otherwise it is demoted to a flagged statement;
 *  - the STAR rewrite is dropped (never edited) when it cites no valid claim, fails the deterministic grounding check
 *    against the cited claims and the candidate's own answer, or reuses details the evaluation itself flagged;
 *  - the per-question status is computed from counts, never taken from the model. It is not a score.
 */
import type { InterviewEvaluateOutput, StarPart } from '@resume-studio/ai';
import { STAR_PARTS } from '@resume-studio/ai';
import {
  extractNumbers,
  extractProperNames,
  groundingFindings,
  normalizeForMatch,
} from '@resume-studio/intelligence';

export interface GuardClaim {
  id: string;
  entityLabel: string;
  valueText: string;
}

export type UnsupportedIssue = 'not_in_evidence' | 'exaggerated' | 'contradicts_evidence';

export interface StoredEvaluation {
  supported: Array<{ statement: string; claimIds: string[] }>;
  unsupported: Array<{
    statement: string;
    issue: UnsupportedIssue;
    note: string;
    /** Set once the candidate asked to propose this statement as a new (unconfirmed) fact. */
    proposedClaimId?: string;
  }>;
  missing: StarPart[];
  starRewrite: {
    situation: string;
    task: string;
    action: string;
    result: string;
    claimIds: string[];
  } | null;
  /** Why the model's rewrite was withheld. */
  rewriteDropped: null | 'no_citation' | 'ungrounded' | 'uses_flagged_content';
  /** Host notes in plain English (UI copy). */
  notes: string[];
  tips: string[];
  guards: { rejectedClaimIds: number; demoted: number };
}

export type QuestionStatus = 'strong' | 'partial' | 'weak';

const claimCorpus = (c: GuardClaim) => `${c.entityLabel}: ${c.valueText}`;
const hasNumber = (set: Set<string>, n: string) => set.has(n) || set.has(n.replace('%', ''));

export function guardEvaluation(
  out: InterviewEvaluateOutput,
  answer: string,
  claims: ReadonlyMap<string, GuardClaim>,
  /** Names that are not claims about the candidate and may appear (target role title, target company). */
  allow: readonly string[] = [],
): StoredEvaluation {
  const notes: string[] = [];
  let rejected = 0;
  let demoted = 0;

  const unsupported: StoredEvaluation['unsupported'] = out.unsupported.map((u) => ({
    statement: u.statement,
    issue: u.issue,
    note: u.note,
  }));
  const supported: StoredEvaluation['supported'] = [];

  for (const s of out.supported) {
    const valid = [...new Set(s.claimIds.filter((id) => claims.has(id)))];
    rejected += s.claimIds.length - s.claimIds.filter((id) => claims.has(id)).length;
    if (valid.length === 0) {
      demoted++;
      unsupported.push({
        statement: s.statement,
        issue: 'not_in_evidence',
        note: 'The fact cited for this statement is not one of your confirmed facts, so it is shown as unsupported.',
      });
      continue;
    }
    const corpus = valid.map((id) => claimCorpus(claims.get(id)!)).join('\n');
    const known = new Set(extractNumbers(corpus));
    const stray = extractNumbers(s.statement).filter((n) => !hasNumber(known, n));
    if (stray.length > 0) {
      demoted++;
      unsupported.push({
        statement: s.statement,
        issue: 'exaggerated',
        note: `The figure ${stray.join(', ')} is not in the confirmed fact it was matched to. Confirm it as a fact or say it differently.`,
      });
      continue;
    }
    supported.push({ statement: s.statement, claimIds: valid });
  }

  // STAR rewrite: only from cited confirmed claims plus the candidate's own answer.
  let starRewrite: StoredEvaluation['starRewrite'] = null;
  let rewriteDropped: StoredEvaluation['rewriteDropped'] = null;
  const r = out.starRewrite;
  if (r) {
    const ids = [...new Set(r.claimIds.filter((id) => claims.has(id)))];
    rejected += r.claimIds.length - r.claimIds.filter((id) => claims.has(id)).length;
    if (ids.length === 0) {
      rewriteDropped = 'no_citation';
    } else {
      const cited = ids.map((id) => claimCorpus(claims.get(id)!));
      const src = { claims: cited, job: '', userTexts: [answer], allow: [...allow] };
      const fields = [r.situation, r.task, r.action, r.result];
      const blockers = fields.flatMap((f) =>
        groundingFindings(f, src, { subject: 'STAR', kind: 'answer' }).filter(
          (x) => x.severity === 'blocker',
        ),
      );
      if (blockers.length > 0) {
        rewriteDropped = 'ungrounded';
        const sample = [...new Set(blockers.map((b) => b.excerpt))].slice(0, 3).join(', ');
        notes.push(
          `The STAR version was withheld because it contained details that your confirmed facts and your answer do not support (${sample}). Nothing was added to your profile.`,
        );
      } else {
        // Details the evaluation flagged as unsupported must not come back through the rewrite.
        const citedText = ` ${normalizeForMatch(cited.join('\n'))} `;
        const citedNumbers = new Set(extractNumbers(cited.join('\n')));
        const flagged = unsupported.map((u) => u.statement).join('\n');
        const badNumbers = extractNumbers(flagged).filter((n) => !hasNumber(citedNumbers, n));
        const badNames = extractProperNames(flagged).filter((n) => {
          const k = normalizeForMatch(n);
          return k && !citedText.includes(` ${k} `);
        });
        const rewriteText = fields.join('\n');
        const rewriteNumbers = new Set(extractNumbers(rewriteText));
        const rewriteNorm = ` ${normalizeForMatch(rewriteText)} `;
        const reused =
          badNumbers.some((n) => hasNumber(rewriteNumbers, n)) ||
          badNames.some((n) => rewriteNorm.includes(` ${normalizeForMatch(n)} `));
        if (reused) {
          rewriteDropped = 'uses_flagged_content';
          notes.push(
            'The STAR version was withheld because it reused a detail from your answer that no confirmed fact supports. Confirm that fact in Evidence, or answer again without it.',
          );
        } else {
          starRewrite = {
            situation: r.situation.trim(),
            task: r.task.trim(),
            action: r.action.trim(),
            result: r.result.trim(),
            claimIds: ids,
          };
        }
      }
    }
    if (rewriteDropped === 'no_citation')
      notes.push(
        'The STAR version was withheld because it did not cite any of your confirmed facts. Add or confirm the relevant fact first.',
      );
  }
  if (demoted > 0)
    notes.push(
      `${demoted} statement${demoted === 1 ? ' was' : 's were'} moved to "not supported" because the cited fact could not be verified.`,
    );

  return {
    supported,
    unsupported,
    missing: [...new Set(out.missing)].filter((p) => STAR_PARTS.includes(p)),
    starRewrite,
    rewriteDropped,
    notes,
    tips: out.tips,
    guards: { rejectedClaimIds: rejected, demoted },
  };
}

/** Status from counts only (no model, no score): see the interview simulator specification. */
export function statusOf(e: Pick<StoredEvaluation, 'supported' | 'unsupported' | 'missing'>): QuestionStatus {
  const s = e.supported.length;
  const u = e.unsupported.length;
  const m = e.missing.length;
  const contradicts = e.unsupported.some((x) => x.issue === 'contradicts_evidence');
  if (contradicts || u >= 2 || (s === 0 && m >= 3) || (u >= 1 && m >= 3)) return 'weak';
  if (u === 0 && m <= 1 && s >= 1) return 'strong';
  return 'partial';
}

export interface DebriefTurn {
  position: number;
  targetType: string;
  targetLabel: string;
  evaluation: StoredEvaluation | null;
}

const RANK: Record<QuestionStatus, number> = { weak: 0, partial: 1, strong: 2 };

export interface DebriefAggregate {
  questions: Array<{
    position: number;
    targetType: string;
    topic: string;
    status: QuestionStatus;
    supported: number;
    unsupported: number;
    missing: StarPart[];
  }>;
  counts: { strong: number; partial: number; weak: number; unanswered: number };
  recurring: { missingParts: Array<{ part: StarPart; count: number }>; unsupportedStatements: number };
}

/** Questions handled worst first (weak, partial, strong; then more flagged statements, then earlier). */
export function aggregateDebrief(turns: DebriefTurn[]): DebriefAggregate {
  const counts = { strong: 0, partial: 0, weak: 0, unanswered: 0 };
  const questions: DebriefAggregate['questions'] = [];
  const partCount = new Map<StarPart, number>();
  let unsupportedStatements = 0;
  for (const t of turns) {
    if (!t.evaluation) {
      counts.unanswered++;
      continue;
    }
    const status = statusOf(t.evaluation);
    counts[status]++;
    unsupportedStatements += t.evaluation.unsupported.length;
    for (const p of t.evaluation.missing) partCount.set(p, (partCount.get(p) ?? 0) + 1);
    questions.push({
      position: t.position,
      targetType: t.targetType,
      topic: t.targetLabel,
      status,
      supported: t.evaluation.supported.length,
      unsupported: t.evaluation.unsupported.length,
      missing: t.evaluation.missing,
    });
  }
  questions.sort(
    (a, b) => RANK[a.status] - RANK[b.status] || b.unsupported - a.unsupported || a.position - b.position,
  );
  const missingParts = STAR_PARTS.map((part) => ({ part, count: partCount.get(part) ?? 0 }))
    .filter((p) => p.count >= 2)
    .sort((a, b) => b.count - a.count);
  return { questions, counts, recurring: { missingParts, unsupportedStatements } };
}

const PART_TIP: Record<StarPart, string> = {
  situation: 'Set the scene in one sentence before the details.',
  task: 'Say what you were responsible for.',
  action: 'Describe what you personally did.',
  result: 'End with the outcome, using only facts you can confirm.',
};

/** Practice lines used when the model cannot write the debrief (budget, provider). English host copy. */
export function fallbackPractice(agg: DebriefAggregate): Array<{ position: number; suggestion: string }> {
  return agg.questions
    .filter((q) => q.status !== 'strong')
    .slice(0, 6)
    .map((q) => ({
      position: q.position,
      suggestion:
        q.missing.length > 0
          ? `Practise this answer again. ${q.missing.map((p) => PART_TIP[p]).join(' ')}`
          : 'Practise this answer again and back every claim with a confirmed fact.',
    }));
}
