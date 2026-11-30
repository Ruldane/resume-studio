'use client';

/** Matches the renderer's `@media screen` layout: 8mm padding around and between pages. */
const GAP_MM = 8;
const PX_PER_MM = 96 / 25.4;

export interface PageSize {
  widthMm: number;
  heightMm: number;
}

/**
 * One page of the static paged HTML the PDF is printed from, shown scaled in a script-less sandboxed iframe.
 * Purely visual: the accessible name carries the facts, the frame itself is hidden from assistive technology.
 */
export function PageThumb({
  html,
  size,
  page = 0,
  width = 150,
  label,
}: {
  html: string;
  size: PageSize;
  page?: number;
  width?: number;
  label: string;
}) {
  const frameW = (size.widthMm + 2 * GAP_MM) * PX_PER_MM;
  const scale = width / (size.widthMm * PX_PER_MM);
  const height = (width * size.heightMm) / size.widthMm;
  const top = -(GAP_MM + page * (size.heightMm + GAP_MM)) * PX_PER_MM * scale;
  const left = -GAP_MM * PX_PER_MM * scale;
  return (
    <div
      role="img"
      aria-label={label}
      className="relative shrink-0 overflow-hidden border hairline bg-paper shadow-paper"
      style={{ width, height }}
    >
      <iframe
        title={label}
        aria-hidden
        tabIndex={-1}
        sandbox=""
        srcDoc={html}
        loading="lazy"
        className="pointer-events-none absolute border-0"
        style={{
          width: frameW,
          height: (size.heightMm + GAP_MM) * 6 * PX_PER_MM,
          transform: `scale(${scale})`,
          transformOrigin: 'top left',
          top,
          left,
        }}
      />
    </div>
  );
}
