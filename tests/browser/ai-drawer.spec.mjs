import { test, expect } from '@playwright/test';
import { base } from './fixtures.mjs';

// Where a test picks a frame, the side panel that lists them is open.
const panelOpen = page => page.addInitScript(() => localStorage.setItem('daigram-canvas-panel', 'open'));

const frame = (id, name, x, index) => ({ ...base, id, type: 'frame', name, x, y: 0, width: 800, height: 500, index });
const ENABLED = { enabled: true, provider: 'openai-compatible', model: 'test-model', busy: false };
const sse = events => events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('');

async function open(page, request, elements = []) {
  expect((await request.post('/api/elements/sync', { data: { elements } })).ok()).toBeTruthy();
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
}

// The server side is covered by check-ai-api.mjs; here the page talks to a stand-in.
async function mockAi(page, { status = ENABLED, events = [{ type: 'done', steps: 1, stopped: false }], hold } = {}) {
  const runs = [];
  const runHeaders = [];
  const stops = [];
  const streams = [];
  await page.route('**/api/ai/status', route => route.fulfill({ json: status }));
  await page.route('**/api/ai/runs', async route => { runs.push(route.request().postDataJSON()); runHeaders.push(route.request().headers()); await route.fulfill({ status: 202, json: { runId: `run${runs.length}`, key: `key${runs.length}` } }); });
  await page.route('**/api/ai/runs/*/events', async route => {
    streams.push(route.request().url());
    if (hold) await hold.promise;
    await route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: sse(typeof events === 'function' ? events(runs.length) : events) });
  });
  await page.route('**/api/ai/runs/*/stop', route => { stops.push(route.request().url()); hold?.release(); return route.fulfill({ json: { stopped: true } }); });
  return { runs, runHeaders, stops, streams };
}

const gate = () => { let release; const promise = new Promise(r => { release = r; }); return { promise, release }; };
const chat = page => page.getByRole('button', { name: 'Chat', exact: true });
const message = page => page.getByRole('textbox', { name: 'Message' });
const send = page => page.getByRole('button', { name: 'Send' });

test('without configuration the drawer says so and cannot send', async ({ page, request }) => {
  await mockAi(page, { status: { enabled: false, reason: 'Set AI_PROVIDER.', busy: false } });
  await open(page, request);
  await chat(page).click();
  await expect(page.getByText('Set AI_PROVIDER.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Connect an AI' })).toBeVisible();
  await expect(message(page)).toBeDisabled();
});

test('a step on another canvas says which', async ({ page, request }) => {
  await mockAi(page, { events: [{ type: 'tool', name: 'describe_scene', isError: false, canvas: 'Payments' }, { type: 'done', steps: 1, stopped: false }] });
  await open(page, request);
  await chat(page).click();
  await message(page).fill('what is on Payments?');
  await send(page).click();
  await expect(page.getByRole('log')).toContainText('ran describe_scene on “Payments”');
});

test('a message can be added to a run under way', async ({ page, request }) => {
  const hold = gate();
  const ai = await mockAi(page, { hold, events: [{ type: 'tool', name: 'describe_scene', isError: false }, { type: 'steer', text: 'make it blue', read: true }, { type: 'text', text: 'Blue it is.' }, { type: 'steer', text: 'and round', read: false }, { type: 'done', steps: 2, stopped: false }] });
  const added = [];
  await page.route('**/api/ai/runs/*/messages', route => { added.push(route.request().postDataJSON()); return route.fulfill({ status: 202, json: { queued: true } }); });
  await open(page, request);
  await chat(page).click();
  await message(page).fill('draw a box');
  await send(page).click();
  for (const text of ['make it blue', 'and round']) {
    await message(page).fill(text);
    await message(page).press('Enter');
  }
  await expect(page.getByText('read at the next step')).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  expect(added).toEqual([{ message: 'make it blue', key: 'key1' }, { message: 'and round', key: 'key1' }]);
  hold.release();
  await expect(page.getByRole('log')).toContainText('Not read before the run ended: and round');
  await expect(page.getByText('read at the next step')).toHaveCount(0);
  await expect(message(page)).toHaveValue('and round');
  await message(page).fill('next');
  await send(page).click();
  await expect.poll(() => ai.runs.length).toBe(2);
  expect(ai.runs[1].history[0]).toEqual({ role: 'user', text: 'draw a box\nmake it blue' });
});

