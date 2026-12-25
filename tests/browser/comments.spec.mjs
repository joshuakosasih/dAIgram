import { test, expect } from '@playwright/test';
import { base } from './fixtures.mjs';
import { paintedBox } from './canvas-pixels.mjs';

const BLUE = [165, 216, 255]; // #a5d8ff
const target = { ...base, id: 'target', type: 'rectangle', x: 300, y: 250, width: 200, height: 120, backgroundColor: '#a5d8ff', index: 'a0' };

async function openCanvas(page, request, elements = []) {
  expect((await request.post('/api/elements/sync', { data: { elements } })).ok()).toBeTruthy();
  for (const c of (await (await request.get('/api/comments')).json()).comments) await request.delete(`/api/comments/${c.id}`);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
  if (elements.length) await expect.poll(() => paintedBox(page, BLUE)).not.toBeNull();
}

const comments = async request => (await (await request.get('/api/comments')).json()).comments;
const pin = (page, n) => page.getByRole('button', { name: new RegExp(`^Comment ${n}`) });
const center = async locator => { const b = await locator.boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };

async function comment(page, at, text, options = {}) {
  await page.keyboard.down('Control');
  await page.mouse.click(at.x, at.y, { button: 'right', ...options });
  await page.keyboard.up('Control');
  const box = page.getByRole('dialog', { name: 'New comment' });
  await box.getByRole('textbox').fill(text);
  await page.keyboard.press('Enter');
  await expect(box).toBeHidden();
}

test('right-click on empty canvas leaves a numbered pin, saved on the server', async ({ page, request }) => {
  await openCanvas(page, request);
  await comment(page, { x: 700, y: 500 }, 'What goes here?');
  await expect(pin(page, 1)).toBeVisible();
  const [saved] = await comments(request);
  expect(saved.messages[0]).toMatchObject({ from: 'user', text: 'What goes here?' });
  expect(saved.anchorElementId).toBeUndefined();
  const at = await center(pin(page, 1));
  expect(Math.abs(at.x - 700)).toBeLessThan(3);
  expect(Math.abs(at.y - 500)).toBeLessThan(3);
});

test('deleting a comment does not renumber the others, and a long thread opens at its latest message', async ({ page, request }) => {
  await openCanvas(page, request);
  const make = async (text, x) => (await (await request.post('/api/comments', { data: { text, x, y: 300 } })).json()).comment;
  const [a, b, c] = [await make('first', 200), await make('second', 400), await make('third', 600)];
  for (let i = 0; i < 12; i++) await request.post(`/api/comments/${c.id}/messages`, { data: { text: `reply number ${i + 1}`, from: i % 2 ? 'user' : 'agent' } });
  await request.delete(`/api/comments/${b.id}`);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
  await expect(pin(page, 1)).toBeVisible();
  await expect(pin(page, 3)).toBeVisible();
  await expect(pin(page, 2)).toHaveCount(0);
  await pin(page, 3).click();
  const thread = page.locator('.comment-thread');
  await expect(thread).toContainText('reply number 12');
  await expect.poll(() => thread.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(4);
  await request.delete(`/api/comments/${a.id}`);
  await request.delete(`/api/comments/${c.id}`);
});

test('a comment on an element follows it when it moves', async ({ page, request }) => {
  await openCanvas(page, request, [target]);
  const before = await paintedBox(page, BLUE);
  await comment(page, { x: before.left + 40, y: before.top + 30 }, 'Rename this');
  expect((await comments(request))[0].anchorElementId).toBe('target');
  const start = await center(pin(page, 1));

  expect((await request.put('/api/elements/target', { data: { x: 500 } })).ok()).toBeTruthy();
  await expect.poll(async () => Math.round((await center(pin(page, 1))).x - start.x)).toBe(200);
  expect(Math.round((await center(pin(page, 1))).y - start.y)).toBe(0);
});

test('a comment on an arrow anchors to it and follows it, but one in the empty corner of its box does not', async ({ page, request }) => {
  const RED = [224, 49, 49]; // #e03131
  const arrow = { ...base, id: 'link', type: 'arrow', x: 300, y: 250, width: 300, height: 200, points: [[0, 0], [300, 200]],
    startBinding: null, endBinding: null, endArrowhead: 'arrow', startArrowhead: null, strokeColor: '#e03131', strokeWidth: 4, index: 'a0' };
  await openCanvas(page, request, [arrow, { ...target, id: 'ready', x: 800, y: 80, width: 80, height: 50, index: 'a1' }]);
  await expect.poll(() => paintedBox(page, RED)).not.toBeNull();
  const box = await paintedBox(page, RED);

  await comment(page, { x: box.right - 20, y: box.top + 20 }, 'Nothing here');
  expect((await comments(request))[0].anchorElementId).toBeUndefined();

  await comment(page, { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 }, 'Retry this call');
  expect((await comments(request))[1].anchorElementId).toBe('link');
  const start = await center(pin(page, 2));
  expect((await request.put('/api/elements/link', { data: { x: 500 } })).ok()).toBeTruthy();
  await expect.poll(async () => Math.round((await center(pin(page, 2))).x - start.x)).toBe(200);
});

test('a pin stays on its element when the canvas is zoomed and scrolled', async ({ page, request }) => {
  await openCanvas(page, request, [target]);
  const box = await paintedBox(page, BLUE);
  await comment(page, { x: box.left + 40, y: box.top + 30 }, 'Check the label');

  await page.mouse.move(640, 450);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -300);
  await page.keyboard.up('Control');
  await page.mouse.wheel(0, 120);
  await expect.poll(async () => { const b = await paintedBox(page, BLUE); return Math.round(b.right - b.left) }).not.toBe(Math.round(box.right - box.left));

  await expect.poll(async () => {
    const moved = await paintedBox(page, BLUE);
    const at = await center(pin(page, 1));
    return at.x > moved.left && at.x < moved.right && at.y > moved.top && at.y < moved.bottom;
  }).toBe(true);
});

