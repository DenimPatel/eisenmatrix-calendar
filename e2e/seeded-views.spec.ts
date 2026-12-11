import { expect, test } from '@playwright/test';

// #107: seeded views. Sample fixtures are in src/lib/sampleData.ts
// (buildSampleItems): 7 tasks (2 due today incl. 'Submit project proposal',
// 1 overdue 'Finish quarterly report'), 2 daily habits with history
// ('Morning run', 'Read 30 minutes'), 2 bills ('Electric bill' $86.40 in 3 days,
// 'Rent' $1,450 monthly autopay), goal 'Run a 10k' (1/3 milestones done),
// 3 notes ('Welcome' pinned, 'Trip packing ideas', 'Books to read next').
// Seeding is UI-driven via Settings → Data → Load sample data (guarded loader
// in src/lib/sampleData.ts, shared with #177).

test('seeded data renders populated views across all routes without console errors', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => {
    consoleErrors.push(error.message);
  });

  await page.goto('/#/settings');
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Data', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Load sample data' }).first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('dialog')).toContainText('20 sample items');
  await page.getByRole('dialog').getByRole('button', { name: 'Load sample data' }).click();
  await expect(page.getByText(/Loaded 20 sample items/)).toBeVisible();

  // Today: today's tasks + overdue item + agenda count.
  await page.goto('/#/today');
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Submit project proposal' }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reply to invoice emails' }).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Overdue' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Finish quarterly report' }).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: "Today's agenda" })).toBeVisible();

  // Weekly review (#185): seeded habits/history populate the stats card.
  const review = page.getByLabel('Weekly review');
  await expect(review).toBeVisible();
  await expect(review).toContainText('This week');
  await expect(review).toContainText('Habit adherence');

  // Calendar month: seeded tasks/bills/habits appear as chips (desktop) —
  // the default mode is month (DEFAULT_SETTINGS.calendarMode).
  await page.goto('/#/calendar');
  await expect(page.getByRole('heading', { name: 'Calendar', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Electric bill' })).toBeVisible();
  // Dec 10's cell overflows (2 habits + 2 tasks) and collapses the proposal
  // chip behind "+1 more", so assert the always-shown overdue chip instead.
  await expect(page.getByRole('button', { name: 'Finish quarterly report' })).toBeVisible();

  // Matrix: all four quadrant headings render; the seeded tasks occupy them
  // (Q1 Do First: report+proposal, Q2 Schedule: plan+dentist,
  // Q3 Delegate: water+reply, Q4 Eliminate: backlog et al.).
  await page.goto('/#/matrix');
  await expect(page.getByRole('heading', { name: 'Eisenhower Matrix' })).toBeVisible();
  for (const quadrant of ['Do First', 'Schedule', 'Delegate', 'Eliminate']) {
    await expect(page.getByRole('heading', { name: quadrant })).toBeVisible();
  }
  await expect(page.getByText('Finish quarterly report').first()).toBeVisible();
  await expect(page.getByText('Plan next quarter').first()).toBeVisible();

  // Lists: the seeded set totals 20 items (no lists seeded — Inbox holds them).
  await page.goto('/#/lists');
  await expect(page.getByRole('heading', { name: 'Lists', exact: true })).toBeVisible();
  await expect(page.getByText('20 of 20 items')).toBeVisible();
  await expect(
    page.getByRole('button', { name: /Inbox: \d+ open of 20 total/ }).first(),
  ).toBeVisible();

  // Goals: the single seeded goal with 1/3 milestone progress.
  await page.goto('/#/goals');
  await expect(page.getByRole('heading', { name: 'Goals', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Run a 10k' })).toBeVisible();
  await expect(page.getByText('1 active')).toBeVisible();
  await expect(page.getByText('Run 5k in under 35 minutes')).toBeVisible();

  // Habits: both seeded habits with streak badges (≥1 day streak from history).
  await page.goto('/#/habits');
  await expect(page.getByRole('heading', { name: 'Habits', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Morning run' }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Read 30 minutes' }).first()).toBeVisible();
  await expect(page.getByText(/day streak/).first()).toBeVisible();

  // Bills: formatted amounts per #152 (Intl currency, USD).
  await page.goto('/#/bills');
  await expect(page.getByRole('heading', { name: 'Bills', exact: true })).toBeVisible();
  await expect(page.getByText('$86.40').first()).toBeVisible();
  await expect(page.getByText('$1,450.00').first()).toBeVisible();
  await expect(page.getByText('Electric bill').first()).toBeVisible();
  await expect(page.getByText('City Power').first()).toBeVisible();

  // Shopping: seeding creates no shopping lists/items, so the empty state renders.
  await page.goto('/#/shopping');
  await expect(page.getByRole('heading', { name: 'Shopping', exact: true })).toBeVisible();
  await expect(page.getByText('Your list is empty')).toBeVisible();

  // Notes: pinned 'Welcome' plus the other two seeded notes.
  await page.goto('/#/notes');
  await expect(page.getByRole('heading', { name: 'Notes', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Pinned' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Welcome' }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Trip packing ideas' }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Books to read next' }).first()).toBeVisible();

  // Settings: still renders with the seeded count.
  await page.goto('/#/settings');
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
  await expect(page.getByText(/20 items/).first()).toBeVisible();

  expect(consoleErrors).toEqual([]);
});
