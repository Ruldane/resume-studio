'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { setCandidateCookie } from './candidate-switcher';
import { shouldSyncCandidate } from './candidate-sync';
import { useShell } from './shell';

/**
 * Rendered by every page that belongs to one candidate. The top-bar switcher then shows that candidate right away,
 * and the active-candidate cookie follows so the rest of the app (Desk, lists, navigation) agrees.
 */
export function ViewedCandidate({ candidateId }: { candidateId: string }) {
  const router = useRouter();
  const { candidates, currentCandidateId, setViewedCandidate } = useShell();
  const synced = useRef<string | null>(null);
  const known = candidates.some((c) => c.id === candidateId);

  useEffect(() => {
    if (!known) return;
    setViewedCandidate(candidateId);
    return () => setViewedCandidate(null);
  }, [candidateId, known, setViewedCandidate]);

  useEffect(() => {
    if (
      !shouldSyncCandidate({
        viewedId: candidateId,
        cookieId: currentCandidateId,
        knownIds: candidates.map((c) => c.id),
        alreadySynced: synced.current,
      })
    )
      return;
    synced.current = candidateId;
    setCandidateCookie(candidateId);
    router.refresh();
  }, [candidateId, currentCandidateId, candidates, router]);

  return null;
}
