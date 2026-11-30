import { expect, test as setup } from '@playwright/test';

setup('demo login', async ({ request }) => {
  const res = await request.post('/api/v1/auth/demo', { data: {} });
  expect(res.ok()).toBeTruthy();
  await request.storageState({ path: 'e2e/.auth/state.json' });
});
