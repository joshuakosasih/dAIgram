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

test('the server can tell the open canvas to select elements, so a change made from outside shows where it landed', async ({ page, request }) => {
  const second = { ...target, id: 'queue', x: 700, y: 250, customData: { intent: { id: 'queue', kind: 'box' } } };
  expect((await request.post('/api/elements/sync', { data: { elements: [target, second] } })).ok()).toBeTruthy();
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await expect.poll(() => paintedBox(page, BLUE)).not.toBeNull();

  expect((await request.post('/api/elements/select', { data: { ids: ['queue'] } })).ok()).toBeTruthy();
  await expect.poll(async () => (await (await request.get('/api/selection')).json()).selectedElementIds).toEqual(['queue']);
});

test('elements created and selected straight after are selected, even when several arrive together', async ({ page, request }) => {
  expect((await request.post('/api/elements/sync', { data: { elements: [target] } })).ok()).toBeTruthy();
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await expect.poll(() => paintedBox(page, BLUE)).not.toBeNull();

  const fresh = ['a', 'b', 'c'].map((id, i) => ({ id: `fresh-${id}`, type: 'rectangle', x: 900, y: 100 + i * 100, width: 100, height: 60 }));
  expect((await request.post('/api/elements/batch', { data: { elements: fresh } })).ok()).toBeTruthy();
  expect((await request.post('/api/elements/select', { data: { ids: fresh.map(e => e.id) } })).ok()).toBeTruthy();
  await expect.poll(async () => ((await (await request.get('/api/selection')).json()).selectedElementIds ?? []).sort()).toEqual(['fresh-a', 'fresh-b', 'fresh-c']);
});