test('a message streams the reply and the tool steps, and the next one carries the chat so far', async ({ page, request }) => {
  const ai = await mockAi(page, { events: [
    { type: 'tool', name: 'batch_create_elements', isError: false },
    { type: 'text', text: 'Added a box.' },
    { type: 'done', steps: 2, stopped: false }
  ] });
  await open(page, request);
  await chat(page).click();
  await message(page).fill('draw a box');
  await send(page).click();
  await expect(page.getByRole('log')).toContainText('draw a box');
  await expect(page.getByRole('log')).toContainText('ran batch_create_elements');
  await expect(page.getByRole('log')).toContainText('Added a box.');
  expect(ai.runs[0]).toEqual({ message: 'draw a box', history: [] });

  await message(page).fill('now make it blue');
  await message(page).press('Enter');
  await expect.poll(() => ai.runs.length).toBe(2);
  expect(ai.runs[1].history).toEqual([{ role: 'user', text: 'draw a box' }, { role: 'assistant', text: 'Added a box.' }]);

  await page.getByRole('button', { name: 'Close AI chat' }).click();
  await chat(page).click();
  await expect(page.getByRole('log')).toContainText('draw a box');
});

test('the current frame is the default scope, and it can be switched off', async ({ page, request }) => {
  const ai = await mockAi(page);
  await panelOpen(page);
  await open(page, request, [frame('fa', 'Alpha', 0, 'a0'), frame('fb', 'Beta', 1200, 'a1')]);
  await page.getByRole('treeitem', { name: /^Alpha/ }).click();
  await chat(page).click();
  await expect(page.getByLabel('Only change “Alpha”')).toBeChecked();
  await message(page).fill('tidy');
  await send(page).click();
  await expect.poll(() => ai.runs.length).toBe(1);
  expect(ai.runs[0].frame).toBe('fa');

  await page.getByLabel('Only change “Alpha”').uncheck();
  await message(page).fill('and the rest');
  await send(page).click();
  await expect.poll(() => ai.runs.length).toBe(2);
  expect(ai.runs[1].frame).toBeUndefined();
});

test('Stop ends the run and says so', async ({ page, request }) => {
  const hold = gate();
  const ai = await mockAi(page, { hold, events: [{ type: 'done', steps: 1, stopped: true }] });
  await open(page, request);
  await chat(page).click();
  await message(page).fill('slow thing');
  await send(page).click();
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByRole('log')).toContainText('Stopped.');
  expect(ai.stops).toHaveLength(1);
  await message(page).fill('again');
  await expect(send(page)).toBeEnabled();
});

test('the server\'s refusal, such as a run already in progress, is shown', async ({ page, request }) => {
  await mockAi(page);
  await page.route('**/api/ai/runs', route => route.fulfill({ status: 409, json: { error: 'A run is already in progress' } }));
  await open(page, request);
  await chat(page).click();
  await message(page).fill('hi');
  await send(page).click();
  await expect(page.getByRole('log')).toContainText('A run is already in progress');
});

test('leaving the page stops a run that is still going', async ({ page, request }) => {
  const hold = gate();
  const ai = await mockAi(page, { hold });
  await open(page, request);
  await chat(page).click();
  await message(page).fill('long job');
  await send(page).click();
  await expect.poll(() => ai.streams.length).toBe(1);
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await expect.poll(() => ai.stops.length).toBe(1);
  hold.release();
});

