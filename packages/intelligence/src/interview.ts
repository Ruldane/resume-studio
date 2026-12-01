/**
 * Interview weak-point planner (deterministic, no model). From one application's match grades, the candidate's
 * confirmed claims and the employer questions it computes an ordered list of probe targets a recruiter would press on:
 * missing or partial must-haves, transferable-only matches, date gaps, overlapping roles, conflicting facts,
 * personal/academic scope ambiguities and non-sensitive employer questions, mixed with standard openers and
 * role-specific technical or behavioural questions.
 *
 * The planner only reads data the host already scoped to one candidate and one application. Sensitive topics (work
 * authorization, salary, health, demographics) are never probed: they are returned in `skipped` instead.
 */
import type { PartialDate } from '@resume-studio/domain';
import { formatPartialDate, type MonthInterval, toMonthInterval, type YearMonth } from './dates';

export type ProbeType =
  | 'opener'
  | 'requirement_gap'
  | 'requirement_partial'
  | 'transferable'
  | 'date_gap'
  | 'overlap'
  | 'conflict'
  | 'scope_ambiguity'
  | 'employer_question'
  | 'technical'
  | 'behavioural';

export type InterviewFocus = 'mixed' | 'weak_points' | 'technical' | 'behavioural';

export const INTERVIEW_LENGTH = { default: 6, min: 3, max: 12 } as const;
export const DATE_GAP_MONTHS = 3;

export interface ProbeTarget {
  /** Stable key within one plan; never shown to the candidate. */
  key: string;
  type: ProbeType;
  /** Short English label, also used to brief the interviewer model. */
  label: string;
  /** Deterministic facts the interviewer may use to phrase the question (no ids). */
  detail: string;
  /** Confirmed (or disputed, for conflicts) claim ids involved. Host-only. */
  claimIds: string[];
  requirementIds: string[];
  questionId?: string;
}

export interface SkippedProbe {
  kind: 'employer_question' | 'requirement';
  id: string;
  reason: 'sensitive';
  note: string;
}

export interface PlannerClaim {
  id: string;
  entityKey: string;
  entityLabel: string;
  predicate: string;
  value: Record<string, unknown>;
  valueText: string;
  /** Ids of claims that disagree with this one. */
  conflictWith: string[];
}

export interface PlannerRequirement {
  id: string;
  phrase: string;
  priority: 'must' | 'preferred' | 'other';
  type: string;
  grade: string;
  /** Claims the match engine used as evidence for this requirement. */
  evidenceClaimIds: string[];
}

export interface PlannerQuestion {
  id: string;
  text: string;
  sensitive: boolean;
}

export interface PlannerInput {
  jobTitle: string;
  company: string;
  requirements: PlannerRequirement[];
  claims: PlannerClaim[];
  questions: PlannerQuestion[];
  length?: number;
  focus?: InterviewFocus;
  asOf: YearMonth;
}

export interface InterviewPlan {
  targets: ProbeTarget[];
  skipped: SkippedProbe[];
  length: number;
}

const SENSITIVE_RE =
  /\b(work (?:permit|authori[sz]ation)|right to work|visa|sponsorship|salary|compensation|pay expectation|citizen(?:ship)?|health|disabilit\w*|gender|ethnic\w*|race|religio\w*|marital|pregnan\w*|criminal|date of birth|age)\b/i;

export const isSensitiveInterviewText = (text: string) => SENSITIVE_RE.test(text);

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** Parses "YYYY" or "YYYY-MM" into a partial date. Anything else is unknown (never guessed). */
export function parseClaimDate(raw: unknown): PartialDate | null {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{4})(?:-(\d{1,2}))?$/.exec(raw.trim());
  if (!m) return null;
  const year = Number(m[1]);
  if (m[2]) {
    const month = Number(m[2]);
    return month >= 1 && month <= 12 ? { precision: 'month', year, month } : null;
  }
  return { precision: 'year', year };
}

