import { test, expect } from '@playwright/test';

const evidence = { grade: 'cited', file: 'src/a b/pay.ts', lines: [5, 7], commit: 'a1b2c3d4', quote: 'pay()' };
const rect = { id: 'a', type: 'rectangle', x: 100, y: 200, width: 160, height: 80, customData: { evidence } };
const plain = { id: 'p', type: 'rectangle', x: 100, y: 400, width: 160, height: 80 };
const arrow = { id: 'ar', type: 'arrow', x: 400, y: 300, width: 200, height: 0, points: [[0, 0], [200, 0]], customData: { evidence: { grade: 'parsed', file: 'db/001.sql' } } };
const TEMPLATE = 'https://example.test/blob/{commit}/{file}#L{start}-L{end}';
const URL_OF_RECT = 'https://example.test/blob/a1b2c3d4/src/a%20b/pay.ts#L5-L7';

async function open(page, request, urlTemplate) {
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await request.post('/api/elements/batch', { data: { elements: [rect, plain, arrow] } });
  await page.route('**/api/evidence', route => route.fulfill({ json: { urlTemplate } }));
  await page.addInitScript(() => { window.opened = []; window.open = (...args) => { window.opened.push(args); return null; }; });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await page.waitForTimeout(1500);
}

test('an element with evidence has a badge that links to the source, and the card offers it too', async ({ page, request }) => {
  await open(page, request, TEMPLATE);
  await expect(page.locator('.evidence-badge')).toHaveCount(2);
  const badge = page.getByRole('link', { name: 'Evidence: cited · src/a b/pay.ts:5-7' });
  await expect(badge).toHaveAttribute('href', URL_OF_RECT);
  await page.mouse.click(180, 252);
  await expect(page.getByRole('link', { name: 'Open source' })).toHaveAttribute('href', URL_OF_RECT);
});

test('Alt and a click opens the source of a shape, and is an ordinary click on one with none', async ({ page, request }) => {
  await open(page, request, TEMPLATE);
  await page.keyboard.down('Alt');
  await page.mouse.click(180, 292);
  await page.keyboard.up('Alt');
  expect(await page.evaluate(() => window.opened)).toEqual([[URL_OF_RECT, '_blank', 'noopener']]);
  await page.keyboard.down('Alt');
  await page.mouse.click(180, 452);
  await page.keyboard.up('Alt');
  await expect(page.getByRole('group', { name: 'Element actions' }), 'the plain box is selected').toBeVisible();
  expect(await page.evaluate(() => window.opened.length)).toBe(1);
});

test('the badge follows the canvas when it is scrolled', async ({ page, request }) => {
  await open(page, request, TEMPLATE);
  const badge = page.locator('.evidence-badge').first();
  const before = await badge.boundingBox();
  await page.mouse.move(700, 500);
  await page.mouse.wheel(0, 120);
  await expect.poll(async () => (await badge.boundingBox()).y).toBeLessThan(before.y - 80);
});

test('the badge of a labelled arrow leaves its label uncovered', async ({ page, request }) => {
  await open(page, request, null);
  const badge = page.getByRole('button', { name: 'Evidence: parsed · db/001.sql' });
  const bare = await badge.boundingBox();
  await request.post('/api/elements/batch', { data: { elements: [{ ...arrow, id: 'named', y: 500, label: { text: 'SQL' }, customData: { evidence: { grade: 'inferred' } } }] } });
  const named = page.getByRole('button', { name: 'Evidence: inferred' });
  await expect(named).toBeVisible();
  const box = await named.boundingBox();
  expect(box.x + box.width / 2, 'right of the middle, past the label').toBeGreaterThan(bare.x + bare.width / 2 + 8);
});

test('with no address a badge shows the card of its element, an arrow too, and no address is offered', async ({ page, request }) => {
  await open(page, request, null);
  await page.getByRole('button', { name: 'Evidence: parsed · db/001.sql' }).click();
  const actions = page.getByRole('group', { name: 'Element actions' });
  await expect(actions.getByLabel('Evidence')).toContainText('db/001.sql');
  await expect(actions.getByRole('link', { name: 'Open source' })).toHaveCount(0);
});

test('an address that asks for lines is not made up for evidence that has none', async ({ page, request }) => {
  await open(page, request, TEMPLATE);
  await expect(page.getByRole('button', { name: 'Evidence: parsed · db/001.sql' })).toBeVisible();
});
