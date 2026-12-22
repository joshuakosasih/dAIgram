import { test, expect } from '@playwright/test';

const elements = async request => (await (await request.get('/api/elements')).json()).elements.filter(e => !e.isDeleted);
// How far a label sits from the middle of its box.
const offsets = async (request) => {
  const all = await elements(request);
  return ['d', 'q'].map(id => {
    const box = all.find(e => e.id === id);
    const label = all.find(e => e.type === 'text' && e.containerId === id);
    return [Math.round(label.x + label.width / 2 - box.x - box.width / 2), Math.round(label.y + label.height / 2 - box.y - box.height / 2)];
  });
};

const draw = async (request, nodes) => {
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await request.post('/mcp', { headers: { accept: 'application/json, text/event-stream' }, data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'layout_diagram', arguments: { nodes, edges: [] } } } });
};
const open = async page => { await page.goto('/'); await page.waitForTimeout(2000); };
const synced = async (page, request) => { await page.getByRole('button', { name: 'Sync to Backend', exact: true }).click(); await page.waitForTimeout(700); return elements(request); };
const parts = (all, id) => [all.find(e => e.id === id), all.find(e => e.type === 'text' && e.containerId === id)];

test('the label of a database sits below its lid and of a queue beside its end, and stays there when moved', async ({ page, request }) => {
  await draw(request, [{ id: 'd', label: 'Data', kind: 'database' }, { id: 'q', label: 'Jobs', kind: 'queue' }]);
  await open(page);
  await synced(page, request);
  const before = await offsets(request);
  expect(before[0][0]).toBe(0);
  expect(before[0][1]).toBeGreaterThan(8);
  expect(before[1][0]).toBeGreaterThan(8);
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Shift+ArrowRight');
  await page.waitForTimeout(500);
  await synced(page, request);
  expect(await offsets(request)).toEqual(before);
});

test('a subtext of a database goes under its label, not over it', async ({ page, request }) => {
  await draw(request, [{ id: 'd', label: 'Data', kind: 'database' }]);
  await open(page);
  const [box] = parts(await synced(page, request), 'd');
  // Ctrl picks the box itself out of the shape's group; the box is see-through, so on its outline.
  await page.keyboard.down('Control');
  await page.mouse.click(box.x, box.y + box.height / 2 + 52);
  await page.keyboard.up('Control');
  const field = page.getByRole('textbox', { name: 'Subtext' });
  await field.fill('orders db');
  await field.press('Enter');
  await page.waitForTimeout(500);
  const all = await synced(page, request);
  const [, label] = parts(all, 'd');
  const sub = all.find(e => e.customData?.subtextOf === 'd');
  expect(sub.y).toBeGreaterThanOrEqual(label.y + label.height);
  // The drawn cylinder grew with the box.
  const [grown] = parts(all, 'd');
  const body = all.find(e => e.id === 'd:body');
  expect(sub.y + sub.height).toBeLessThanOrEqual(body.y + body.height);
  expect(Math.abs(body.y + body.height - grown.y - grown.height)).toBeLessThan(1);
  expect(Math.abs(all.find(e => e.id === 'd:lid').y - grown.y)).toBeLessThan(1);
});

test('a label aligned to the top stays there, and a turned database keeps its label off the lid', async ({ page, request }) => {
  await draw(request, [{ id: 'd', label: 'Data', kind: 'database' }]);
  const all = await elements(request);
  const box = all.find(e => e.id === 'd');
  await request.put('/api/elements/d', { data: { angle: Math.PI } });
  await open(page);
  let [now, label] = parts(await synced(page, request), 'd');
  expect(label.y + label.height / 2, 'upside down, the lid is below').toBeLessThan(now.y + now.height / 2 - 8);
  await request.put(`/api/elements/${label.id}`, { data: { verticalAlign: 'top', y: box.y + 5 } });
  await page.waitForTimeout(800);
  [now, label] = parts(await synced(page, request), 'd');
  expect(Math.abs(label.y - (box.y + 5))).toBeLessThan(2);
});

