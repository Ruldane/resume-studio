import { expect, type Page, test } from '@playwright/test';
import { demoIds } from './helpers';

// Nothing here clicks Tailor / Draft / Generate / Send: those start model calls. Only deterministic paths are used.
const TABS = ['Brief', 'Resume', 'Letter', 'Questions', 'Packet', 'Interview'] as const;
// 1x1 transparent PNG
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

async function openApp(page: Page, id: string, tab?: (typeof TABS)[number]) {
  await page.goto(`/applications/${id}`);
  await expect(page.getByRole('tablist', { name: 'Application workspace' })).toBeVisible();
  if (tab) await page.getByRole('tab', { name: new RegExp(`^${tab}`) }).click();
}

test('applications list opens the case file with its six workspace tabs', async ({ page, request }) => {
  const ids = await demoIds(request);
  await page.goto('/applications');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page
    .getByRole('link', { name: /Applied AI Engineer/ })
    .first()
    .click();
  await page.waitForURL(`**/applications/${ids.applicationId}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Applied AI Engineer' })).toBeVisible();
  for (const t of TABS) {
    await page.getByRole('tab', { name: new RegExp(`^${t}`) }).click();
    await expect(page.getByRole('tab', { name: new RegExp(`^${t}`) })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.getByRole('tabpanel', { name: new RegExp(`^${t}`) })).toBeVisible();
  }
});

test('tabs are operable with arrow keys', async ({ page, request }) => {
  await openApp(page, (await demoIds(request)).applicationId, 'Brief');
  await page.getByRole('tab', { name: /^Brief/ }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: /^Resume/ })).toBeFocused();
});

test('questions: a pasted sponsorship question is typed as work authorization and needs confirmation (A18)', async ({
  page,
  request,
}) => {
  const ids = await demoIds(request);
  await openApp(page, ids.applicationId, 'Questions');
  const wording = `Do you need visa sponsorship to work in Canada? (E2E ${Date.now() % 100000}, max 120 characters)`;
  await page.getByRole('textbox', { name: 'Paste one or several questions' }).fill(`1. ${wording}`);
  await page.getByRole('button', { name: 'Add questions' }).click();
  await expect(page.getByText(/1 question added/)).toBeVisible();

  const card = page.getByRole('article', { name: wording });
  await expect(card).toBeVisible();
  await expect(card.getByRole('combobox', { name: 'Question type' })).toHaveValue('work_authorization');
  await expect(card).toContainText('Personal fact');
  await expect(card).toContainText(/120/); // the stated limit is detected
  // personal facts are never drafted by the AI: no draft button, the candidate answers
  await expect(card.getByRole('button', { name: /^Draft/ })).toHaveCount(0);

  // tidy: remove the question again so the demo application stays as seeded
  const items = (
    (await (await request.get(`/api/v1/applications/${ids.applicationId}/questions`)).json()) as {
      items: { id: string; originalText: string }[];
    }
  ).items;
  for (const q of items.filter((x) => x.originalText === wording))
    await request.delete(`/api/v1/questions/${q.id}`);
});

test.describe('import from screenshot (provider calls are intercepted)', () => {
  const importRoute = '**/api/v1/questions/import-image';

  async function openImport(page: Page, id: string) {
    await openApp(page, id, 'Questions');
    await page.getByRole('button', { name: 'Import from screenshot' }).click();
    return page.getByRole('region', { name: 'Import questions from a screenshot' });
  }

  test('needs consent and a file before anything is sent; refusals are explained', async ({
    page,
    request,
  }) => {
    const panel = await openImport(page, (await demoIds(request)).applicationId);
    const read = panel.getByRole('button', { name: 'Read screenshot' });
    await expect(read).toBeDisabled();
    await panel
      .getByLabel(/^Screenshot/)
      .setInputFiles({ name: 'q.png', mimeType: 'image/png', buffer: PNG });
    await expect(read).toBeDisabled();
    await panel.getByRole('checkbox', { name: /I consent to sending this screenshot/ }).check();
    await expect(read).toBeEnabled();

    let sent = 0;
    await page.route(importRoute, (route) => {
      sent++;
      return route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            code: 'policy_blocked',
            message:
              'The default AI provider is not marked as accepting image input. Paste the questions as text instead; nothing was stored.',
          },
        }),
      });
    });
    await read.click();
    await expect(panel.getByRole('alert')).toContainText('Paste the questions as text instead');
    expect(sent).toBe(1);
  });

  test('extracted wording is shown for editing, then stored only after confirmation', async ({
    page,
    request,
  }) => {
    const panel = await openImport(page, (await demoIds(request)).applicationId);
    const calls: string[] = [];
    await page.route(importRoute, (route) => {
      const type = route.request().headers()['content-type'] ?? '';
      calls.push(type.startsWith('multipart/form-data') ? 'extract' : 'confirm');
      if (type.startsWith('multipart/form-data')) {
        const body = route.request().postData() ?? '';
        expect(body).toContain('name="consent"');
        return route.fulfill({
          contentType: 'application/json',
          body: JSON.stringify({
            stored: false,
            unreadable: false,
            text: '1. Tell us about a time you shipped under pressure.',
            notes: null,
          }),
        });
      }
      expect(JSON.parse(route.request().postData() ?? '{}').text).toBe(
        '1. Tell us about a time you shipped late (edited).',
      );
      return route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ created: 1, skippedDuplicates: 0, items: [] }),
      });
    });
    await panel
      .getByLabel(/^Screenshot/)
      .setInputFiles({ name: 'q.png', mimeType: 'image/png', buffer: PNG });
    await panel.getByRole('checkbox', { name: /I consent to sending this screenshot/ }).check();
    await panel.getByRole('button', { name: 'Read screenshot' }).click();

    const text = panel.getByRole('textbox', { name: /Extracted wording/ });
    await expect(text).toHaveValue('1. Tell us about a time you shipped under pressure.');
    expect(calls).toEqual(['extract']); // nothing stored yet
    await text.fill('1. Tell us about a time you shipped late (edited).');
    await panel.getByRole('button', { name: 'Add these questions' }).click();
    await expect(page.getByText(/1 question added from the screenshot/)).toBeVisible();
    expect(calls).toEqual(['extract', 'confirm']);
  });

  test('the real endpoint refuses an upload without consent and stores nothing (no model call)', async ({
    request,
  }) => {
    const ids = await demoIds(request);
    const res = await request.post('/api/v1/questions/import-image', {
      multipart: {
        applicationId: ids.applicationId,
        consent: 'false',
        file: { name: 'q.png', mimeType: 'image/png', buffer: PNG },
      },
    });
    expect(res.status()).toBeGreaterThanOrEqual(400);
    expect((await res.json()).error.message).toMatch(/consent|Nothing was uploaded/i);
  });
});

test('packet: preflight is blocked until everything is approved, and nothing can be built', async ({
  page,
  request,
}) => {
  await openApp(page, (await demoIds(request)).applicationId, 'Packet');
  const panel = page.getByRole('tabpanel', { name: /^Packet/ });
  await expect(panel.getByRole('list', { name: 'Packet checklist' })).toBeVisible();
  await expect(panel.getByText('The packet is blocked')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Build ZIP' })).toBeDisabled();
  await expect(
    panel.getByText('Nothing is sent to an employer; you submit the application yourself.'),
  ).toBeVisible();
});

test('letter and interview tabs render their provider-free states without sending anything', async ({
  page,
  request,
}) => {
  const ids = await demoIds(request);
  await openApp(page, ids.applicationId, 'Letter');
  await expect(page.getByRole('button', { name: 'Draft a new version' })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Letter status' })).toBeVisible();
  await page.getByRole('tab', { name: /^Interview/ }).click();
  await expect(page.getByRole('tabpanel', { name: /^Interview/ })).toBeVisible();
});
