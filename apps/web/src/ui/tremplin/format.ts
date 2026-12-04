/**
 * Pure helpers and contract types for the Tremplin integration UI (settings card, profile sync, offer gap planning).
 * No React and no network here, so everything is unit-testable.
 */
import { ApiError } from '../../lib/api';

export interface SyncItems {
  quiz: number;
  study: number;
  program: number;
  skippedCv: number;
}

export interface SyncCounts {
  created: number;
  linked: number;
  skippedRejected: number;
  items: SyncItems;
}

export interface SyncResult extends SyncCounts {
  sourceId: string;
}

export interface TremplinLink {
  url: string;
  hostHeader: string;
  appUrl: string;
  tokenMask: string;
  lastSyncAt: string | null;
  lastSync: SyncCounts | null;
  lastError: string | null;
  configured: true;
}

export interface TremplinLinkResponse {
  link: TremplinLink | null;
}

export interface TestResult {
  ok: boolean;
  serverName: string;
  toolCount: number;
  missingTools: string[];
}

export type GapStatus = 'proposed' | 'gap_pending';

export interface GapPlanResult {
  tremplinPostingId: string;
  status: GapStatus;
  message: string;
  skillsSent: string[];
  openUrl: string;
}

/** Values prefilled when a candidate has no link yet (Tremplin running locally next to Resume Studio in Docker). */
export const TREMPLIN_DEFAULTS = {
  url: 'http://host.docker.internal:8000/mcp',
  hostHeader: '127.0.0.1:8000',
  appUrl: 'http://127.0.0.1:5173',
} as const;

export interface LinkForm {
  url: string;
  hostHeader: string;
  appUrl: string;
  token: string;
}

export function formFromLink(link: TremplinLink | null): LinkForm {
  return link
    ? { url: link.url, hostHeader: link.hostHeader, appUrl: link.appUrl, token: '' }
    : { ...TREMPLIN_DEFAULTS, token: '' };
}

export function isHttpUrl(value: string): boolean {
  try {
    const u = new URL(value.trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export type SavePlan =
  | { ok: true; payload: Partial<LinkForm> }
  | { ok: false; reason: string }
  | { ok: false; reason: null };

/**
 * What to PUT. The token is write-only: it is sent only when the user typed a new one. For an existing link only the
 * changed fields are sent; `reason: null` means "nothing to save".
 */
export function planSave(form: LinkForm, link: TremplinLink | null): SavePlan {
  const url = form.url.trim();
  const hostHeader = form.hostHeader.trim();
  const appUrl = form.appUrl.trim();
  const token = form.token.trim();
  if (!isHttpUrl(url)) return { ok: false, reason: 'The MCP URL must start with http:// or https://.' };
  if (appUrl && !isHttpUrl(appUrl))
    return { ok: false, reason: 'The Tremplin app URL must start with http:// or https://.' };
  if (!link) {
    if (!token) return { ok: false, reason: 'Paste the access token created in Tremplin.' };
    return {
      ok: true,
      payload: { url, ...(hostHeader && { hostHeader }), ...(appUrl && { appUrl }), token },
    };
  }
  const payload: Partial<LinkForm> = {
    ...(url !== link.url && { url }),
    ...(hostHeader !== link.hostHeader && { hostHeader }),
    ...(appUrl !== link.appUrl && { appUrl }),
    ...(token && { token }),
  };
  if (Object.keys(payload).length === 0) return { ok: false, reason: null };
  return { ok: true, payload };
}

/** True when the form differs from what is saved (a typed token counts). */
export function isDirty(form: LinkForm, link: TremplinLink | null): boolean {
  if (!link) return true;
  return (
    form.url.trim() !== link.url ||
    form.hostHeader.trim() !== link.hostHeader ||
    form.appUrl.trim() !== link.appUrl ||
    form.token.trim() !== ''
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Human summary of a sync, e.g. "3 new proposed facts · 5 already known · 2 resume-derived items skipped". */
export function describeSync(c: SyncCounts): string {
  const parts = [
    plural(c.created, 'new proposed fact', 'new proposed facts'),
    `${c.linked} already known`,
    `${plural(c.items.skippedCv, 'resume-derived item', 'resume-derived items')} skipped`,
  ];
  if (c.skippedRejected > 0) parts.push(`${c.skippedRejected} previously rejected, not proposed again`);
  return parts.join(' · ');
}

/** Where the imported facts came from: "2 quiz results · 1 study session · 0 programmes". */
export function describeSyncSources(items: SyncItems): string {
  return [
    plural(items.quiz, 'quiz result', 'quiz results'),
    plural(items.study, 'study session', 'study sessions'),
    plural(items.program, 'programme', 'programmes'),
  ].join(' · ');
}

export function gapStatusMessage(status: GapStatus): string {
  return status === 'proposed'
    ? 'Proposal waiting for your validation in Tremplin'
    : 'Tremplin is still analysing this offer — open it in Tremplin to plan the gaps';
}

/** Matrix statuses that mean "not yet backed by a confirmed fact", which Tremplin can turn into a learning plan. */
const GAP_STATUSES = new Set(['missing', 'partial', 'transferable']);
export const isGapStatus = (status: string): boolean => GAP_STATUSES.has(status);
export const countGaps = (rows: ReadonlyArray<{ status: string }>): number =>
  rows.filter((r) => isGapStatus(r.status)).length;

/** The route is not deployed (yet): render a neutral state instead of an error. */
export function isUnavailable(e: unknown): boolean {
  return e instanceof ApiError && (e.status === 404 || e.status === 405 || e.status === 501);
}

export function errorMessage(e: unknown, fallback: string): string {
  return e instanceof ApiError ? e.message : fallback;
}

/** Only http(s) links are ever rendered as external links. */
export function safeExternalUrl(value: string): string | null {
  return isHttpUrl(value) ? value.trim() : null;
}
