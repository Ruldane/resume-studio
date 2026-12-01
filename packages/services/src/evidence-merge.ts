/**
 * Duplicate-role detection across evidence sources (read side only).
 *
 * The same job can reach the vault twice: once as a Profile entry (self-declared) and once as claims read from an
 * imported resume or LinkedIn text. Both stay in the database untouched; this module only computes which claims are
 * "twins" so the vault, matching and the offer card show ONE merged entry that lists both sources.
 *
 * Rules (deterministic, no model):
 *  - A role is an entity with an organization (held_title / employed_at claims).
 *  - An imported role joins a Profile role when the normalized company is equal, the date ranges are not clearly
 *    disjoint, and the titles are similar (or both ranges are identical). Each imported role joins at most one
 *    Profile role (the best), so two consecutive Profile roles are never fused with each other.
 *  - Inside a merged role, claims are twins when they say the same thing: same title, same dates, same bullet text,
 *    same skill. Twins always come from different original entities. Only active claims (proposed, confirmed,
 *    disputed) take part, so a rejected import is never resurrected by a merge.
 *  - The primary of a group is the confirmed one, then the Profile one, then the oldest.
 */

import { type Db, evidenceClaims } from '@resume-studio/db';
import { and, eq, inArray } from 'drizzle-orm';

export const PROFILE_ORIGIN_TAG = 'profile';
const ACTIVE = ['proposed', 'confirmed', 'disputed'] as const;

export interface MergeClaim {
  id: string;
  entityKey: string;
  predicate: string;
  value: unknown;
  valueText: string;
  assertionStatus: string;
  createdAt: Date;
}

export interface TwinIndex {
  /** Non-primary claim id -> id of the claim that represents the group. */
  primaryOf: Map<string, string>;
  /** Primary claim id -> the other claims saying the same thing. */
  twinsOf: Map<string, string[]>;
  /** Imported entity key -> Profile entity key it was folded into. */
  roleMerge: Map<string, string>;
}

export const EMPTY_TWIN_INDEX: TwinIndex = {
  primaryOf: new Map(),
  twinsOf: new Map(),
  roleMerge: new Map(),
};

// ───────────── normalization ─────────────

const LEGAL = new Set([
  'inc',
  'incorporated',
  'ltd',
  'limited',
  'llc',
  'llp',
  'gmbh',
  'sa',
  'sas',
  'sarl',
  'plc',
  'corp',
  'corporation',
  'co',
  'company',
  'ag',
  'bv',
  'nv',
  'oy',
  'ab',
  'pty',
]);

const fold = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();

export function normalizeCompany(raw: string): string {
  const words = fold(raw)
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  while (words[0] === 'the') words.shift();
  while (words.length > 1 && LEGAL.has(words[words.length - 1]!)) words.pop();
  return words.join(' ');
}

const ABBREV: Record<string, string> = { sr: 'senior', jr: 'junior', eng: 'engineer', dev: 'developer' };
const TITLE_STOP = new Set(['of', 'the', 'and', 'at', 'a', 'an', 'for', 'in']);

function titleTokens(raw: string): Set<string> {
  const out = new Set<string>();
  for (const w of fold(raw)
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)) {
    if (!w || TITLE_STOP.has(w)) continue;
    const m = ABBREV[w] ?? w;
    out.add(m.length > 3 && m.endsWith('s') ? m.slice(0, -1) : m);
  }
  return out;
}

export function titleSimilarity(a: string, b: string): number {
  const ta = titleTokens(a);
  const tb = titleTokens(b);
  if (!ta.size || !tb.size) return 0;
  const inter = [...ta].filter((t) => tb.has(t)).length;
  const jaccard = inter / (ta.size + tb.size - inter);
  const contained = inter === Math.min(ta.size, tb.size);
  return contained ? Math.max(jaccard, 0.5) : jaccard;
}

const textKey = (s: string) =>
  fold(s)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

// ───────────── dates ─────────────

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

