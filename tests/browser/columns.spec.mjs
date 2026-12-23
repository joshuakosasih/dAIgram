import { test, expect } from '@playwright/test';
import { paintedBox } from './canvas-pixels.mjs';
import { layoutDiagram } from '../../dist/core/diagram-layout.js';
import { prepareElement } from '../../dist/core/normalize.js';

const BLUE = [25, 113, 194]; // #1971c2, the stroke of a table card

const spec = {
  nodes: [
    { id: 'users', kind: 'table', label: 'users', rows: [{ name: 'id', value: 'uuid', marker: 'PK' }, { name: 'email', value: 'text' }] },
    { id: 'orders', kind: 'table', label: 'orders', rows: [{ name: 'id', value: 'uuid', marker: 'PK' }, { name: 'user_id', value: 'uuid', marker: 'FK' }] }
  ],
  edges: [{ from: 'orders', to: 'users', fromColumn: 'user_id', toColumn: 'id' }]
};

test('an arrow stays on its columns when a table is dragged', async ({ page, request }) => {
  await request.delete('/api/elements/clear');
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  const { elements } = await layoutDiagram(spec);
  expect((await request.post('/api/elements/batch', { data: { elements: elements.map(prepareElement) } })).ok()).toBeTruthy();
  await expect.poll(() => paintedBox(page, BLUE)).not.toBeNull();

  const scene = async () => (await (await request.get('/api/elements')).json()).elements;
  const headers = async () => (await scene()).filter(e => e.id.endsWith('-header')).map(e => `${e.x},${e.y}`).join(' ');
  const before = await headers();
  // The card at the top left of the screen: the box of its blue outline starts at its top left corner.
  const card = await paintedBox(page, BLUE);
  const at = { x: card.left + 60, y: card.top + 15 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 60, at.y + 20, { steps: 6 });
  await page.mouse.move(at.x + 120, at.y + 40, { steps: 6 });
  await page.mouse.up();
  await expect.poll(headers).not.toBe(before);

  await expect.poll(async () => {
    const all = await scene();
    const byId = new Map(all.map(e => [e.id, e]));
    const arrow = all.find(e => e.type === 'arrow');
    const ends = [[arrow.startBinding, [arrow.x, arrow.y]], [arrow.endBinding, [arrow.x + arrow.points.at(-1)[0], arrow.y + arrow.points.at(-1)[1]]]];
    return ends.every(([binding, [x, y]]) => {
      const row = byId.get(binding?.elementId);
      return row?.customData?.intent?.part === 'row' && y >= row.y - 2 && y <= row.y + row.height + 2 && (Math.abs(x - row.x) < 16 || Math.abs(x - (row.x + row.width)) < 16);
    });
  }).toBe(true);
});

test('update_diagram sets the columns of a table that is open, each row\'s text going with its row', async ({ page, request }) => {
  const mcp = (name, args) => request.post('/mcp', { headers: { accept: 'application/json, text/event-stream' }, data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } });
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await mcp('layout_diagram', { nodes: [{ id: 't', kind: 'table', rows: [{ name: 'a' }, { name: 'b' }] }], edges: [] });
  await page.goto('/');
  await page.waitForTimeout(2000);
  await page.getByRole('button', { name: 'Sync to Backend', exact: true }).click();
  await page.waitForTimeout(700);
  await mcp('update_diagram', { change: { nodes: [{ node: 't', rows: [{ name: 'new' }, { name: 'a' }, { name: 'b', value: 'text' }] }] } });
  await page.waitForTimeout(1000);
  await page.getByRole('button', { name: 'Sync to Backend', exact: true }).click();
  await page.waitForTimeout(700);
  const all = (await (await request.get('/api/elements')).json()).elements.filter(e => !e.isDeleted);
  const rows = all.filter(e => e.customData?.intent?.part === 'row').sort((a, b) => a.y - b.y);
  const texts = rows.map(row => all.find(e => e.type === 'text' && e.containerId === row.id));
  expect(texts.map(t => t.text.replace(/\s+/g, ' ').trim())).toEqual(['new', 'a', 'b text']);
  rows.forEach((row, i) => expect(Math.abs(texts[i].y + texts[i].height / 2 - row.y - row.height / 2)).toBeLessThan(2));
});
