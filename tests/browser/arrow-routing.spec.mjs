import { test, expect } from '@playwright/test';

const shape = (id, x, y, w = 100, h = 60) => ({ id, type: 'rectangle', x, y, width: w, height: h });
const syncButton = page => page.getByRole('button', { name: 'Sync to Backend', exact: true });

test('the page keeps a routed arrow\'s path, and a sync writes the same path back', async ({ page, request }) => {
  await request.post('/api/elements/batch', { data: { replace: true, elements: [shape('A', 0, 0), shape('W', 200, -60, 40, 180), shape('C', 400, 0),
    { id: 'ar', type: 'arrow', x: 0, y: 0, width: 10, height: 0, start: { id: 'A' }, end: { id: 'C' }, elbowed: true }] } });
  const before = (await (await request.get('/api/elements/ar')).json()).element;
  expect(before.points.length).toBeGreaterThan(2);
  await page.goto('/');
  await expect(syncButton(page)).toBeEnabled();
  const done = page.waitForResponse(r => r.url().endsWith('/api/elements/sync') && r.request().method() === 'POST');
  await syncButton(page).click();
  expect((await done).ok()).toBeTruthy();
  const after = (await (await request.get('/api/elements/ar')).json()).element;
  expect(after.elbowed).toBe(true);
  expect(after.points).toEqual(before.points);
  expect([after.x, after.y]).toEqual([before.x, before.y]);
  await request.delete('/api/elements/clear');
});
