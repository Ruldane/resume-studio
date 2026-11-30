/**
 * Deterministic skill discovery and selection (SPEC §9.1, §9.3). Uses only name/description/tags for relevance
 * (progressive disclosure), resolves scope bindings by specificity, and explains every decision.
 * A more specific binding can change selection or the pinned version, never policy: disabled or quarantined
 * skills are never selected and mandatory policy gates can never be removed.
 */

export type BindingScope = 'workspace' | 'workflow' | 'candidate' | 'profile' | 'application';
export type BindingMode = 'include' | 'available' | 'exclude';
export type SkillStatus = 'enabled' | 'disabled' | 'quarantined' | 'archived' | 'draft';

export interface SkillBinding {
  scopeType: BindingScope;
  scopeId: string;
  mode: BindingMode;
  priority: number;
  pinnedVersionId?: string;
}

export interface SelectableSkill {
  id: string;
  name: string;
  description: string;
  status: SkillStatus | string;
  bindings: SkillBinding[];
  tags?: string[];
}

export interface SelectionContext {
  workspaceId: string;
  candidateId?: string;
  profileId?: string;
  applicationId?: string;
  workflowId?: string;
  /** Human-readable labels for explanations, e.g. { profile: 'AI Engineer' }. */
  scopeLabels?: Partial<Record<BindingScope, string>>;
}

export interface SelectSkillsInput {
  request: string;
  intent?: string;
  candidates: SelectableSkill[];
  context: SelectionContext;
  forceInclude?: string[];
  forceExclude?: string[];
  /** Host policy gates that are always included and cannot be excluded. */
  mandatory?: string[];
  max?: number;
}

export interface SelectedSkill {
  id: string;
  reason: string;
  reasons: string[];
  score: number;
  versionId?: string;
  via: 'mandatory' | 'forced' | 'binding' | 'relevance';
}

export interface SelectionResult {
  selected: SelectedSkill[];
  excluded: Array<{ id: string; reason: string }>;
}

/** Specificity order (higher = more specific). */
export const SCOPE_SPECIFICITY: Record<BindingScope, number> = {
  workspace: 1,
  workflow: 2,
  candidate: 3,
  profile: 4,
  application: 5,
};

const STOPWORDS = new Set(
  'a an and are as at be by can create do for from help how i in into is it its me my of on or our please should so that the this to up use want we with you your write make need'.split(
    ' ',
  ),
);

function stem(token: string): string {
  if (token.length > 5 && token.endsWith('ing')) return token.slice(0, -3);
  if (token.length > 4 && token.endsWith('ies')) return `${token.slice(0, -3)}y`;
  if (token.length > 4 && token.endsWith('ed')) return token.slice(0, -2);
  if (token.length > 3 && token.endsWith('s') && !token.endsWith('ss')) return token.slice(0, -1);
  return token;
}

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t))
    .map(stem);
}

function scopeIdFor(context: SelectionContext, scope: BindingScope): string | undefined {
  switch (scope) {
    case 'workspace':
      return context.workspaceId;
    case 'workflow':
      return context.workflowId;
    case 'candidate':
      return context.candidateId;
    case 'profile':
      return context.profileId;
    case 'application':
      return context.applicationId;
  }
}

/** The applicable binding with the highest specificity, then priority; exclusion wins exact ties. */
export function resolveBinding(
  bindings: readonly SkillBinding[],
  context: SelectionContext,
): SkillBinding | undefined {
  const applicable = bindings.filter((b) => scopeIdFor(context, b.scopeType) === b.scopeId);
  applicable.sort(
    (a, b) =>
      SCOPE_SPECIFICITY[b.scopeType] - SCOPE_SPECIFICITY[a.scopeType] ||
      b.priority - a.priority ||
      (a.mode === 'exclude' ? -1 : 0) - (b.mode === 'exclude' ? -1 : 0),
  );
  return applicable[0];
}

interface Scored {
  score: number;
  matches: string[];
}

/** BM25-style lexical relevance of the query against each candidate's name (weighted), description and tags. */
function scoreCandidates(
  query: string,
  intent: string | undefined,
  candidates: readonly SelectableSkill[],
): Map<string, Scored> {
  const docs = candidates.map((c) => {
    const nameTokens = tokenize(c.name.replace(/-/g, ' '));
    const tokens = [
      ...nameTokens,
      ...nameTokens,
      ...tokenize(c.description),
      ...tokenize((c.tags ?? []).join(' ')),
    ];
    return {
      id: c.id,
      tokens,
      text: ` ${[c.name.replace(/-/g, ' '), c.description, ...(c.tags ?? [])].join(' ').toLowerCase()} `,
    };
  });
  const avgLen = docs.reduce((s, d) => s + d.tokens.length, 0) / Math.max(docs.length, 1) || 1;
  const df = new Map<string, number>();
  for (const d of docs) for (const t of new Set(d.tokens)) df.set(t, (df.get(t) ?? 0) + 1);
  const queryTokens = [...tokenize(query), ...tokenize(intent ?? ''), ...tokenize(intent ?? '')];
  const uniqueQuery = [...new Set(queryTokens)];
  const rawWords = `${query} ${intent ?? ''}`
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !STOPWORDS.has(w));
  const phrases = new Set<string>();
  for (let i = 0; i + 1 < rawWords.length; i++) phrases.add(`${rawWords[i]} ${rawWords[i + 1]}`);

  const k1 = 1.2;
  const b = 0.75;
  const N = docs.length;
  const out = new Map<string, Scored>();
  for (const d of docs) {
    const tf = new Map<string, number>();
    for (const t of d.tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
    let score = 0;
    const matches: string[] = [];
    for (const q of uniqueQuery) {
      const f = tf.get(q) ?? 0;
      if (f === 0) continue;
      const n = df.get(q) ?? 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      const weight = queryTokens.filter((t) => t === q).length;
      score += weight * idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.tokens.length) / avgLen)));
    }
    for (const p of phrases) {
      if (d.text.includes(` ${p} `) || d.text.includes(` ${p}s `)) {
        score += 1.5;
        matches.push(p);
      }
    }
    if (matches.length === 0) {
      for (const w of rawWords) if (tf.has(stem(w)) && !matches.includes(w)) matches.push(w);
    }
    out.set(d.id, { score: Math.round(score * 1000) / 1000, matches: matches.slice(0, 3) });
  }
  return out;
}

