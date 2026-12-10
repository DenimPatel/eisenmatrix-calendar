import { expect, test } from '@playwright/test';

test('app boots at #/today with zero console errors', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => {
    consoleErrors.push(error.message);
  });

  await page.goto('/#/today');
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: "Today's agenda" })).toBeVisible();
  expect(consoleErrors).toEqual([]);
});

test('navigates to Calendar and Matrix views', async ({ page }) => {
  await page.goto('/#/today');
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();

  await page.getByRole('link', { name: 'Calendar' }).first().click();
  await expect(page.getByRole('heading', { name: 'Calendar', exact: true })).toBeVisible();
  await expect(page).toHaveURL(/#\/calendar$/);

  await page.getByRole('link', { name: 'Matrix' }).first().click();
  await expect(page.getByRole('heading', { name: 'Eisenhower Matrix' })).toBeVisible();
});

test('creates, completes, and persists an item across reload', async ({ page }) => {
  const title = 'Playwright smoke task';

  await page.goto('/#/today');
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Quick add' }).first().click();
  await page.getByRole('textbox', { name: 'Quick add' }).fill(title);
  await page.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }).click();

  await expect(page.getByRole('button', { name: title })).toBeVisible();
  await page.getByRole('button', { name: 'Mark as done', exact: true }).click();
  await expect(page.getByRole('button', { name: /Completed \(\d+\)/ })).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  await page.getByRole('button', { name: /Completed \(\d+\)/ }).click();
  await expect(page.getByRole('button', { name: title })).toBeVisible();
});