test('a run keeps going across a switch of canvas, and the chat picks it up on the way back', async ({ page, request }) => {
  const hold = gate();
  const ai = await mockAi(page, { hold, events: [{ type: 'text', text: 'Added a box.' }, { type: 'done', steps: 1, stopped: false }] });
  const { canvas } = await (await request.post('/api/canvases', { data: { name: 'Elsewhere' } })).json();
  await panelOpen(page);
  await open(page, request);
  await chat(page).click();
  await message(page).fill('long job');
  await send(page).click();
  await expect.poll(() => ai.streams.length).toBe(1);

  await page.getByRole('button', { name: 'Elsewhere', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/c/${canvas.id}`));
  await page.goBack();
  await chat(page).click();
  await expect(page.getByRole('log')).toContainText('long job');
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  hold.release();
  await expect(page.getByRole('log')).toContainText('Added a box.');
  await expect(send(page)).toBeVisible();
  await expect(page.locator('.ai-item')).toHaveCount(2);
  expect(ai.stops).toHaveLength(0);
  await request.delete(`/api/canvases/${canvas.id}`);
});

test('Chat and Comments do not open on top of each other', async ({ page, request }) => {
  await mockAi(page);
  await open(page, request);
  await page.getByRole('button', { name: /^Comments/ }).click();
  await expect(page.getByRole('complementary', { name: 'Comments' })).toBeVisible();
  await chat(page).click();
  await expect(page.getByRole('complementary', { name: 'AI chat' })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Comments' })).toBeHidden();
});

test('a long chat is trimmed to what the server accepts, oldest first, and never starts with a reply', async ({ page, request }) => {
  const ai = await mockAi(page, { events: [{ type: 'text', text: 'y'.repeat(3900) }, { type: 'done', steps: 1, stopped: false }] });
  await open(page, request);
  await chat(page).click();
  for (let n = 1; n <= 14; n++) {
    await message(page).fill(`message ${n} ${'q'.repeat(3000)}`);
    await send(page).click();
    await expect.poll(() => ai.runs.length).toBe(n);
    await expect(page.getByRole('button', { name: 'Stop' })).toBeHidden();
  }
  const { history } = ai.runs.at(-1);
  expect(history.length).toBeLessThanOrEqual(40);
  expect(history.reduce((sum, turn) => sum + turn.text.length, 0)).toBeLessThanOrEqual(40000);
  expect(history.every((turn, i) => turn.role === (i % 2 === 0 ? 'user' : 'assistant'))).toBe(true);
  expect(history.at(-2).text).toContain('message 13');
});

test('a message that got no answer is not carried into the next one', async ({ page, request }) => {
  const ai = await mockAi(page);
  let refusals = 2;
  await page.route('**/api/ai/runs', async route => {
    if (refusals-- > 0) { await route.fulfill({ status: 409, json: { error: 'A run is already in progress' } }); return; }
    ai.runs.push(route.request().postDataJSON());
    await route.fulfill({ status: 202, json: { runId: `run${ai.runs.length}` } });
  });
  await open(page, request);
  await chat(page).click();
  await message(page).fill('first try');
  await send(page).click();
  await expect(page.getByRole('log')).toContainText('A run is already in progress');
  await message(page).fill('second try');
  await send(page).click();
  await expect(page.getByRole('log')).toContainText('second try');
  await expect(page.getByRole('log').getByText('A run is already in progress')).toHaveCount(2);
  await message(page).fill('third try');
  await send(page).click();
  await expect.poll(() => ai.runs.length).toBe(1);
  expect(ai.runs[0].history).toEqual([]);
});

test('Stop pressed before the server has answered still stops the run', async ({ page, request }) => {
  const ai = await mockAi(page);
  const answer = gate();
  await page.route('**/api/ai/runs', async route => {
    ai.runs.push(route.request().postDataJSON());
    await answer.promise;
    await route.fulfill({ status: 202, json: { runId: 'late' } });
  });
  await open(page, request);
  await chat(page).click();
  await message(page).fill('go');
  await send(page).click();
  await page.getByRole('button', { name: 'Stop' }).click();
  expect(ai.stops).toHaveLength(0);
  answer.release();
  await expect.poll(() => ai.stops.length).toBe(1);
  expect(ai.stops[0]).toContain('/runs/late/stop');
});

test('a last event with no blank line after it is still read', async ({ page, request }) => {
  await mockAi(page);
  await page.route('**/api/ai/runs/*/events', route => route.fulfill({
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
    body: `data: ${JSON.stringify({ type: 'text', text: 'All done.' })}\r\n\r\ndata: ${JSON.stringify({ type: 'done', steps: 1, stopped: false })}`
  }));
  await open(page, request);
  await chat(page).click();
  await message(page).fill('go');
  await send(page).click();
  await expect(page.getByRole('log')).toContainText('All done.');
  await expect(page.getByRole('log')).not.toContainText('connection to the run was lost');
});

test('a reply that is only whitespace is not carried into the next message', async ({ page, request }) => {
  const ai = await mockAi(page, { events: [{ type: 'text', text: '\n\n' }, { type: 'tool', name: 'describe_scene', isError: false }, { type: 'done', steps: 2, stopped: false }] });
  await open(page, request);
  await chat(page).click();
  for (const text of ['first', 'second']) {
    await message(page).fill(text);
    await send(page).click();
    await expect(page.getByRole('log')).toContainText(text);
    await expect(page.getByRole('button', { name: 'Stop' })).toBeHidden();
  }
  expect(ai.runs[1].history).toEqual([]);
});

test('the chat survives a reload and carries on from it, New chat clears it, and a day-old chat is dropped', async ({ page, request }) => {
  const ai = await mockAi(page, { events: [{ type: 'text', text: 'Added a box.' }, { type: 'done', steps: 1, stopped: false }] });
  await open(page, request);
  await chat(page).click();
  await message(page).fill('draw a box');
  await send(page).click();
  await expect(page.getByRole('log')).toContainText('Added a box.');

  await page.reload();
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
  await chat(page).click();
  await expect(page.getByRole('log')).toContainText('Added a box.');
  await message(page).fill('make it blue');
  await send(page).click();
  await expect.poll(() => ai.runs.length).toBe(2);
  expect(ai.runs[1].history).toEqual([{ role: 'user', text: 'draw a box' }, { role: 'assistant', text: 'Added a box.' }]);

  await page.getByRole('button', { name: 'New chat' }).click();
  await page.reload();
  await chat(page).click();
  await expect(page.getByRole('log')).not.toContainText('Added a box.');

  await message(page).fill('again');
  await send(page).click();
  await expect(page.getByRole('log')).toContainText('Added a box.');
  await expect(send(page)).toBeVisible();
  await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('daigram-ai-chat:main'));
    localStorage.setItem('daigram-ai-chat:main', JSON.stringify({ ...saved, savedAt: Date.now() - 13 * 60 * 60 * 1000 }));
  });
  await page.reload();
  await chat(page).click();
  await expect(page.getByRole('log')).not.toContainText('again');
});

const connect = page => page.getByRole('region', { name: 'Connect an AI' });

async function saveOwnKey(page) {
  await connect(page).getByRole('radio', { name: /My own key/ }).check();
  await connect(page).getByRole('textbox', { name: 'Model' }).fill('my-model');
  await connect(page).getByLabel('API key', { exact: true }).fill('sk-browser-key');
  await connect(page).getByRole('button', { name: 'Use this key' }).click();
}

test('with no server model, the connect panel takes your own key, and the chat then runs on it', async ({ page, request }) => {
  const ai = await mockAi(page, { status: { enabled: false, reason: 'Set AI_PROVIDER.', busy: false } });
  await open(page, request);
  await chat(page).click();
  await expect(connect(page).getByText('claude mcp add --transport http daigram')).toBeVisible();
  await expect(connect(page).getByText('npx -y daigram install-skill')).toBeVisible();
  await expect(connect(page).getByText(/export EXPRESS_SERVER_URL=http:\/\/127\.0\.0\.1:\d+ CANVAS_ID=main/)).toBeVisible();
  await saveOwnKey(page);
  await expect(connect(page)).toHaveCount(0);
  await message(page).fill('draw a box');
  await send(page).click();
  await expect.poll(() => ai.runs.length).toBe(1);
  expect(ai.runHeaders[0]).toMatchObject({ 'x-ai-provider': 'openai-compatible', 'x-ai-base-url': 'https://api.openai.com/v1', 'x-ai-model': 'my-model', 'x-ai-key': 'sk-browser-key' });
  expect(ai.runs[0], 'the key is in a header, not the body').toEqual({ message: 'draw a box', history: [] });
  await expect.poll(() => page.evaluate(() => localStorage.getItem('daigram-ai-chat:main'))).not.toBeNull();
  expect(await page.evaluate(() => localStorage.getItem('daigram-ai-chat:main'))).not.toContain('sk-browser-key');
});

test('with a server model and your own key, you pick which answers; the server\'s sends no key', async ({ page, request }) => {
  const ai = await mockAi(page);
  await open(page, request);
  await chat(page).click();
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(connect(page).getByRole('radio', { name: /The server's model/ })).toBeChecked();
  await saveOwnKey(page);
  await expect(page.locator('.ai-model')).toHaveText('my-model (your key)');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await connect(page).getByRole('radio', { name: /The server's model/ }).click();
  await expect(page.locator('.ai-model')).toHaveText('test-model');
  expect(await page.locator('.ai-model').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await message(page).fill('hello');
  await send(page).click();
  await expect.poll(() => ai.runs.length).toBe(1);
  expect(Object.keys(ai.runHeaders[0]).filter(h => h.startsWith('x-ai-'))).toEqual([]);
});

test('Remove key forgets it, and the choice survives a reload', async ({ page, request }) => {
  await mockAi(page, { status: { enabled: false, reason: 'Set AI_PROVIDER.', busy: false } });
  await open(page, request);
  await chat(page).click();
  await saveOwnKey(page);
  await page.reload();
  await expect(page.locator('.ai-model')).toHaveText('my-model (your key)');
  await chat(page).click();
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await connect(page).getByRole('button', { name: 'Remove key' }).click();
  expect(await page.evaluate(() => localStorage.getItem('daigram-ai-own'))).toBeNull();
  await expect(message(page)).toBeDisabled();
});

test('a failed status request does not start spending your own key', async ({ page, request }) => {
  const ai = await mockAi(page);
  await page.route('**/api/ai/status', route => route.abort());
  await open(page, request);
  await chat(page).click();
  await page.evaluate(() => localStorage.setItem('daigram-ai-own', JSON.stringify({ provider: 'openai-compatible', baseUrl: 'https://api.openai.com/v1', model: 'm', apiKey: 'sk-x' })));
  await page.reload();
  await chat(page).click();
  await expect(connect(page)).toBeVisible();
  await expect(message(page)).toBeDisabled();
  expect(ai.runs).toHaveLength(0);
  // The key is saved but not chosen: its radio is unchecked, and choosing it is what makes the chat use it.
  const mine = connect(page).getByRole('radio', { name: /My own key/ });
  await expect(mine).not.toBeChecked();
  // The panel closes as soon as the chat is usable.
  await mine.click();
  await expect(message(page)).toBeEnabled();
});

test('a key with characters a header cannot carry is not accepted', async ({ page, request }) => {
  await mockAi(page, { status: { enabled: false, reason: 'Set AI_PROVIDER.', busy: false } });
  await open(page, request);
  await chat(page).click();
  await connect(page).getByRole('textbox', { name: 'Model' }).fill('my-model');
  await connect(page).getByLabel('API key', { exact: true }).fill('sk-with space');
  await expect(connect(page).getByRole('button', { name: 'Use this key' })).toBeDisabled();
  await connect(page).getByLabel('API key', { exact: true }).fill('sk-clean');
  await expect(connect(page).getByRole('button', { name: 'Use this key' })).toBeEnabled();
});

test('choosing the server\'s model shows no key form; choosing My own key does', async ({ page, request }) => {
  await mockAi(page);
  await open(page, request);
  await chat(page).click();
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(connect(page).getByRole('radio', { name: /The server's model/ })).toBeChecked();
  await expect(connect(page).getByRole('textbox', { name: 'Model' })).toHaveCount(0);
  await expect(connect(page).getByLabel('API key', { exact: true })).toHaveCount(0);
  await connect(page).getByRole('radio', { name: /My own key/ }).check();
  await expect(connect(page).getByRole('textbox', { name: 'Model' })).toBeVisible();
  await connect(page).getByRole('radio', { name: /The server's model/ }).click();
  await expect(connect(page).getByRole('textbox', { name: 'Model' })).toHaveCount(0);
});

const commentsButton = page => page.getByRole('button', { name: /^Comments \(/ });
const commentsPanel = page => page.getByRole('complementary', { name: 'Comments' });

async function openWithComment(page, request, text = 'Rename this box') {
  for (const c of (await (await request.get('/api/comments')).json()).comments) await request.delete(`/api/comments/${c.id}`);
  const made = await (await request.post('/api/comments', { data: { text, x: 600, y: 300 } })).json();
  await open(page, request);
  return (made.comment ?? made).id;
}

test('Ask AI on a comment opens the chat and runs it on that comment, with the chosen model', async ({ page, request }) => {
  const ai = await mockAi(page, { events: [{ type: 'text', text: 'Done.' }, { type: 'done', steps: 1, stopped: false }] });
  const id = await openWithComment(page, request);
  await commentsButton(page).click();
  await commentsPanel(page).getByRole('button', { name: /Rename this box/ }).click();
  await page.getByRole('dialog', { name: 'Comment 1' }).getByRole('button', { name: 'Ask AI' }).click();
  await expect(page.getByRole('complementary', { name: 'AI chat' })).toBeVisible();
  await expect.poll(() => ai.runs.length).toBe(1);
  expect(ai.runs[0].message).toContain(id);
  expect(ai.runs[0].message).toContain('list_comments');
  await expect(page.getByRole('log')).toContainText('Done.');
});

test('Ask AI to process runs one request for all the open comments', async ({ page, request }) => {
  const ai = await mockAi(page);
  await openWithComment(page, request);
  await commentsButton(page).click();
  await commentsPanel(page).getByRole('button', { name: 'Ask AI to process' }).click();
  await expect.poll(() => ai.runs.length).toBe(1);
  expect(ai.runs[0].message).toContain('open comments');
  await expect(commentsPanel(page)).toHaveCount(0);
});

test('Ask AI with no model to answer says so and shows how to connect, and does not run later', async ({ page, request }) => {
  const ai = await mockAi(page, { status: { enabled: false, reason: 'Set AI_PROVIDER.', busy: false } });
  await openWithComment(page, request);
  await commentsButton(page).click();
  await commentsPanel(page).getByRole('button', { name: 'Ask AI to process' }).click();
  await expect(page.getByRole('log')).toContainText('Connect a model first');
  await expect(connect(page)).toBeVisible();
  await saveOwnKey(page);
  await page.waitForResponse(response => response.url().includes('/api/ai/status'));
  expect(ai.runs).toHaveLength(0);
});

test('Ask AI while another run is in progress says so and does not start a second', async ({ page, request }) => {
  const ai = await mockAi(page, { status: { ...ENABLED, busy: true } });
  await openWithComment(page, request);
  await commentsButton(page).click();
  await commentsPanel(page).getByRole('button', { name: 'Ask AI to process' }).click();
  await expect(page.getByRole('log')).toContainText('A run is in progress');
  expect(ai.runs).toHaveLength(0);
});

test('the connect panel closes once a choice is made, and the Connect button brings it back with the way to connect your own agent', async ({ page, request }) => {
  await mockAi(page);
  await open(page, request);
  await chat(page).click();
  await expect(connect(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(connect(page).getByText('claude mcp add --transport http daigram')).toBeVisible();
  await saveOwnKey(page);
  await expect(connect(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await connect(page).getByRole('radio', { name: /The server's model/ }).click();
  await expect(connect(page)).toHaveCount(0);
  await expect(page.locator('.ai-model')).toHaveText('test-model');
});

test('Ask AI decides on the status now, not on the one from before the chat was closed', async ({ page, request }) => {
  const status = { ...ENABLED, busy: true };
  const ai = await mockAi(page, { status });
  await openWithComment(page, request);
  await chat(page).click();
  await expect(page.getByText('Another run is in progress')).toBeVisible();
  await chat(page).click();
  status.busy = false;
  await commentsButton(page).click();
  await commentsPanel(page).getByRole('button', { name: 'Ask AI to process' }).click();
  await expect.poll(() => ai.runs.length).toBe(1);
});

test('Ask AI is not limited to the current frame, because the comment may be anywhere', async ({ page, request }) => {
  const ai = await mockAi(page);
  for (const c of (await (await request.get('/api/comments')).json()).comments) await request.delete(`/api/comments/${c.id}`);
  await request.post('/api/comments', { data: { text: 'Elsewhere', x: 2000, y: 300 } });
  await panelOpen(page);
  await open(page, request, [frame('fa', 'Alpha', 0, 'a0'), frame('fb', 'Beta', 1200, 'a1')]);
  await page.getByRole('treeitem', { name: /^Alpha/ }).click();
  await commentsButton(page).click();
  await commentsPanel(page).getByRole('button', { name: 'Ask AI to process' }).click();
  await expect.poll(() => ai.runs.length).toBe(1);
  expect(ai.runs[0].frame).toBeUndefined();
});

test('Remove key leaves the connect panel open', async ({ page, request }) => {
  await mockAi(page);
  await open(page, request);
  await chat(page).click();
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await saveOwnKey(page);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await connect(page).getByRole('button', { name: 'Remove key' }).click();
  await expect(connect(page)).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('daigram-ai-own'))).toBeNull();
});

test('the chat sits beside the canvas and covers nothing of Excalidraw, such as the Library button', async ({ page, request }) => {
  await mockAi(page);
  await open(page, request);
  const trigger = page.locator('.sidebar-trigger').first();
  const stage = page.locator('.canvas-stage');
  const wide = (await stage.boundingBox()).width;
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'AI chat' })).toBeVisible();
  expect((await stage.boundingBox()).width).toBeLessThan(wide);
  const box = await trigger.boundingBox();
  const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('.sidebar-trigger') !== null, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
  expect(hit).toBe(true);
});

test('a reply is drawn as Markdown, nothing in it becomes HTML, and a failed tool says why', async ({ page, request }) => {
  const reply = [
    '## Overview', 'A **self-hosted** app with `Go` and *Svelte*, see [the docs](https://example.com/docs) and [bad](javascript:alert(1)).', '',
    '- one', '- two', '',
    '| Component | Status |', '|---|---|', '| User | **actor** |', '| Proxy | optional |', '| A \\| B | piped |', '',
    '```', 'const x = <b>1</b>', '```', '', '<img src=x onerror="window.pwned=1">'
  ].join('\n');
  await mockAi(page, { events: [
    { type: 'tool', name: 'update_diagram', isError: true, detail: 'No node called "invitation"' },
    { type: 'tool', name: 'check_layout', isError: false },
    { type: 'text', text: reply },
    { type: 'done', steps: 3, stopped: false }
  ] });
  await open(page, request);
  await chat(page).click();
  await message(page).fill('what is it');
  await send(page).click();
  const log = page.getByRole('log');
  await expect(log.locator('strong', { hasText: 'self-hosted' })).toBeVisible();
  await expect(log.locator('em', { hasText: 'Svelte' })).toBeVisible();
  await expect(log.locator('code', { hasText: 'Go' }).first()).toBeVisible();
  await expect(log.getByRole('link', { name: 'the docs' })).toHaveAttribute('href', 'https://example.com/docs');
  await expect(log.getByRole('link', { name: 'bad' })).toHaveCount(0);
  await expect(log.locator('li')).toHaveCount(2);
  await expect(log.locator('th')).toHaveText(['Component', 'Status']);
  await expect(log.locator('td').first()).toHaveText('User');
  await expect(log.locator('td strong', { hasText: 'actor' })).toBeVisible();
  await expect(log.locator('td', { hasText: 'A | B' })).toBeVisible();
  await expect(log.locator('pre')).toContainText('const x = <b>1</b>');
  await expect(log.locator('b, img')).toHaveCount(0);
  expect(await page.evaluate(() => window.pwned)).toBeUndefined();
  await expect(log).toContainText('failed update_diagram: No node called "invitation"');
  await expect(log).toContainText('ran check_layout');
});

test('a message a page of this origin left is sent as the canvas opens, once, on the whole canvas', async ({ page, request }) => {
  const ai = await mockAi(page);
  await open(page, request);
  await page.evaluate(() => sessionStorage.setItem('daigram-chat-message', JSON.stringify({ canvas: 'main', message: 'draw the features' })));
  await page.reload();
  await expect(page.getByRole('log')).toContainText('draw the features');
  await expect.poll(() => ai.runs.length).toBe(1);
  expect(ai.runs[0]).toEqual({ message: 'draw the features', history: [] });
  await expect(message(page)).toHaveValue('');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
  await chat(page).click();
  expect(ai.runs.length).toBe(1);
});

test('a left message waits for a model to be connected, and one for another canvas is not taken', async ({ page, request }) => {
  const ai = await mockAi(page, { status: { enabled: false, reason: 'Set AI_PROVIDER.', busy: false } });
  await open(page, request);
  await page.evaluate(() => sessionStorage.setItem('daigram-chat-message', JSON.stringify({ canvas: 'other', message: 'not here' })));
  await page.reload();
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
  await expect(page.getByRole('region', { name: 'Connect an AI' })).toBeHidden();

  await page.evaluate(() => sessionStorage.setItem('daigram-chat-message', JSON.stringify({ canvas: 'main', message: 'draw the features' })));
  await page.reload();
  await expect(message(page)).toHaveValue('draw the features');
  expect(ai.runs.length).toBe(0);
  await saveOwnKey(page);
  await expect.poll(() => ai.runs.length).toBe(1);
  expect(ai.runHeaders[0]['x-ai-key']).toBe('sk-browser-key');
});

const leave = async (page, request, status) => {
  const ai = await mockAi(page, { status });
  await open(page, request);
  await page.evaluate(() => sessionStorage.setItem('daigram-chat-message', JSON.stringify({ canvas: 'main', message: 'draw the features' })));
  await page.reload();
  await expect(message(page)).toHaveValue('draw the features');
  return ai;
};

test('a left message waits for the run under way, and is sent once', async ({ page, request }) => {
  const status = { ...ENABLED, busy: true };
  const ai = await leave(page, request, status);
  await message(page).press('Home');
  expect(ai.runs.length).toBe(0);
  status.busy = false;
  await expect.poll(() => ai.runs.length, { timeout: 10000 }).toBe(1);
  await expect(message(page)).toHaveValue('');
});

test('editing a left message makes it an ordinary draft that is never sent by itself', async ({ page, request }) => {
  const status = { ...ENABLED, busy: true };
  const ai = await leave(page, request, status);
  await message(page).fill('draw only the login');
  status.busy = false;
  await expect(send(page)).toBeEnabled({ timeout: 10000 });
  await expect(message(page)).toHaveValue('draw only the login');
  await page.reload();
  await chat(page).click();
  await expect(send(page)).toBeDisabled();
  expect(ai.runs.length).toBe(0);
});

// A 3000x1000 picture, so it has to be scaled down.
const bigPicture = page => page.evaluate(() => {
  const canvas = Object.assign(document.createElement('canvas'), { width: 3000, height: 1000 });
  const context = canvas.getContext('2d');
  context.strokeRect(100, 100, 600, 300);
  return canvas.toDataURL('image/png').split(',')[1];
});
const give = (page, type, data) => page.evaluate(([type, data]) => {
  const transfer = new DataTransfer();
  transfer.items.add(new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], 'd.png', { type: 'image/png' }));
  const target = document.querySelector('.ai-composer textarea');
  target.dispatchEvent(type === 'paste' ? new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }) : new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }));
}, [type, data]);

test('an attached picture is scaled down, sent once and not kept', async ({ page, request }) => {
  const ai = await mockAi(page, { events: [{ type: 'text', text: 'Drawn.' }, { type: 'done', steps: 1, stopped: false }] });
  await open(page, request);
  await chat(page).click();
  const data = await bigPicture(page);
  const thumbnail = page.getByRole('img', { name: 'Attached picture' });
  await page.locator('.ai-composer input[type=file]').setInputFiles({ name: 'd.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') });
  await expect(thumbnail).toBeVisible();
  await page.getByRole('button', { name: 'Remove picture' }).click();
  await expect(thumbnail).toBeHidden();
  await expect(send(page)).toBeDisabled();

  await give(page, 'drop', data);
  await expect(thumbnail).toBeVisible();
  await page.getByRole('button', { name: 'Remove picture' }).click();
  await give(page, 'paste', data);
  await expect(thumbnail).toBeVisible();
  await send(page).click();
  await expect(page.getByRole('log')).toContainText('Drawn.');
  await expect(page.getByRole('log')).toContainText('with a picture');
  await expect(thumbnail).toBeHidden();
  expect(ai.runs[0].message).toBe('Draw this picture as a diagram.');
  expect(ai.runs[0].picture.mediaType).toBe('image/png');
  const size = await page.evaluate(async ({ mediaType, data }) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:${mediaType};base64,${data}`)).blob());
    return [bitmap.width, bitmap.height];
  }, ai.runs[0].picture);
  expect(size).toEqual([2048, 683]);
  // Neither onto the canvas nor into the browser's storage.
  expect((await (await request.get('/api/elements')).json()).elements).toEqual([]);
  await expect.poll(() => page.evaluate(() => JSON.stringify({ ...localStorage }))).toContain('Drawn.');
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toContain(ai.runs[0].picture.data.slice(0, 40));

  await message(page).fill('again');
  await send(page).click();
  await expect.poll(() => ai.runs.length).toBe(2);
  expect(ai.runs[1].picture).toBeUndefined();
  expect(ai.runs[1].history[0].text).toContain('A picture was attached');
});

