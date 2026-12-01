/**
 * Pure helpers for keeping the top-bar candidate switcher in step with the page being viewed. A page that belongs to
 * one candidate (a candidate page, an application, a document, an employer ledger) is "viewing" that candidate; the
 * switcher shows it and the active-candidate cookie follows.
 */

/** Whether the active-candidate cookie must change so that it matches the viewed candidate. */
export function shouldSyncCandidate(opts: {
  viewedId: string;
  cookieId: string | null;
  knownIds: readonly string[];
  alreadySynced: string | null;
}): boolean {
  const { viewedId, cookieId, knownIds, alreadySynced } = opts;
  if (!knownIds.includes(viewedId)) return false; // not one of this user's candidates: never touch the cookie
  if (viewedId === cookieId) return false;
  return alreadySynced !== viewedId; // one attempt per viewed candidate, so a stuck cookie cannot loop
}

/**
 * Where to go when the user picks another candidate in the switcher while a candidate-bound page is open.
 * `null` = stay and just refresh (nothing candidate-bound is open).
 * A candidate page maps to the same page of the other candidate; other bound pages (application, document,
 * employer) belong to the old candidate, so the Desk of the new one opens instead.
 */
export function switchDestination(opts: {
  pathname: string;
  viewedId: string | null;
  newId: string;
}): string | null {
  const { pathname, viewedId, newId } = opts;
  if (!viewedId || viewedId === newId) return null;
  const prefix = `/candidates/${viewedId}`;
  if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
    return `/candidates/${newId}${pathname.slice(prefix.length)}`;
  }
  return '/desk';
}
