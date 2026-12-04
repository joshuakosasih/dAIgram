import { test, expect } from '@playwright/test';

test('the page loads its fonts from the server itself, and hashed files are cached for good', async ({ page, request }) => {
  const hosts = new Set();
  page.on('request', r => hosts.add(new URL(r.url()).host));
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  expect([...hosts]).toEqual([new URL(page.url()).host]);

  const html = await (await request.get('/')).text();
  const chunk = /\/assets\/index-[\w-]{8}\.js/.exec(html)?.[0];
  expect(chunk).toBeTruthy();
  expect((await request.get(chunk)).headers()['cache-control']).toContain('immutable');
  expect((await request.get('/')).headers()['cache-control']).not.toContain('immutable');
});

test('fonts for Latin and CJK text are served by the server, with caching', async ({ page, request }) => {
  const ids = ['font-latin', 'font-cjk'];
  try {
    await request.post('/api/elements/batch', { data: { elements: [
      { id: ids[0], type: 'text', x: 0, y: 0, text: 'Hello', fontFamily: 5 },
      { id: ids[1], type: 'text', x: 0, y: 60, text: '你好世界', fontFamily: 5 }
    ] } });
    const fonts = [];
    const hosts = new Set();
    page.on('request', r => hosts.add(new URL(r.url()).host));
    page.on('response', r => { if (/\/assets\/fonts\/.*\.woff2/.test(r.url())) fonts.push(r); });
    await page.goto('/');
    await expect.poll(() => fonts.some(r => r.url().includes('/Xiaolai/'))).toBe(true);
    expect(fonts.some(r => r.url().includes('/Excalifont/'))).toBe(true);
    expect([...hosts]).toEqual([new URL(page.url()).host]);
    for (const r of fonts) {
      expect(r.status(), r.url()).toBe(200);
      expect(await r.headerValue('cache-control')).toContain('max-age=604800');
    }
  } finally {
    await Promise.all(ids.map(id => request.delete(`/api/elements/${id}`)));
  }
});