interface Role {
  claim: PlannerClaim;
  label: string;
  startText: string;
  endText: string;
  /** Interval under the most generous reading of year-only dates (used for gaps). */
  generous: MonthInterval;
  /** Interval under the conservative reading (used for overlaps). */
  strict: MonthInterval;
  imprecise: boolean;
}

function rolesOf(claims: PlannerClaim[], asOf: YearMonth): Role[] {
  const out: Role[] = [];
  for (const c of claims) {
    if (c.predicate !== 'employed_at' || !c.entityKey.startsWith('exp:')) continue;
    const start = parseClaimDate(c.value.start);
    if (!start) continue;
    const endRaw = c.value.end;
    const ongoing = c.value.current === true || endRaw === null || endRaw === undefined;
    const end = ongoing ? null : parseClaimDate(endRaw);
    if (!ongoing && !end) continue;
    const strict = toMonthInterval(start, end, asOf);
    // Generous reading: a year-only start counts from January, a year-only end until December.
    const gStart: PartialDate =
      start.precision === 'year' ? { precision: 'month', year: start.year, month: 1 } : start;
    const gEnd: PartialDate | null =
      end && end.precision === 'year' ? { precision: 'month', year: end.year, month: 12 } : end;
    const generous = toMonthInterval(gStart, gEnd, asOf);
    if (!strict || !generous) continue;
    const org = typeof c.value.organization === 'string' ? c.value.organization : c.entityLabel;
    out.push({
      claim: c,
      label: clip(org || c.entityLabel, 80),
      startText: formatPartialDate(start),
      endText: formatPartialDate(end),
      generous: generous.interval,
      strict: strict.interval,
      imprecise: start.precision === 'year' || end?.precision === 'year',
    });
  }
  return out.sort((a, b) => a.generous.start - b.generous.start || a.claim.id.localeCompare(b.claim.id));
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtIndex = (i: number) => `${MONTH_NAMES[((i % 12) + 12) % 12]} ${Math.floor(i / 12)}`;

function dateTargets(roles: Role[]): ProbeTarget[] {
  const out: ProbeTarget[] = [];
  // Gaps: between a role's start and the latest end reached so far (so an overlapping role does not hide a gap).
  let reach: Role | null = null;
  for (const r of roles) {
    if (reach) {
      const gap = r.generous.start - reach.generous.end;
      if (gap > DATE_GAP_MONTHS) {
        out.push({
          key: `gap:${reach.claim.id}:${r.claim.id}`,
          type: 'date_gap',
          label: `Gap of about ${gap} months between ${reach.label} and ${r.label}`,
          detail: `The confirmed dates leave roughly ${gap} months (from ${fmtIndex(reach.generous.end - 1)} to ${fmtIndex(r.generous.start)}) between the role at ${reach.label} (ends ${reach.endText}) and the role at ${r.label} (starts ${r.startText}). Ask what the candidate was doing; do not assume a reason.`,
          claimIds: [reach.claim.id, r.claim.id],
          requirementIds: [],
        });
      }
    }
    if (!reach || r.generous.end > reach.generous.end) reach = r;
  }
  // Overlaps: only when the strict reading still overlaps for at least two months.
  for (let i = 0; i < roles.length; i++) {
    for (let j = i + 1; j < roles.length; j++) {
      const a = roles[i]!;
      const b = roles[j]!;
      if (a.label === b.label) continue; // two titles at one employer are a promotion, not an overlap
      const months = Math.min(a.strict.end, b.strict.end) - Math.max(a.strict.start, b.strict.start);
      if (months >= 2) {
        out.push({
          key: `overlap:${a.claim.id}:${b.claim.id}`,
          type: 'overlap',
          label: `Overlapping roles at ${a.label} and ${b.label}`,
          detail: `The role at ${a.label} (${a.startText} – ${a.endText}) overlaps the role at ${b.label} (${b.startText} – ${b.endText}) by about ${months} months. Ask how the two were combined; do not assume.`,
          claimIds: [a.claim.id, b.claim.id],
          requirementIds: [],
        });
      }
    }
  }
  return out;
}

const SCOPE_KEY = /^(?:project|edu):/;

function scopeTargets(reqs: PlannerRequirement[], byId: Map<string, PlannerClaim>): ProbeTarget[] {
  const out: ProbeTarget[] = [];
  for (const r of reqs) {
    if (r.priority !== 'must') continue;
    if (!['direct', 'partial', 'transferable'].includes(r.grade)) continue;
    const ev = r.evidenceClaimIds.map((id) => byId.get(id)).filter((c): c is PlannerClaim => !!c);
    if (ev.length === 0 || !ev.every((c) => SCOPE_KEY.test(c.entityKey))) continue;
    out.push({
      key: `scope:${r.id}`,
      type: 'scope_ambiguity',
      label: `"${clip(r.phrase, 80)}" is shown only through personal or academic work`,
      detail: `The only evidence for "${clip(r.phrase, 160)}" comes from personal, academic or education entries (${ev.map((c) => clip(c.entityLabel, 60)).join('; ')}), not from employment. Ask about the real scope: team size, users, production or not, own role.`,
      claimIds: ev.map((c) => c.id),
      requirementIds: [r.id],
    });
  }
  return out;
}

function conflictTargets(claims: PlannerClaim[]): ProbeTarget[] {
  const seen = new Set<string>();
  const out: ProbeTarget[] = [];
  for (const c of claims) {
    for (const other of c.conflictWith) {
      const key = [c.id, other].sort().join(':');
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        key: `conflict:${key}`,
        type: 'conflict',
        label: `Two sources disagree about ${clip(c.entityLabel, 80)}`,
        detail: `Sources disagree about ${clip(c.entityLabel, 120)} (${clip(c.valueText, 160)}). Ask the candidate to walk through the facts without suggesting which is right.`,
        claimIds: [c.id, other],
        requirementIds: [],
      });
    }
  }
  return out;
}