test('a file that is not a picture is refused, and a run that does not start keeps the picture', async ({ page, request }) => {
  await mockAi(page);
  await page.route('**/api/ai/runs', route => route.fulfill({ status: 409, json: { error: 'A run is already in progress' } }));
  await open(page, request);
  await chat(page).click();
  const input = page.locator('.ai-composer input[type=file]');
  await input.setInputFiles({ name: 'a.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg/>') });
  await expect(page.getByRole('log')).toContainText('Attach a PNG, JPEG, WebP or GIF picture.');
  await input.setInputFiles({ name: 'd.png', mimeType: 'image/png', buffer: Buffer.from(await bigPicture(page), 'base64') });
  await send(page).click();
  await expect(page.getByRole('log')).toContainText('A run is already in progress');
  await expect(page.getByRole('img', { name: 'Attached picture' })).toBeVisible();
});

test('pasting text that carries a picture of itself, as spreadsheet cells do, pastes the text', async ({ page, request, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await mockAi(page);
  await open(page, request);
  await chat(page).click();
  await page.evaluate(async () => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 20, height: 20 });
    const picture = await new Promise(resolve => canvas.toBlob(resolve));
    await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob(['Orders\tCustomers'], { type: 'text/plain' }), 'image/png': picture })]);
  });
  await message(page).click();
  await page.keyboard.press('ControlOrMeta+V');
  await expect(message(page)).toHaveValue('Orders\tCustomers');
  await expect(page.getByRole('img', { name: 'Attached picture' })).toBeHidden();
});