test('a turned queue that grows for a subtext keeps its end on its body', async ({ page, request }) => {
  await draw(request, [{ id: 'q', label: 'Jobs', kind: 'queue' }]);
  const pieces = (await elements(request)).filter(e => e.id === 'q' || e.id.startsWith('q:'));
  const box = pieces.find(e => e.id === 'q');
  const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
  const away = 200; // clear of the top and left edges once turned
  // A quarter turn of the whole shape about its middle.
  for (const e of pieces) {
    const xs = (e.points ?? [[0, 0], [e.width, e.height]]).map(p => p[0]);
    const ys = (e.points ?? [[0, 0], [e.width, e.height]]).map(p => p[1]);
    const [ex, ey] = [e.x + (Math.min(...xs) + Math.max(...xs)) / 2, e.y + (Math.min(...ys) + Math.max(...ys)) / 2];
    await request.put(`/api/elements/${e.id}`, { data: { angle: Math.PI / 2, x: e.x + away + (cx - (ey - cy)) - ex, y: e.y + away + (cy + (ex - cx)) - ey } });
  }
  await open(page);
  const middleY = e => e.y + e.height / 2;
  const before = (await synced(page, request)).find(e => e.id === 'q:end');
  await page.keyboard.down('Control');
  await page.mouse.click(away + cx - box.height / 2, away + cy + 52);
  await page.keyboard.up('Control');
  const field = page.getByRole('textbox', { name: 'Subtext' });
  await field.fill('a subtext');
  await field.press('Enter');
  await page.waitForTimeout(500);
  const all = await synced(page, request);
  const end = all.find(e => e.id === 'q:end');
  expect(all.find(e => e.id === 'q').height).toBeGreaterThan(box.height);
  expect(Math.abs(middleY(end) - middleY(before))).toBeLessThan(2);
});

test('a subtext of a person goes under its name, below the figure, and stays there', async ({ page, request }) => {
  await draw(request, [{ id: 'u', label: 'Customer', kind: 'person' }]);
  await open(page);
  let all = await synced(page, request);
  const [box, name] = parts(all, 'u');
  const body = all.find(e => e.id === 'u:body');
  await page.keyboard.down('Control');
  await page.mouse.click(box.x, box.y + box.height / 2 + 52);
  await page.keyboard.up('Control');
  const field = page.getByRole('textbox', { name: 'Subtext' });
  await field.fill('pays online');
  await field.press('Enter');
  await page.waitForTimeout(500);
  const check = async () => {
    all = await synced(page, request);
    const [grown, label] = parts(all, 'u');
    const sub = all.find(e => e.customData?.subtextOf === 'u');
    expect(Math.abs(label.y - grown.y - (name.y - box.y)), 'the name stays under the figure').toBeLessThan(1);
    expect(sub.y).toBeGreaterThanOrEqual(label.y + label.height);
    expect(sub.y + sub.height).toBeLessThanOrEqual(grown.y + grown.height);
    expect(all.find(e => e.id === 'u:body').height).toBe(body.height);
  };
  await check();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Shift+ArrowRight');
  await page.waitForTimeout(500);
  await check();
  // Taller by the API: the name and the subtext both keep to the bottom.
  const [tall] = parts(all, 'u');
  await request.put('/api/elements/u', { data: { height: tall.height + 80 } });
  await page.waitForTimeout(1000);
  all = await synced(page, request);
  const [, label] = parts(all, 'u');
  const sub = all.find(e => e.customData?.subtextOf === 'u');
  expect(sub.y).toBeGreaterThanOrEqual(label.y + label.height);
  expect(sub.y).toBeGreaterThan(tall.y + tall.height);
});

test('clearing a person\'s subtext and writing one again does not grow the box for good', async ({ page, request }) => {
  await draw(request, [{ id: 'u', label: 'Customer', kind: 'person' }]);
  await open(page);
  const [box] = parts(await synced(page, request), 'u');
  const set = async (text) => {
    await page.keyboard.press('Escape');
    await page.mouse.click(900, 600);
    await page.keyboard.down('Control');
    await page.mouse.click(box.x, box.y + box.height / 2 + 52);
    await page.keyboard.up('Control');
    const field = page.getByRole('textbox', { name: 'Subtext' });
    await field.fill(text);
    await field.press('Enter');
    await page.waitForTimeout(500);
    const all = await synced(page, request);
    return { parts: parts(all, 'u'), sub: all.find(e => e.customData?.subtextOf === 'u') };
  };
  const first = await set('one');
  expect((await set('')).parts[0].height).toBe(box.height);
  // The subtext moves where it is dragged, and stays there.
  await page.keyboard.press('Escape');
  await page.mouse.click(900, 600);
  const moved = (await set('one more')).sub;
  await request.put(`/api/elements/${moved.id}`, { data: { x: moved.x + 80 } });
  await page.waitForTimeout(1000);
  expect(Math.round((await synced(page, request)).find(e => e.id === moved.id).x)).toBe(Math.round(moved.x + 80));
  expect((await set('')).parts[0].height).toBe(box.height);
  const again = await set('two');
  expect(again.parts[0].height).toBe(first.parts[0].height);
  expect(again.sub.y).toBeGreaterThanOrEqual(again.parts[1].y + again.parts[1].height);
});
