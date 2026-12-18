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

test('the Library names daigram, not Excalidraw, and there is one File menu without links to Excalidraw', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await page.locator('.sidebar-trigger').first().click();
  await expect(page.locator('.sidebar').first()).toContainText('daigram Library');
  await expect(page.locator('.sidebar').first()).not.toContainText('Excalidraw Library');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('main-menu-trigger')).toBeHidden();
  await page.getByRole('button', { name: 'File', exact: true }).click();
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: 'Export & share…' })).toBeVisible();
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
    if (name === 'Participant') expect(placed.find(e => e.customData?.intent?.part === 'lifeline').strokeStyle, 'a dashed lifeline').toBe('dashed');
  });
}

test('a table from the Library takes + and − under it: each row is a rectangle of its own', async ({ page, request }) => {
  await request.delete('/api/elements/clear');
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await page.locator('.sidebar-trigger').first().click();
  await expect.poll(async () => (await stored(page)).length).toBe(6);
  await page.locator('.library-unit').nth((await stored(page)).findIndex(item => item.name === 'Table')).click();
  await page.mouse.click(500, 300);
  const live = async () => (await (await request.get('/api/elements')).json()).elements.filter(e => !e.isDeleted);
  const rows = async () => (await live()).filter(e => e.customData?.intent?.part === 'row');
  const card = async () => (await live()).find(e => e.customData?.intent?.kind === 'table');
  await expect.poll(async () => (await rows()).length).toBe(3);
  expect((await rows()).every(e => e.strokeColor !== 'transparent' && e.type === 'rectangle'), 'a bordered rectangle for each row').toBe(true);
  expect((await live()).filter(e => e.type === 'line'), 'no lines between rows').toHaveLength(0);
  const height = (await card()).height;
  await page.mouse.click(600, 496);

  await page.getByRole('button', { name: 'Add a row' }).click();
  await expect.poll(async () => (await rows()).length).toBe(4);
  const added = (await rows()).at(-1);
  expect(added.groupIds, 'in the table\'s group').toEqual((await card()).groupIds);
  expect((await card()).height).toBeGreaterThan(height);

  await page.getByRole('button', { name: 'Remove the last row' }).click();
  await page.getByRole('button', { name: 'Remove the last row' }).click();
  await expect.poll(async () => (await rows()).length).toBe(2);
  expect((await card()).height).toBeLessThan(height);
});

test('+ grows only the table that is selected, also when two tables have the same node ids', async ({ page, request }) => {
  await request.delete('/api/elements/clear');
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  const place = async () => {
    await page.locator('.sidebar-trigger').first().click();
    await expect.poll(async () => (await stored(page)).length).toBe(6);
    await page.locator('.library-unit').nth((await stored(page)).findIndex(item => item.name === 'Table')).click();
    await page.mouse.click(500, 300);
  };
  const cards = async () => (await (await request.get('/api/elements')).json()).elements.filter(e => !e.isDeleted && e.customData?.intent?.kind === 'table');
  await place();
  await expect.poll(async () => (await cards()).length).toBe(1);
  await page.mouse.click(600, 496);
  for (let i = 0; i < 30; i++) await page.keyboard.press('Shift+ArrowRight');
  await page.mouse.click(1100, 700);
  await place();
  await expect.poll(async () => (await cards()).length).toBe(2);
  const before = (await cards()).map(c => c.height);
  await page.mouse.click(600, 496);
  await page.getByRole('button', { name: 'Add a row' }).click();
  await expect.poll(async () => (await cards()).map((c, i) => c.height > before[i])).toEqual([false, true]);
});

test('stretching a participant from the Library lengthens only its lifeline', async ({ page, request }) => {
  await request.delete('/api/elements/clear');
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await page.locator('.sidebar-trigger').first().click();
  await expect.poll(async () => (await stored(page)).length).toBe(6);
  await page.locator('.library-unit').nth((await stored(page)).findIndex(item => item.name === 'Participant')).click();
  await page.mouse.click(500, 300);
  const live = async () => (await (await request.get('/api/elements')).json()).elements.filter(e => !e.isDeleted);
  const part = async name => (await live()).find(e => e.customData?.intent?.part === name || (name === 'header' && e.type === 'rectangle' && !e.customData?.intent?.part));
  await expect.poll(async () => (await live()).length).toBe(3);
  const before = { header: await part('header'), lifeline: await part('lifeline') };
  await page.mouse.click(640, 296);
  await page.mouse.move(640, 693);
  await page.mouse.down();
  await page.mouse.move(640, 760, { steps: 5 });
  await page.mouse.move(640, 860, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await part('lifeline')).height).toBeGreaterThan(before.lifeline.height + 80);
  await page.getByRole('button', { name: 'Sync to Backend', exact: true }).click();
  const [header, lifeline] = [await part('header'), await part('lifeline')];
  expect(header.width, 'the title box keeps its size').toBeCloseTo(before.header.width, 1);
  expect(header.height).toBeCloseTo(before.header.height, 1);
  expect(lifeline.width, 'the lifeline keeps its thickness').toBeCloseTo(before.lifeline.width, 1);
  expect(lifeline.y, 'and still starts under the title box').toBeCloseTo(header.y + header.height, 0);
  const text = (await live()).find(e => e.type === 'text');
  expect(text.fontSize, 'the title keeps its size').toBeCloseTo(16, 1);
});

test('a browser that had the first four shapes and deleted them gets only the new ones', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await page.evaluate(() => { window.localStorage.setItem('daigram-library-shapes', '1'); window.localStorage.setItem('daigram-library', JSON.stringify([])); });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await expect.poll(async () => (await stored(page)).map(item => item.name).sort()).toEqual(['Participant', 'Table']);
});
