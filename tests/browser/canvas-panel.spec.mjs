import { test, expect } from '@playwright/test';

// Unique per run, so a canvas left behind by a killed run cannot change a slug.
const stamp = Date.now().toString(36);
const panel = page => page.getByRole('complementary', { name: 'Canvases' });
const toggle = page => page.getByRole('button', { name: 'Canvases', exact: true });
const ready = page => expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();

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

test('a link a host puts in the file group goes in the File menu, not the header', async ({ page }) => {
  await page.route('**/api/nav', route => route.fulfill({ json: { success: true, links: [
    { label: 'Account', href: '/account' },
    { label: 'Share', href: '/shares', group: 'file' },
    { label: 'Elsewhere', href: 'https://evil.example', group: 'file' },
    { label: 'Odd group', href: '/odd', group: 'other' },
    { label: 'Panel', href: '/panel', group: 'export' }
  ] } }));
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Site' }).getByRole('link')).toHaveText(['Account', 'Odd group']);
  await page.getByRole('button', { name: 'File', exact: true }).click();
  await expect(page.getByRole('menu').getByRole('menuitem', { name: 'Share', exact: true })).toHaveAttribute('href', '/shares');
  await expect(page.getByRole('menu').getByRole('menuitem', { name: 'Elsewhere' })).toHaveCount(0);
  await expect(page.getByRole('menu').getByRole('menuitem', { name: 'Panel' })).toHaveCount(0);
});

test('File menu: Export & share opens the export dialog, Open file replaces the canvas, Save to file downloads it', async ({ page, request }) => {
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await page.goto('/');
  const file = page.getByRole('button', { name: 'File', exact: true });
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
  await file.click();
  await page.getByRole('menuitem', { name: 'Export & share…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Export and share' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('checkbox', { name: /Embed scene/ })).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  const scene = { type: 'excalidraw', version: 2, source: 'test', elements: [{ id: 'opened', type: 'rectangle', x: 0, y: 0, width: 60, height: 40, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, angle: 0, groupIds: [], frameId: null, roundness: null, seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false, index: 'a0' }], appState: {}, files: {} };
  page.once('dialog', dialog => dialog.accept());
  await file.click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Open file…' }).click();
  await (await chooser).setFiles({ name: 'scene.excalidraw', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(scene)) });
  await expect.poll(async () => (await (await request.get('/api/elements')).json()).elements.map(e => e.id)).toEqual(['opened']);

  await file.click();
  const download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Save to file' }).click();
  const saved = JSON.parse(await (await download).createReadStream().then(stream => new Promise(resolve => { let text = ''; stream.on('data', c => { text += c; }); stream.on('end', () => resolve(text)); })));
  expect(saved.elements.map(e => e.id)).toEqual(['opened']);
  await request.post('/api/elements/sync', { data: { elements: [] } });
});

test('the export dialog renders on the server: a frame or the selection, with the scene and where it came from, and a host tab shows its page', async ({ page, request }) => {
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await request.post('/api/elements/batch', { data: { elements: [
    { id: 'fr', type: 'frame', name: 'Detail view', x: 0, y: 0, width: 600, height: 400 },
    { id: 'in', type: 'rectangle', x: 40, y: 60, width: 160, height: 80, text: 'Inside', frameId: 'fr' },
    { id: 'out', type: 'rectangle', x: 900, y: 60, width: 160, height: 80, text: 'Outside' }] } });
  await page.route('**/api/nav', route => route.fulfill({ json: { success: true, links: [{ label: 'Share', href: '/host-share', group: 'export' }] } }));
  await page.route('**/host-share**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>host</title><p id="host">shared</p>' }));
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Export & share…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Export and share' });
  await dialog.getByRole('radio', { name: /A frame/ }).check();
  await dialog.getByRole('combobox', { name: 'Frame' }).selectOption({ label: 'Detail view' });
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('main-detail-view.excalidraw.png');
  const bytes = await new Promise((resolve, reject) => file.createReadStream().then(stream => { const parts = []; stream.on('data', c => parts.push(c)); stream.on('end', () => resolve(Buffer.concat(parts))); stream.on('error', reject); }));
  expect(bytes.subarray(1, 4).toString()).toBe('PNG');
  const imported = await (await request.post('/api/import?mode=merge', { data: bytes, headers: { 'content-type': 'image/png' } })).json();
  expect(imported.origin.frame).toBe('Detail view');

  await dialog.getByRole('tab', { name: 'Share' }).click();
  await expect(page.frameLocator('iframe[title="Share"]').locator('#host')).toHaveText('shared');
  expect(await page.locator('iframe[title="Share"]').getAttribute('src')).toBe('/host-share?canvas=main&frame=Detail%20view&embed=1');
  await request.post('/api/elements/sync', { data: { elements: [] } });
});

