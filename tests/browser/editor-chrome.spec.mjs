import { test, expect } from '@playwright/test';
import { base } from './fixtures.mjs';
import { settled } from './canvas-pixels.mjs';

const BLUE = [165, 216, 255]; // #a5d8ff
const box = (id, x, y, height, frameId = null, index = 'a1') => ({ ...base, id, type: 'rectangle', x, y, width: 200, height, backgroundColor: '#a5d8ff', frameId, index });

async function open(page, request, elements) {
  expect((await request.post('/api/elements/sync', { data: { elements } })).ok()).toBeTruthy();
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
}

const toolbarBottom = async (page) => {
  const bar = await page.locator('.App-toolbar').boundingBox();
  return bar.y + bar.height;
};

test('a tall frame gone to from the list lands under the toolbar', async ({ page, request }) => {
  await page.addInitScript(() => localStorage.setItem('daigram-canvas-panel', 'open'));
  await open(page, request, [{ ...base, id: 'f', type: 'frame', name: 'Tall', x: 0, y: 0, width: 400, height: 2000, index: 'a0' }, box('b', 100, 4, 1992, 'f')]);
  await page.getByRole('treeitem', { name: 'Tall' }).click();
  await page.waitForTimeout(1000);
  expect((await settled(page, BLUE)).top).toBeGreaterThan(await toolbarBottom(page));
});

test('a canvas opened with content behind the toolbar shows it below', async ({ page, request }) => {
  await open(page, request, [box('b', 500, 0, 300)]);
  await expect.poll(async () => (await settled(page, BLUE)).top).toBeGreaterThan(await toolbarBottom(page));
  // Moved, not blown up to fill the view.
  const shown = await settled(page, BLUE);
  expect(shown.right - shown.left).toBeLessThan(220);
});

test('the comments panel sits beside the canvas, not over it', async ({ page, request }) => {
  await open(page, request, [box('b', 300, 300, 100)]);
  await page.getByRole('button', { name: /^Comments/ }).click();
  const panel = await page.getByRole('complementary', { name: 'Comments' }).boundingBox();
  const canvas = await page.locator('canvas.interactive').boundingBox();
  expect(canvas.x + canvas.width).toBeLessThanOrEqual(panel.x);
});

test('a failed auto-save says so, and Save now clears it once it gets through', async ({ page, request }) => {
  await open(page, request, [box('b', 300, 300, 100)]);
  await page.route('**/api/elements/sync', route => route.fulfill({ status: 500, json: { success: false, error: 'disk full' } }));
  await page.mouse.click(400, 402);
  await page.keyboard.press('ArrowRight');
  await expect(page.getByText('Not saved')).toBeVisible();
  await page.unroute('**/api/elements/sync');
  await page.getByRole('button', { name: 'Save now', exact: true }).click();
  await expect(page.getByText('Not saved')).toHaveCount(0);
});

test('a failed auto-save is not replaced by the Saved of a save before it', async ({ page, request }) => {
  await open(page, request, [box('b', 300, 300, 100)]);
  await page.mouse.click(400, 402);
  await page.getByRole('button', { name: 'Save now', exact: true }).click();
  await expect(page.locator('.sync-success')).toBeVisible();
  await page.route('**/api/elements/sync', route => route.fulfill({ status: 500, json: { success: false, error: 'disk full' } }));
  await page.mouse.click(400, 402);
  await page.keyboard.press('ArrowRight');
  await expect(page.getByText('Not saved')).toBeVisible();
  await page.waitForTimeout(1500);
  await expect(page.getByText('Not saved')).toBeVisible();
});

test('on a narrow screen a failed auto-save marks More', async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  expect((await request.post('/api/elements/sync', { data: { elements: [box('b', 100, 300, 100)] } })).ok()).toBeTruthy();
  await page.goto('/');
  await settled(page, BLUE);
  await page.route('**/api/elements/sync', route => route.fulfill({ status: 500, json: { success: false, error: 'disk full' } }));
  const shown = await settled(page, BLUE);
  await page.mouse.click((shown.left + shown.right) / 2, shown.bottom - 1);
  await page.keyboard.press('ArrowRight');
  await page.getByRole('button', { name: 'More (not saved)' }).click();
  await expect(page.getByRole('menuitem', { name: 'Save now (not saved)' })).toBeVisible();
  await page.screenshot({ path: 'test-results/unsaved-phone.png' });
});

test('a failed auto-save stops saying so once the server’s news leaves nothing to save', async ({ page, request }) => {
  await open(page, request, [box('b', 300, 300, 100)]);
  await page.route('**/api/elements/sync', route => route.fulfill({ status: 500, json: { success: false, error: 'disk full' } }));
  await page.mouse.click(400, 402);
  await page.keyboard.press('ArrowRight');
  await expect(page.getByText('Not saved')).toBeVisible();
  expect((await request.delete('/api/elements/clear')).ok()).toBeTruthy();
  await expect(page.getByText('Not saved')).toHaveCount(0);
});
