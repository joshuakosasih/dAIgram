import { test, expect } from '@playwright/test';
import { base } from './fixtures.mjs';
import { paintedBox } from './canvas-pixels.mjs';

const BLUE = [165, 216, 255]; // #a5d8ff
const RED = [255, 201, 201]; // #ffc9c9
const rect = (id, color) => ({ ...base, id, type: 'rectangle', x: 300, y: 250, width: 200, height: 120, backgroundColor: color, index: 'a0' });
const idsOf = async (request, prefix = '') => (await (await request.get(`${prefix}/api/elements`)).json()).elements.filter(e => !e.isDeleted).map(e => e.id);

test('a page at /c/<id> shows and edits that canvas, never the main one', async ({ page, request }) => {
  const { canvas } = await (await request.post('/api/canvases', { data: { name: 'Browser test' } })).json();
  const prefix = `/c/${canvas.id}`;
  try {
    expect((await request.post('/api/elements/sync', { data: { elements: [rect('on-main', '#ffc9c9')] } })).ok()).toBeTruthy();
    expect((await request.post(`${prefix}/api/elements/sync`, { data: { elements: [rect('on-other', '#a5d8ff')] } })).ok()).toBeTruthy();

    await page.goto(prefix);
    await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
    await expect.poll(() => paintedBox(page, BLUE)).not.toBeNull();
    expect(await paintedBox(page, RED)).toBeNull();

    // Its own socket: a change made on its address reaches the page, one made on the main canvas does not.
    const before = await paintedBox(page, BLUE);
    await request.put('/api/elements/on-main', { data: { backgroundColor: '#a5d8ff' } });
    await request.put(`${prefix}/api/elements/on-other`, { data: { x: 700 } });
    await expect.poll(async () => (await paintedBox(page, BLUE))?.left).toBeGreaterThan(before.left + 100);

    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'File', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Clear canvas' }).click();
    await expect.poll(() => idsOf(request, prefix)).toEqual([]);
    expect(await idsOf(request)).toEqual(['on-main']);
  } finally {
    await request.delete(`/api/canvases/${canvas.id}`);
  }
});

test('a page at a canvas that does not exist is a 404, not the main canvas', async ({ page }) => {
  const response = await page.goto('/c/does-not-exist');
  expect(response.status()).toBe(404);
});

test('a page whose canvas is deleted says so and stops reconnecting', async ({ page, request }) => {
  const { canvas } = await (await request.post('/api/canvases', { data: { name: 'Doomed' } })).json();
  await page.goto(`/c/${canvas.id}`);
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  let sockets = 0;
  page.on('websocket', () => { sockets += 1; });
  await request.delete(`/api/canvases/${canvas.id}`);
  await expect(page.getByText('This canvas no longer exists.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open the main canvas' })).toBeVisible();
  await page.waitForTimeout(3500);
  expect(sockets).toBe(0);
});
