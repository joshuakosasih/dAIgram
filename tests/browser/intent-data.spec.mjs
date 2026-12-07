import { test, expect } from '@playwright/test';
import { base } from './fixtures.mjs';
import { paintedBox } from './canvas-pixels.mjs';

const BLUE = [165, 216, 255]; // #a5d8ff
const record = { intent: { id: 'orders', kind: 'database' } };
const target = { ...base, id: 'orders', type: 'rectangle', x: 300, y: 250, width: 200, height: 120, backgroundColor: '#a5d8ff', index: 'a0', customData: record };

test('the extra data on an element survives an edit in the browser', async ({ page, request }) => {
  expect((await request.post('/api/elements/sync', { data: { elements: [target] } })).ok()).toBeTruthy();
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await expect.poll(() => paintedBox(page, BLUE)).not.toBeNull();
  const box = await paintedBox(page, BLUE);
  const [x, y] = [(box.left + box.right) / 2, (box.top + box.bottom) / 2];

  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 150, y + 90, { steps: 8 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Sync to Backend', exact: true }).click();

  const stored = async () => (await (await request.get('/api/elements')).json()).elements.find(e => e.id === 'orders');
  await expect.poll(async () => (await stored()).x).not.toBe(300);
  expect((await stored()).customData).toEqual(record);
});
