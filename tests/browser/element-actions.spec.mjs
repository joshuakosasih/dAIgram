import { test, expect } from '@playwright/test';

const rect = { id: 'a', type: 'rectangle', x: 100, y: 200, width: 160, height: 80, boundElements: [{ type: 'text', id: 'a-label' }] };
const label = { id: 'a-label', type: 'text', x: 120, y: 230, width: 20, height: 20, text: 'A', fontSize: 20, containerId: 'a' };
const frame = { id: 'fr', type: 'frame', name: 'Far away', x: 3000, y: 0, width: 800, height: 500 };

const sync = async page => { await page.getByRole('button', { name: 'Save now', exact: true }).click(); await page.waitForTimeout(700); };
const linkOf = async (request, id) => (await (await request.get('/api/elements')).json()).elements.find(e => e.id === id)?.link ?? null;

test.beforeEach(async ({ context, page, request }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await request.post('/api/elements/batch', { data: { elements: [rect, label, frame] } });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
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
  await page.waitForTimeout(900); // the glide back settles before the click that follows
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

test('the evidence card shows where a node came from, copies the reference, and the link of that node is a separate thing that still jumps', async ({ page, request }) => {
  const evidence = { grade: 'cited', file: 'src/pay.ts', lines: [5, 7], symbol: 'pay', commit: 'a1b2c3d4e5', quote: 'export function pay(order) { return charge(order.total); }' };
  await request.post('/api/elements/batch', { data: { elements: [{ ...rect, link: '?element=fr', customData: { evidence } }] } });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
  await page.waitForTimeout(1500);
  const actions = page.getByRole('group', { name: 'Element actions' });
  await page.mouse.click(180, 252);
  await expect(actions.getByRole('button', { name: 'Change link' }), 'the link is in the format panel').toBeVisible();
  await expect(actions, 'and the evidence is not').not.toContainText('charge(order.total)');
  await page.getByRole('button', { name: /^Evidence: cited/ }).click();
  const card = page.getByRole('dialog', { name: 'Evidence' });
  await expect(card).toContainText('cited');
  await expect(card).toContainText('src/pay.ts:5-7');
  await expect(card).toContainText('at a1b2c3d');
  await expect(card).toContainText('charge(order.total)');
  await card.getByRole('button', { name: 'Copy reference' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('src/pay.ts:5-7');
  await page.mouse.click(1000, 700);
  await page.keyboard.down('Control');
  await page.mouse.click(180, 252);
  await page.keyboard.up('Control');
  await expect(page.getByRole('button', { name: '← Back' }), 'Ctrl+click follows the link, not the evidence').toBeVisible();
});

test('evidence that other tools wrote badly does not break the card, and an arrow has a card too', async ({ page, request }) => {
  const arrow = { id: 'ar', type: 'arrow', x: 400, y: 300, width: 200, height: 0, points: [[0, 0], [200, 0]], customData: { evidence: { grade: 'parsed', file: 'db/001.sql', lines: [2, 2] } } };
  await request.post('/api/elements/batch', { data: { elements: [{ ...rect, customData: { evidence: { grade: 'cited', file: 'a.ts', lines: 5, commit: 123, symbol: { x: 1 }, quote: ['no'] } } }, arrow] } });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
  await page.waitForTimeout(1500);
  const card = page.getByRole('dialog', { name: 'Evidence' });
  await page.getByRole('button', { name: /^Evidence: cited/ }).click();
  await expect(card).toContainText('cited');
  await page.getByRole('button', { name: /^Evidence: parsed/ }).click();
  await expect(card).toContainText('db/001.sql:2');
  await expect(card).toHaveCount(1);
});

test('an element with no evidence has no evidence card', async ({ page }) => {
  await page.mouse.click(180, 252);
  await expect(page.getByRole('group', { name: 'Element actions' })).toBeVisible();
  await expect(page.getByLabel('Evidence')).toHaveCount(0);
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

const subtextField = page => page.getByRole('group', { name: 'Element actions' }).getByRole('textbox', { name: 'Subtext' });
const setSubtext = async (page, text) => { const field = subtextField(page); await field.fill(text); await field.press('Enter'); await sync(page); };

test('a subtext is typed in the panel: a smaller line under the label that moves with its shape, with no group, and clearing the field takes it away', async ({ page, request }) => {
  await page.mouse.click(180, 252);
  await setSubtext(page, '{key}');
  let els = await live(request);
  const sub = els.find(e => e.type === 'text' && e.customData?.subtextOf === 'a');
  const shape = els.find(e => e.id === 'a');
  const label = els.find(e => e.type === 'text' && e.containerId === 'a');
  expect(sub.text).toBe('{key}');
  expect(sub.fontSize, 'smaller than the label').toBeLessThan(label.fontSize);
  expect(sub.y, 'under the label').toBeGreaterThan(label.y + label.height - 1);
  expect(sub.y + sub.height, 'inside the shape').toBeLessThanOrEqual(shape.y + shape.height);
  expect(Math.abs(sub.x + sub.width / 2 - (shape.x + shape.width / 2)), 'in the middle').toBeLessThan(2);
  expect([shape, label, sub].every(e => (e.groupIds ?? []).length === 0), 'nothing is grouped').toBe(true);

  await page.mouse.click(1000, 700);
  await page.mouse.move(180, 252); await page.mouse.down(); await page.mouse.move(260, 332, { steps: 6 }); await page.mouse.up();
  await sync(page);
  els = await live(request);
  const [moved, movedSub] = [els.find(e => e.id === 'a'), els.find(e => e.customData?.subtextOf === 'a')];
  expect(moved.x, 'the shape moved').toBeGreaterThan(150);
  expect(Math.round(movedSub.x - sub.x), 'and the subtext with it').toBe(Math.round(moved.x - shape.x));
  expect(Math.round(movedSub.y - sub.y)).toBe(Math.round(moved.y - shape.y));

  await page.mouse.click(1000, 700);
  await page.mouse.click(260, 332);
  await setSubtext(page, 'second');
  els = await live(request);
  const renamed = els.find(e => e.customData?.subtextOf === 'a');
  expect([renamed.id, renamed.text], 'the same element, with the new text').toEqual([sub.id, 'second']);
  expect(Math.abs(renamed.x + renamed.width / 2 - (movedSub.x + movedSub.width / 2)), 'still in the middle').toBeLessThan(2);

  await setSubtext(page, '');
  els = await live(request);
  expect(els.some(e => e.customData?.subtextOf === 'a')).toBe(false);
});

test('a subtext goes with its shape when that is deleted', async ({ page, request }) => {
  await page.mouse.click(180, 252);
  await setSubtext(page, '{key}');
  await page.mouse.click(1000, 700);
  await page.mouse.click(180, 252);
  await page.keyboard.press('Delete');
  await sync(page);
  const els = await live(request);
  expect(els.some(e => e.id === 'a' || e.customData?.subtextOf === 'a')).toBe(false);
});

test('a subtext the user has moved stays where it was put when the shape moves', async ({ page, request }) => {
  await page.mouse.click(180, 252);
  await setSubtext(page, '{key}');
  await request.put('/api/elements/' + (await live(request)).find(e => e.customData?.subtextOf === 'a').id, { data: { x: 400, y: 400 } });
  await page.waitForTimeout(500);
  await request.put('/api/elements/a', { data: { x: 140 } });
  await page.waitForTimeout(800);
  await sync(page);
  const els = await live(request);
  const [shape, sub] = [els.find(e => e.id === 'a'), els.find(e => e.customData?.subtextOf === 'a')];
  expect(shape.x).toBe(140);
  expect(Math.round(sub.x), 'moved with the shape by the same 40').toBe(440);
});

test('a subtext dragged together with its shape moves once, not twice', async ({ page, request }) => {
  await page.mouse.click(180, 252);
  await setSubtext(page, '{key}');
  const before = await live(request);
  const [shape, sub] = [before.find(e => e.id === 'a'), before.find(e => e.customData?.subtextOf === 'a')];
  await page.mouse.click(1000, 700);
  await page.keyboard.press('Control+a'); // the shape, its label and its subtext
  await page.mouse.move(245, 252); await page.mouse.down(); await page.mouse.move(345, 252, { steps: 6 }); await page.mouse.up(); // the edge past the panel
  await sync(page);
  const after = await live(request);
  const [moved, movedSub] = [after.find(e => e.id === 'a'), after.find(e => e.customData?.subtextOf === 'a')];
  expect(moved.x - shape.x, 'the shape moved').toBeGreaterThan(50);
  expect(Math.round(movedSub.x - sub.x), 'the subtext by the same').toBe(Math.round(moved.x - shape.x));
});

test('a subtext comes back with its shape when the deletion is undone', async ({ page, request }) => {
  await page.mouse.click(180, 252);
  await setSubtext(page, '{key}');
  await page.mouse.click(1000, 700);
  await page.mouse.click(180, 252);
  await page.keyboard.press('Delete');
  await page.waitForTimeout(300);
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(500);
  await sync(page);
  const els = await live(request);
  expect(els.some(e => e.id === 'a')).toBe(true);
  expect(els.some(e => e.customData?.subtextOf === 'a')).toBe(true);
});

const pairs = els => els.filter(e => e.customData?.subtextOf).map(e => [e.customData.subtextOf, e.text, !!els.find(s => s.id === e.customData.subtextOf && s.type === 'rectangle')]);

test('a shape duplicated with its subtext, by Ctrl+D, has its own copy of the subtext and the original keeps its own', async ({ page, request }) => {
  await page.mouse.click(180, 252);
  await setSubtext(page, '{key}');
  await page.mouse.click(1000, 700);
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+d');
  await page.waitForTimeout(600);
  await sync(page);
  const found = pairs(await live(request));
  expect(found.length, 'two subtexts').toBe(2);
  expect(new Set(found.map(([shapeId]) => shapeId)).size, 'for two different shapes').toBe(2);
  expect(found.every(([, text, isShape]) => text === '{key}' && isShape)).toBe(true);
});

test('an Alt-drag copy of a shape and its subtext does the same, and the subtext of the original does not leave it', async ({ page, request }) => {
  await page.mouse.click(180, 252);
  await setSubtext(page, '{key}');
  const [original] = pairs(await live(request));
  await page.mouse.click(1000, 700);
  await page.keyboard.press('Control+a');
  await page.keyboard.down('Alt');
  await page.mouse.move(245, 252); await page.mouse.down(); await page.mouse.move(445, 452, { steps: 8 }); await page.mouse.up();
  await page.keyboard.up('Alt');
  await page.waitForTimeout(600);
  await sync(page);
  const els = await live(request);
  const found = pairs(els);
  expect(found.length).toBe(2);
  expect(new Set(found.map(([shapeId]) => shapeId)).size).toBe(2);
  const orig = els.find(e => e.id === original[0]);
  const origSub = els.find(e => e.customData?.subtextOf === original[0]);
  expect(Math.abs(origSub.x + origSub.width / 2 - (orig.x + orig.width / 2)), 'under the original').toBeLessThan(3);
});

test('a shape too small for a subtext grows to hold it', async ({ page, request }) => {
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await request.post('/api/elements/batch', { data: { elements: [{ id: 'small', type: 'rectangle', x: 100, y: 200, width: 160, height: 44, boundElements: [{ type: 'text', id: 'small-label' }] }, { id: 'small-label', type: 'text', x: 120, y: 212, width: 40, height: 20, text: 'Tiny', fontSize: 20, containerId: 'small' }] } });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
  await page.waitForTimeout(1500);
  await page.mouse.click(180, 252);
  await setSubtext(page, '{key}');
  const els = await live(request);
  const [shape, sub] = [els.find(e => e.id === 'small'), els.find(e => e.customData?.subtextOf === 'small')];
  expect(shape.height).toBeGreaterThan(44);
  expect(sub.y + sub.height).toBeLessThanOrEqual(shape.y + shape.height);
});

test('Text background fills a box behind a text in the colour of the canvas, and the box goes when it is turned off', async ({ page, request }) => {
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await request.post('/api/elements/batch', { data: { elements: [{ id: 't', type: 'text', x: 300, y: 300, text: 'Readable', fontSize: 20 }] } });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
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
  expect(text.containerId ?? null, 'the box is behind the text, not its container').toBeNull();
  expect(box.locked).toBe(true);
  expect([box.x < text.x, box.y <= text.y, box.x + box.width > text.x + text.width, box.y + box.height >= text.y + text.height], 'the box surrounds the text').toEqual([true, true, true, true]);
  expect(box.width - text.width > 0 && box.width - text.width <= 8 && box.height - text.height >= 0 && box.height - text.height <= 4, `the box hugs the text (${box.width - text.width} x ${box.height - text.height} more)`).toBe(true);
  expect(text.height, 'and the text did not wrap').toBeLessThan(40);
  expect(els.findIndex(e => e.id === box.id), 'and is drawn first').toBeLessThan(els.findIndex(e => e.id === 't'));

  await page.mouse.click(340, 364);
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowDown');
  await sync(page);
  els = await live(request);
  const moved = els.find(e => e.id === 't');
  const followed = els.find(e => e.customData?.textBackgroundOf === 't');
  expect([followed.x < moved.x, followed.y <= moved.y, followed.x + followed.width > moved.x + moved.width], 'the box goes where the text goes').toEqual([true, true, true]);
  expect(Math.abs(followed.x - (moved.x - 3)), 'and stays as close').toBeLessThan(1);

  await expect(actions.getByRole('checkbox', { name: 'Text background' })).toBeChecked();
  const colours = actions.getByRole('group', { name: 'Background colour' });
  await colours.getByRole('button', { name: 'Yellow' }).click();
  await expect(colours.getByRole('button', { name: 'Yellow' })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await (await request.get('/api/elements')).json()).elements.find(e => e.type === 'rectangle' && e.customData?.textBackgroundOf)?.backgroundColor).toBe('#ffec99');
  await actions.getByRole('checkbox', { name: 'Text background' }).uncheck();
  await sync(page);
  els = await live(request);
  expect(els.some(e => e.customData?.textBackgroundOf === 't')).toBe(false);
  expect(els.find(e => e.id === 't').customData?.textBackground).toBeUndefined();
  expect(els.find(e => e.id === 't').containerId ?? null).toBeNull();
});

test('a copy of a text with a background has a background of its own, and the original keeps one', async ({ page, request }) => {
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await request.post('/api/elements/batch', { data: { elements: [{ id: 't', type: 'text', x: 300, y: 300, text: 'Readable', fontSize: 20 }] } });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
  await page.waitForTimeout(1500);
  await page.mouse.click(340, 364);
  await page.getByRole('group', { name: 'Element actions' }).getByRole('checkbox', { name: 'Text background' }).check();
  await page.mouse.click(340, 364);
  await page.keyboard.press('Control+d');
  await sync(page);
  const els = await live(request);
  const texts = els.filter(e => e.type === 'text');
  expect(texts.length).toBe(2);
  for (const t of texts) expect(els.filter(e => e.customData?.textBackgroundOf === t.id).length, `one box behind ${t.id}`).toBe(1);
});

test('the text background grows with the text typed and shrinks with the text deleted, once the edit is done', async ({ page, request }) => {
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await request.post('/api/elements/batch', { data: { elements: [{ id: 't', type: 'text', x: 300, y: 300, text: 'Readable', fontSize: 20 }] } });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
  await page.waitForTimeout(1500);
  await page.mouse.click(340, 364);
  await page.getByRole('group', { name: 'Element actions' }).getByRole('checkbox', { name: 'Text background' }).check();
  const widths = async () => {
    await page.waitForTimeout(300);
    await sync(page);
    const els = await live(request);
    const text = els.find(e => e.id === 't');
    const box = els.find(e => e.customData?.textBackgroundOf === 't' && !e.isDeleted);
    return { gap: box.width - text.width, box: box.width };
  };
  const before = await widths();
  await page.mouse.click(340, 364);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Control+End');
  await expect(page.locator('textarea.excalidraw-wysiwyg')).toBeVisible();
  await page.locator('textarea.excalidraw-wysiwyg').pressSequentially(' text typed in');
  await page.keyboard.press('Escape');
  const grown = await widths();
  expect(grown.box, 'the box grew with the typing').toBeGreaterThan(before.box + 50);
  expect(grown.gap, 'and still hugs').toBeLessThanOrEqual(8);
  await page.mouse.click(340, 364);
  await page.keyboard.press('Enter');
  const editor = page.locator('textarea.excalidraw-wysiwyg');
  await expect(editor).toBeVisible();
  await editor.press('Control+End');
  for (let i = 0; i < 14; i++) await editor.press('Backspace');
  await page.keyboard.press('Escape');
  const shrunk = await widths();
  expect(shrunk.box, 'and shrank with the deleting').toBeLessThan(grown.box - 50);
  expect(shrunk.gap).toBeLessThanOrEqual(8);
});

test('undoing the text background takes the box away, and redoing brings it back', async ({ page, request }) => {
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await request.post('/api/elements/batch', { data: { elements: [{ id: 't', type: 'text', x: 300, y: 300, text: 'Readable', fontSize: 20 }] } });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
  await page.waitForTimeout(1500);
  await page.mouse.click(340, 364);
  const toggle = page.getByRole('group', { name: 'Element actions' }).getByRole('checkbox', { name: 'Text background' });
  await toggle.check();
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.waitForTimeout(500);
  await sync(page);
  expect((await live(request)).filter(e => e.customData?.textBackgroundOf === 't' && !e.isDeleted).length, 'undone: no box').toBe(0);
  await page.getByRole('button', { name: 'Redo' }).click();
  await page.waitForTimeout(500);
  await sync(page);
  expect((await live(request)).filter(e => e.customData?.textBackgroundOf === 't' && !e.isDeleted).length, 'redone: one box').toBe(1);
});

test('the text background hugs the text in any font', async ({ page, request }) => {
  await request.post('/api/elements/sync', { data: { elements: [] } });
  const families = [1, 2, 3, 5, 6];
  await request.post('/api/elements/batch', { data: { elements: families.map((f, i) => ({ id: `t${f}`, type: 'text', x: 300, y: 200 + i * 80, text: 'Readable Qgy', fontSize: 24, fontFamily: f })) } });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
  await page.waitForTimeout(1500);
  for (let i = 0; i < families.length; i++) {
    await page.mouse.click(345, 200 + i * 80 + 62);
    const toggle = page.getByRole('group', { name: 'Element actions' }).getByRole('checkbox', { name: 'Text background' });
    await expect(toggle).not.toBeChecked();
    await toggle.check();
    await page.waitForTimeout(400);
  }
  await sync(page);
  const els = await live(request);
  for (const f of families) {
    const text = els.find(e => e.id === `t${f}`);
    const box = els.find(e => e.customData?.textBackgroundOf === text.id);
    expect([box.width - text.width, box.height - text.height], `font ${f}`).toEqual([6, 0]);
  }
});

test('a subtext of a shape in a frame is in that frame', async ({ page, request }) => {
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await request.post('/api/elements/batch', { data: { elements: [
    { id: 'f', type: 'frame', name: 'F', x: 300, y: 0, width: 600, height: 500 },
    { id: 'a', type: 'rectangle', x: 400, y: 200, width: 160, height: 80, frameId: 'f' }
  ] } });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
  await page.waitForTimeout(1500);
  await page.mouse.click(480, 252);
  await setSubtext(page, '{key}');
  const sub = (await live(request)).find(e => e.customData?.subtextOf === 'a');
  expect(sub.frameId).toBe('f');
});
