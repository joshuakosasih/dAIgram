import { test, expect } from '@playwright/test';

test('feedback is read before the link that carries it is offered', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Feedback', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Feedback' });
  await expect(dialog.getByRole('button', { name: 'Review' })).toBeDisabled();
  await dialog.getByLabel('What worked').fill('Arrows stop short of diamonds');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('link')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Review' }).click();
  await expect(dialog.getByLabel('Report')).toContainText('Arrows stop short of diamonds');
  const link = dialog.getByRole('link', { name: 'Open GitHub issue' });
  const body = new URL(await link.getAttribute('href')).searchParams.get('body');
  expect(body).toBe(await dialog.getByLabel('Report').textContent());
  await dialog.getByRole('button', { name: 'Edit' }).click();
  await expect(dialog.getByLabel('What worked')).toHaveValue('Arrows stop short of diamonds');
});

test('with an address to send to, the report that was read is posted there, and a refusal is shown', async ({ page }) => {
  // The test server has no DAIGRAM_FEEDBACK_URL, so its answer is given one here.
  await page.route('**/api/feedback', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), sendUrl: '/reports' } });
  });
  const posted = [];
  await page.route('**/reports', async (route) => {
    posted.push(route.request().postDataJSON());
    await route.fulfill(posted.length === 1 ? { status: 429, json: { error: 'Too many reports' } } : { status: 201, json: {} });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Feedback', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Feedback' });
  await dialog.getByLabel('What worked').fill('Arrows stop short of diamonds');
  await dialog.getByRole('button', { name: 'Review' }).click();
  await expect(dialog.getByRole('link', { name: 'Open GitHub issue' })).toBeVisible();
  expect(posted).toEqual([]);
  const send = dialog.getByRole('button', { name: 'Send' });
  await send.click();
  await expect(dialog.getByRole('status')).toHaveText('Could not send: Too many reports');
  await send.click();
  await expect(dialog.getByRole('status')).toHaveText('Sent.');
  await expect(send).toBeDisabled();
  expect(posted[1]).toEqual({ title: 'Arrows stop short of diamonds', body: await dialog.getByLabel('Report').textContent() });
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('on a narrow screen feedback is under More', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/');
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Feedback…' }).click();
  await expect(page.getByRole('dialog', { name: 'Feedback' })).toBeVisible();
});