test('a plain right-click keeps the Excalidraw menu and adds no comment; Ctrl+right-click (Cmd on a Mac) is the comment', async ({ page, request }) => {
  await openCanvas(page, request);
  await page.mouse.click(700, 500, { button: 'right' });
  await expect(page.locator('.context-menu')).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'New comment' })).toBeHidden();
  await page.keyboard.press('Escape');
  await page.keyboard.down('Meta');
  await page.mouse.click(700, 500, { button: 'right' });
  await page.keyboard.up('Meta');
  await expect(page.getByRole('dialog', { name: 'New comment' })).toBeVisible();
  await expect(page.locator('.context-menu')).toBeHidden();
});

test('the agent answers and resolves from outside, and the bubble shows it live', async ({ page, request }) => {
  await openCanvas(page, request);
  await comment(page, { x: 600, y: 450 }, 'Is this the right port?');
  const { id } = (await comments(request))[0];
  await pin(page, 1).click();
  const bubble = page.getByRole('dialog', { name: 'Comment 1' });

  await request.post(`/api/comments/${id}/messages`, { data: { text: 'Port 3003, yes.', from: 'agent' } });
  await expect(bubble.getByText('Port 3003, yes.')).toBeVisible();

  await request.post(`/api/comments/${id}/resolve`, { data: { note: 'Confirmed' } });
  await expect(bubble.getByText('Confirmed')).toBeVisible();
  await bubble.getByRole('button', { name: 'Reopen' }).click();
  await expect.poll(async () => (await comments(request))[0].status).toBe('open');
});

test('resolved comments leave the canvas until Show resolved is on', async ({ page, request }) => {
  await openCanvas(page, request);
  await comment(page, { x: 600, y: 450 }, 'one');
  const header = page.getByRole('button', { name: /^Comments \(/ });
  await expect(header).toHaveText('Comments (1)');
  await request.post(`/api/comments/${(await comments(request))[0].id}/resolve`, { data: {} });
  await expect(header).toHaveText('Comments (0)');
  await expect(pin(page, 1)).toBeHidden();
  await header.click();
  await page.getByLabel('Resolved').check();
  await expect(pin(page, 1)).toBeVisible();
});

test('the menu key and a failed delete: Excalidraw keeps its own menu, and the comment stays', async ({ page, request }) => {
  await openCanvas(page, request);
  await page.evaluate(() => document.querySelector('.excalidraw').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 0, clientX: 0, clientY: 0 })));
  await expect(page.getByRole('dialog', { name: 'New comment' })).toBeHidden();

  await comment(page, { x: 600, y: 450 }, 'stays');
  await page.route('**/api/comments/*', route => route.request().method() === 'DELETE'
    ? route.fulfill({ status: 500, json: { success: false, error: 'disk full' } })
    : route.continue());
  await pin(page, 1).click();
  await page.getByRole('dialog', { name: 'Comment 1' }).getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'disk full' })).toBeVisible();
  await expect(pin(page, 1)).toBeVisible();
  expect(await comments(request)).toHaveLength(1);
});