const priorityRank = { must: 0, preferred: 1, other: 2 } as const;

function requirementTargets(
  reqs: PlannerRequirement[],
  skipped: SkippedProbe[],
): { gaps: ProbeTarget[]; partial: ProbeTarget[]; transferable: ProbeTarget[] } {
  const gaps: ProbeTarget[] = [];
  const partial: ProbeTarget[] = [];
  const transferable: ProbeTarget[] = [];
  const ordered = [...reqs].sort(
    (a, b) => priorityRank[a.priority] - priorityRank[b.priority] || a.id.localeCompare(b.id),
  );
  for (const r of ordered) {
    if (r.type === 'logistics' || isSensitiveInterviewText(r.phrase)) {
      if (r.priority === 'must' || r.type === 'logistics')
        skipped.push({
          kind: 'requirement',
          id: r.id,
          reason: 'sensitive',
          note: `"${clip(r.phrase, 100)}" is a personal or logistics requirement: answer this yourself, the simulator does not practise it.`,
        });
      continue;
    }
    const mk = (type: ProbeType, detail: string): ProbeTarget => ({
      key: `req:${r.id}`,
      type,
      label: `"${clip(r.phrase, 90)}" (${r.priority === 'must' ? 'must-have' : r.priority}) ${r.grade}`,
      detail,
      claimIds: r.evidenceClaimIds,
      requirementIds: [r.id],
    });
    if (r.priority === 'must' && (r.grade === 'missing' || r.grade === 'unknown')) {
      gaps.push(
        mk(
          'requirement_gap',
          `The posting requires "${clip(r.phrase, 200)}" and the candidate's confirmed facts do not show it (${r.grade}). Probe it directly and fairly: ask how they would handle it or what related experience they have.`,
        ),
      );
    } else if (r.priority === 'must' && r.grade === 'partial') {
      partial.push(
        mk(
          'requirement_partial',
          `The posting requires "${clip(r.phrase, 200)}" and the confirmed facts cover it only partly. Ask for the depth they actually have.`,
        ),
      );
    } else if (r.grade === 'transferable' && r.priority !== 'other') {
      transferable.push(
        mk(
          'transferable',
          `The posting asks for "${clip(r.phrase, 200)}"; the candidate's evidence is related but not the same. Ask how it transfers.`,
        ),
      );
    } else if (r.priority === 'preferred' && (r.grade === 'missing' || r.grade === 'unknown')) {
      partial.push(
        mk(
          'requirement_gap',
          `The posting prefers "${clip(r.phrase, 200)}" and the confirmed facts do not show it. A light probe is enough.`,
        ),
      );
    }
  }
  return { gaps, partial, transferable };
}