const rectangle = id => ({ id, type: 'rectangle', x: 0, y: 0, width: 60, height: 40 });
const put = (request, canvas, element) => request.post(`/c/${canvas}/api/elements`, { data: element });
const sceneIds = async (request, canvas) => (await (await request.get(`/c/${canvas}/api/elements`)).json()).elements.map(e => e.id).sort();
// What the browser shows is what a sync writes back, so a sync is how these tests look at the page.
async function syncIds(page, request, canvas) {
  await ready(page);
  const done = page.waitForResponse(r => r.url().endsWith(`/c/${canvas}/api/elements/sync`) && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Save now', exact: true }).click();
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

test('an image dropped on an untouched page is saved', async ({ page, request }) => {
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await page.goto('/');
  await ready(page);
  await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 50;
    const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], 'a.png', { type: 'image/png' }));
    const target = document.querySelector('.excalidraw');
    for (const type of ['dragover', 'drop']) {
      target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data, clientX: 600, clientY: 500 }));
    }
  });
  await expect.poll(async () => (await (await request.get('/api/elements')).json()).elements.map(e => e.type)).toEqual(['image']);
  await request.post('/api/elements/sync', { data: { elements: [] } });
});

test('canvases are grouped in folders, which close and stay closed, and the open canvas is shown', async ({ page, request }) => {
  const first = await make(request, `Folder first ${stamp}`);
  const second = await make(request, `Folder second ${stamp}`);
  const folder = panel(page).getByRole('button', { name: `Team ${stamp}` });
  const row = canvas => panel(page).getByRole('button', { name: canvas.name, exact: true });
  const move = async (canvas, choice) => {
    await panel(page).getByRole('button', { name: `Actions for ${canvas.name}` }).click();
    await panel(page).getByRole('button', { name: /^Move to folder/ }).click();
    await choice();
  };
  try {
    await page.goto('/');
    await ready(page);
    await toggle(page).click();
    await move(first, async () => {
      await panel(page).getByRole('button', { name: 'New folder…' }).click();
      await panel(page).getByRole('textbox', { name: 'New folder name' }).fill(`Team ${stamp}`);
      await page.keyboard.press('Enter');
    });
    await expect(folder).toHaveAttribute('aria-expanded', 'true');
    await move(second, () => panel(page).locator('.canvas-folder-choices').getByRole('button', { name: `Team ${stamp}` }).click());
    await expect(panel(page).locator('.canvas-folder-list').getByRole('button', { name: /^Folder (first|second)/ })).toHaveCount(2);

    await folder.click();
    await expect(row(first)).toHaveCount(0);
    await page.reload();
    await expect(folder).toHaveAttribute('aria-expanded', 'false');
    await page.goto(`/c/${first.id}`);
    await expect(row(first)).toHaveAttribute('aria-current', 'page');

    await move(first, () => panel(page).getByRole('button', { name: 'No folder' }).click());
    await move(second, () => panel(page).getByRole('button', { name: 'No folder' }).click());
    await expect(folder).toHaveCount(0);
    await expect(row(second)).toBeVisible();
  } finally { await remove(request, first.id, second.id); }
});

test('New folder starts a folder with a canvas in it, and a right-click on a row opens its menu', async ({ page }) => {
  const name = `Fresh ${Date.now()}`;
  await page.goto('/');
  await ready(page);
  await toggle(page).click();
  await panel(page).getByRole('button', { name: '+ New folder' }).click();
  await panel(page).getByRole('textbox', { name: 'New folder name' }).fill(name);
  await panel(page).getByRole('textbox', { name: 'New folder name' }).press('Enter');
  const inside = panel(page).locator('.canvas-folder-list').getByRole('button', { name: 'Untitled', exact: true });
  await expect(panel(page).getByRole('button', { name })).toHaveAttribute('aria-expanded', 'true');
  await expect(inside).toHaveAttribute('aria-current', 'page');
  await inside.click({ button: 'right' });
  await expect(panel(page).getByRole('button', { name: 'Rename' })).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await panel(page).getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(panel(page).getByRole('button', { name })).toHaveCount(0);
});