function scopeLabel(context: SelectionContext, binding: SkillBinding): string {
  return context.scopeLabels?.[binding.scopeType] ?? binding.scopeId;
}

function statusReason(status: string): string | null {
  if (status === 'enabled') return null;
  if (status === 'quarantined') return 'Quarantined pending review; quarantined skills are never selected.';
  if (status === 'disabled') return 'Skill is disabled.';
  if (status === 'archived') return 'Skill is archived.';
  return `Skill status "${status}" is not selectable.`;
}

export function selectSkills(input: SelectSkillsInput): SelectionResult {
  const max = input.max ?? 6;
  const mandatory = new Set(input.mandatory ?? []);
  const forceInclude = new Set(input.forceInclude ?? []);
  const forceExclude = new Set(input.forceExclude ?? []);
  const scores = scoreCandidates(input.request, input.intent, input.candidates);
  const maxScore = Math.max(0, ...[...scores.values()].map((s) => s.score));
  const threshold = Math.max(0.05, maxScore * 0.25);

  const mandatoryPicks: SelectedSkill[] = [];
  const forcedPicks: SelectedSkill[] = [];
  const boundPicks: SelectedSkill[] = [];
  const relevancePicks: SelectedSkill[] = [];
  const excluded: SelectionResult['excluded'] = [];

  const sorted = [...input.candidates].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const skill of sorted) {
    const scored = scores.get(skill.id) ?? { score: 0, matches: [] };
    const binding = resolveBinding(skill.bindings, input.context);
    const blockedStatus = statusReason(skill.status);
    const matchReason =
      scored.matches.length > 0 ? `Matches ${scored.matches.map((m) => `'${m}'`).join(', ')}` : null;
    const versionId = binding?.pinnedVersionId;
    const base = (via: SelectedSkill['via'], reasons: string[]): SelectedSkill => {
      const r = reasons.filter(Boolean);
      const out: SelectedSkill = { id: skill.id, reason: r.join('; '), reasons: r, score: scored.score, via };
      if (versionId) {
        out.versionId = versionId;
        out.reasons.push(`Version pinned by ${binding?.scopeType} binding`);
        out.reason = out.reasons.join('; ');
      }
      return out;
    };

    if (mandatory.has(skill.id)) {
      if (skill.status === 'quarantined') {
        excluded.push({
          id: skill.id,
          reason:
            'Mandatory gate is quarantined and cannot run; review required before this workflow can proceed.',
        });
        continue;
      }
      const reasons = ['Mandatory policy gate'];
      if (forceExclude.has(skill.id)) reasons.push('Exclusion ignored: mandatory gates cannot be removed');
      if (binding?.mode === 'exclude')
        reasons.push(`Exclusion by ${binding.scopeType} binding ignored: mandatory gates cannot be removed`);
      mandatoryPicks.push(base('mandatory', reasons));
      continue;
    }
    if (blockedStatus) {
      excluded.push({
        id: skill.id,
        reason: forceInclude.has(skill.id)
          ? `${blockedStatus} Force-include cannot override status.`
          : blockedStatus,
      });
      continue;
    }
    if (forceExclude.has(skill.id)) {
      excluded.push({ id: skill.id, reason: 'Excluded by explicit user choice.' });
      continue;
    }
    if (forceInclude.has(skill.id)) {
      forcedPicks.push(base('forced', ['Included by explicit user choice', matchReason ?? '']));
      continue;
    }
    if (!binding) {
      excluded.push({
        id: skill.id,
        reason: 'Not assigned to the current workspace, workflow, candidate, profile or application.',
      });
      continue;
    }
    if (binding.mode === 'exclude') {
      excluded.push({
        id: skill.id,
        reason: `Excluded by ${binding.scopeType} binding ${scopeLabel(input.context, binding)}.`,
      });
      continue;
    }
    if (binding.mode === 'include') {
      boundPicks.push(
        base('binding', [
          `Bound to ${binding.scopeType} ${scopeLabel(input.context, binding)}`,
          matchReason ?? '',
        ]),
      );
      continue;
    }
    if (scored.score >= threshold && scored.score > 0) {
      relevancePicks.push(
        base('relevance', [
          matchReason ?? 'Relevant to the request',
          `Available via ${binding.scopeType} ${scopeLabel(input.context, binding)}`,
        ]),
      );
    } else {
      excluded.push({ id: skill.id, reason: 'Not relevant to this request.' });
    }
  }

  const byScore = (a: SelectedSkill, b: SelectedSkill) => b.score - a.score || (a.id < b.id ? -1 : 1);
  // Mandatory gates and explicit user choices are always honoured; the cap applies to automatic picks only.
  const optional = [...boundPicks.sort(byScore), ...relevancePicks.sort(byScore)];
  const slots = Math.max(0, max - mandatoryPicks.length - forcedPicks.length);
  const kept = optional.slice(0, slots);
  for (const dropped of optional.slice(slots)) {
    excluded.push({ id: dropped.id, reason: `Below the selection cutoff (max ${max} skills).` });
  }
  return { selected: [...mandatoryPicks.sort(byScore), ...forcedPicks.sort(byScore), ...kept], excluded };
}
