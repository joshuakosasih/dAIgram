import { test, expect } from '@playwright/test';

const stored = page => page.evaluate(() => JSON.parse(window.localStorage.getItem('daigram-library') ?? '[]'));

test('the Library gets a database, a queue, a cloud, a person, a table and a participant once, and a deleted one stays deleted', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await expect.poll(async () => (await stored(page)).map(item => item.name).sort()).toEqual(['Cloud', 'Database', 'Participant', 'Person', 'Queue', 'Table']);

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
  await expect.poll(async () => (await stored(page)).length).toBe(6);
  await page.locator('.library-unit').first().click();
  await page.mouse.click(300, 300);
  await expect.poll(async () => (await (await request.get('/api/elements')).json()).elements.filter(e => !e.isDeleted).length).toBeGreaterThanOrEqual(3);
  const placed = (await (await request.get('/api/elements')).json()).elements.filter(e => !e.isDeleted);
  expect(placed.some(e => e.type === 'line') && placed.some(e => e.type === 'ellipse')).toBe(true);
  expect(new Set(placed.filter(e => e.type !== 'text').flatMap(e => e.groupIds ?? [])).size).toBe(1);
});

test('the Library names daigram, not Excalidraw, and the menu links to daigram, not to Excalidraw', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await page.locator('.sidebar-trigger').first().click();
  await expect(page.locator('.sidebar').first()).toContainText('daigram Library');
  await expect(page.locator('.sidebar').first()).not.toContainText('Excalidraw Library');
  await page.keyboard.press('Escape');
  await page.locator('button[data-testid="main-menu-trigger"]').first().click();
  const menu = page.locator('.dropdown-menu').first();
  await expect(menu.getByRole('link', { name: 'daigram on GitHub' })).toHaveAttribute('href', 'https://github.com/joshuakosasih/daigram');
  await expect(menu).not.toContainText('Excalidraw');
  await expect(menu).not.toContainText('Discord');
});

for (const [name, parts] of [['Table', ['header', 'row']], ['Participant', ['lifeline']]]) {
  test(`the ${name} from the Library is placed as one group`, async ({ page, request }) => {
    await request.delete('/api/elements/clear');
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
    await page.locator('.sidebar-trigger').first().click();
    await expect.poll(async () => (await stored(page)).length).toBe(6);
    await page.locator('.library-unit').nth((await stored(page)).findIndex(item => item.name === name)).click();
    await page.mouse.click(500, 300);
    await expect.poll(async () => (await (await request.get('/api/elements')).json()).elements.filter(e => !e.isDeleted).length).toBeGreaterThanOrEqual(3);
    const placed = (await (await request.get('/api/elements')).json()).elements.filter(e => !e.isDeleted);
    const intents = placed.map(e => e.customData?.intent?.part).filter(Boolean);
    for (const part of parts) expect(intents).toContain(part);
    expect(new Set(placed.filter(e => e.type !== 'text').flatMap(e => e.groupIds ?? [])).size, 'one group, picked up as one').toBe(1);
  });
}

test('a browser that had the first four shapes and deleted them gets only the new ones', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await page.evaluate(() => { window.localStorage.setItem('daigram-library-shapes', '1'); window.localStorage.setItem('daigram-library', JSON.stringify([])); });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await expect.poll(async () => (await stored(page)).map(item => item.name).sort()).toEqual(['Participant', 'Table']);
});
