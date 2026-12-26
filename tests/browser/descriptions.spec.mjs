import { test, expect } from '@playwright/test';

const rect = { id: 'a', type: 'rectangle', x: 300, y: 250, width: 200, height: 90, boundElements: [{ type: 'text', id: 'a-label' }] };
const label = { id: 'a-label', type: 'text', x: 390, y: 285, width: 20, height: 20, text: 'A', fontSize: 20, containerId: 'a' };

const stored = async request => (await (await request.get('/api/elements')).json()).elements.find(e => e.id === 'a')?.customData?.description;
const saved = async (page, request, text) => {
  await page.getByRole('button', { name: 'Save now', exact: true }).click();
  await expect.poll(() => stored(request)).toBe(text);
};

test('a description is added from the panel, read from its badge, edited and removed', async ({ page, request }) => {
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await request.post('/api/elements/batch', { data: { elements: [rect, label] } });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
  await page.waitForTimeout(1500);

  await page.mouse.click(320, 302);
  await page.getByRole('button', { name: 'Add description' }).click();
  const card = page.getByRole('dialog', { name: 'Description' });
  await card.getByRole('textbox').fill('Takes orders.\nSee https://example.com/orders.');
  await card.getByRole('button', { name: 'Save' }).click();
  await expect(card).toBeHidden();
  await saved(page, request, 'Takes orders.\nSee https://example.com/orders.');

  await page.mouse.click(1000, 700);
  const badge = page.getByRole('button', { name: 'Description', exact: true });
  await badge.click();
  await expect(card).toContainText('Takes orders.');
  await expect(card.getByRole('link')).toHaveAttribute('href', 'https://example.com/orders');

  // Leaving the card keeps what was typed.
  await card.getByRole('button', { name: 'Edit' }).click();
  await card.getByRole('textbox').fill('Takes orders and payments.');
  await page.mouse.click(1000, 700);
  await expect(card).toBeHidden();
  await saved(page, request, 'Takes orders and payments.');

  // Escape drops it, and an emptied description takes the badge away.
  await badge.click();
  await card.getByRole('button', { name: 'Edit' }).click();
  await card.getByRole('textbox').fill('dropped');
  await page.keyboard.press('Escape');
  await badge.click();
  await expect(card).toContainText('Takes orders and payments.');
  await card.getByRole('button', { name: 'Edit' }).click();
  await card.getByRole('textbox').fill('');
  await card.getByRole('button', { name: 'Save' }).click();
  await expect(badge).toBeHidden();
  await saved(page, request, undefined);
});

test('a badge pressed while typing keeps the text, and the badge of a selected shape leaves its corner to resize by', async ({ page, request }) => {
  const other = { id: 'b', type: 'rectangle', x: 700, y: 250, width: 200, height: 90, customData: { description: 'Second' } };
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await request.post('/api/elements/batch', { data: { elements: [{ ...rect, customData: { description: 'First' } }, label, other] } });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
  await page.waitForTimeout(1500);

  const badges = page.getByRole('button', { name: 'Description', exact: true });
  const card = page.getByRole('dialog', { name: 'Description' });
  await badges.first().click();
  await card.getByRole('button', { name: 'Edit' }).click();
  await card.getByRole('textbox').fill('Kept on the way to another');
  await badges.nth(1).click();
  await expect(card).toContainText('Second');
  await saved(page, request, 'Kept on the way to another');

  await page.mouse.click(1100, 700);
  await page.mouse.click(320, 302);
  await expect(page.getByRole('group', { name: 'Element actions' })).toBeVisible();
  await page.waitForTimeout(500);
  await page.mouse.move(296, 298);
  await page.mouse.down();
  await page.mouse.move(250, 260, { steps: 5 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Save now', exact: true }).click();
  await expect.poll(async () => (await (await request.get('/api/elements')).json()).elements.find(e => e.id === 'a').width).toBeGreaterThan(220);
});

test('a table, which is a group, is given a description on its outline', async ({ page, request }) => {
  const part = { groupIds: ['t'] };
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await request.post('/api/elements/batch', { data: { elements: [
    { id: 't', type: 'rectangle', x: 300, y: 250, width: 200, height: 90, ...part, customData: { intent: { id: 't', kind: 'table' } } },
    { id: 't-header', type: 'rectangle', x: 300, y: 250, width: 200, height: 40, ...part, customData: { intent: { part: 'header' } } },
  ] } });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
  await page.waitForTimeout(1500);
  await page.mouse.click(300, 370);
  await page.getByRole('button', { name: 'Add description' }).click();
  const card = page.getByRole('dialog', { name: 'Description' });
  await card.getByRole('textbox').fill('Orders');
  await card.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'Save now', exact: true }).click();
  await expect.poll(async () => (await (await request.get('/api/elements')).json()).elements.find(e => e.id === 't')?.customData?.description).toBe('Orders');
});
