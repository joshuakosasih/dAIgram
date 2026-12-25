import { test, expect } from '@playwright/test';
import { base } from './fixtures.mjs';

const sse = events => events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('');
const box = (id, x) => ({ ...base, id, type: 'rectangle', x, y: 0, width: 200, height: 100, index: `a${id.slice(-1)}` });

// The model is a stand-in; what it "draws" is added through the real API while the run is open.
async function run(page, request, { ratingUrl = '/ratings', draws = true } = {}) {
  expect((await request.post('/api/elements/sync', { data: { elements: [box('r1', 0)] } })).ok()).toBeTruthy();
  const posted = [];
  await page.route('**/api/ai/status', route => route.fulfill({ json: { enabled: true, provider: 'openai-compatible', model: 'test-model', busy: false } }));
  await page.route('**/api/ai/runs', route => route.fulfill({ status: 202, json: { runId: 'run1', ratingUrl } }));
  await page.route('**/api/ai/runs/*/events', async route => {
    if (draws) expect((await request.post('/api/elements', { data: { id: 'r2', type: 'rectangle', x: 400, y: 0, width: 200, height: 100 } })).ok()).toBeTruthy();
    await route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: sse([{ type: 'text', text: 'Added a box.' }, { type: 'done', steps: 2, stopped: false }]) });
  });
  await page.route('**/ratings', async route => {
    posted.push(route.request().postDataJSON());
    await route.fulfill(posted.length === 1 ? { status: 429, json: { error: 'Too many ratings' } } : { status: 201, json: {} });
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

test('a rating sends nothing until Send, and pictures of the canvas only when ticked', async ({ page, request }) => {
  const posted = await run(page, request);
  const panel = rating(page);
  await panel.getByRole('button', { name: 'Bad' }).click();
  await panel.getByLabel('Comment (optional)').fill('The box is off');
  await expect(panel.getByLabel('Include pictures')).not.toBeChecked();
  await expect(panel.getByRole('img')).toHaveCount(0);
  expect(posted).toEqual([]);

  await panel.getByRole('button', { name: 'Send' }).click();
  await expect(panel.getByRole('alert')).toHaveText('Could not send: Too many ratings');
  expect(posted[0]).toEqual({ rating: 'down', model: 'test-model', comment: 'The box is off', request: 'add a box', reply: 'Added a box.' });

  await panel.getByLabel('Include my message').uncheck();
  await panel.getByLabel('Include pictures').check();
  await expect(panel.getByRole('img')).toHaveCount(2);
  await expect(panel.getByRole('button', { name: 'Send' })).toBeInViewport();
  await panel.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Rating sent' })).toBeVisible();
  expect(Object.keys(posted[1]).sort()).toEqual(['after', 'before', 'comment', 'model', 'rating']);
  const width = data => Buffer.from(data, 'base64').readUInt32BE(16);
  expect(width(posted[1].after)).toBeGreaterThan(width(posted[1].before));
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
