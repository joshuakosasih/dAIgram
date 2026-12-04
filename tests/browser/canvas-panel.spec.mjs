import { test, expect } from '@playwright/test';

// Unique per run, so a canvas left behind by a killed run cannot change a slug.
const stamp = Date.now().toString(36);
const panel = page => page.getByRole('complementary', { name: 'Canvases' });
const toggle = page => page.getByRole('button', { name: 'Canvases', exact: true });
const ready = page => expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();

async function make(request, name) {
  return (await (await request.post('/api/canvases', { data: { name } })).json()).canvas;
}
const remove = (request, ...ids) => Promise.all(ids.map(id => request.delete(`/api/canvases/${id}`)));

test('the panel lists the canvases, marks the one open, and switching opens the other one', async ({ page, request }) => {
  const other = await make(request, 'Panel switch');
  try {
    await page.goto('/');
    await ready(page);
    await expect(panel(page)).toHaveCount(0);
    await toggle(page).click();
    await expect(panel(page).getByRole('button', { name: 'Main', exact: true })).toHaveAttribute('aria-current', 'page');
    await panel(page).getByRole('button', { name: 'Panel switch', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/c/${other.id}$`));
    await ready(page);
    await expect(panel(page).getByRole('button', { name: 'Panel switch', exact: true })).toHaveAttribute('aria-current', 'page');
  } finally { await remove(request, other.id); }
});

test('the panel stays open across a reload, and hides from its own button or the header one', async ({ page, request }) => {
  await page.goto('/');
  await ready(page);
  await toggle(page).click();
  await page.reload();
  await expect(panel(page)).toBeVisible();
  await panel(page).getByRole('button', { name: 'Hide the canvases panel' }).click();
  await expect(panel(page)).toHaveCount(0);
  await expect(toggle(page)).toHaveAttribute('aria-pressed', 'false');
  await page.reload();
  await expect(panel(page)).toHaveCount(0);
  await toggle(page).click();
  await expect(panel(page)).toBeVisible();
  await toggle(page).click();
  await expect(panel(page)).toHaveCount(0);
});

test('a new canvas is created from the panel and opened', async ({ page, request }) => {
  await page.goto('/');
  await ready(page);
  await toggle(page).click();
  await panel(page).getByRole('button', { name: '+ New canvas' }).click();
  await panel(page).getByRole('textbox', { name: 'New canvas name' }).fill(`Panel created ${stamp}`);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/c/panel-created-${stamp}$`));
  try {
    await ready(page);
    const names = (await (await request.get('/api/canvases')).json()).canvases.map(c => c.name);
    expect(names).toContain(`Panel created ${stamp}`);
  } finally { await remove(request, `panel-created-${stamp}`); }
});

test('rename, duplicate and delete work from the row menu, and the main canvas cannot be deleted', async ({ page, request }) => {
  const canvas = await make(request, `Panel menu ${stamp}`);
  try {
    await page.goto(`/c/${canvas.id}`);
    await ready(page);
    await toggle(page).click();

    await panel(page).getByRole('button', { name: `Actions for Panel menu ${stamp}` }).click();
    await panel(page).getByRole('button', { name: 'Rename' }).click();
    await panel(page).getByRole('textbox', { name: 'Canvas name' }).fill(`Panel renamed ${stamp}`);
    await page.keyboard.press('Enter');
    await expect(panel(page).getByRole('button', { name: `Panel renamed ${stamp}`, exact: true })).toBeVisible();

    await panel(page).getByRole('button', { name: 'Actions for Main' }).click();
    await expect(panel(page).getByRole('button', { name: 'Duplicate' })).toBeVisible();
    await expect(panel(page).getByRole('button', { name: 'Delete' })).toHaveCount(0);
    await panel(page).getByRole('button', { name: 'Actions for Main' }).click();

    await panel(page).getByRole('button', { name: `Actions for Panel renamed ${stamp}` }).click();
    await panel(page).getByRole('button', { name: 'Duplicate' }).click();
    await expect(page).toHaveURL(new RegExp(`/c/panel-renamed-${stamp}-copy$`));
    await ready(page);

    page.once('dialog', dialog => dialog.accept());
    await panel(page).getByRole('button', { name: `Actions for Panel renamed ${stamp} copy` }).click();
    await panel(page).getByRole('button', { name: 'Delete' }).click();
    await expect(page).toHaveURL(/\/c\/main$/);
    const ids = (await (await request.get('/api/canvases')).json()).canvases.map(c => c.id);
    expect(ids).not.toContain(`panel-renamed-${stamp}-copy`);
    expect(ids).toContain(canvas.id);
  } finally { await remove(request, canvas.id, `panel-renamed-${stamp}-copy`); }
});

test('each canvas keeps its own chat', async ({ page, request }) => {
  const canvas = await make(request, 'Panel chat');
  try {
    await page.route('**/api/ai/status', route => route.fulfill({ json: { enabled: true, provider: 'p', model: 'm', busy: false } }));
    await page.route('**/api/ai/runs', route => route.fulfill({ status: 202, json: { runId: 'r1' } }));
    await page.route('**/api/ai/runs/*/events', route => route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: `data: ${JSON.stringify({ type: 'text', text: 'Done here.' })}\n\ndata: ${JSON.stringify({ type: 'done', steps: 1, stopped: false })}\n\n` }));
    await page.goto(`/c/${canvas.id}`);
    await ready(page);
    await page.getByRole('button', { name: 'Chat', exact: true }).click();
    await page.getByRole('textbox', { name: 'Message' }).fill('hello');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByRole('log')).toContainText('Done here.');

    await page.goto('/');
    await ready(page);
    await page.getByRole('button', { name: 'Chat', exact: true }).click();
    await expect(page.getByRole('log')).not.toContainText('Done here.');

    await page.goto(`/c/${canvas.id}`);
    await ready(page);
    await page.getByRole('button', { name: 'Chat', exact: true }).click();
    await expect(page.getByRole('log')).toContainText('Done here.');
  } finally { await remove(request, canvas.id); }
});

