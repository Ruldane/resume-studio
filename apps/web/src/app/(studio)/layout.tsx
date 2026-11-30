import type { ReactNode } from 'react';
import { getStudioContext } from '@/server/context';
import { Shell } from '@/ui/shell/shell';

export const dynamic = 'force-dynamic';

export default async function StudioLayout({ children }: { children: ReactNode }) {
  const { actor, candidates, current } = await getStudioContext();
  return (
    <Shell
      user={{ name: actor.displayName, isDemo: actor.isDemo, role: actor.role }}
      candidates={candidates.map((c) => ({ id: c.id, name: c.displayName, headline: c.headline ?? '' }))}
      currentCandidateId={current?.id ?? null}
    >
      {children}
    </Shell>
  );
}