/** Month index range [min, max]; a year-only date covers the whole year. */
function parseDate(raw: unknown): { min: number; max: number } | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  let m = /^(\d{4})-(\d{1,2})$/.exec(s);
  if (m) {
    const i = Number(m[1]) * 12 + Number(m[2]) - 1;
    return { min: i, max: i };
  }
  m = /^(\d{4})$/.exec(s);
  if (m) return { min: Number(m[1]) * 12, max: Number(m[1]) * 12 + 11 };
  m = /^([A-Za-z]{3})[a-z]*\.?\s+(\d{4})$/.exec(s);
  if (m && MONTHS[m[1]!.toLowerCase()]) {
    const i = Number(m[2]) * 12 + MONTHS[m[1]!.toLowerCase()]! - 1;
    return { min: i, max: i };
  }
  return null;
}

interface Span {
  startMin: number;
  startMax: number;
  endMin: number;
  endMax: number;
}

function spanOf(v: Record<string, unknown> | null): Span | null {
  if (!v) return null;
  const start = parseDate(v.start);
  if (!start) return null;
  const now = new Date();
  const nowI = now.getUTCFullYear() * 12 + now.getUTCMonth();
  const current = v.current === true || v.end === null || v.end === undefined;
  const end = current ? { min: nowI, max: nowI } : parseDate(v.end);
  if (!end) return null;
  return { startMin: start.min, startMax: start.max, endMin: end.min, endMax: end.max };
}

/** Clearly disjoint: one range ends before (or exactly when) the other starts, at month precision. */
function disjoint(a: Span, b: Span): boolean {
  const touching = (x: Span, y: Span) =>
    x.endMax < y.startMin || (x.endMax === y.startMin && x.endMin === x.endMax && y.startMin === y.startMax);
  return touching(a, b) || touching(b, a);
}

const sameInstant = (a: { min: number; max: number }, b: { min: number; max: number }) =>
  a.min <= b.max && b.min <= a.max;

function sameRange(a: Span, b: Span): boolean {
  return (
    sameInstant({ min: a.startMin, max: a.startMax }, { min: b.startMin, max: b.startMax }) &&
    sameInstant({ min: a.endMin, max: a.endMax }, { min: b.endMin, max: b.endMax })
  );
}

function overlapMonths(a: Span, b: Span): number {
  return Math.max(0, Math.min(a.endMax, b.endMax) - Math.max(a.startMin, b.startMin));
}

// ───────────── roles ─────────────

interface Role {
  entityKey: string;
  company: string;
  title: string;
  span: Span | null;
  profile: boolean;
}

const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const isProfile = (c: MergeClaim) => obj(c.value)?.origin === PROFILE_ORIGIN_TAG;

function rolesOf(claims: MergeClaim[]): Role[] {
  const byEntity = new Map<string, MergeClaim[]>();
  for (const c of claims) byEntity.set(c.entityKey, [...(byEntity.get(c.entityKey) ?? []), c]);
  const roles: Role[] = [];
  for (const [entityKey, list] of byEntity) {
    const title = list.find((c) => c.predicate === 'held_title');
    const dates = list.find((c) => c.predicate === 'employed_at');
    const tv = obj(title?.value);
    const dv = obj(dates?.value);
    const company = normalizeCompany(str(tv?.organization) || str(dv?.organization));
    if (!company) continue;
    roles.push({
      entityKey,
      company,
      title: str(tv?.title) || str(dv?.title),
      span: spanOf(dv),
      profile: list.some(isProfile),
    });
  }
  return roles;
}

function mergeRoles(claims: MergeClaim[]): Map<string, string> {
  const roles = rolesOf(claims);
  const profileRoles = roles.filter((r) => r.profile);
  const merge = new Map<string, string>();
  for (const imp of roles.filter((r) => !r.profile)) {
    let best: { role: Role; score: number } | null = null;
    for (const p of profileRoles) {
      if (p.company !== imp.company) continue;
      if (p.span && imp.span && disjoint(p.span, imp.span)) continue;
      const sim = titleSimilarity(p.title, imp.title);
      const identical = !!(p.span && imp.span && sameRange(p.span, imp.span));
      if (sim < 0.5 && !identical) continue;
      const score =
        sim * 100 + (p.span && imp.span ? Math.min(overlapMonths(p.span, imp.span), 120) / 10 : 0);
      if (!best || score > best.score) best = { role: p, score };
    }
    if (best) merge.set(imp.entityKey, best.role.entityKey);
  }
  return merge;
}

// ───────────── twins ─────────────

const BULLETS = new Set(['responsible_for', 'achieved']);