function technicalTargets(reqs: PlannerRequirement[]): ProbeTarget[] {
  return [...reqs]
    .filter(
      (r) =>
        r.priority !== 'other' &&
        (r.type === 'skill' || r.type === 'experience' || r.type === 'responsibility') &&
        r.grade === 'direct' &&
        !isSensitiveInterviewText(r.phrase),
    )
    .sort((a, b) => priorityRank[a.priority] - priorityRank[b.priority] || a.id.localeCompare(b.id))
    .map((r) => ({
      key: `tech:${r.id}`,
      type: 'technical' as const,
      label: `Technical depth: "${clip(r.phrase, 90)}"`,
      detail: `The candidate's confirmed facts show "${clip(r.phrase, 200)}". Ask a role-specific technical question that tests depth (design choices, trade-offs, a concrete problem), not a trivia question.`,
      claimIds: r.evidenceClaimIds,
      requirementIds: [r.id],
    }));
}

const BEHAVIOURAL: Array<{ key: string; label: string; detail: string }> = [
  {
    key: 'teamwork',
    label: 'Disagreement with a colleague',
    detail:
      'Ask for a time the candidate disagreed with a teammate or stakeholder and how it was resolved. Ask for one concrete example.',
  },
  {
    key: 'failure',
    label: 'A mistake and what was learned',
    detail: 'Ask about a real mistake or setback at work and what the candidate changed afterwards.',
  },
  {
    key: 'pressure',
    label: 'Tight deadline or competing priorities',
    detail: 'Ask for a time with a tight deadline or competing priorities and how the candidate decided.',
  },
  {
    key: 'ownership',
    label: 'Taking ownership beyond the brief',
    detail: 'Ask for an example where the candidate took ownership of something nobody had assigned.',
  },
  {
    key: 'learning',
    label: 'Learning something new quickly',
    detail: 'Ask for a time the candidate had to learn an unfamiliar tool or domain quickly and how.',
  },
];

const openers = (jobTitle: string, company: string): ProbeTarget[] => [
  {
    key: 'opener:intro',
    type: 'opener',
    label: 'Walk me through your background',
    detail: `Open with a standard "tell me about yourself" question for a ${clip(jobTitle, 80)} role at ${clip(company, 80)}. Invite a short summary of the path that led to this role.`,
    claimIds: [],
    requirementIds: [],
  },
  {
    key: 'opener:motivation',
    type: 'opener',
    label: 'Why this role',
    detail: `Ask why the candidate is interested in the ${clip(jobTitle, 80)} role at ${clip(company, 80)}. The candidate's motivation is theirs to state; do not suggest one.`,
    claimIds: [],
    requirementIds: [],
  },
];

/** Interleaves pools in repeating rounds with the given per-round takes, until `n` items are picked. */
function pick(pools: Array<{ items: ProbeTarget[]; take: number }>, n: number): ProbeTarget[] {
  const out: ProbeTarget[] = [];
  const used = pools.map(() => 0);
  while (out.length < n) {
    let progressed = false;
    for (let p = 0; p < pools.length && out.length < n; p++) {
      for (let t = 0; t < pools[p]!.take && out.length < n; t++) {
        const next = pools[p]!.items[used[p]!];
        if (!next) break;
        used[p]!++;
        out.push(next);
        progressed = true;
      }
    }
    if (!progressed) break;
  }
  return out;
}