test('the header shows only site-relative links from /api/nav', async ({ page }) => {
  await page.route('**/api/nav', route => route.fulfill({ json: { success: true, links: [
    { label: 'Account', href: '/account' },
    { label: 'Other site', href: '//evil.example' },
    { label: 'Backslash', href: '/\\evil.example' },
    { label: 'Absolute', href: 'https://evil.example' }
  ] } }));
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: 'Site' });
  await expect(nav.getByRole('link')).toHaveText(['Account']);
});

const rectangle = id => ({ id, type: 'rectangle', x: 0, y: 0, width: 60, height: 40 });
const put = (request, canvas, element) => request.post(`/c/${canvas}/api/elements`, { data: element });
const sceneIds = async (request, canvas) => (await (await request.get(`/c/${canvas}/api/elements`)).json()).elements.map(e => e.id).sort();
// What the browser shows is what a sync writes back, so a sync is how these tests look at the page.
async function syncIds(page, request, canvas) {
  await ready(page);
  const done = page.waitForResponse(r => r.url().endsWith(`/c/${canvas}/api/elements/sync`) && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Sync to Backend', exact: true }).click();
  expect((await done).ok()).toBeTruthy();
  return sceneIds(request, canvas);
}

test('switching keeps the page, shows the other scene, and writes nothing across canvases', async ({ page, request }) => {
  const a = await make(request, 'Switch A');
  const b = await make(request, 'Switch B');
  try {
    await put(request, a.id, rectangle('only-in-a'));
    await put(request, b.id, rectangle('only-in-b'));
    await page.goto(`/c/${a.id}`);
    await ready(page);
    await page.evaluate(() => { window.__sameDocument = true; });
    await toggle(page).click();
    await panel(page).getByRole('button', { name: 'Switch B', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/c/${b.id}$`));
    await expect(panel(page).getByRole('button', { name: 'Switch B', exact: true })).toHaveAttribute('aria-current', 'page');
    expect(await page.evaluate(() => window.__sameDocument)).toBe(true);
    expect(await syncIds(page, request, b.id)).toEqual(['only-in-b']);
    expect(await sceneIds(request, a.id)).toEqual(['only-in-a']);
  } finally { await remove(request, a.id, b.id); }
});

test('Back and Forward move between canvases without a reload', async ({ page, request }) => {
  const a = await make(request, 'History A');
  const b = await make(request, 'History B');
  try {
    await put(request, a.id, rectangle('hist-a'));
    await put(request, b.id, rectangle('hist-b'));
    await page.goto(`/c/${a.id}`);
    await ready(page);
    await page.evaluate(() => { window.__sameDocument = true; });
    await toggle(page).click();
    await panel(page).getByRole('button', { name: 'History B', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/c/${b.id}$`));
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/c/${a.id}$`));
    expect(await syncIds(page, request, a.id)).toEqual(['hist-a']);
    await page.goForward();
    await expect(page).toHaveURL(new RegExp(`/c/${b.id}$`));
    expect(await syncIds(page, request, b.id)).toEqual(['hist-b']);
    expect(await page.evaluate(() => window.__sameDocument)).toBe(true);
  } finally { await remove(request, a.id, b.id); }
});

test('after a switch the live updates are the new canvas\'s only', async ({ page, request }) => {
  const a = await make(request, 'Live A');
  const b = await make(request, 'Live B');
  try {
    await page.goto(`/c/${a.id}`);
    await ready(page);
    await toggle(page).click();
    await panel(page).getByRole('button', { name: 'Live B', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/c/${b.id}$`));
    await ready(page);
    await put(request, a.id, rectangle('live-a'));
    await put(request, b.id, rectangle('live-b'));
    // The update for B arrives over the new socket; none for A may arrive at all.
    await expect.poll(async () => (await syncIds(page, request, b.id)).includes('live-b')).toBe(true);
    expect(await sceneIds(request, b.id)).toEqual(['live-b']);
    expect(await sceneIds(request, a.id)).toEqual(['live-a']);
  } finally { await remove(request, a.id, b.id); }
});