function sameFact(a: MergeClaim, b: MergeClaim): boolean {
  if (BULLETS.has(a.predicate) && BULLETS.has(b.predicate))
    return textKey(a.valueText) === textKey(b.valueText) && textKey(a.valueText) !== '';
  if (a.predicate !== b.predicate) return false;
  const av = obj(a.value);
  const bv = obj(b.value);
  if (a.predicate === 'held_title') {
    const ta = titleTokens(str(av?.title));
    const tb = titleTokens(str(bv?.title));
    return ta.size > 0 && ta.size === tb.size && [...ta].every((t) => tb.has(t));
  }
  if (a.predicate === 'employed_at') {
    const sa = spanOf(av);
    const sb = spanOf(bv);
    return !!(sa && sb && sameRange(sa, sb));
  }
  if (a.predicate === 'used_skill') {
    const key = (c: MergeClaim) => textKey(str(obj(c.value)?.canonical) || c.valueText);
    return key(a) !== '' && key(a) === key(b);
  }
  return false;
}

const STATUS_RANK: Record<string, number> = { confirmed: 0, disputed: 1, proposed: 2 };

export function buildTwinIndex(allClaims: readonly MergeClaim[]): TwinIndex {
  const claims = allClaims.filter((c) => (ACTIVE as readonly string[]).includes(c.assertionStatus));
  const roleMerge = mergeRoles(claims);
  if (roleMerge.size === 0) return { ...EMPTY_TWIN_INDEX, roleMerge };
  // Group claims by merged role (Profile entity key); only roles that really merged can have twins.
  const groups = new Map<string, MergeClaim[]>();
  const hostOf = (k: string) => roleMerge.get(k) ?? k;
  const merged = new Set([...roleMerge.keys(), ...roleMerge.values()]);
  for (const c of claims) {
    if (!merged.has(c.entityKey)) continue;
    const host = hostOf(c.entityKey);
    groups.set(host, [...(groups.get(host) ?? []), c]);
  }
  const primaryOf = new Map<string, string>();
  const twinsOf = new Map<string, string[]>();
  const rank = (c: MergeClaim) =>
    [STATUS_RANK[c.assertionStatus] ?? 3, isProfile(c) ? 0 : 1, c.createdAt.getTime()] as const;
  const better = (a: MergeClaim, b: MergeClaim) => {
    const ra = rank(a);
    const rb = rank(b);
    for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i]! - rb[i]!;
    return a.id.localeCompare(b.id);
  };
  for (const list of groups.values()) {
    // Union claims that say the same thing but come from different original entities.
    const parent = new Map(list.map((c) => [c.id, c.id]));
    const find = (x: string): string => {
      let r = x;
      while (parent.get(r) !== r) r = parent.get(r)!;
      return r;
    };
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i]!;
        const b = list[j]!;
        if (a.entityKey === b.entityKey || !sameFact(a, b)) continue;
        parent.set(find(a.id), find(b.id));
      }
    }
    const comps = new Map<string, MergeClaim[]>();
    for (const c of list) comps.set(find(c.id), [...(comps.get(find(c.id)) ?? []), c]);
    for (const comp of comps.values()) {
      if (comp.length < 2) continue;
      comp.sort(better);
      const [first, ...rest] = comp;
      twinsOf.set(
        first!.id,
        rest.map((c) => c.id),
      );
      for (const c of rest) primaryOf.set(c.id, first!.id);
    }
  }
  return { primaryOf, twinsOf, roleMerge };
}

/** Reads the candidate's active claims (own candidate only) and builds the twin index. */
export async function loadTwinIndex(
  db: Pick<Db, 'select'>,
  candidateId: string,
  workspaceId: string,
): Promise<TwinIndex> {
  const rows = await db
    .select({
      id: evidenceClaims.id,
      entityKey: evidenceClaims.entityKey,
      predicate: evidenceClaims.predicate,
      value: evidenceClaims.value,
      valueText: evidenceClaims.valueText,
      assertionStatus: evidenceClaims.assertionStatus,
      createdAt: evidenceClaims.createdAt,
    })
    .from(evidenceClaims)
    .where(
      and(
        eq(evidenceClaims.candidateId, candidateId),
        eq(evidenceClaims.workspaceId, workspaceId),
        inArray(evidenceClaims.assertionStatus, [...ACTIVE]),
      ),
    );
  return buildTwinIndex(rows);
}
