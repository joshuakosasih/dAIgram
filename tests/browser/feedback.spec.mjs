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

test('on a narrow screen feedback is under More', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/');
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Feedback…' }).click();
  await expect(page.getByRole('dialog', { name: 'Feedback' })).toBeVisible();
});
