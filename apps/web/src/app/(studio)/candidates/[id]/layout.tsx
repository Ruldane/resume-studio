import type { ReactNode } from 'react';
import { ViewedCandidate } from '@/ui/shell/viewed-candidate';

/** Every page under /candidates/[id] belongs to that candidate: the top-bar switcher follows it. */
export default async function CandidateLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return (
    <>
      <ViewedCandidate candidateId={id} />
      {children}
    </>
  );
}
