import { expect, test, type Page } from '@playwright/test';

// #107: offline reload against the preview (production) build. Playwright's
// `goto('/#/…')` resolves against the origin root, which is NOT under the SW
// scope (/eisenmatrix-calendar/) and fails offline with ERR_INTERNET_DISCONNECTED
// even though the precached shell is fine. Use the full base-path URL for every
// navigation once offline; hash-only changes from that base are served by the SW.

const BASE = '/eisenmatrix-calendar/';

async function waitForActivatedSW(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  // `ready` can resolve with an installing/activating registration; the first
  // page load is network-controlled, so wait until this page is controlled.
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
}

async function createViaQuickAdd(page: Page, title: string): Promise<void> {
  await page.getByRole('button', { name: 'Quick add' }).first().click();
  await page.getByRole('textbox', { name: 'Quick add' }).fill(title);
  await page.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('button', { name: title })).toBeVisible();
}

test('offline reload boots from precache, routes render, completion persists', async ({
  context,
  page,
}) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => {
    consoleErrors.push(error.message);
  });

  const title = 'Offline probe task';

  // First load online so the SW precaches the shell (vite-plugin-pwa injectManifest).
  await page.goto(`${BASE}#/today`);
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  await waitForActivatedSW(page);

  await createViaQuickAdd(page, title);

  await context.setOffline(true);
  try {
    // Reload with the network off: the SW serves the precached shell and the
    // item comes back from IndexedDB.
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: title })).toBeVisible();
    await expect(page.getByRole('heading', { name: "Today's agenda" })).toBeVisible();

    // Hash routes render offline from the precache + IDB.
    await page.goto(`${BASE}#/calendar`);
    await expect(page.getByRole('heading', { name: 'Calendar', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Lists', exact: true })).toHaveCount(0);

    await page.goto(`${BASE}#/lists`);
    await expect(page.getByRole('heading', { name: 'Lists', exact: true })).toBeVisible();
    await expect(page.getByText(/items$/).first()).toBeVisible();

    // Completing the item offline writes to IDB.
    await page.goto(`${BASE}#/today`);
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Mark as done', exact: true }).click();
    await expect(page.getByRole('button', { name: /Completed \(\d+\)/ })).toBeVisible();
  } finally {
    await context.setOffline(false);
  }

  // Back online, reload: the offline completion survived.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  await page.getByRole('button', { name: /Completed \(\d+\)/ }).click();
  await expect(page.getByRole('button', { name: title })).toBeVisible();

  expect(consoleErrors).toEqual([]);
});
