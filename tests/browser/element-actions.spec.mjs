import { test, expect } from '@playwright/test';

const rect = { id: 'a', type: 'rectangle', x: 100, y: 200, width: 160, height: 80, boundElements: [{ type: 'text', id: 'a-label' }] };
const label = { id: 'a-label', type: 'text', x: 120, y: 230, width: 20, height: 20, text: 'A', fontSize: 20, containerId: 'a' };
const frame = { id: 'fr', type: 'frame', name: 'Far away', x: 3000, y: 0, width: 800, height: 500 };

const sync = async page => { await page.getByRole('button', { name: 'Sync to Backend', exact: true }).click(); await page.waitForTimeout(700); };
const linkOf = async (request, id) => (await (await request.get('/api/elements')).json()).elements.find(e => e.id === id)?.link ?? null;

test.beforeEach(async ({ context, page, request }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await request.post('/api/elements/batch', { data: { elements: [rect, label, frame] } });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await page.waitForTimeout(1500);
});

test('a selected element offers a link to it and a link from it, and Ctrl+click on a linked element jumps', async ({ page, request }) => {
  await page.mouse.click(180, 252); // the top edge of the box
  const actions = page.getByRole('group', { name: 'Element actions' });
  await expect(actions).toBeVisible();

  await actions.getByRole('button', { name: 'Copy link to this' }).click();
  await expect(actions.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${new URL(page.url()).origin}/?element=a`);

  await actions.getByRole('button', { name: 'Set link' }).click();
  await actions.getByRole('combobox', { name: 'Link to a frame' }).selectOption({ label: 'Far away' });
  await actions.getByRole('button', { name: 'Save' }).click();
  await sync(page);
  expect(await linkOf(request, 'a')).toBe(`${new URL(page.url()).origin}/?element=fr`);

  await page.mouse.click(1000, 700);
  await expect(actions).toBeHidden();
  await page.keyboard.down('Control');
  await page.mouse.click(180, 252);
  await page.keyboard.up('Control');
  await expect(page.getByRole('button', { name: '← Back' })).toBeVisible();

  await page.getByRole('button', { name: '← Back' }).click();
  await page.mouse.click(180, 252);
  await actions.getByRole('button', { name: 'Change link' }).click();
  await actions.getByRole('button', { name: 'Remove' }).click();
  await sync(page);
  expect(await linkOf(request, 'a')).toBeNull();
});

test('the actions are part of the editor\'s format panel, under its own sections', async ({ page }) => {
  await page.mouse.click(180, 252);
  const panel = page.locator('.selected-shape-actions');
  await expect(panel.getByRole('group', { name: 'Element actions' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Copy link to this' })).toBeVisible();
  await page.mouse.click(1000, 700);
  await expect(page.getByRole('group', { name: 'Element actions' })).toBeHidden();
});

test('a link that is not a link is refused', async ({ page, request }) => {
  await page.mouse.click(180, 252);
  const actions = page.getByRole('group', { name: 'Element actions' });
  await actions.getByRole('button', { name: 'Set link' }).click();
  await actions.getByRole('textbox', { name: 'Link' }).fill('http://');
  await actions.getByRole('button', { name: 'Save' }).click();
  await expect(actions.getByRole('alert')).toHaveText('That is not a link');
  expect(await linkOf(request, 'a')).toBeNull();
});

const live = async request => (await (await request.get('/api/elements')).json()).elements.filter(e => !e.isDeleted);

test('Add subtext puts a smaller line of text under the label, grouped with the shape so it moves with it, and Remove takes it away', async ({ page, request }) => {
  await page.mouse.click(180, 252);
  const actions = page.getByRole('group', { name: 'Element actions' });
  await actions.getByRole('button', { name: 'Add subtext' }).click();
  await sync(page);
  let els = await live(request);
  const sub = els.find(e => e.type === 'text' && e.customData?.subtextOf === 'a');
  const shape = els.find(e => e.id === 'a');
  const label = els.find(e => e.type === 'text' && e.containerId === 'a');
  expect(sub.fontSize, 'smaller than the label').toBeLessThan(label.fontSize);
  expect(sub.y, 'under the label').toBeGreaterThan(label.y + label.height - 1);
  expect(sub.y + sub.height, 'inside the shape').toBeLessThanOrEqual(shape.y + shape.height);
  expect(Math.abs(sub.x + sub.width / 2 - (shape.x + shape.width / 2)), 'in the middle').toBeLessThan(2);
  const group = sub.groupIds[0];
  expect([shape, label].every(e => e.groupIds.includes(group)), 'one group with the shape and its label').toBe(true);

  await page.mouse.click(1000, 700);
  await page.mouse.move(180, 252); await page.mouse.down(); await page.mouse.move(260, 332, { steps: 6 }); await page.mouse.up();
  await sync(page);
  els = await live(request);
  const [moved, movedSub] = [els.find(e => e.id === 'a'), els.find(e => e.customData?.subtextOf === 'a')];
  expect(moved.x, 'the shape moved').toBeGreaterThan(150);
  expect(Math.round(movedSub.x - sub.x), 'and the subtext with it').toBe(Math.round(moved.x - shape.x));

  await page.mouse.click(1000, 700);
  await page.mouse.move(260, 332); await page.mouse.click(260, 332);
  await expect(actions).toBeVisible();
  await actions.getByRole('button', { name: 'Remove subtext' }).click();
  await sync(page);
  els = await live(request);
  expect(els.some(e => e.customData?.subtextOf === 'a')).toBe(false);
  expect(els.find(e => e.id === 'a').groupIds.length, 'the shape leaves the group made for it').toBe(0);
});

test('a shape too small for a subtext grows to hold it', async ({ page, request }) => {
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await request.post('/api/elements/batch', { data: { elements: [{ id: 'small', type: 'rectangle', x: 100, y: 200, width: 160, height: 44, boundElements: [{ type: 'text', id: 'small-label' }] }, { id: 'small-label', type: 'text', x: 120, y: 212, width: 40, height: 20, text: 'Tiny', fontSize: 20, containerId: 'small' }] } });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await page.waitForTimeout(1500);
  await page.mouse.click(180, 252);
  await page.getByRole('group', { name: 'Element actions' }).getByRole('button', { name: 'Add subtext' }).click();
  await sync(page);
  const els = await live(request);
  const [shape, sub] = [els.find(e => e.id === 'small'), els.find(e => e.customData?.subtextOf === 'small')];
  expect(shape.height).toBeGreaterThan(44);
  expect(sub.y + sub.height).toBeLessThanOrEqual(shape.y + shape.height);
});

test('Text background fills a box behind a text in the colour of the canvas, and the box goes when it is turned off', async ({ page, request }) => {
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await request.post('/api/elements/batch', { data: { elements: [{ id: 't', type: 'text', x: 300, y: 300, text: 'Readable', fontSize: 20 }] } });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await page.waitForTimeout(1500);
  await page.mouse.click(340, 364);
  const actions = page.getByRole('group', { name: 'Element actions' });
  const toggle = actions.getByRole('checkbox', { name: 'Text background' });
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await sync(page);
  let els = await live(request);
  const box = els.find(e => e.customData?.textBackgroundOf === 't');
  const text = els.find(e => e.id === 't');
  expect(box.backgroundColor).not.toBe('transparent');
  expect(box.strokeColor).toBe('transparent');
  expect(text.containerId).toBe(box.id);
  expect([box.x < text.x, box.y < text.y, box.x + box.width > text.x + text.width, box.y + box.height > text.y + text.height], 'the box surrounds the text').toEqual([true, true, true, true]);
  expect(box.width - text.width > 0 && box.width - text.width <= 13 && box.height - text.height > 0 && box.height - text.height <= 11, `the box hugs the text (${box.width - text.width} x ${box.height - text.height} more)`).toBe(true);
  expect(text.height, 'and the text did not wrap').toBeLessThan(40);
  expect(els.findIndex(e => e.id === box.id), 'and is drawn first').toBeLessThan(els.findIndex(e => e.id === 't'));

  await expect(actions.getByRole('checkbox', { name: 'Text background' })).toBeChecked();
  await actions.getByRole('checkbox', { name: 'Text background' }).uncheck();
  await sync(page);
  els = await live(request);
  expect(els.some(e => e.customData?.textBackgroundOf === 't')).toBe(false);
  expect(els.find(e => e.id === 't').containerId ?? null).toBeNull();
});

test('a subtext added to a shape already in a group keeps that group around everything, and a shape in a frame brings its subtext into the frame', async ({ page, request }) => {
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await request.post('/api/elements/batch', { data: { elements: [
    { id: 'f', type: 'frame', name: 'F', x: 300, y: 0, width: 600, height: 500 },
    { id: 'a', type: 'rectangle', x: 400, y: 200, width: 160, height: 80, groupIds: ['g'], frameId: 'f' },
    { id: 'b', type: 'rectangle', x: 600, y: 200, width: 160, height: 80, groupIds: ['g'], frameId: 'f' }
  ] } });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await page.waitForTimeout(1500);
  await page.mouse.click(480, 252); await page.mouse.dblclick(480, 252); // into the group: one shape of it selected
  await page.getByRole('group', { name: 'Element actions' }).getByRole('button', { name: 'Add subtext' }).click();
  await sync(page);
  const els = await live(request);
  const sub = els.find(e => e.customData?.subtextOf === 'a');
  expect(sub.groupIds.at(-1), 'the old group stays the outermost').toBe('g');
  expect(sub.frameId).toBe('f');
});
