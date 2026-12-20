import { test, expect } from '@playwright/test';

// The test server starts without the tutorial, so a canvas with its id stands in for it.
test.beforeEach(async ({ request }) => {
  await request.delete('/api/canvases/tutorial');
  await request.post('/api/elements/sync', { data: { elements: [] } });
  expect((await request.post('/api/canvases', { data: { name: 'Tutorial' } })).ok()).toBeTruthy();
});
test.afterEach(async ({ request }) => { await request.delete('/api/canvases/tutorial'); });

test('an empty main canvas points to the tutorial, which opens it, and the hint stays gone once dismissed', async ({ page }) => {
  await page.goto('/');
  const hint = page.getByRole('note', { name: 'Tutorial' });
  await expect(hint).toBeVisible();
  await hint.getByRole('button', { name: 'Dismiss' }).click();
  await expect(hint).toBeHidden();
  await page.reload();
  await page.waitForTimeout(1500);
  await expect(hint).toBeHidden();
});

test('opening the tutorial from the hint switches to its canvas', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('note', { name: 'Tutorial' }).getByRole('button', { name: 'Open the tutorial' }).click();
  await expect(page).toHaveURL(/\/c\/tutorial/);
});

test('a canvas with something on it shows no hint', async ({ page, request }) => {
  await request.post('/api/elements', { data: { type: 'rectangle', x: 300, y: 300, width: 100, height: 60 } });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await page.waitForTimeout(1500);
  await expect(page.getByRole('note', { name: 'Tutorial' })).toBeHidden();
});
