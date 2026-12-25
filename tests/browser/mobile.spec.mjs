import { test, expect } from '@playwright/test';

// A phone held upright: narrow, touch, coarse pointer.
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

const stamp = Date.now().toString(36);
const sync = page => page.getByRole('button', { name: 'More', exact: true });
const ready = page => expect(page.locator('.compact-bar .status-connected')).toBeVisible();
const box = async locator => (await locator.boundingBox());

async function make(request, name) {
  return (await (await request.post('/api/canvases', { data: { name } })).json()).canvas;
}

test('the page fits the screen: no sideways scroll, one slim header row', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  const { clientWidth, scrollWidth } = await page.evaluate(() => ({ clientWidth: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth }));
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
  expect((await box(page.locator('.compact-bar'))).height).toBeLessThan(70);
  await expect(page.locator('.header')).toHaveCount(0);
});

test('it starts locked, and Edit unlocks the drawing tools', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  const rectangle = page.getByRole('radio', { name: 'Rectangle', exact: true });
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
  await expect(rectangle).toHaveCount(0);
  await expect(page.locator('.App-bottom-bar > .Island')).toBeHidden();
  await page.getByRole('button', { name: 'Edit', exact: true }).tap();
  await expect(page.getByRole('button', { name: 'Done', exact: true })).toBeVisible();
  await expect(rectangle).toBeVisible();
  await page.getByRole('button', { name: 'Done', exact: true }).tap();
  await expect(rectangle).toHaveCount(0);
});

test('the canvases panel covers the canvas instead of squeezing it, and choosing a canvas closes it and keeps the lock', async ({ page, request }) => {
  const other = await make(request, `Phone ${stamp}`);
  try {
    await page.goto('/');
    await ready(page);
    await page.getByRole('button', { name: 'Edit', exact: true }).tap();
    const before = (await box(page.locator('.canvas-stage'))).width;
    await page.getByRole('button', { name: 'Canvases' }).tap();
    const panel = page.getByRole('complementary', { name: 'Canvases' });
    await expect(panel).toBeVisible();
    expect((await box(page.locator('.canvas-stage'))).width).toBe(before);
    expect((await box(panel)).width).toBeLessThanOrEqual(320);
    // The backdrop closes it.
    await page.locator('.panel-backdrop').tap({ position: { x: 360, y: 400 } });
    await expect(panel).toHaveCount(0);
    await page.getByRole('button', { name: 'Canvases' }).tap();
    await panel.getByRole('button', { name: `Phone ${stamp}`, exact: true }).tap();
    await expect(page).toHaveURL(new RegExp(`/c/${other.id}$`));
    await expect(panel).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Done', exact: true })).toBeVisible();
  } finally { await request.delete(`/api/canvases/${other.id}`); }
});

test('chat and comments rise from the bottom and leave the top of the canvas in view', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  for (const name of ['Chat', 'Comments']) {
    await page.getByRole('button', { name: new RegExp(`^${name}`) }).tap();
    const sheet = page.locator(name === 'Chat' ? '.ai-drawer' : '.comment-panel');
    await expect(sheet).toBeVisible();
    const b = await box(sheet);
    expect(b.x).toBe(0);
    expect(b.width).toBe(390);
    expect(b.y + b.height).toBeLessThanOrEqual(844);
    expect(b.y).toBeGreaterThan(844 * 0.3);
    await page.getByRole('button', { name: new RegExp(`^${name}`) }).tap();
  }
});

test('Save now and Clear canvas are behind More', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await sync(page).tap();
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: 'Save now' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Clear canvas' })).toBeVisible();
  await page.mouse.click(100, 600);
  await expect(menu).toHaveCount(0);
  await sync(page).tap();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
});

test('More lists a host\'s links where their group says, and not the export dialog\'s', async ({ page }) => {
  await page.route('**/api/nav', route => route.fulfill({ json: { success: true, links: [
    { label: 'Account', href: '/host-account' },
    { label: 'Shared pictures', href: '/host-shares', group: 'file' },
    { label: 'GitHub', href: '/host-export', group: 'export' },
  ] } }));
  await page.goto('/');
  await ready(page);
  await sync(page).tap();
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: 'Account' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Shared pictures' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'GitHub' })).toHaveCount(0);
});

test('Clear canvas is off while the canvas is locked', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await sync(page).tap();
  await expect(page.getByRole('menuitem', { name: 'Clear canvas' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Edit', exact: true }).tap();
  await sync(page).tap();
  await expect(page.getByRole('menuitem', { name: 'Clear canvas' })).toBeEnabled();
});

test('a panel opened on a phone is not remembered for a wide screen', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await page.getByRole('button', { name: 'Canvases' }).tap();
  await expect(page.getByRole('complementary', { name: 'Canvases' })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('daigram-canvas-panel')), 'what the wide screen left is unchanged').toBe('closed');
});

test.describe('a phone turned sideways', () => {
  test.use({ viewport: { width: 900, height: 400 } });

  test('stays locked and can still be unlocked from the wide header', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText('Connected', { exact: true })).toBeVisible();
    const rectangle = page.getByRole('radio', { name: 'Rectangle', exact: true });
    await expect(rectangle).toHaveCount(0);
    await page.getByRole('button', { name: 'Edit', exact: true }).tap();
    await expect(page.getByRole('button', { name: 'Done', exact: true })).toBeVisible();
    await expect(rectangle).toBeVisible();
  });
});
