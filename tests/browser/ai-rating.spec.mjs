import { test, expect } from '@playwright/test';
import { base } from './fixtures.mjs';

const sse = events => events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('');
const box = (id, x) => ({ ...base, id, type: 'rectangle', x, y: 0, width: 200, height: 100, index: `a${id.slice(-1)}` });

// The model is a stand-in; what it "draws" is added through the real API while the run is open.
async function run(page, request, { ratingUrl = '/ratings', draws = true, beforeDraw, added = [], refuse = 0 } = {}) {
  expect((await request.post('/api/elements/sync', { data: { elements: [box('r1', 0)] } })).ok()).toBeTruthy();
  const posted = [];
  await page.route('**/api/ai/status', route => route.fulfill({ json: { enabled: true, provider: 'openai-compatible', model: 'test-model', busy: false } }));
  await page.route('**/api/ai/runs', route => route.fulfill({ status: 202, json: { runId: 'run1', ratingUrl } }));
  await page.route('**/api/ai/runs/*/events', async route => {
    await beforeDraw?.();
    if (draws) expect((await request.post('/api/elements', { data: { id: 'r2', type: 'rectangle', x: 400, y: 0, width: 200, height: 100 } })).ok()).toBeTruthy();
    await route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: sse([...added, { type: 'text', text: 'Added a box.' }, { type: 'done', steps: 2, stopped: false }]) });
  });
  await page.route('**/ratings', async route => {
    posted.push(route.request().postDataJSON());
    await route.fulfill(posted.length === refuse ? { status: 429, json: { error: 'Too many ratings' } } : { status: 201, json: {} });
  });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  await page.getByRole('textbox', { name: 'Message' }).fill('add a box');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByRole('log')).toContainText('Added a box.');
  return posted;
}
const rating = page => page.getByRole('group', { name: 'Rate this run' });

test('a thumb sends the rating at once, and words and pictures only with Send details', async ({ page, request }) => {
  const posted = await run(page, request, { refuse: 1 });
  const panel = rating(page);
  await panel.getByRole('button', { name: 'Bad' }).click();
  // The stand-in refuses the first one.
  await expect(panel.getByRole('alert')).toHaveText('Could not send: Too many ratings');
  await panel.getByRole('button', { name: 'Bad' }).click();
  await expect(panel.getByRole('status')).toContainText('Rating sent');
  expect(posted[1]).toEqual({ runId: 'run1', rating: 'down', model: 'test-model' });

  await panel.getByLabel('Comment (optional)').fill('The box is off');
  await expect(panel.getByLabel('Include pictures')).not.toBeChecked();
  await expect(panel.getByRole('img')).toHaveCount(0);
  await panel.getByLabel('Include my message').uncheck();
  await panel.getByLabel('Include pictures').check();
  await expect(panel.getByRole('img')).toHaveCount(2);
  await expect(panel.getByRole('button', { name: 'Send details' })).toBeInViewport();
  await panel.getByRole('button', { name: 'Send details' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Details sent' })).toBeVisible();
  expect(Object.keys(posted[2]).sort()).toEqual(['after', 'before', 'comment', 'model', 'rating', 'runId']);
  const width = data => Buffer.from(data, 'base64').readUInt32BE(16);
  expect(width(posted[2].after)).toBeGreaterThan(width(posted[2].before));
});

test('a switch of thumb that is not taken leaves the earlier rating, and its details, in place', async ({ page, request }) => {
  await run(page, request, { refuse: 2 });
  const panel = rating(page);
  await panel.getByRole('button', { name: 'Good' }).click();
  await panel.getByLabel('Comment (optional)').fill('Nice');
  await panel.getByRole('button', { name: 'Bad' }).click();
  await expect(panel.getByRole('alert')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Good' })).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByLabel('Comment (optional)')).toHaveValue('Nice');
});

test('a rating carries the messages added to the run that it read, not the ones it never did', async ({ page, request }) => {
  const posted = await run(page, request, { added: [{ type: 'steer', text: 'make it blue', read: true }, { type: 'steer', text: 'and a circle', read: false }] });
  await rating(page).getByRole('button', { name: 'Good' }).click();
  await rating(page).getByRole('button', { name: 'Send details' }).click();
  await expect.poll(() => posted.length).toBe(2);
  expect(posted[1].request).toBe('add a box\nmake it blue');
});

test('a run that changed nothing offers no pictures', async ({ page, request }) => {
  await run(page, request, { draws: false });
  await rating(page).getByRole('button', { name: 'Good' }).click();
  await expect(rating(page)).toContainText('changed nothing');
  await expect(rating(page).getByLabel('Include pictures')).toHaveCount(0);
});

test('without an address for ratings there are no thumbs', async ({ page, request }) => {
  await run(page, request, { ratingUrl: null });
  await page.waitForTimeout(1500);
  await expect(rating(page)).toHaveCount(0);
});

test('the picture after a run waits for updates held back by a gesture on the canvas', async ({ page, request }) => {
  let held = false;
  const posted = await run(page, request, { beforeDraw: async () => { await page.mouse.move(300, 500); await page.mouse.down(); held = true; } });
  await expect.poll(() => held).toBe(true);
  await page.waitForTimeout(2000);
  await expect(rating(page)).toHaveCount(0);
  await page.mouse.up();
  await rating(page).getByRole('button', { name: 'Bad' }).click();
  await rating(page).getByLabel('Include pictures').check();
  await expect(rating(page).getByRole('img')).toHaveCount(2);
  await rating(page).getByRole('button', { name: 'Send details' }).click();
  await expect.poll(() => posted.length).toBe(2);
  const width = data => Buffer.from(data, 'base64').readUInt32BE(16);
  expect(width(posted[1].after)).toBeGreaterThan(width(posted[1].before));
});

test('a message sent before the canvas has loaded offers no pictures', async ({ page }) => {
  let loaded;
  const load = new Promise(resolve => { loaded = resolve; });
  await page.addInitScript(() => sessionStorage.setItem('daigram-chat-message', JSON.stringify({ canvas: 'main', message: 'add a box' })));
  // Neither the socket nor the fetch delivers the scene until the run has been sent.
  await page.routeWebSocket(/.*/, socket => {
    const server = socket.connectToServer();
    server.onMessage(async message => { await load; socket.send(message); });
  });
  await page.route('**/api/elements', async route => { await load; await route.continue(); });
  await page.route('**/api/ai/status', route => route.fulfill({ json: { enabled: true, provider: 'openai-compatible', model: 'test-model', busy: false } }));
  await page.route('**/api/ai/runs', async route => { await route.fulfill({ status: 202, json: { runId: 'run1', ratingUrl: '/ratings' } }); loaded(); });
  await page.route('**/api/ai/runs/*/events', route => route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: sse([{ type: 'text', text: 'Added a box.' }, { type: 'done', steps: 1, stopped: false }]) }));
  await page.route('**/ratings', route => route.fulfill({ status: 201, json: {} }));
  await page.goto('/');
  await rating(page).getByRole('button', { name: 'Good' }).click();
  await expect(rating(page)).toContainText('not available for this run');
  await expect(rating(page).getByLabel('Include pictures')).toHaveCount(0);
});
