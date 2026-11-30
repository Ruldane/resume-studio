import { expect, test } from '@playwright/test';
import { axeViolations, demoIds, gotoPage, PAGES, summarize } from './helpers';

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`axe ${scheme}`, () => {
    test.use({ colorScheme: scheme });
    test(`no serious/critical axe violations on main pages (${scheme})`, async ({ page, request }) => {
      test.setTimeout(400_000);
      const ids = await demoIds(request);
      const report: string[] = [];
      for (const spec of PAGES) {
        await gotoPage(page, spec, ids);
        const v = await axeViolations(page);
        if (v.length) report.push(`${spec.key}: ${summarize(v).join('\n    ')}`);
      }
      expect(report, report.join('\n')).toEqual([]);
    });
  });
}
