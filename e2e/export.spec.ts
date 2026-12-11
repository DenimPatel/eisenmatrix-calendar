import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

interface ExportedItem {
  title?: unknown;
  kind?: unknown;
  status?: unknown;
}

interface ExportedList {
  name?: unknown;
  kind?: unknown;
}

interface BackupPayload {
  app?: unknown;
  version?: unknown;
  exportedAt?: unknown;
  items?: ExportedItem[];
  lists?: ExportedList[];
}

test('JSON export downloads a backup containing the created item and list', async ({ page }) => {
  const itemTitle = 'Export probe task';
  const listName = 'Export probe list';

  await page.goto('/#/today');
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();

  // Seed one list and one item through the UI so counts are deterministic.
  await page.getByRole('link', { name: 'Lists' }).first().click();
  await expect(page.getByRole('heading', { name: 'Lists', exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: 'New list name' }).fill(listName);
  await page.getByRole('button', { name: 'Create list' }).click();
  await expect(page.getByText(listName, { exact: true }).first()).toBeVisible();

  await page.getByRole('button', { name: 'Quick add' }).first().click();
  await page.getByRole('textbox', { name: 'Quick add' }).fill(itemTitle);
  await page.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }).click();
  // The Lists view stays filtered to the new list, and the Quick-add item lands in
  // the Inbox (no list assigned), so confirm it from Today instead of here.
  await page.getByRole('link', { name: 'Today' }).first().click();
  await expect(page.getByRole('button', { name: itemTitle })).toBeVisible();

  await page.goto('/#/settings');
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Data', exact: true })).toBeVisible();

  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export JSON' }).first().click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^eisenmatrix-backup-\d{4}-\d{2}-\d{2}\.json$/);

  const downloadPath = await download.path();
  expect(downloadPath).toBeTruthy();
  const payload = JSON.parse(await readFile(downloadPath!, 'utf8')) as BackupPayload;

  // Shape per buildBackup in src/lib/backup.ts (app/version/exportedAt/items/lists).
  expect(payload.app).toBe('eisenmatrix');
  expect(typeof payload.version).toBe('number');
  expect(typeof payload.exportedAt).toBe('string');
  expect(Number.isNaN(Date.parse(payload.exportedAt as string))).toBe(false);
  expect(Array.isArray(payload.items)).toBe(true);
  expect(Array.isArray(payload.lists)).toBe(true);

  const matchingItems = (payload.items ?? []).filter((item) => item.title === itemTitle);
  expect(matchingItems).toHaveLength(1);
  expect(matchingItems[0]).toMatchObject({ kind: 'task', status: 'todo' });

  const matchingLists = (payload.lists ?? []).filter((list) => list.name === listName);
  expect(matchingLists).toHaveLength(1);
});