test('a shape drawn while comments exist is still auto-synced', async ({ page, request }) => {
  await openCanvas(page, request);
  await comment(page, { x: 600, y: 450 }, 'a comment is on the canvas');
  await page.mouse.click(1000, 600); // give the canvas keyboard focus
  await page.keyboard.press('r');
  await page.mouse.move(700, 300);
  await page.mouse.down();
  await page.mouse.move(860, 400, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await (await request.get('/api/elements')).json()).elements.some(e => e.type === 'rectangle')).toBe(true);
});

test('the bubble opens on the side with room and stays inside the canvas', async ({ page, request }) => {
  await openCanvas(page, request);
  const { width, height } = page.viewportSize();
  await comment(page, { x: width - 60, y: 400 }, 'near the right edge');
  await pin(page, 1).click();
  let bubble = page.getByRole('dialog', { name: 'Comment 1' });
  await expect(bubble).toHaveClass(/side-left/);
  let b = await bubble.boundingBox();
  expect(b.x + b.width).toBeLessThanOrEqual(width);

  await comment(page, { x: 400, y: height - 40 }, 'near the bottom');
  await pin(page, 2).click();
  bubble = page.getByRole('dialog', { name: 'Comment 2' });
  b = await bubble.boundingBox();
  expect(b.y + b.height).toBeLessThanOrEqual(height);
  expect(b.y).toBeGreaterThanOrEqual(0);
});

test('the bubble avoids opening on top of the element it comments on', async ({ page, request }) => {
  await openCanvas(page, request, [target]);
  const box = await paintedBox(page, BLUE);
  await comment(page, { x: box.left + 40, y: box.top + 30 }, 'Rename this');
  await pin(page, 1).click();
  await expect(page.getByRole('dialog', { name: 'Comment 1' })).not.toHaveClass(/side-right/);
});

