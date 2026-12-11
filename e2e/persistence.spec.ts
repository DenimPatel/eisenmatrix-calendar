import { expect, test, type Page } from '@playwright/test';

// DB_NAME in src/db/schema.ts (default Dexie database name).
const DB_NAME = 'eisenmatrix';

interface StoredItem {
  title?: string;
  kind?: string;
  status?: string;
  start?: string;
  occurrences?: Record<string, { status?: string } | undefined>;
}

async function readStoredItems(page: Page): Promise<StoredItem[]> {
  return page.evaluate(async (dbName) => {
    const open = (): Promise<IDBDatabase> =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open(dbName);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    const db = await open();
    try {
      const rows = await new Promise<StoredItem[]>((resolve, reject) => {
        const request = db.transaction('items', 'readonly').objectStore('items').getAll();
        request.onsuccess = () => resolve(request.result as StoredItem[]);
        request.onerror = () => reject(request.error);
      });
      return rows;
    } finally {
      db.close();
    }
  }, DB_NAME);
}

async function createViaQuickAdd(page: Page, title: string): Promise<void> {
  await page.getByRole('button', { name: 'Quick add' }).first().click();
  await page.getByRole('textbox', { name: 'Quick add' }).fill(title);
  await page.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('button', { name: title })).toBeVisible();
}

test('item persists in IndexedDB across reload, including completion state', async ({ page }) => {
  const title = 'Persistence probe task';

  await page.goto('/#/today');
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  await createViaQuickAdd(page, title);

  // Direct IndexedDB probe: the row really landed on disk, not just in React state.
  const beforeReload = (await readStoredItems(page)).filter((item) => item.title === title);
  expect(beforeReload).toHaveLength(1);
  expect(beforeReload[0]).toMatchObject({ kind: 'task', status: 'todo' });

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: title })).toBeVisible();

  await page.getByRole('button', { name: 'Mark as done', exact: true }).click();
  await expect(page.getByRole('button', { name: /Completed \(\d+\)/ })).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  await page.getByRole('button', { name: /Completed \(\d+\)/ }).click();
  await expect(page.getByRole('button', { name: title })).toBeVisible();

  const afterReload = (await readStoredItems(page)).filter((item) => item.title === title);
  expect(afterReload).toHaveLength(1);
  // Non-recurring completion is recorded per occurrence key (src/domain/completeOccurrence.ts),
  // not on item.status, so assert the stored occurrence state survived the reload.
  const occKey = (afterReload[0]?.start ?? '').slice(0, 10);
  expect(occKey).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(afterReload[0]?.occurrences?.[occKey]?.status).toBe('done');
});

test('item is visible from a new page in the same browser context', async ({ context, page }) => {
  const title = 'Persistence second page task';

  await page.goto('/#/today');
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  await createViaQuickAdd(page, title);

  const secondPage = await context.newPage();
  await secondPage.goto('/#/today');
  await expect(secondPage.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  await expect(secondPage.getByRole('button', { name: title })).toBeVisible();
});
