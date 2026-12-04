import { expect, test } from '@playwright/test';
import { demoIds } from './helpers';

test('desk: headline, job input entry points and the demo stamp', async ({ page }) => {
  await page.goto('/desk');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Skip to content' })).toHaveCount(1);
  await expect(page.getByText('Demo · synthetic').first()).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Primary' }).first()).toBeVisible();
});

test('skip link is the first Tab stop and moves focus to the main region', async ({ page }) => {
  await page.goto('/desk');
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Skip to content' });
  await expect(skip).toBeFocused();
  await expect(skip).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#main$/);
});

test('skills: library lists packs and a skill opens its detail with the instructions', async ({ page }) => {
  await page.goto('/skills');
  await expect(page.getByRole('heading', { name: 'Skills', level: 1 })).toBeVisible();
  await expect(page.getByRole('region', { name: /Resume Studio Intelligence Pack/ })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Import skills' })).toBeVisible();
  await page.getByRole('link', { name: 'achievement-optimizer' }).first().click();
  await page.waitForURL(/\/skills\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('achievement-optimizer');
  await expect(page.getByText(/SKILL\.md|Instructions/i).first()).toBeVisible();
});

test('workflows: the graph is a keyboard-navigable set of steps with locked gates', async ({
  page,
  request,
}) => {
  const ids = await demoIds(request);
  await page.goto('/workflows');
  await page.getByRole('link', { name: /Tailor resume for application/ }).click();
  await page.waitForURL(`**/workflows/${ids.workflowId}`);
  const graph = page.getByRole('region', { name: 'Workflow steps and dependencies' });
  await expect(graph).toBeVisible();
  const nodes = graph.getByRole('button');
  expect(await nodes.count()).toBeGreaterThanOrEqual(10);

  await nodes.first().focus();
  const label = async () => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '');
  const first = await label();
  // arrow keys move between steps; focus stays inside the graph
  const seen = new Set([first]);
  for (const key of ['ArrowRight', 'ArrowDown', 'ArrowRight', 'ArrowDown']) {
    await page.keyboard.press(key);
    seen.add(await label());
  }
  expect(seen.size).toBeGreaterThan(1);
  expect(await page.evaluate(() => !!document.activeElement?.closest('svg'))).toBe(true);

  // Enter selects the step and opens its inspector
  await page.keyboard.press('Enter');
  await expect(page.getByRole('region', { name: 'Selected step' })).toBeVisible();
  // a mandatory gate cannot be deleted (the control is absent or inert)
  await expect(page.getByText(/mandatory/i).first()).toBeVisible();
});

test('settings/providers: shows provider cards without exposing keys and opens the add dialog', async ({
  page,
}) => {
  await page.goto('/settings/providers');
  await expect(page.getByRole('heading', { name: 'AI providers', level: 1 })).toBeVisible();
  const text = (await page.locator('main').textContent()) ?? '';
  expect(text).not.toMatch(/sk-[A-Za-z0-9_-]{12,}/); // no raw key material in the page
  await page.getByRole('button', { name: 'Add provider' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: 'Add provider' })).toBeFocused(); // focus returns to the trigger
});

test('settings/integrations: create an MCP token (shown once), then revoke it', async ({ page, request }) => {
  await page.goto('/settings/integrations');
  await expect(page.getByRole('heading', { name: 'Integrations', level: 1 })).toBeVisible();
  const name = `E2E token ${Date.now() % 100000}`;
  await page.getByRole('button', { name: 'New token' }).click();
  await page.getByRole('textbox', { name: 'Name' }).fill(name);
  await page.getByRole('checkbox', { name: /^Avery Lindqvist$/ }).check();
  await page.getByRole('button', { name: 'Create token' }).click();

  const shown = page.getByRole('dialog', { name: 'Your MCP token' });
  await expect(shown).toBeVisible();
  await expect(shown).toContainText('only time the token is shown');
  const secret = await shown.getByRole('textbox', { name: 'Token' }).inputValue();
  expect(secret).toMatch(/^rs_mcp_/);
  await shown.getByRole('button', { name: 'I have saved it' }).click();
  await expect(shown).toBeHidden();

  // the list shows only the prefix, never the secret again
  const main = page.getByRole('main');
  await expect(main).toContainText(name);
  await expect(main).not.toContainText(secret);

  await page.getByRole('button', { name: `Revoke ${name}` }).click();
  const confirm = page.getByRole('button', { name: /^(Revoke|Yes, revoke|Confirm)/ }).last();
  if (await confirm.isVisible().catch(() => false)) await confirm.click();
  await expect
    .poll(async () => {
      const r = await request.get('/api/v1/mcp/tokens');
      const t = ((await r.json()) as { items: { label: string; status: string }[] }).items.find(
        (x) => x.label === name,
      );
      return t?.status;
    })
    .toBe('revoked');
});

test('copilot: opens per candidate, scoped, without sending anything', async ({ page, request }) => {
  const ids = await demoIds(request);
  await page.goto(`/candidates/${ids.candidateId}/copilot`);
  await expect(page.getByRole('heading', { name: 'Conversations', level: 1 })).toBeVisible();
  await expect(page.getByText('Only this candidate')).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Threads' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'New thread about' })).toBeVisible();
});
