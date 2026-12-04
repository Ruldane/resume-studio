'use client';

import { useEffect, useRef } from 'react';
import type { Palette } from './models';
import type { AmbientHandle, AmbientKind } from './scene';

const FALLBACK: Palette = {
  accent: '#086b61',
  copper: '#98482a',
  ink: '#15221f',
  soft: '#e1f0ea',
  line: '#b9c4bd',
};

/** The theme colours the models use, read from the CSS custom properties. */
export function readPalette(root: HTMLElement = document.documentElement): Palette {
  const css = getComputedStyle(root);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return {
    accent: v('--accent', FALLBACK.accent),
    copper: v('--copper', FALLBACK.copper),
    ink: v('--ink', FALLBACK.ink),
    soft: v('--accent-soft', FALLBACK.soft),
    line: v('--line-strong', FALLBACK.line),
  };
}

/**
 * A decorative three.js layer filling its positioned parent, behind the parent's content. Nothing happens without
 * WebGL; with reduced motion it shows one still frame and follows the setting if it changes.
 */
export function AmbientCanvas({ kind }: { kind: AmbientKind }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const host = canvas?.parentElement;
    if (!canvas || !host || typeof ResizeObserver === 'undefined' || !window.matchMedia) return;
    let handle: AmbientHandle | null = null;
    let cancelled = false;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    // Still when the user asks for less motion, and idle while the bar is hidden (the rail on small screens).
    const sync = () => handle?.setMotion(!motion.matches && host.clientWidth > 0);
    const size = () => {
      handle?.resize(host.clientWidth, host.clientHeight);
      sync();
    };
    const resizer = new ResizeObserver(size);
    const theme = new MutationObserver(() => handle?.recolor(readPalette()));

    import('./scene')
      .then(({ createAmbient }) => {
        if (cancelled) return;
        try {
          handle = createAmbient(canvas, kind, readPalette());
        } catch {
          return; // No WebGL: the bars stay as they are.
        }
        size();
        resizer.observe(host);
        theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
        motion.addEventListener('change', sync);
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      resizer.disconnect();
      theme.disconnect();
      motion.removeEventListener('change', sync);
      handle?.dispose();
    };
  }, [kind]);

  return <canvas ref={ref} aria-hidden="true" tabIndex={-1} className={`ambient-canvas ambient-${kind}`} />;
}
