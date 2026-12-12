import { test, expect } from '@playwright/test';

const stored = page => page.evaluate(() => JSON.parse(window.localStorage.getItem('daigram-library') ?? '[]'));

test('the Library gets a database, a queue, a cloud and a person once, and a deleted one stays deleted', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await expect.poll(async () => (await stored(page)).map(item => item.name).sort()).toEqual(['Cloud', 'Database', 'Person', 'Queue']);
  const items = await stored(page);
  // Each is a few elements, grouped, and the label is on the box that arrows will attach to.
  for (const item of items) {
    expect(item.elements.length).toBeGreaterThanOrEqual(3);
    expect(item.elements.some(e => e.type === 'text')).toBe(true);
    expect(new Set(item.elements.flatMap(e => e.groupIds)).size).toBe(1);
  }

  await page.evaluate(() => window.localStorage.setItem('daigram-library', JSON.stringify([])));
  await page.reload();
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await page.waitForTimeout(1000);
  expect(await stored(page)).toEqual([]);
});

test('a shape from the Library is placed as grouped pieces', async ({ page, request }) => {
  await request.delete('/api/elements/clear');
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await page.locator('.sidebar-trigger').first().click();
  await expect.poll(async () => (await stored(page)).length).toBe(4);
  await page.locator('.library-unit').first().click();
  await page.mouse.click(300, 300);
  await expect.poll(async () => (await (await request.get('/api/elements')).json()).elements.filter(e => !e.isDeleted).length).toBeGreaterThanOrEqual(3);
  const placed = (await (await request.get('/api/elements')).json()).elements.filter(e => !e.isDeleted);
  expect(placed.some(e => e.type === 'line') && placed.some(e => e.type === 'ellipse')).toBe(true);
  expect(new Set(placed.filter(e => e.type !== 'text').flatMap(e => e.groupIds ?? [])).size).toBe(1);
});
