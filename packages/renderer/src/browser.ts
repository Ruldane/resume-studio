import { type Browser, type BrowserContext, chromium, type Page } from 'playwright-core';

/**
 * Isolated headless Chromium used for measurement and PDF printing.
 * - One shared browser process, a fresh incognito context per job (no shared storage between documents/candidates).
 * - All network requests are aborted (fonts are inlined as data: URLs), service workers blocked, page JavaScript
 *   disabled. Measurement uses CDP-side evaluation of renderer-owned code only; documents never carry scripts.
 * - A small concurrency limit and a per-job timeout bound resource use.
 */

const LAUNCH_ARGS = [
  '--disable-gpu',
  '--disable-dev-shm-usage',
  '--font-render-hinting=none',
  '--disable-extensions',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-default-apps',
  '--disable-sync',
  '--no-first-run',
  '--mute-audio',
];

let browserPromise: Promise<Browser> | null = null;
let launchInfo: { source: string; version: string } | null = null;

async function launch(): Promise<Browser> {
  const executablePath = process.env.RENDERER_CHROMIUM_PATH || undefined;
  const base = { headless: true, args: LAUNCH_ARGS, timeout: 30_000 } as const;
  if (executablePath) {
    const b = await chromium.launch({ ...base, executablePath });
    launchInfo = { source: 'RENDERER_CHROMIUM_PATH', version: b.version() };
    return b;
  }
  const errors: string[] = [];
  for (const attempt of [
    { label: 'playwright-chromium' },
    { label: 'chrome', channel: 'chrome' },
    { label: 'msedge', channel: 'msedge' },
  ]) {
    try {
      const b = await chromium.launch({
        ...base,
        ...('channel' in attempt ? { channel: attempt.channel } : {}),
      });
      launchInfo = { source: attempt.label, version: b.version() };
      return b;
    } catch (e) {
      errors.push(`${attempt.label}: ${String((e as Error).message ?? e).split('\n')[0]}`);
    }
  }
  throw new Error(
    `Renderer could not start Chromium. Install Playwright's Chromium, Google Chrome, or set RENDERER_CHROMIUM_PATH. (${errors.join(' | ')})`,
  );
}

export async function getBrowser(): Promise<Browser> {
  if (!browserPromise) {
    browserPromise = launch().catch((e) => {
      browserPromise = null;
      throw e;
    });
  }
  const b = await browserPromise;
  if (!b.isConnected()) {
    browserPromise = null;
    return getBrowser();
  }
  return b;
}

/** Which Chromium build is in use (for diagnostics and the README). */
export function rendererBrowserInfo(): { source: string; version: string } | null {
  return launchInfo;
}

// --- concurrency limit ---------------------------------------------------------------------------------------

const MAX_CONCURRENCY = Math.max(1, Number(process.env.RENDERER_CONCURRENCY) || 2);
let active = 0;
const waiters: Array<() => void> = [];

async function acquire(): Promise<void> {
  if (active < MAX_CONCURRENCY) {
    active++;
    return;
  }
  await new Promise<void>((resolve) => waiters.push(resolve));
  active++;
}

function release(): void {
  active--;
  waiters.shift()?.();
}

export const RENDER_TIMEOUT_MS = Math.max(1000, Number(process.env.RENDERER_TIMEOUT_MS) || 45_000);

/** Runs `fn` with an isolated, network-blocked, script-disabled page. Always closes the context. */
export async function withIsolatedPage<T>(
  fn: (page: Page) => Promise<T>,
  timeoutMs = RENDER_TIMEOUT_MS,
): Promise<T> {
  await acquire();
  let context: BrowserContext | undefined;
  let timer: NodeJS.Timeout | undefined;
  try {
    const browser = await getBrowser();
    context = await browser.newContext({
      javaScriptEnabled: false,
      offline: true,
      serviceWorkers: 'block',
      acceptDownloads: false,
      viewport: { width: 1000, height: 1400 },
      deviceScaleFactor: 1,
      locale: 'en-GB',
      timezoneId: 'UTC',
    });
    await context.route('**/*', (route) => route.abort('blockedbyclient'));
    const page = await context.newPage();
    page.setDefaultTimeout(timeoutMs);
    const ctx = context;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        void ctx.close().catch(() => undefined);
        reject(new Error(`Rendering timed out after ${timeoutMs} ms.`));
      }, timeoutMs);
    });
    return await Promise.race([fn(page), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
    await context?.close().catch(() => undefined);
    release();
  }
}

/** Closes the shared browser. Safe to call repeatedly; the next render relaunches it. */
export async function closeRenderer(): Promise<void> {
  const p = browserPromise;
  browserPromise = null;
  if (!p) return;
  try {
    const b = await p;
    await b.close();
  } catch {
    // already gone
  }
}