test('the panel lists comments, copies the agent prompt and brings an off-screen pin into view', async ({ page, request, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openCanvas(page, request);
  await comment(page, { x: 600, y: 450 }, 'first');
  await page.getByRole('button', { name: /^Comments \(/ }).click();
  const panel = page.getByRole('complementary', { name: 'Comments' });
  await expect(panel.getByText('first')).toBeVisible();
  await panel.getByRole('button', { name: 'Copy for your agent' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('comment list --open');

  await request.post('/api/comments', { data: { text: 'far away', x: 5000, y: 4000, from: 'agent' } });
  await panel.getByRole('button', { name: /far away/ }).click();
  await expect(page.getByRole('dialog', { name: 'Comment 2' })).toBeVisible();
  const at = await center(pin(page, 2));
  const { width, height } = page.viewportSize();
  expect(at.x).toBeGreaterThan(0);
  expect(at.x).toBeLessThan(width);
  expect(at.y).toBeGreaterThan(0);
  expect(at.y).toBeLessThan(height);
});

test('replying and deleting from the bubble, and comments survive a reload', async ({ page, request }) => {
  await openCanvas(page, request);
  await comment(page, { x: 600, y: 450 }, 'keep');
  await comment(page, { x: 800, y: 450 }, 'remove');

  await pin(page, 1).click();
  const bubble = page.getByRole('dialog', { name: 'Comment 1' });
  await bubble.getByRole('textbox', { name: 'Reply' }).fill('a second thought');
  await page.keyboard.press('Enter');
  await expect(bubble.getByText('a second thought')).toBeVisible();

  await pin(page, 2).click();
  await page.getByRole('dialog', { name: 'Comment 2' }).getByRole('button', { name: 'Delete' }).click();
  await expect(pin(page, 2)).toBeHidden();
  expect((await comments(request)).map(c => c.messages[0].text)).toEqual(['keep']);

  await page.reload();
  await expect(pin(page, 1)).toBeVisible();
  await pin(page, 1).click();
  await expect(page.getByRole('dialog', { name: 'Comment 1' }).getByText('a second thought')).toBeVisible();
});

test('a failed save shows a notice and keeps the draft open', async ({ page, request }) => {
  await openCanvas(page, request);
  await page.route('**/api/comments', route => route.request().method() === 'POST'
    ? route.fulfill({ status: 409, json: { success: false, error: 'Comments are limited to 200; delete some first' } })
    : route.continue());
  await page.keyboard.down('Control');
  await page.mouse.click(600, 450, { button: 'right' });
  await page.keyboard.up('Control');
  const box = page.getByRole('dialog', { name: 'New comment' });
  await box.getByRole('textbox').fill('too many');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'limited to 200' })).toBeVisible();
  await expect(box).toBeVisible();
});

test('"Right-click to comment" swaps the plain right-click and Ctrl+right-click, and is remembered', async ({ page, request }) => {
  await openCanvas(page, request);
  const toggle = async () => {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('menuitemcheckbox', { name: /Right-click to comment/ }).click();
  };
  const draft = page.getByRole('dialog', { name: 'New comment' });
  await toggle();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();

  await page.mouse.click(700, 500, { button: 'right' });
  await expect(draft).toBeVisible();
  await expect(page.locator('.context-menu')).toHaveCount(0);
  await draft.getByRole('textbox').fill('plain');
  await page.keyboard.press('Enter');
  await expect(pin(page, 1)).toBeVisible();

  await page.keyboard.down('Control');
  await page.mouse.click(600, 450, { button: 'right' });
  await page.keyboard.up('Control');
  await expect(page.locator('.context-menu')).toBeVisible();
  await expect(draft).toHaveCount(0);
  await page.keyboard.press('Escape');

  await toggle();
  await page.mouse.click(600, 450, { button: 'right' });
  await expect(page.locator('.context-menu')).toBeVisible();
  await expect(draft).toHaveCount(0);
});

test('a comment can be left outside every frame while the current frame is in focus', async ({ page, request }) => {
  const frame = { ...base, id: 'f', type: 'frame', name: 'F', x: 200, y: 200, width: 500, height: 400, index: 'a1' };
  await openCanvas(page, request, [{ ...target, frameId: 'f' }, frame]);
  await expect(page.locator('.frame-dim')).toBeVisible();
  await comment(page, { x: 1000, y: 500 }, 'Outside');
  await expect(pin(page, 1)).toBeVisible();
  expect((await comments(request))[0].anchorElementId).toBeUndefined();
});

test('with "Right-click to comment" on, a right-click on a frame\'s name comments, and one on the name being typed does not', async ({ page, request }) => {
  await page.addInitScript(() => localStorage.setItem('daigram-right-click', 'comment'));
  await openCanvas(page, request, [{ ...base, id: 'f', type: 'frame', name: 'Payments', x: 300, y: 250, width: 500, height: 400, index: 'a1' }, target]);
  const name = page.locator('[id*="-frame-name-"]');
  const draft = page.getByRole('dialog', { name: 'New comment' });
  await name.click({ button: 'right' });
  await expect(draft).toBeVisible();
  await expect(page.locator('.context-menu')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(draft).toHaveCount(0);

  await name.dblclick();
  await name.locator('input').click({ button: 'right' });
  await expect(draft).toHaveCount(0);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('nothing offers a right-click', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('img', { name: 'Connected' })).toBeVisible();
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await expect(page.getByRole('menuitemcheckbox', { name: /Focus on the current frame/ })).toBeVisible();
    await expect(page.getByRole('menuitemcheckbox', { name: /Right-click to comment/ })).toHaveCount(0);
  });
});

test('inside a frame stacked above its shapes, a comment anchors to the shape, and to the frame only on empty space', async ({ page, request }) => {
  const frame = { ...base, id: 'area', type: 'frame', name: 'Area', x: 200, y: 200, width: 500, height: 300, index: 'a1' };
  await openCanvas(page, request, [{ ...target, frameId: 'area' }, frame]);
  const shape = await paintedBox(page, BLUE);
  await comment(page, { x: shape.left + 40, y: shape.top + 30 }, 'This box');
  await comment(page, { x: shape.right + 80, y: shape.top + 30 }, 'This area');
  expect((await comments(request)).map(c => c.anchorElementId)).toEqual(['target', 'area']);
});

test('a comment on the label of a shape added from outside anchors to the shape', async ({ page, request }) => {
  await openCanvas(page, request);
  expect((await request.post('/api/elements', { data: { ...target, label: { text: 'API' } } })).ok()).toBeTruthy();
  await expect.poll(() => paintedBox(page, BLUE)).not.toBeNull();
  const shape = await paintedBox(page, BLUE);
  await comment(page, { x: (shape.left + shape.right) / 2, y: (shape.top + shape.bottom) / 2 }, 'On the words');
  expect((await comments(request))[0].anchorElementId).toBe('target');
});
