import { expect, test } from '@playwright/test';
import { demoIds, gotoPage, PAGES } from './helpers';

const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1280, height: 800 },
];

for (const vp of VIEWPORTS) {
  test.describe(`${vp.width}x${vp.height}`, () => {
    test.use({ viewport: vp, hasTouch: vp.width < 600 });

    test(`no horizontal page overflow on any main page at ${vp.width}px`, async ({ page, request }) => {
      test.setTimeout(300_000);
      const ids = await demoIds(request);
      const problems: string[] = [];
      for (const spec of PAGES) {
        await gotoPage(page, spec, ids);
        const r = await page.evaluate(() => {
          const de = document.documentElement;
          const over = de.scrollWidth - de.clientWidth;
          const culprits: string[] = [];
          if (over > 1) {
            for (const el of Array.from(document.body.querySelectorAll('*'))) {
              const b = el.getBoundingClientRect();
              if (b.width > 0 && b.right > de.clientWidth + 1) {
                // ignore descendants of intentionally scrollable containers
                let p = el.parentElement;
                let scrolls = false;
                while (p && p !== document.body) {
                  const o = getComputedStyle(p).overflowX;
                  if (o === 'auto' || o === 'scroll' || o === 'hidden') scrolls = true;
                  p = p.parentElement;
                }
                if (!scrolls)
                  culprits.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 50)}`);
              }
              if (culprits.length >= 3) break;
            }
          }
          return { over, culprits };
        });
        if (r.over > 1) problems.push(`${spec.key}: +${r.over}px ${r.culprits.join(', ')}`);
      }
      expect(problems, problems.join('\n')).toEqual([]);
    });
  });
}
