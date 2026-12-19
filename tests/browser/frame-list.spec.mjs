import { test, expect } from '@playwright/test';
import { base } from './fixtures.mjs';

const frame = (id, name, x, index) => ({ ...base, id, type: 'frame', name, x, y: 0, width: 800, height: 500, index });
const ready = async page => { await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled(); };

test.beforeEach(async ({ request }) => {
  await request.delete('/api/canvases/other');
  await request.post('/api/elements/sync', { data: { elements: [frame('fa', 'Alpha', 0, 'a0'), frame('fb', 'Beta', 1200, 'a1')] } });
});
test.afterEach(async ({ request }) => { await request.delete('/api/canvases/other'); });

test.describe('a first visit', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('finds the side panel open with the frames in it, and a panel that was closed stays closed', async ({ page }) => {
    await page.goto('/');
    await ready(page);
    await expect(page.getByRole('complementary', { name: 'Canvases' })).toBeVisible();
    await expect(page.getByRole('treeitem')).toHaveText(['Alpha', 'Beta']);
    await page.getByRole('button', { name: 'Hide the canvases panel' }).click();
    await page.reload();
    await ready(page);
    await expect(page.getByRole('complementary', { name: 'Canvases' })).toBeHidden();
  });
});

test('+ Frame is at the end of the frame list, and nothing of the frames is left at the bottom of the canvas', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('daigram-canvas-panel', 'open'));
  await page.goto('/');
  await ready(page);
  const list = page.getByRole('tree', { name: 'Frames' });
  await expect(list.getByRole('button', { name: 'Add frame' })).toBeVisible();
  await expect(page.getByRole('toolbar', { name: 'Frames' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Focus' })).toHaveCount(0);
});

test('+ Frame opens the new frame\'s name to type', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('daigram-canvas-panel', 'open'));
  await page.goto('/');
  await ready(page);
  await page.getByRole('button', { name: 'Add frame' }).click();
  await expect(page.getByRole('textbox', { name: 'Frame name' })).toBeFocused();
  await page.keyboard.type('Gamma');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('treeitem')).toHaveText(['Alpha', 'Beta', 'Gamma']);
});

test('the frames of another canvas open when its row is expanded, and one goes to that canvas and frame', async ({ page, request }) => {
  expect((await request.post('/api/canvases', { data: { name: 'Other' } })).ok()).toBeTruthy();
  await request.post('/c/other/api/elements/sync', { data: { elements: [frame('oa', 'North', 0, 'a0'), frame('ob', 'South', 1200, 'a1')] } });
  await page.addInitScript(() => localStorage.setItem('daigram-canvas-panel', 'open'));
  await page.goto('/');
  await ready(page);
  await page.getByRole('button', { name: 'Show the frames of Other' }).click();
  await expect(page.getByRole('tree', { name: 'Frames of other' }).getByRole('treeitem')).toHaveText(['North', 'South']);

  await page.getByRole('tree', { name: 'Frames of other' }).getByRole('treeitem', { name: 'South' }).click();
  await expect(page).toHaveURL(/\/c\/other#frame=ob$/);
  await ready(page);
  await expect(page.getByRole('treeitem', { name: /^South/ })).toHaveAttribute('aria-selected', 'true');
});

test('a rename left open when the panel is closed is not open again when it comes back', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('daigram-canvas-panel', 'open'));
  await page.goto('/');
  await ready(page);
  await page.getByRole('button', { name: 'Add frame' }).click();
  await expect(page.getByRole('textbox', { name: 'Frame name' })).toBeFocused();
  await page.getByRole('button', { name: 'Hide the canvases panel' }).click();
  await page.getByRole('button', { name: 'Canvases' }).click();
  await expect(page.getByRole('treeitem')).toHaveText(['Alpha', 'Beta', 'Frame 1']);
  await expect(page.getByRole('textbox', { name: 'Frame name' })).toHaveCount(0);
});
