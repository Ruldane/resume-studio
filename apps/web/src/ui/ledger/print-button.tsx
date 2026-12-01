'use client';

import { Printer } from 'lucide-react';

/** Opens the browser print dialog. The page has its own print layout (chrome hidden, plain black on white). */
export function PrintButton() {
  return (
    <button type="button" className="btn btn-ghost btn-sm no-print" onClick={() => window.print()}>
      <Printer size={15} aria-hidden /> Print this brief
    </button>
  );
}