test('a folder that cannot be made leaves no canvas behind', async ({ page, request }) => {
  const count = async () => (await (await request.get('/api/canvases')).json()).canvases.length;
  const before = await count();
  await page.route(/\/api\/canvases\/[^/]+$/, route => (route.request().method() === 'PUT' ? route.fulfill({ status: 500, json: { error: 'No room' } }) : route.fallback()));
  await page.goto('/');
  await ready(page);
  await toggle(page).click();
  await panel(page).getByRole('button', { name: '+ New folder' }).click();
  await panel(page).getByRole('textbox', { name: 'New folder name' }).fill('Work');
  await panel(page).getByRole('textbox', { name: 'New folder name' }).press('Enter');
  await expect(panel(page).getByRole('alert')).toHaveText('No room');
  await expect.poll(count).toBe(before);
});

test('a host can name the app', async ({ page }) => {
  await page.route('**/api/nav', route => route.fulfill({ json: { success: true, links: [], name: 'Acme board' } }));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Acme board' })).toBeVisible();
  await expect(page).toHaveTitle('Main · Acme board');
});

test('a host can restyle the page with a stylesheet of its own, from its own site only', async ({ page }) => {
  await page.route('**/api/nav', route => route.fulfill({ json: { success: true, links: [], stylesheet: '/acme.css' } }));
  await page.route('**/acme.css', route => route.fulfill({ contentType: 'text/css', body: '.app { --ui-surface: rgb(1, 2, 3); }' }));
  await page.goto('/');
  await expect(page.locator('.header')).toHaveCSS('background-color', 'rgb(1, 2, 3)');
  await page.route('**/api/nav', route => route.fulfill({ json: { success: true, links: [], stylesheet: '//elsewhere.test/x.css' } }));
  await page.reload();
  await expect(page.locator('.header')).toBeVisible();
  await expect(page.locator('link[href*="elsewhere"]')).toHaveCount(0);
});

test('a host can give the tab its icon', async ({ page }) => {
  await page.route('**/api/nav', route => route.fulfill({ json: { success: true, links: [], icon: '/acme.svg' } }));
  await page.goto('/');
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', '/acme.svg');
});

const signedOutAlert = page => page.getByRole('alert').filter({ hasText: 'signed out' });

// Lets a test close the page's socket and keep it closed, or not.
async function socketControl(page) {
  const control = { refused: false, open: null, attempts: 0 };
  await page.routeWebSocket(/.*/, ws => {
    control.attempts++;
    if (control.refused) { ws.close({ code: 1006 }); return; }
    ws.connectToServer();
    control.open = ws;
  });
  return control;
}

