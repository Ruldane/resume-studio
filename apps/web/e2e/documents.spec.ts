import { expect, type Page, test } from '@playwright/test';
import {
  allBullets,
  demoIds,
  getDoc,
  listProposals,
  replaceOp,
  scratchResume,
  seedProposal,
  tabUntil,
} from './helpers';

// Every mutating test runs on one reusable "E2E scratch resume" fork; the seeded demo documents stay untouched.
test.describe.configure({ mode: 'serial' });

let docId = '';
const STALE_SUMMARY = 'E2E moved-on (long-lived)';
const open = async (page: Page) => {
  await page.goto(`/documents/${docId}`);
  await expect(page.getByRole('tablist', { name: 'Inspector' }).first()).toBeVisible({ timeout: 30_000 });
};
const bulletBox = (page: Page, n = 1) =>
  page.getByRole('textbox', { name: new RegExp(`^Point ${n} of `) }).first();
const ribbon = (page: Page) => page.getByRole('status').filter({ hasText: /rev \d+/ });

test.beforeAll(async ({ request }) => {
  docId = await scratchResume(request, await demoIds(request));
});

test('documents list opens the workbench with outline, paper preview and inspector', async ({
  page,
  request,
}) => {
  const ids = await demoIds(request);
  await page.goto('/documents');
  await expect(page.getByRole('heading', { name: 'Documents', level: 1 })).toBeVisible();
  await page
    .getByRole('link', { name: /Resume.*Applied AI Engineer at Lumenvale/ })
    .first()
    .click();
  await page.waitForURL(`**/documents/${ids.resumeId}`);
  await expect(page.getByRole('region', { name: 'Outline editor' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Paper preview' })).toBeVisible();
});

test('edit a bullet: autosave status, persistence, undo and redo', async ({ page, request }) => {
  await open(page);
  const box = bulletBox(page);
  const before = await box.inputValue();
  const edited = `${before.replace(/ \(e2e \d+\)$/, '')} (e2e ${Date.now() % 100000})`;
  await box.fill(edited);
  await expect(ribbon(page)).toContainText(/Saving|Unsaved|Saved/);
  await expect(ribbon(page)).toContainText(/Saved \d\d:\d\d/, { timeout: 15_000 });
  // persisted server-side
  const saved = allBullets((await getDoc(request, docId)).content)[0]!;
  expect(saved.text).toBe(edited);

  const undo = page.getByRole('button', { name: 'Undo' });
  const redo = page.getByRole('button', { name: 'Redo' });
  await expect(undo).toBeEnabled();
  await undo.click();
  await expect(box).not.toHaveValue(edited);
  await expect(redo).toBeEnabled();
  await redo.click();
  await expect(box).toHaveValue(edited);
  await expect(ribbon(page)).toContainText(/Saved \d\d:\d\d/, { timeout: 15_000 });
});

test('paper preview renders the real pages and the Checks tab reports', async ({ page }) => {
  await open(page);
  const paper = page.getByRole('region', { name: 'Paper preview' });
  await expect(paper).toContainText(/\d+ pages?/, { timeout: 30_000 });
  await expect(paper.frameLocator('iframe').getByText('Avery Lindqvist').first()).toBeVisible({
    timeout: 30_000,
  });
  await page.getByRole('tab', { name: /^Checks/ }).click();
  const panel = page.getByRole('tabpanel', { name: /^Checks/ });
  await expect(panel).toBeVisible();
  await expect(panel).not.toBeEmpty();
});

test('review tray: apply one operation, reject another proposal, stale proposals are flagged (A14)', async ({
  page,
  request,
}) => {
  const d = await getDoc(request, docId);
  const [b1, b2, b3] = allBullets(d.content);
  const tag = Date.now() % 100000;
  const first = `Accepted rewrite ${tag}`;
  const second = `Rejected rewrite ${tag}`;
  await seedProposal(request, docId, `E2E pair ${tag}`, [
    await replaceOp(b1!.id, b1!.text, first, 'Tighter first point.'),
    await replaceOp(b2!.id, b2!.text, second, 'Second point, not wanted.'),
  ]);
  await seedProposal(request, docId, `E2E reject-all ${tag}`, [
    await replaceOp(b3!.id, b3!.text, `Never applied ${tag}`, 'Should be rejected.'),
  ]);
  // one long-lived "moved on" proposal (see the known-defect test below: it cannot be rejected once stale)
  if (
    !(await listProposals(request, docId)).some((p) => p.summary === STALE_SUMMARY && p.status === 'pending')
  ) {
    await seedProposal(request, docId, STALE_SUMMARY, [
      await replaceOp(b3!.id, b3!.text, `Stale ${tag}`, 'Made before another proposal was applied.'),
    ]);
  }

  await open(page);
  await page.getByRole('tab', { name: /^Changes/ }).click();
  const pair = page.getByRole('region', { name: `E2E pair ${tag}` });
  await expect(pair).toBeVisible();
  await expect(pair).toContainText('0 of 2 selected');

  // reject one whole proposal
  const rejectAll = page.getByRole('region', { name: `E2E reject-all ${tag}` });
  await rejectAll.getByRole('button', { name: 'Reject all' }).click();
  await expect(rejectAll).toBeHidden({ timeout: 20_000 });
  await expect
    .poll(
      async () =>
        (await listProposals(request, docId)).find((p) => p.summary === `E2E reject-all ${tag}`)?.status,
    )
    .toBe('rejected');

  // accept the first operation of the pair only
  await pair.getByRole('checkbox').first().check();
  await expect(pair).toContainText('1 of 2 selected');
  await pair.getByRole('button', { name: 'Apply selected (1)' }).click();
  await expect(pair).toBeHidden({ timeout: 20_000 });
  await expect
    .poll(async () => {
      const t = allBullets((await getDoc(request, docId)).content).map((b) => b.text);
      return [t[0] === first, t[1] === second];
    })
    .toEqual([true, false]);

  // proposals made at the old revision are flagged and cannot be applied
  const stale = page.getByRole('region', { name: STALE_SUMMARY });
  await expect(stale.getByText('The document has moved on')).toBeVisible({ timeout: 20_000 });
  await expect(stale.getByRole('button', { name: /^Apply selected/ })).toBeDisabled();
});

// A proposal that is behind the document can still be dismissed: rejecting never changes the document.
test('a proposal that is behind can be rejected', async ({ page }) => {
  await open(page);
  await page.getByRole('tab', { name: /^Changes/ }).click();
  const stale = page.getByRole('region', { name: STALE_SUMMARY });
  await stale.getByRole('button', { name: 'Reject all' }).click();
  await expect(stale).toBeHidden({ timeout: 8_000 });
});

test('a save from another tab produces the revision-conflict banner', async ({ page, request }) => {
  await open(page);
  const d = await getDoc(request, docId);
  // simulate another process saving a genuinely different, newer revision of the same document
  const content = structuredClone(d.content) as {
    sections: { entries: { bullets: { text: string }[] }[] }[];
  };
  const other = allBullets(content)[3] as { text: string };
  other.text = `${other.text.replace(/ (other tab)$/, '')} (other tab)`;
  const res = await request.patch(`/api/v1/documents/${docId}`, {
    data: { content, revision: d.draftRevision },
  });
  expect(res.ok()).toBeTruthy();
  const box = bulletBox(page, 2);
  await box.fill(`${await box.inputValue()} .`);
  await expect(page.getByRole('alert').filter({ hasText: 'changed in another tab' })).toBeVisible({
    timeout: 20_000,
  });
  await expect(ribbon(page)).toContainText('Conflict');
  await expect(page.getByRole('button', { name: 'Load the latest version' })).toBeVisible();
});

test('keyboard only: edit in the outline, undo with Ctrl+Z, then review a proposal with Tab, Space and Enter', async ({
  page,
  request,
}) => {
  const d = await getDoc(request, docId);
  const b = allBullets(d.content)[2]!;
  const tag = Date.now() % 100000;
  const text = `Keyboard accepted ${tag}`;
  await seedProposal(request, docId, `E2E keyboard ${tag}`, [
    await replaceOp(b.id, b.text, text, 'By keyboard.'),
  ]);

  await open(page);
  // edit + undo without the mouse
  const box = bulletBox(page, 2);
  await box.focus();
  const original = await box.inputValue();
  await page.keyboard.insertText(' kb');
  await page.keyboard.press('Control+z');
  await expect(box).toHaveValue(original);

  // the Changes tab by keyboard
  await page.getByRole('tab', { name: /^Changes/ }).focus();
  await page.keyboard.press('Enter');
  const region = page.getByRole('region', { name: `E2E keyboard ${tag}` });
  await expect(region).toBeVisible();
  // ours is the only pending proposal on the scratch document, so the first checkbox reached is its operation
  await tabUntil(page, (el) => el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'checkbox');
  await page.keyboard.press('Space');
  await expect(region).toContainText('1 of 1 selected');
  await tabUntil(page, (el) => /^Apply selected/.test(el.textContent ?? ''));
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => allBullets((await getDoc(request, docId)).content)[2]!.text, { timeout: 20_000 })
    .toBe(text);
});

test('every Tab stop in the workbench shows a visible focus indicator', async ({ page }) => {
  await open(page);
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  const bad: string[] = [];
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press('Tab');
    const r = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const cs = getComputedStyle(el);
      const outline = cs.outlineStyle !== 'none' && Number.parseFloat(cs.outlineWidth) >= 1;
      const ring = cs.boxShadow !== 'none';
      const border = el.matches('.field, input, textarea, select');
      return {
        ok: outline || ring || border,
        name: `${el.tagName.toLowerCase()} ${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 30)}`,
      };
    });
    if (r && !r.ok) bad.push(r.name);
  }
  expect(bad).toEqual([]);
});

