import { test, expect } from '@playwright/test';

const tool = async (request, name, args) => {
  const res = await request.post('/mcp', { headers: { accept: 'application/json, text/event-stream' }, data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } });
  const { result } = JSON.parse((await res.text()).split('\n').find(line => line.startsWith('data: ')).slice(6));
  expect(result.isError ?? false, result.content[0].text).toBe(false);
  return result.content[0].text;
};
const arrows = async request => (await (await request.get('/api/elements')).json()).elements.filter(e => e.type === 'arrow' && !e.isDeleted);

test('arrows of an exported and imported diagram stay joined when a shape moves', async ({ page, request }) => {
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await tool(request, 'layout_diagram', { nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], edges: [{ from: 'a', to: 'b' }, { from: 'a', to: 'c' }, { from: 'b', to: 'c' }] });
  const exported = await tool(request, 'export_scene', {});
  const scene = JSON.parse(exported.slice(exported.indexOf('{')));
  // As 0.7 wrote it.
  for (const e of scene.elements) if (e.type === 'arrow') for (const side of ['startBinding', 'endBinding']) e[side].fixedPoint = null;
  await tool(request, 'import_scene', { data: JSON.stringify(scene), mode: 'replace' });
  expect((await arrows(request)).every(a => a.startBinding.fixedPoint && a.endBinding.fixedPoint)).toBe(true);
  await page.goto('/');
  await page.waitForTimeout(2500);
  const box = (await (await request.get('/api/elements')).json()).elements.find(e => e.id === 'a');
  await page.mouse.click(box.x + 3, box.y + box.height / 2 + 52);
  await page.keyboard.press('Shift+ArrowRight');
  await page.getByRole('button', { name: 'Sync to Backend', exact: true }).click();
  await expect.poll(async () => (await (await request.get('/api/elements')).json()).elements.find(e => e.id === 'a').x).toBeGreaterThan(box.x);
  expect((await arrows(request)).map(a => Boolean(a.startBinding && a.endBinding))).toEqual([true, true, true]);
});