test('a page whose session ended says so and links to the host\'s sign-in', async ({ page }) => {
  await page.route('**/api/nav', route => route.fulfill({ json: { success: true, links: [], signIn: '/login' } }));
  let ended = false;
  await page.route('**/api/mode', route => (ended ? route.fulfill({ status: 401, json: { success: false } }) : route.continue()));
  const socket = await socketControl(page);
  await page.goto('/');
  await expect(page.getByText('Connected', { exact: true })).toBeVisible();
  ended = true;
  socket.refused = true;
  await socket.open.close({ code: 4000 });
  const alert = signedOutAlert(page);
  await expect(alert.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
  // The page loads again, so the canvas is gone from it, and what it still draws is covered.
  await expect(page.locator('.canvas-container')).toBeHidden();
  await expect(page).not.toHaveTitle(/Main/);
  ended = false;
  socket.refused = false;
  await expect(alert).toBeHidden();
});

test('the signed-out notice goes when a save is taken again, the socket having stayed open', async ({ page }) => {
  let status = 401;
  await page.route('**/api/elements/sync', route => (status ? route.fulfill({ status, json: { success: false } }) : route.continue()));
  await page.goto('/');
  await ready(page);
  await page.getByRole('button', { name: 'Save now' }).click();
  await expect(signedOutAlert(page)).toBeVisible();
  status = 0;
  await page.getByRole('button', { name: 'Save now' }).click();
  await expect(signedOutAlert(page)).toBeHidden();
});

test('the signed-out notice goes when the server no longer answers 401, even without a socket', async ({ page }) => {
  let status = 0;
  await page.route('**/api/mode', route => (status ? route.fulfill({ status, json: { success: false } }) : route.continue()));
  const socket = await socketControl(page);
  await page.goto('/');
  await ready(page);
  status = 401;
  socket.refused = true;
  await socket.open.close({ code: 4000 });
  await expect(signedOutAlert(page)).toBeVisible();
  // Signed in again as an account that cannot open this canvas.
  status = 404;
  await expect(signedOutAlert(page)).toBeHidden();
});

test('a viewer whose link stops working is not told they are signed out', async ({ page }) => {
  let revoked = false;
  let asked = 0;
  await page.route('**/api/mode', route => {
    if (!revoked) return route.fulfill({ json: { success: true, readOnly: true } });
    asked++;
    return route.fulfill({ status: 401, json: { success: false } });
  });
  const socket = await socketControl(page);
  await page.goto('/');
  await expect(page.getByText('View only')).toBeVisible();
  await expect(page.getByText('Connected', { exact: true })).toBeVisible();
  revoked = true;
  socket.refused = true;
  const before = socket.attempts;
  await socket.open.close({ code: 4000 });
  // Two more tries to connect: the closes before them have been dealt with.
  await expect.poll(() => socket.attempts).toBeGreaterThan(before + 1);
  expect(asked).toBe(0);
  await expect(signedOutAlert(page)).toHaveCount(0);
});

test('an image upload refused with 401 says the person is signed out', async ({ page }) => {
  await page.route('**/api/files', route => (route.request().method() === 'POST' ? route.fulfill({ status: 401, json: { success: false } }) : route.continue()));
  await page.goto('/');
  await ready(page);
  await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 40;
    const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], 'b.png', { type: 'image/png' }));
    const target = document.querySelector('.excalidraw');
    for (const type of ['dragover', 'drop']) {
      target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data, clientX: 600, clientY: 500 }));
    }
  });
  await expect(signedOutAlert(page)).toBeVisible();
});

test('a host puts a button on a frame, which opens its page for that frame', async ({ page, request }) => {
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await request.post('/api/elements/batch', { data: { elements: [{ id: 'fr', type: 'frame', name: 'Models', x: 200, y: 200, width: 400, height: 300 }] } });
  let note = 'Source changed';
  await page.route('**/api/nav', route => route.fulfill({ json: { success: true, links: [], name: 'Acme board', stylesheet: '/acme.css' } }));
  await page.route('**/acme.css', route => route.fulfill({ contentType: 'text/css', body: '.app { --ui-button: rgb(1, 2, 3); --ui-button-ink: rgb(250, 250, 250); --ui-radius: 11px; }' }));
  await page.route('**/api/nav?canvas=main', route => route.fulfill({ json: { success: true, links: [], frames: [
    { frame: 'fr', label: 'Update', href: '/host-update', note },
    { frame: 'fr', label: 'History', href: '/host-history' },
    { frame: 'gone', label: 'Nowhere', href: '/host-update' },
    { frame: 'fr', label: 'Elsewhere', href: 'https://evil.example' }] } }));
  await page.route('**/host-update**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>host</title><p id="host">updating</p>' }));
  let socket;
  await page.routeWebSocket(/.*/, ws => { ws.connectToServer(); socket = ws; });
  await page.goto('/');
  const links = page.locator('.frame-link');
  await expect(links).toHaveText(['UpdateSource changed', 'History']);
  await expect(links.last()).toHaveCSS('background-color', 'rgb(1, 2, 3)');
  await expect(links.last()).toHaveCSS('color', 'rgb(250, 250, 250)');
  await expect(links.last()).toHaveCSS('border-radius', '11px');
  await links.first().click();
  const dialog = page.getByRole('dialog', { name: 'Update' });
  await expect(page.frameLocator('iframe[title="Update"]').locator('#host')).toHaveText('updating');
  expect(await page.locator('iframe[title="Update"]').getAttribute('src')).toBe('/host-update?canvas=main&frame=fr&embed=1');
  // A lost connection reloads the scene, which must not take the open page with it.
  const first = socket;
  await first.close();
  await expect.poll(() => socket !== first).toBe(true);
  await expect(page.frameLocator('iframe[title="Update"]').locator('#host')).toHaveText('updating');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await links.first().click();
  note = '';
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(links).toHaveText(['Update', 'History']);
  await request.post('/api/elements/sync', { data: { elements: [] } });
});
