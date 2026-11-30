import 'server-only';
import { cookies } from 'next/headers';
import { cache } from 'react';
import { getServices } from './services';
import { requireActor } from './session';

export const CANDIDATE_COOKIE = 'rs_candidate';

/** Shell context: actor, candidate list and the currently selected candidate (never blended). */
export const getStudioContext = cache(async () => {
  const actor = await requireActor();
  const s = await getServices();
  const list = await s.candidates.list(actor);
  const chosen = (await cookies()).get(CANDIDATE_COOKIE)?.value;
  const current = list.find((c) => c.id === chosen) ?? list[0] ?? null;
  return { actor, services: s, candidates: list, current };
});