export function planInterview(input: PlannerInput): InterviewPlan {
  const length = clamp(
    Math.trunc(input.length ?? INTERVIEW_LENGTH.default),
    INTERVIEW_LENGTH.min,
    INTERVIEW_LENGTH.max,
  );
  const focus = input.focus ?? 'mixed';
  const skipped: SkippedProbe[] = [];
  const byId = new Map(input.claims.map((c) => [c.id, c]));

  for (const q of input.questions) {
    if (q.sensitive || isSensitiveInterviewText(q.text))
      skipped.push({
        kind: 'employer_question',
        id: q.id,
        reason: 'sensitive',
        note: `"${clip(q.text, 100)}" asks for a personal or material fact: answer this yourself, the simulator skips it.`,
      });
  }
  const questionTargets: ProbeTarget[] = input.questions
    .filter((q) => !q.sensitive && !isSensitiveInterviewText(q.text))
    .map((q) => ({
      key: `question:${q.id}`,
      type: 'employer_question' as const,
      label: `Application question: ${clip(q.text, 90)}`,
      detail: `The employer's application form asks: "${clip(q.text, 300)}". Ask the same thing as a live interview question.`,
      claimIds: [],
      requirementIds: [],
      questionId: q.id,
    }));

  const req = requirementTargets(input.requirements, skipped);
  const conflicts = conflictTargets(input.claims);
  const dates = dateTargets(rolesOf(input.claims, input.asOf));
  const scope = scopeTargets(input.requirements, byId);
  // Severity order: contradictions, missing must-haves, timeline, scope, partial, transferable, employer questions.
  const weak = [
    ...conflicts,
    ...req.gaps,
    ...dates.filter((d) => d.type === 'date_gap'),
    ...dates.filter((d) => d.type === 'overlap'),
    ...scope,
    ...req.partial,
    ...req.transferable,
    ...questionTargets,
  ];
  const technical = technicalTargets(input.requirements);
  const behavioural: ProbeTarget[] = BEHAVIOURAL.map((b) => ({
    key: `behav:${b.key}`,
    type: 'behavioural',
    label: b.label,
    detail: b.detail,
    claimIds: [],
    requirementIds: [],
  }));
  const open = openers(input.jobTitle, input.company);

  const openCount = focus === 'mixed' && length >= 6 ? 2 : 1;
  const head = open.slice(0, openCount);
  const rest = length - head.length;
  let body: ProbeTarget[];
  if (focus === 'weak_points') {
    body = pick(
      [
        { items: weak, take: 3 },
        { items: technical, take: 1 },
        { items: behavioural, take: 1 },
      ],
      rest,
    );
  } else if (focus === 'technical') {
    const techGaps = weak.filter((t) => t.type === 'requirement_gap' || t.type === 'transferable');
    body = pick(
      [
        { items: technical, take: 2 },
        { items: techGaps, take: 1 },
        { items: weak.filter((t) => !techGaps.includes(t)), take: 1 },
        { items: behavioural, take: 1 },
      ],
      rest,
    );
  } else if (focus === 'behavioural') {
    const stories = weak.filter((t) =>
      ['date_gap', 'overlap', 'conflict', 'scope_ambiguity'].includes(t.type),
    );
    body = pick(
      [
        { items: behavioural, take: 2 },
        { items: stories, take: 1 },
        { items: weak.filter((t) => !stories.includes(t)), take: 1 },
        { items: technical, take: 1 },
      ],
      rest,
    );
  } else {
    body = pick(
      [
        { items: weak, take: 2 },
        { items: technical, take: 1 },
        { items: behavioural, take: 1 },
      ],
      rest,
    );
  }
  // Short of material (rare): fall back to the second opener so the session still reaches its length.
  const targets = [...head, ...body];
  if (targets.length < length) {
    for (const o of open) if (targets.length < length && !targets.includes(o)) targets.push(o);
  }
  const final = targets.slice(0, length);
  return { targets: final, skipped, length: final.length };
}
