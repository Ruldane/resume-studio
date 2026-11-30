import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import type { DocumentFont } from '@resume-studio/domain';

/** Licensed (SIL OFL 1.1) document fonts, self-hosted from @fontsource packages. Never fetched at runtime. */
export const FONT_INFO: Record<
  DocumentFont,
  { family: string; cssFamily: string; generic: 'serif' | 'sans-serif' }
> = {
  'source-serif-4': { family: 'Source Serif 4', cssFamily: 'RS Source Serif 4', generic: 'serif' },
  'source-sans-3': { family: 'Source Sans 3', cssFamily: 'RS Source Sans 3', generic: 'sans-serif' },
  'ibm-plex-sans': { family: 'IBM Plex Sans', cssFamily: 'RS IBM Plex Sans', generic: 'sans-serif' },
  'ibm-plex-serif': { family: 'IBM Plex Serif', cssFamily: 'RS IBM Plex Serif', generic: 'serif' },
};

/** Faces embedded per family. Body text uses 400/400i, emphasis 600, names 700. */
const FACES: Array<{ weight: number; style: 'normal' | 'italic' }> = [
  { weight: 400, style: 'normal' },
  { weight: 400, style: 'italic' },
  { weight: 600, style: 'normal' },
  { weight: 600, style: 'italic' },
  { weight: 700, style: 'normal' },
];
const SUBSETS = ['latin', 'latin-ext'];

const require = createRequire(import.meta.url);
const cache = new Map<DocumentFont, string>();

/**
 * Locates an @fontsource package on disk. Bundlers (e.g. Next.js/Turbopack) may rewrite `require.resolve` to a
 * virtual path, so the result is checked and, if missing, the package is searched upwards from the working
 * directory (monorepo root or deployed app). `RENDERER_FONTS_ROOT` can point at a node_modules folder explicitly.
 */
function packageDir(font: DocumentFont): string {
  const ok = (d: string) => existsSync(join(d, 'package.json'));
  try {
    const d = dirname(require.resolve(`@fontsource/${font}/package.json`));
    if (ok(d)) return d;
  } catch {}
  const roots = process.env.RENDERER_FONTS_ROOT ? [process.env.RENDERER_FONTS_ROOT] : [];
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    roots.push(join(dir, 'packages', 'renderer', 'node_modules'), join(dir, 'node_modules'));
    if (dirname(dir) === dir) break;
  }
  for (const r of roots) {
    const d = resolve(r, '@fontsource', font);
    if (ok(d)) return d;
  }
  throw new Error(`Font package @fontsource/${font} not found. Set RENDERER_FONTS_ROOT.`);
}

/** Parses the fontsource CSS for a weight/style to get the exact unicode-range of each subset file. */
function subsetRanges(dir: string, weight: number, style: string): Map<string, string> {
  const css = readFileSync(join(dir, `${weight}${style === 'italic' ? '-italic' : ''}.css`), 'utf8');
  const out = new Map<string, string>();
  for (const m of css.matchAll(/@font-face\s*\{([^}]*)\}/g)) {
    const body = m[1]!;
    const file = /url\(\.\/files\/([^)]+\.woff2)\)/.exec(body)?.[1];
    const range = /unicode-range:\s*([^;]+);/.exec(body)?.[1];
    if (file && range) out.set(file, range.trim());
  }
  return out;
}

/** @font-face rules with data: URLs for one allowlisted font (cached; the HTML stays self-contained). */
export function fontFaceCss(font: DocumentFont): string {
  const hit = cache.get(font);
  if (hit) return hit;
  const dir = packageDir(font);
  const { cssFamily } = FONT_INFO[font];
  const rules: string[] = [];
  for (const face of FACES) {
    const ranges = subsetRanges(dir, face.weight, face.style);
    for (const subset of SUBSETS) {
      const file = `${font}-${subset}-${face.weight}-${face.style}.woff2`;
      const data = readFileSync(join(dir, 'files', file)).toString('base64');
      const range = ranges.get(file);
      rules.push(
        `@font-face{font-family:'${cssFamily}';font-style:${face.style};font-weight:${face.weight};font-display:block;` +
          `src:url(data:font/woff2;base64,${data}) format('woff2');${range ? `unicode-range:${range};` : ''}}`,
      );
    }
  }
  const css = rules.join('\n');
  cache.set(font, css);
  return css;
}

export function fontStack(font: DocumentFont): string {
  const info = FONT_INFO[font];
  return `'${info.cssFamily}', ${info.generic}`;
}
