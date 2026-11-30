import { expect, test } from '@playwright/test';
import { demoIds } from './helpers';

test.describe('demo login', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('login page offers the demo, which lands on the desk', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('accounted for');
    await page.getByRole('button', { name: /Enter the demo desk/i }).click();
    await page.waitForURL('**/desk');
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
    await expect(page.getByText('Demo · synthetic').first()).toBeVisible();
  });

  test('protected pages redirect to the login page when signed out', async ({ page }) => {
    await page.goto('/documents');
    await page.waitForURL('**/login**');
  });
});

test.describe('candidates and the evidence vault', () => {
  test('candidate list opens the atlas and the evidence vault', async ({ page, request }) => {
    const ids = await demoIds(request);
    await page.goto('/candidates');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page
      .getByRole('link', { name: /Avery Lindqvist/ })
      .first()
      .click();
    await page.waitForURL(`**/candidates/${ids.candidateId}`);
    await page.goto(`/candidates/${ids.candidateId}/evidence`);
    await expect(page.getByRole('heading', { name: /What can be said about Avery/ })).toBeVisible();
  });

  test('a conflict is surfaced and can be inspected; a proposed fact can be confirmed', async ({
    page,
    request,
  }) => {
    const ids = await demoIds(request);
    await page.goto(`/candidates/${ids.candidateId}/evidence`);
    await expect(page.getByRole('heading', { name: 'Conflicts to resolve' })).toBeVisible();
    const conflict = page.getByRole('button', { name: /Conflict/ }).first();
    await conflict.click();
    const thread = page.getByRole('complementary', { name: 'Source thread' });
    await expect(thread.getByRole('heading', { level: 2 })).toBeVisible();
    await expect(thread).toContainText(/conflict|disagree|other version/i);

    // Confirm one proposed fact when the demo still has one waiting (the suite stays re-runnable).
    const proposed = page.getByRole('button', { name: /^Proposed Contact or link/ }).first();
    if (await proposed.count()) {
      await proposed.click();
      await thread.getByRole('button', { name: 'Confirm' }).click();
      await expect(thread.getByRole('button', { name: 'Confirm' })).toHaveCount(0, { timeout: 15_000 });
    }
  });

  test('?claim=<id> selects, scrolls to and highlights that fact', async ({ page, request }) => {
    const ids = await demoIds(request);
    const r = await request.get(`/api/v1/candidates/${ids.candidateId}/claims?limit=200`);
    const claims = ((await r.json()) as { items: { id: string; predicate: string; valueText: string }[] })
      .items;
    const target = claims.filter((c) => /skill/.test(c.predicate)).at(-1)!;
    await page.goto(`/candidates/${ids.candidateId}/evidence?claim=${target.id}`);
    const row = page.locator(`#claim-${target.id}`);
    await expect(row).toBeVisible();
    await expect(row).toHaveAttribute('data-flash', 'true');
    await expect(row).toBeInViewport();
    await expect(
      page.getByRole('complementary', { name: 'Source thread' }).getByRole('heading', { level: 2 }),
    ).toContainText(target.valueText.slice(0, 20));
  });
});