test('approve this revision, export a draft copy and the verified final PDF (downloads)', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await open(page);
  await page.getByRole('tab', { name: /^Approve & export/ }).click();
  const panel = page.getByRole('tabpanel', { name: /^Approve & export/ });
  await expect(panel.getByRole('button', { name: 'Export final' })).toBeDisabled();

  // draft copy in a cheap format
  await panel.getByLabel('Format').selectOption({ label: 'Markdown' });
  const draftDl = page.waitForEvent('download', { timeout: 60_000 });
  await panel.getByRole('button', { name: 'Export draft copy' }).click();
  const draft = await draftDl;
  expect(draft.suggestedFilename()).toMatch(/\.md$/);
  expect(draft.suggestedFilename().toLowerCase()).toContain('draft');

  await panel.getByRole('button', { name: 'Approve this revision' }).click();
  await expect(page.getByRole('status').filter({ hasText: /rev \d+/ })).toContainText('approved', {
    timeout: 120_000,
  });
  await panel.getByLabel('Format').selectOption({ label: 'PDF (verified text layer)' });
  await expect(panel.getByRole('button', { name: 'Export final' })).toBeEnabled();
  const finalDl = page.waitForEvent('download', { timeout: 90_000 });
  await panel.getByRole('button', { name: 'Export final' }).click();
  const fin = await finalDl;
  expect(fin.suggestedFilename()).toMatch(/\.pdf$/);
});