test('an edit made just before switching is saved to its own canvas and nowhere else', async ({ page, request }) => {
  const a = await make(request, 'Edit A');
  const b = await make(request, 'Edit B');
  try {
    await page.goto(`/c/${a.id}`);
    await ready(page);
    await toggle(page).click();
    await page.mouse.click(850, 650); // keyboard shortcuts are scoped to the editor
    await page.keyboard.press('r');
    await expect(page.getByRole('radio', { name: 'Rectangle', exact: true })).toBeChecked();
    await page.mouse.move(750, 450);
    await page.mouse.down();
    await page.mouse.move(850, 550, { steps: 5 });
    await page.mouse.up();
    await panel(page).getByRole('button', { name: 'Edit B', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/c/${b.id}$`));
    await page.waitForTimeout(2500);
    expect((await sceneIds(request, a.id)).length, 'the edit was saved to its own canvas').toBe(1);
    expect(await sceneIds(request, b.id)).toEqual([]);
    expect(await syncIds(page, request, b.id)).toEqual([]);
  } finally { await remove(request, a.id, b.id); }
});

test('the main canvas is opened at its own address, and works there', async ({ page, request }) => {
  const other = await make(request, 'Main hop');
  try {
    await request.post('/c/main/api/elements', { data: { id: 'on-main', type: 'rectangle', x: 0, y: 0, width: 40, height: 40 } });
    await page.goto(`/c/${other.id}`);
    await ready(page);
    await toggle(page).click();
    await panel(page).getByRole('button', { name: 'Main', exact: true }).click();
    await expect(page).toHaveURL(/\/c\/main$/);
    await expect(page.getByText('Connected', { exact: true })).toBeVisible();
    expect(await syncIds(page, request, 'main')).toContain('on-main');
  } finally {
    await remove(request, other.id);
    await request.delete('/c/main/api/elements/on-main');
  }
});
