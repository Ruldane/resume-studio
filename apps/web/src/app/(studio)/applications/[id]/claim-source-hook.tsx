/**
 * HOOK: ClaimSourceSpan. The source-thread inspector ends at the claim; the claim's own source span (the line in the
 * uploaded resume, repository file or note that supports it) is resolved by the evidence service
 * (claim_supports -> source_spans) and is owned by the evidence/import work. When that API exists, render the excerpt
 * and its location here, keyed by `claimId`. Until then this states the gap instead of implying a link.
 */
export function ClaimSourceSpan({ claimId }: { claimId: string }) {
  return (
    <p className="mt-1 font-mono text-[11px] text-muted" data-claim-source-hook={claimId}>
      Source excerpt: not linked in this view yet.
    </p>
  );
}
