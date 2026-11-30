import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from '@playwright/test';
import { demoIds, gotoPage, PAGES } from './helpers';

/**
 * Evidence screenshots (SPEC 3.6): main pages at 4 viewports in light and dark, seeded demo data.
 *   npx playwright test --project=screenshots
 * Written to docs/screenshots/<page>-<w>x<h>-<theme>.png (not part of the default e2e run).
 */
const OUT = resolve(process.cwd(), '../../docs/screenshots');
const KEYS = [
  'desk',
  'candidate-evidence',
  'document-workbench',
  'review-tray',
  'design-atelier',
  'application-letter',
  'application-questions',
  'application-packet',
  'skills',
  'workflow-graph',
  'providers',
  'integrations',
  'copilot',
];
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1280, height: 800 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
];
const SLOW = new Set(['document-workbench', 'review-tray', 'design-atelier']);

mkdirSync(OUT, { recursive: true });

for (const vp of VIEWPORTS) {
  for (const theme of ['light', 'dark'] as const) {
    test.describe(`${vp.width}x${vp.height} ${theme}`, () => {
      test.use({ viewport: vp, colorScheme: theme, hasTouch: vp.width < 600, deviceScaleFactor: 1 });
      test(`capture main pages`, async ({ page, request }) => {
        test.setTimeout(300_000);
        const ids = await demoIds(request);
        for (const key of KEYS) {
          const spec = PAGES.find((p) => p.key === key)!;
          await gotoPage(page, spec, ids);
          // dev-only Next.js indicator would cover the rail and bottom-left controls
          await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' });
          if (key === 'application-packet')
            await page.getByRole('list', { name: 'Packet checklist' }).waitFor();
          if (key === 'document-workbench') {
            const checks = page.getByRole('tab', { name: /^Checks/ });
            if (await checks.isVisible()) await checks.click();
          }
          if (SLOW.has(key)) await page.waitForTimeout(3000);
          await page.screenshot({ path: `${OUT}/${key}-${vp.width}x${vp.height}-${theme}.png` });
        }
      });
    });
  }
}
