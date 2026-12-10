// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import * as axeMatchers from 'vitest-axe/matchers';

expect.extend(axeMatchers);
import { ItemEditorSheet } from './ItemEditorSheet';
import { db } from '@/db/schema';
import { itemRepo } from '@/db/repository';
import { useUiStore } from '@/store/useUiStore';
import { createItem } from '@/domain/itemFactory';
import { expandOccurrences, resolveOccurrenceStatus } from '@/domain/recurrence';
import { itemCompletionStats } from '@/domain/stats';
import { formatReminderLabel } from '@/domain/reminders';
import { hasTimeComponent, parseLocalDate } from '@/lib/date';
import type { Item } from '@/types';

vi.mock('@/domain/recurrence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/domain/recurrence')>();
  return { ...actual, expandOccurrences: vi.fn(actual.expandOccurrences) };
});

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

async function mountEditor() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(<ItemEditorSheet />);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
  return {
    host,
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    },
  };
}

function recurringItem(): Item {
  const item = createItem({
    kind: 'task',
    title: 'Standup',
    start: '2026-07-13T09:00',
    allDay: false,
  });
  item.recurrence = {
    freq: 'weekly',
    interval: 1,
    weekStartsOn: 1,
    exceptions: [],
    overrides: {},
  };
  return item;
}

function allDaySeries(): Item {
  const item = createItem({
    kind: 'event',
    title: 'Conference',
    start: '2026-07-13',
    end: '2026-07-13',
    allDay: true,
  });
  item.recurrence = {
    freq: 'daily',
    interval: 1,
    weekStartsOn: 1,
    exceptions: [],
    overrides: {},
  };
  return item;
}

function dailyTimedSeries(): Item {
  const item = createItem({
    kind: 'task',
    title: 'Review',
    start: '2026-09-28T09:00',
    end: '2026-09-28T10:00',
    allDay: false,
  });
  item.recurrence = {
    freq: 'daily',
    interval: 1,
    weekStartsOn: 1,
    exceptions: [],
    overrides: {},
  };
  return item;
}

async function editInput(el: Element, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function editSelect(el: Element, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

async function clickButton(host: HTMLElement, label: string) {
  const button = [...host.querySelectorAll('button')].find((b) => b.textContent === label);
  expect(button, `button "${label}"`).toBeDefined();
  await act(async () => {
    button!.click();
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
}

function button(host: HTMLElement, label: string): HTMLButtonElement {
  const found = [...host.querySelectorAll('button')].find((b) => b.textContent === label);
  expect(found, `button "${label}"`).toBeDefined();
  return found as HTMLButtonElement;
}

function confirmation(host: HTMLElement): HTMLElement {
  const dialog = host.querySelector('[role="alertdialog"]');
  expect(dialog).not.toBeNull();
  return dialog as HTMLElement;
}

async function tick() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
}

/** Escape must target the focused element inside the sheet (focus-trap note in AGENTS.md). */
async function pressEscapeInSheet(host: HTMLElement) {
  const target =
    document.activeElement && host.contains(document.activeElement)
      ? document.activeElement
      : host.querySelector('input.input')!;
  await act(async () => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
}

async function clickBackdrop(host: HTMLElement) {
  const backdrop = host.querySelector<HTMLElement>('div.fixed')!;
  expect(backdrop).not.toBeNull();
  await act(async () => {
    backdrop.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
}

/** Every occurrence key the series expands to inside a wide window. */
function expandedKeys(item: Item): string[] {
  return expandOccurrences(
    item,
    new Date('2026-07-01T00:00:00'),
    new Date('2026-08-31T00:00:00'),
  ).map((occ) => occ.occKey);
}

/** Whether a control is inert because it sits in a disabled `fieldset`. */
function isFieldDisabled(el: Element): boolean {
  return (el as HTMLInputElement).disabled || !!el.closest('fieldset[disabled]');
}

beforeEach(async () => {
  await db.items.clear();
  useUiStore.setState({
    editor: { open: false, item: null, occurrenceKey: null, splitMode: 'all' },
    toasts: [],
  });
});

afterEach(() => {
  document.body.innerHTML = '';
});

afterAll(async () => {
  await db.delete();
});

describe('ItemEditorSheet', () => {
  it('has no axe violations when open', async () => {
    useUiStore.getState().openEditor(createItem({ kind: 'task', title: 'Buy milk' }));
    const mounted = await mountEditor();
    expect(await axe(mounted.host)).toHaveNoViolations();
    await mounted.unmount();
  });

  it('focuses the title input on open', async () => {
    const opener = document.createElement('button');
    opener.type = 'button';
    document.body.appendChild(opener);
    opener.focus();

    useUiStore.getState().openEditor(createItem({ kind: 'task', title: 'Buy milk' }));
    const mounted = await mountEditor();

    const titleInput = mounted.host.querySelector('input.input');
    expect(titleInput).not.toBeNull();
    expect((titleInput as HTMLInputElement).value).toBe('Buy milk');
    expect(document.activeElement).toBe(titleInput);
    expect(document.activeElement?.getAttribute('aria-label')).not.toBe('Close panel');

    await mounted.unmount();
    opener.remove();
  });

  it('renders the details defaults for an item stored without data', async () => {
    const raw = {
      ...createItem({ kind: 'habit', title: 'Stretch' }),
      data: undefined,
    } as unknown as Item;
    await itemRepo.create(raw);
    useUiStore.getState().openEditor(raw);
    const mounted = await mountEditor();

    expect(mounted.host.textContent).toContain('Target count');
    const target = mounted.host.querySelector('input[type="number"]') as HTMLInputElement;
    expect(target.value).toBe('1');

    await mounted.unmount();
  });

  it('returns focus to the opener on close', async () => {
    const opener = document.createElement('button');
    opener.type = 'button';
    document.body.appendChild(opener);
    opener.focus();

    useUiStore.getState().openEditor(createItem({ kind: 'task', title: 'Buy milk' }));
    const mounted = await mountEditor();
    expect(document.activeElement).toBe(mounted.host.querySelector('input.input'));

    await act(async () => {
      useUiStore.getState().closeEditor();
    });
    expect(document.activeElement).toBe(opener);

    await mounted.unmount();
    opener.remove();
  });

  it('scopes a "this occurrence" save to the override, leaving the series intact', async () => {
    const item = recurringItem();
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item, '2026-07-20');
    const mounted = await mountEditor();

    await editInput(mounted.host.querySelector('input.input')!, 'Standup (retro)');
    // Urgency is a series-only field: the second select in the details tab.
    await editSelect(mounted.host.querySelectorAll('select')[1], 'high');
    await clickButton(mounted.host, 'Save');

    const saved = (await itemRepo.get(item.id))!;
    expect(saved.title).toBe('Standup');
    expect(saved.urgency).toBe('low');
    expect(saved.start).toBe('2026-07-13T09:00');
    expect(saved.recurrence?.overrides).toEqual({
      '2026-07-20': { title: 'Standup (retro)' },
    });

    await mounted.unmount();
  });

  it('seeds the schedule from the resolved occurrence, override included', async () => {
    const item = dailyTimedSeries();
    item.recurrence!.overrides['2026-10-04'] = { start: '2026-10-05T14:45' };
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item, '2026-10-04');
    const mounted = await mountEditor();

    await clickButton(mounted.host, 'Schedule');
    const date = mounted.host.querySelector('input[type="date"]') as HTMLInputElement;
    const time = mounted.host.querySelector('input[type="time"]') as HTMLInputElement;
    expect(date.value).toBe('2026-10-05');
    expect(time.value).toBe('14:45');

    await clickButton(mounted.host, 'Save');

    const saved = (await itemRepo.get(item.id))!;
    expect(saved.start).toBe('2026-09-28T09:00');
    expect(saved.recurrence?.overrides['2026-10-04']).toEqual({ start: '2026-10-05T14:45' });
    expect(useUiStore.getState().toasts.map((t) => t.message)).toEqual([
      'Nothing to update for this occurrence',
    ]);

    await mounted.unmount();
  });

  it('writes a changed occurrence time on the occurrence date and not the series date', async () => {
    const item = dailyTimedSeries();
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item, '2026-10-04');
    const mounted = await mountEditor();

    await clickButton(mounted.host, 'Schedule');
    await editInput(mounted.host.querySelector('input[type="time"]')!, '14:45');
    await clickButton(mounted.host, 'Save');

    const saved = (await itemRepo.get(item.id))!;
    expect(saved.recurrence?.overrides['2026-10-04']).toEqual({ start: '2026-10-04T14:45' });
    expect(saved.start).toBe('2026-09-28T09:00');
    const day = new Date('2026-10-04T00:00:00');
    expect(expandOccurrences(saved, day, day)[0]).toMatchObject({
      start: '2026-10-04T14:45',
    });

    await mounted.unmount();
  });

  it('does not leak the seeded occurrence range into an all-occurrences save', async () => {
    const item = dailyTimedSeries();
    item.recurrence!.overrides['2026-10-04'] = { start: '2026-10-05T14:45' };
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item, '2026-10-04');
    const mounted = await mountEditor();

    await clickButton(mounted.host, 'All occurrences');
    await clickButton(mounted.host, 'Schedule');
    const date = mounted.host.querySelector('input[type="date"]') as HTMLInputElement;
    expect(date.value).toBe('2026-09-28');

    await clickButton(mounted.host, 'Details');
    await editInput(mounted.host.querySelector('input.input')!, 'Review (weekly)');
    await clickButton(mounted.host, 'Save');

    const saved = (await itemRepo.get(item.id))!;
    expect(saved.title).toBe('Review (weekly)');
    expect(saved.start).toBe('2026-09-28T09:00');
    expect(saved.end).toBe('2026-09-28T10:00');
    expect(saved.recurrence?.overrides['2026-10-04']).toEqual({ start: '2026-10-05T14:45' });

    await mounted.unmount();
  });

  it('keeps a non-recurring multi-day range when opened with an occurrence key', async () => {
    const item = createItem({
      kind: 'event',
      title: 'Trip',
      start: '2026-10-20',
      end: '2026-10-22T00:00',
      allDay: true,
    });
    expect(item.recurrence).toBeNull();
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item, '2026-10-20');
    const mounted = await mountEditor();

    await clickButton(mounted.host, 'Schedule');
    const date = mounted.host.querySelector('input[type="date"]') as HTMLInputElement;
    const end = mounted.host.querySelectorAll(
      'input[type="datetime-local"]',
    )[1] as HTMLInputElement;
    expect(date.value).toBe('2026-10-20');
    expect(end.value).toBe('2026-10-22T00:00');

    await clickButton(mounted.host, 'Save');

    const saved = (await itemRepo.get(item.id))!;
    expect(saved.start).toBe('2026-10-20');
    expect(saved.end).toBe('2026-10-22T00:00');
    expect(saved.allDay).toBe(true);
    expect(saved.history).toEqual([]);

    await mounted.unmount();
  });

  it('keeps a schedule edit made before switching to this-and-future', async () => {
    const item = dailyTimedSeries();
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item, '2026-10-04');
    const mounted = await mountEditor();

    await clickButton(mounted.host, 'Schedule');
    await editInput(mounted.host.querySelector('input[type="time"]')!, '14:45');
    await clickButton(mounted.host, 'This and future');
    // Switching scope must not reset the time the user just changed back to the series value.
    expect((mounted.host.querySelector('input[type="time"]') as HTMLInputElement).value).toBe(
      '14:45',
    );
    await clickButton(mounted.host, 'Save');

    const tail = (await itemRepo.all()).find((row) => row.id !== item.id)!;
    expect(tail.start).toBe('2026-10-04T14:45');
    const splitDay = new Date('2026-10-04T00:00:00');
    expect(expandOccurrences(tail, splitDay, splitDay)[0]).toMatchObject({
      start: '2026-10-04T14:45',
    });
    // The head keeps the untouched series time for the occurrences before the split.
    const head = (await itemRepo.get(item.id))!;
    const before = new Date('2026-10-03T00:00:00');
    expect(expandOccurrences(head, before, before)[0]).toMatchObject({ start: '2026-10-03T09:00' });

    await mounted.unmount();
  });

  it('still writes the series when the save is scoped to all occurrences', async () => {
    const item = recurringItem();
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item, '2026-07-20');
    const mounted = await mountEditor();

    await clickButton(mounted.host, 'All occurrences');
    await editInput(mounted.host.querySelector('input.input')!, 'Standup (retro)');
    await editSelect(mounted.host.querySelectorAll('select')[1], 'high');
    await clickButton(mounted.host, 'Save');

    const saved = (await itemRepo.get(item.id))!;
    expect(saved.title).toBe('Standup (retro)');
    expect(saved.urgency).toBe('high');
    expect(saved.recurrence?.overrides).toEqual({});

    await mounted.unmount();
  });

  it('disables the series-only fields for a single occurrence instead of dropping them', async () => {
    const item = recurringItem();
    item.tags = ['work'];
    item.reminders = [{ id: 'r1', offsetMinutes: -10 }];
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item, '2026-07-20');
    const mounted = await mountEditor();

    const urgency = mounted.host.querySelectorAll('select')[1] as HTMLSelectElement;
    const tagInput = mounted.host.querySelector('input[placeholder="Add tag…"]')!;
    expect(urgency.disabled).toBe(true);
    expect(isFieldDisabled(tagInput)).toBe(true);
    expect(mounted.host.textContent).toContain('Applies to the whole series');

    await clickButton(mounted.host, 'Schedule');
    expect(isFieldDisabled(mounted.host.querySelector('input[type="datetime-local"]')!)).toBe(true);

    // Even a forced change cannot reach the series while this scope is selected.
    await editSelect(urgency, 'high');
    await clickButton(mounted.host, 'Save');

    const saved = (await itemRepo.get(item.id))!;
    expect(saved.urgency).toBe('low');
    expect(saved.tags).toEqual(['work']);
    expect(saved.reminders).toEqual([{ id: 'r1', offsetMinutes: -10 }]);
    expect(saved.recurrence?.overrides).toEqual({});
    expect(useUiStore.getState().toasts.map((t) => t.message)).toEqual([
      'Nothing to update for this occurrence',
    ]);

    await mounted.unmount();
  });

  it('disables the subtasks input and child checkboxes for one occurrence only', async () => {
    const item = recurringItem();
    await itemRepo.create(item);
    const child = createItem({ kind: 'task', title: 'Write notes', parentId: item.id });
    await itemRepo.create(child);
    useUiStore.getState().openEditor(item, '2026-07-20');
    const mounted = await mountEditor();

    const addSubtask = () =>
      mounted.host.querySelector<HTMLInputElement>('input[aria-label="Add subtask"]')!;
    const childBox = () =>
      mounted.host.querySelector<HTMLInputElement>('input[aria-label="Write notes"]')!;
    expect(addSubtask()).not.toBeNull();
    expect(childBox()).not.toBeNull();
    expect(isFieldDisabled(addSubtask())).toBe(true);
    expect(isFieldDisabled(childBox())).toBe(true);
    expect(mounted.host.textContent).toContain('Subtasks · Applies to the whole series');

    // Enter in the (disabled) add input must not create a child while scoped to one occurrence.
    const input = addSubtask();
    await act(async () => {
      input.value = 'Sneaky child';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    expect(await itemRepo.children(item.id)).toHaveLength(1);

    await clickButton(mounted.host, 'This and future');
    expect(isFieldDisabled(addSubtask())).toBe(false);
    expect(isFieldDisabled(childBox())).toBe(false);

    await clickButton(mounted.host, 'All occurrences');
    expect(isFieldDisabled(addSubtask())).toBe(false);
    expect(isFieldDisabled(childBox())).toBe(false);

    await mounted.unmount();
  });

  it('stores an occurrence-scoped status where the card checkbox reads it', async () => {
    const item = recurringItem();
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item, '2026-07-20');
    const mounted = await mountEditor();

    // Status select is per-occurrence and stays editable.
    await editSelect(mounted.host.querySelectorAll('select')[0], 'done');
    await clickButton(mounted.host, 'Save');

    const saved = (await itemRepo.get(item.id))!;
    expect(saved.status).toBe('todo');
    expect(saved.occurrences['2026-07-20']).toMatchObject({ status: 'done' });
    expect(saved.recurrence?.overrides).toEqual({});
    expect(resolveOccurrenceStatus(saved, '2026-07-20').status).toBe('done');
    expect(useUiStore.getState().toasts.map((t) => t.message)).toEqual(['Occurrence updated']);

    await mounted.unmount();
  });

  it('skips only the open occurrence when the delete control is scoped to it', async () => {
    const item = recurringItem();
    await itemRepo.create(item);
    const before = expandedKeys((await itemRepo.get(item.id))!);
    useUiStore.getState().openEditor(item, '2026-07-20');
    const mounted = await mountEditor();

    expect(button(mounted.host, 'Skip this occurrence')).toBeDefined();
    await clickButton(mounted.host, 'Skip this occurrence');

    const confirm = confirmation(mounted.host);
    expect(confirm.textContent).toContain('Only the occurrence on 2026-07-20 is skipped');
    expect(confirm.textContent).not.toContain('whole series');
    await clickButton(confirm, 'Skip occurrence');

    const after = (await itemRepo.get(item.id))!;
    expect(after.recurrence?.exceptions).toEqual(['2026-07-20']);
    expect(expandedKeys(after)).toEqual(before.filter((key) => key !== '2026-07-20'));
    expect(after.title).toBe('Standup');
    expect(useUiStore.getState().editor.open).toBe(false);

    await mounted.unmount();
  });

  it('cancels the skip without writing anything', async () => {
    const item = recurringItem();
    await itemRepo.create(item);
    const before = (await itemRepo.get(item.id))!;
    useUiStore.getState().openEditor(item, '2026-07-20');
    const mounted = await mountEditor();

    await clickButton(mounted.host, 'Skip this occurrence');
    await clickButton(confirmation(mounted.host), 'Keep it');

    expect(await itemRepo.get(item.id)).toEqual(before);
    expect(useUiStore.getState().editor.open).toBe(true);

    await mounted.unmount();
  });

  it('still deletes the whole series in the all-occurrences scope', async () => {
    const item = recurringItem();
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item, '2026-07-20');
    const mounted = await mountEditor();

    await clickButton(mounted.host, 'All occurrences');
    expect(button(mounted.host, 'Delete')).toBeDefined();
    await clickButton(mounted.host, 'Delete');

    const confirm = confirmation(mounted.host);
    expect(confirm.textContent).toContain('deletes “Standup” and its subtasks');
    await clickButton(confirm, 'Delete series');

    expect(await itemRepo.get(item.id)).toBeUndefined();
    expect(useUiStore.getState().editor.open).toBe(false);

    await mounted.unmount();
  });

  it('offers no delete in the this-and-future scope instead of dropping the series', async () => {
    const item = recurringItem();
    await itemRepo.create(item);
    const before = (await itemRepo.get(item.id))!;
    useUiStore.getState().openEditor(item, '2026-07-20');
    const mounted = await mountEditor();

    await clickButton(mounted.host, 'This and future');

    expect(mounted.host.textContent).toContain('Delete is unavailable for “This and future”');
    expect(button(mounted.host, 'Delete').disabled).toBe(true);
    expect(mounted.host.querySelector('[role="alertdialog"]')).toBeNull();
    expect(await itemRepo.get(item.id)).toEqual(before);

    await mounted.unmount();
  });

  it('keeps the range ordered when All day is switched off for one occurrence', async () => {
    const item = allDaySeries();
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item, '2026-07-20');
    const mounted = await mountEditor();

    await clickButton(mounted.host, 'Schedule');
    const allDay = mounted.host.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(allDay.checked).toBe(true);
    await act(async () => {
      allDay.click();
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    await clickButton(mounted.host, 'Save');

    const saved = (await itemRepo.get(item.id))!;
    const day = new Date('2026-07-20T00:00:00');
    const [occ] = expandOccurrences(saved, day, day);
    expect(occ.allDay).toBe(false);
    expect(hasTimeComponent(occ.end)).toBe(true);
    expect(parseLocalDate(occ.end!)!.getTime()).toBeGreaterThanOrEqual(
      parseLocalDate(occ.start)!.getTime(),
    );
    // The rest of the series keeps its all-day range.
    const sibling = new Date('2026-07-21T00:00:00');
    expect(expandOccurrences(saved, sibling, sibling)[0]).toMatchObject({
      start: '2026-07-21',
      end: '2026-07-21',
      allDay: true,
    });

    await mounted.unmount();
  });

  it('keeps the reminder control and label describing the same instant across the All-day toggle', async () => {
    const item = createItem({
      kind: 'task',
      title: 'Water plants',
      start: '2026-07-20',
      allDay: true,
    });
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item);
    const mounted = await mountEditor();

    await clickButton(mounted.host, 'Schedule');
    const addButton = [...mounted.host.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Add',
    )!;
    expect(addButton).toBeDefined();
    await act(async () => {
      addButton.click();
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    const time = mounted.host.querySelector<HTMLInputElement>('input[aria-label="Reminder time"]');
    expect(time?.value).toBe('09:00');
    expect(mounted.host.textContent).toContain('At 09:00');

    const allDay = mounted.host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    const toggleAllDay = async () => {
      await act(async () => {
        allDay.click();
        await new Promise((resolve) => setTimeout(resolve, 40));
      });
    };

    // All day off: the row becomes a real offset select whose value names the same instant.
    await toggleAllDay();
    const select = mounted.host.querySelector<HTMLSelectElement>(
      'select[aria-label="Reminder offset"]',
    );
    expect(select).not.toBeNull();
    expect(mounted.host.querySelector('input[type="time"][aria-label="Reminder time"]')).toBeNull();
    expect(mounted.host.textContent).toContain(
      formatReminderLabel({ id: 'r', offsetMinutes: Number(select!.value) }),
    );
    expect(mounted.host.textContent).not.toContain('At 09:00');

    // All day on: the intended 09:00 instant is preserved as a time-of-day row.
    await toggleAllDay();
    const restored = mounted.host.querySelector<HTMLInputElement>(
      'input[aria-label="Reminder time"]',
    );
    expect(restored?.value).toBe('09:00');
    expect(mounted.host.textContent).toContain('At 09:00');
    expect(mounted.host.querySelector('select[aria-label="Reminder offset"]')).toBeNull();

    await mounted.unmount();
  });

  it('computes analytics only while the Analytics tab is open, with identical output', async () => {
    const item = recurringItem();
    await itemRepo.create(item);
    // No occurrence key, so the draft is a clone of the series and the expected window is exact.
    useUiStore.getState().openEditor(item);
    const mounted = await mountEditor();
    const spy = vi.mocked(expandOccurrences);
    spy.mockClear();

    await editInput(mounted.host.querySelector('input.input')!, 'Standup renamed');
    expect(spy).not.toHaveBeenCalled();

    await clickButton(mounted.host, 'Analytics');
    expect(spy).toHaveBeenCalled();

    const to = new Date();
    const from = new Date();
    from.setDate(from.getDate() - 120);
    const stats = itemCompletionStats(item, from, to);
    const recent = expandOccurrences(item, from, to)
      .reverse()
      .slice(0, 12)
      .map((occ) => occ.occKey);

    const text = mounted.host.textContent ?? '';
    expect(text).toContain(`${stats.rate}%`);
    expect(text).toContain(`${stats.done} of ${stats.total} in last 120 days`);
    for (const occKey of recent) expect(text).toContain(occKey);

    await mounted.unmount();
  });
});

describe('ItemEditorSheet discard confirmation', () => {
  it('prompts on Escape when dirty, Keep editing restores focus to the edited field, Discard via Cancel closes unsaved', async () => {
    const item = createItem({ kind: 'task', title: 'Buy milk' });
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item);
    const mounted = await mountEditor();
    const title = mounted.host.querySelector<HTMLInputElement>('input.input')!;
    await editInput(title, 'Buy oat milk');
    title.focus();
    expect(document.activeElement).toBe(title);

    await pressEscapeInSheet(mounted.host);
    const dialog = confirmation(mounted.host);
    expect(dialog.textContent).toContain('Discard unsaved changes?');
    expect(useUiStore.getState().editor.open).toBe(true);

    await clickButton(dialog, 'Keep editing');
    expect(useUiStore.getState().editor.open).toBe(true);
    expect(mounted.host.querySelector<HTMLInputElement>('input.input')!.value).toBe('Buy oat milk');
    expect(document.activeElement).toBe(mounted.host.querySelector('input.input'));

    await clickButton(mounted.host, 'Cancel');
    await clickButton(confirmation(mounted.host), 'Discard changes');
    expect(useUiStore.getState().editor.open).toBe(false);
    expect((await itemRepo.get(item.id))!.title).toBe('Buy milk');

    await mounted.unmount();
  });

  it.each(['backdrop', 'x'] as const)(
    'prompts before discarding a dirty draft closed via the %s',
    async (path) => {
      const item = createItem({ kind: 'task', title: 'Original' });
      await itemRepo.create(item);
      useUiStore.getState().openEditor(item);
      const mounted = await mountEditor();
      await editInput(mounted.host.querySelector('input.input')!, 'Changed');

      if (path === 'backdrop') await clickBackdrop(mounted.host);
      else
        await act(async () => {
          mounted.host
            .querySelector<HTMLButtonElement>('button[aria-label="Close panel"]')!
            .click();
          await new Promise((resolve) => setTimeout(resolve, 40));
        });

      expect(confirmation(mounted.host).textContent).toContain('Discard unsaved changes?');
      expect(useUiStore.getState().editor.open).toBe(true);
      await clickButton(mounted.host, 'Discard changes');
      expect(useUiStore.getState().editor.open).toBe(false);
      expect((await itemRepo.get(item.id))!.title).toBe('Original');

      await mounted.unmount();
    },
  );

  it('closes a pristine editor immediately via Cancel and via Escape with no prompt', async () => {
    const item = createItem({ kind: 'task', title: 'Pristine' });
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item);
    const mounted = await mountEditor();
    await clickButton(mounted.host, 'Cancel');
    expect(useUiStore.getState().editor.open).toBe(false);
    expect(mounted.host.querySelector('[role="alertdialog"]')).toBeNull();

    // Untouched recurring occurrence: no false prompt against the occurrence seed.
    useUiStore.getState().openEditor(recurringItem(), '2026-07-20');
    await tick();
    expect(mounted.host.querySelector('input.input')).not.toBeNull();
    await pressEscapeInSheet(mounted.host);
    expect(useUiStore.getState().editor.open).toBe(false);
    expect(mounted.host.querySelector('[role="alertdialog"]')).toBeNull();

    await mounted.unmount();
  });

  it('prompts for a dirty occurrence-scoped draft and discard writes nothing', async () => {
    const item = recurringItem();
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item, '2026-07-20');
    const mounted = await mountEditor();
    await editInput(mounted.host.querySelector('input.input')!, 'Standup (retro)');

    await clickButton(mounted.host, 'Cancel');
    expect(confirmation(mounted.host).textContent).toContain('Discard unsaved changes?');
    await clickButton(mounted.host, 'Discard changes');

    expect(useUiStore.getState().editor.open).toBe(false);
    const saved = (await itemRepo.get(item.id))!;
    expect(saved.title).toBe('Standup');
    expect(saved.recurrence?.overrides).toEqual({});

    await mounted.unmount();
  });

  it('returns focus to the opener after a confirmed discard, or body when it is gone', async () => {
    const opener = document.createElement('button');
    opener.type = 'button';
    document.body.appendChild(opener);
    opener.focus();
    const item = createItem({ kind: 'task', title: 'Buy milk' });
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item);
    const mounted = await mountEditor();

    await editInput(mounted.host.querySelector('input.input')!, 'Changed');
    await clickButton(mounted.host, 'Cancel');
    await clickButton(mounted.host, 'Discard changes');
    expect(document.activeElement).toBe(opener);

    opener.focus();
    useUiStore.getState().openEditor(item);
    await tick();
    await editInput(mounted.host.querySelector('input.input')!, 'Changed again');
    opener.remove();
    await clickButton(mounted.host, 'Cancel');
    await clickButton(mounted.host, 'Discard changes');
    expect(useUiStore.getState().editor.open).toBe(false);
    expect(document.activeElement).toBe(document.body);

    await mounted.unmount();
  });
});

/** Widths narrower than `w-32` clip the native `12:00 AM` value plus its clock affordance. */
function hasTooNarrowTimeWidth(input: HTMLInputElement): boolean {
  return [...input.className.matchAll(/\bw-(\d+)\b/g)].some((match) => Number(match[1]) < 32);
}

describe('ItemEditorSheet time inputs', () => {
  it('sizes the Start-time input to fit the AM/PM indicator', async () => {
    const item = dailyTimedSeries();
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item);
    const mounted = await mountEditor();

    await clickButton(mounted.host, 'Schedule');
    const time = mounted.host.querySelector<HTMLInputElement>('input[type="time"]');
    expect(time).not.toBeNull();
    expect(time!.getAttribute('aria-label')).toBe('Start time');
    // `w-28` clipped the native AM/PM indicator; the control needs a wider box.
    expect(time!.className).not.toContain('w-28');
    expect(time!.className).toMatch(/\bw-3[2-9]\b/);
    expect(hasTooNarrowTimeWidth(time!)).toBe(false);

    await mounted.unmount();
  });

  it('never narrows a time input, including the all-day reminder time', async () => {
    const item = createItem({
      kind: 'task',
      title: 'Standup',
      start: '2026-07-13',
      allDay: true,
    });
    item.reminders = [{ id: 'r1', timeOfDay: '09:00' }];
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item);
    const mounted = await mountEditor();

    await clickButton(mounted.host, 'Schedule');
    const inputs = [...mounted.host.querySelectorAll<HTMLInputElement>('input[type="time"]')];
    expect(inputs.length).toBeGreaterThan(0);
    for (const input of inputs) expect(hasTooNarrowTimeWidth(input)).toBe(false);

    await mounted.unmount();
  });
});

describe('ItemEditorSheet save validation and due preservation', () => {
  function scheduledItem(dueAt: string): Item {
    const item = createItem({
      kind: 'task',
      title: 'Plan',
      start: '2026-07-20T09:00',
      end: '2026-07-20T10:00',
      allDay: false,
    });
    item.dueAt = dueAt;
    return item;
  }

  const endInput = (host: HTMLElement) =>
    host.querySelectorAll<HTMLInputElement>('input[type="datetime-local"]')[1];

  it('blocks save with a blank title inline error and persists nothing', async () => {
    const item = scheduledItem('2026-07-20T09:00');
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item);
    const mounted = await mountEditor();

    await editInput(mounted.host.querySelector('input.input')!, '   ');
    await clickButton(mounted.host, 'Save');

    expect(useUiStore.getState().editor.open).toBe(true);
    expect(mounted.host.textContent).toContain('Title is required.');
    expect(mounted.host.querySelector('input.input')!.getAttribute('aria-invalid')).toBe('true');
    expect((await itemRepo.get(item.id))!.title).toBe('Plan');

    await mounted.unmount();
  });

  it('blocks an inverted end on series save with an error on End, then saves once fixed', async () => {
    const item = scheduledItem('2026-07-20T09:00');
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item);
    const mounted = await mountEditor();

    await clickButton(mounted.host, 'Schedule');
    await editInput(endInput(mounted.host), '2026-07-20T08:00');
    await clickButton(mounted.host, 'Save');

    expect(useUiStore.getState().editor.open).toBe(true);
    expect(mounted.host.textContent).toContain('End must be on or after start.');
    expect(endInput(mounted.host).getAttribute('aria-invalid')).toBe('true');
    expect((await itemRepo.get(item.id))!.end).toBe('2026-07-20T10:00');

    await editInput(endInput(mounted.host), '2026-07-20T11:00');
    expect(mounted.host.textContent).not.toContain('End must be on or after start.');
    await clickButton(mounted.host, 'Save');

    expect(useUiStore.getState().editor.open).toBe(false);
    expect((await itemRepo.get(item.id))!.end).toBe('2026-07-20T11:00');

    await mounted.unmount();
  });

  it('blocks inverted ranges on the occurrence and future save paths too', async () => {
    const item = recurringItem();
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item, '2026-07-20');
    const mounted = await mountEditor();

    await clickButton(mounted.host, 'Schedule');
    await editInput(endInput(mounted.host), '2026-07-20T08:00');
    await clickButton(mounted.host, 'Save');

    expect(useUiStore.getState().editor.open).toBe(true);
    expect(mounted.host.textContent).toContain('End must be on or after start.');
    expect((await itemRepo.get(item.id))!.recurrence?.overrides).toEqual({});

    await clickButton(mounted.host, 'This and future');
    await clickButton(mounted.host, 'Save');

    expect(useUiStore.getState().editor.open).toBe(true);
    expect(await itemRepo.all()).toHaveLength(1);
    expect((await itemRepo.get(item.id))!.end).toBeNull();

    await mounted.unmount();
  });

  it('leaves a distinct due date unchanged across an All day on/off round trip', async () => {
    const item = scheduledItem('2026-07-21T09:00');
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item);
    const mounted = await mountEditor();

    await clickButton(mounted.host, 'Schedule');
    const allDay = mounted.host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    for (let i = 0; i < 2; i++) {
      await act(async () => {
        allDay.click();
        await new Promise((resolve) => setTimeout(resolve, 40));
      });
    }
    await clickButton(mounted.host, 'Save');

    expect((await itemRepo.get(item.id))!.dueAt).toBe('2026-07-21T09:00');

    await mounted.unmount();
  });

  it('shifts a distinct due date by the same offset as a start-date edit', async () => {
    const item = scheduledItem('2026-07-21T09:00');
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item);
    const mounted = await mountEditor();

    await clickButton(mounted.host, 'Schedule');
    await editInput(mounted.host.querySelector('input[type="date"]')!, '2026-07-22');
    await editInput(endInput(mounted.host), '2026-07-22T10:00');
    await clickButton(mounted.host, 'Save');

    const saved = (await itemRepo.get(item.id))!;
    expect(saved.start).toBe('2026-07-22T09:00');
    expect(saved.dueAt).toBe('2026-07-23T09:00');

    await mounted.unmount();
  });

  it('moves due with the start only when due equalled the old start', async () => {
    const item = scheduledItem('2026-07-20T09:00');
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item);
    const mounted = await mountEditor();

    await clickButton(mounted.host, 'Schedule');
    await editInput(mounted.host.querySelector('input[type="date"]')!, '2026-07-22');
    await editInput(endInput(mounted.host), '2026-07-22T10:00');
    await clickButton(mounted.host, 'Save');

    expect((await itemRepo.get(item.id))!.dueAt).toBe('2026-07-22T09:00');

    await mounted.unmount();
  });
});

describe('ItemEditorSheet checklist and subtask reorder/edit (#179)', () => {
  async function clickByLabel(host: HTMLElement, label: string) {
    let btn = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    for (let i = 0; i < 25 && !btn; i++) {
      await tick();
      btn = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    }
    expect(btn, label).not.toBeNull();
    await act(async () => {
      btn!.click();
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    return btn!;
  }

  function checklistItem(texts: string[]): Item {
    const item = createItem({ kind: 'task', title: 'Plan' });
    item.checklist = texts.map((text, i) => ({ id: `c${i}`, text, done: false }));
    return item;
  }

  async function titledChildren(parentId: string, titles: string[]): Promise<Item[]> {
    const children = titles.map((title, i) => {
      const child = createItem({ kind: 'task', title, parentId });
      child.order = i;
      return child;
    });
    for (const child of children) await itemRepo.create(child);
    return children;
  }

  const titlesByOrder = async (parentId: string) =>
    (await itemRepo.children(parentId)).sort((a, b) => a.order - b.order).map((c) => c.title);

  it('reorders checklist entries with 44px buttons and persists order after save', async () => {
    const item = checklistItem(['Alpha', 'Beta', 'Gamma']);
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item);
    const mounted = await mountEditor();

    const up = await clickByLabel(mounted.host, 'Move Beta up');
    expect(up.className).toContain('h-11');
    expect(up.className).toContain('w-11');
    const values = [...mounted.host.querySelectorAll<HTMLInputElement>('input.input')]
      .map((i) => i.value)
      .filter((v) => ['Alpha', 'Beta', 'Gamma'].includes(v));
    expect(values).toEqual(['Beta', 'Alpha', 'Gamma']);

    await clickButton(mounted.host, 'Save');
    expect((await itemRepo.get(item.id))!.checklist.map((c) => c.text)).toEqual([
      'Beta',
      'Alpha',
      'Gamma',
    ]);
    await mounted.unmount();
  });

  it('saves inline checklist text edits', async () => {
    const item = checklistItem(['Alpha', 'Beta']);
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item);
    const mounted = await mountEditor();

    const input = mounted.host.querySelector<HTMLInputElement>(
      'input[aria-label="Edit checklist item: Alpha"]',
    )!;
    expect(input).not.toBeNull();
    await editInput(input, 'Alpha edited');
    await clickButton(mounted.host, 'Save');

    expect((await itemRepo.get(item.id))!.checklist.map((c) => c.text)).toEqual([
      'Alpha edited',
      'Beta',
    ]);
    await mounted.unmount();
  });

  it('reorders subtasks on save, and discard reverts a pending reorder', async () => {
    const item = checklistItem([]);
    await itemRepo.create(item);
    await titledChildren(item.id, ['First', 'Second', 'Third']);
    useUiStore.getState().openEditor(item);
    const mounted = await mountEditor();

    await clickByLabel(mounted.host, 'Move Second up');
    await clickButton(mounted.host, 'Cancel');
    expect(confirmation(mounted.host).textContent).toContain('Discard unsaved changes?');
    await clickButton(mounted.host, 'Discard changes');
    expect(await titlesByOrder(item.id)).toEqual(['First', 'Second', 'Third']);

    useUiStore.getState().openEditor((await itemRepo.get(item.id))!);
    await tick();
    await clickByLabel(mounted.host, 'Move Second up');
    await clickButton(mounted.host, 'Save');
    let titles = await titlesByOrder(item.id);
    for (let i = 0; i < 25 && titles.join() !== 'Second,First,Third'; i++) {
      await tick();
      titles = await titlesByOrder(item.id);
    }
    expect(titles).toEqual(['Second', 'First', 'Third']);
    await mounted.unmount();
  });

  it('disables checklist and subtask reorder/edit controls in occurrence scope', async () => {
    const item = recurringItem();
    item.checklist = [
      { id: 'a', text: 'Alpha', done: false },
      { id: 'b', text: 'Beta', done: false },
    ];
    await itemRepo.create(item);
    await titledChildren(item.id, ['First', 'Second']);
    useUiStore.getState().openEditor(item, '2026-07-20');
    const mounted = await mountEditor();

    const moveBtn = (label: string) =>
      mounted.host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    const textInput = mounted.host.querySelector<HTMLInputElement>(
      'input[aria-label="Edit checklist item: Alpha"]',
    )!;
    const titleBtn = [...mounted.host.querySelectorAll('button')].find(
      (b) => b.textContent === 'First',
    )!;
    expect(isFieldDisabled(moveBtn('Move Beta up'))).toBe(true);
    expect(isFieldDisabled(moveBtn('Move Second up'))).toBe(true);
    expect(isFieldDisabled(textInput)).toBe(true);
    expect(isFieldDisabled(titleBtn)).toBe(true);

    // Forced clicks cannot reach the series while scoped to one occurrence.
    await clickByLabel(mounted.host, 'Move Beta up');
    await clickByLabel(mounted.host, 'Move Second up');
    await clickButton(mounted.host, 'Save');
    const saved = (await itemRepo.get(item.id))!;
    expect(saved.checklist.map((c) => c.text)).toEqual(['Alpha', 'Beta']);
    expect(saved.recurrence?.overrides).toEqual({});
    expect(await titlesByOrder(item.id)).toEqual(['First', 'Second']);
    await mounted.unmount();
  });

  it('opens the child editor from a subtask title', async () => {
    const item = checklistItem([]);
    await itemRepo.create(item);
    const [child] = await titledChildren(item.id, ['Write notes']);
    useUiStore.getState().openEditor(item);
    const mounted = await mountEditor();

    await clickButton(mounted.host, 'Write notes');
    expect(useUiStore.getState().editor.open).toBe(true);
    expect(useUiStore.getState().editor.item?.id).toBe(child.id);
    expect(mounted.host.querySelector<HTMLInputElement>('input.input')!.value).toBe('Write notes');
    await mounted.unmount();
  });
});

describe('ItemEditorSheet Add buttons (#193)', () => {
  const addButton = (host: HTMLElement, label: string) =>
    host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

  async function clickAdd(host: HTMLElement, label: string) {
    const btn = addButton(host, label);
    expect(btn, label).not.toBeNull();
    await act(async () => {
      btn!.click();
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    return btn!;
  }

  async function pressKey(input: HTMLInputElement, key: string) {
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
  }

  it('commits tag, subtask and checklist via Add buttons without Enter', async () => {
    const item = createItem({ kind: 'task', title: 'Plan' });
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item);
    const mounted = await mountEditor();
    const host = mounted.host;

    // Placeholders drop the press-Enter copy; every Add button is a 44px target.
    for (const ph of ['Add a subtask', 'Add checklist item']) {
      const input = host.querySelector<HTMLInputElement>(`input[placeholder="${ph}"]`)!;
      expect(input, ph).not.toBeNull();
      expect(input.placeholder).not.toContain('press Enter');
    }
    expect(host.textContent).not.toContain('press Enter');
    for (const label of ['Add tag', 'Add subtask', 'Add checklist item']) {
      const btn = addButton(host, label)!;
      expect(btn, label).not.toBeNull();
      expect(btn.textContent).toBe('Add');
      expect(btn.className).toContain('h-11');
    }

    const tagInput = host.querySelector<HTMLInputElement>('input[placeholder="Add tag…"]')!;
    await editInput(tagInput, 'idea');
    await clickAdd(host, 'Add tag');
    expect(host.textContent).toContain('#idea');
    expect(tagInput.value).toBe('');

    const subtaskInput = host.querySelector<HTMLInputElement>('input[aria-label="Add subtask"]')!;
    await editInput(subtaskInput, 'Write notes');
    await clickAdd(host, 'Add subtask');
    expect((await itemRepo.children(item.id)).map((c) => c.title)).toEqual(['Write notes']);
    expect(subtaskInput.value).toBe('');

    const checklistInput = host.querySelector<HTMLInputElement>(
      'input[aria-label="Add checklist item"]',
    )!;
    await editInput(checklistInput, 'Buy tape');
    await clickAdd(host, 'Add checklist item');
    expect(host.querySelector('input[aria-label="Edit checklist item: Buy tape"]')).not.toBeNull();
    expect(checklistInput.value).toBe('');

    // The inline-edit row from #179 is untouched by the Add row.
    expect(host.querySelector('input[aria-label="Edit checklist item: Buy tape"]')).not.toBe(
      checklistInput,
    );

    await clickButton(host, 'Save');
    const saved = (await itemRepo.get(item.id))!;
    expect(saved.tags).toEqual(['idea']);
    expect(saved.checklist.map((c) => c.text)).toEqual(['Buy tape']);
    await mounted.unmount();
  });

  it('keeps Enter/comma commits and ignores whitespace-only Add clicks', async () => {
    const item = createItem({ kind: 'task', title: 'Plan' });
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item);
    const mounted = await mountEditor();
    const host = mounted.host;

    const tagInput = host.querySelector<HTMLInputElement>('input[placeholder="Add tag…"]')!;
    await editInput(tagInput, 'first');
    await pressKey(tagInput, 'Enter');
    expect(host.textContent).toContain('#first');
    await editInput(tagInput, 'second');
    await pressKey(tagInput, ',');
    expect(host.textContent).toContain('#second');

    const subtaskInput = host.querySelector<HTMLInputElement>('input[aria-label="Add subtask"]')!;
    await editInput(subtaskInput, 'Via Enter');
    await pressKey(subtaskInput, 'Enter');
    expect((await itemRepo.children(item.id)).map((c) => c.title)).toEqual(['Via Enter']);

    const checklistInput = host.querySelector<HTMLInputElement>(
      'input[aria-label="Add checklist item"]',
    )!;
    await editInput(checklistInput, 'Via Enter');
    await pressKey(checklistInput, 'Enter');
    expect(host.querySelector('input[aria-label="Edit checklist item: Via Enter"]')).not.toBeNull();

    // Whitespace-only input creates nothing through any Add button.
    await editInput(tagInput, '   ');
    await clickAdd(host, 'Add tag');
    await editInput(subtaskInput, '   ');
    await clickAdd(host, 'Add subtask');
    await editInput(checklistInput, '   ');
    await clickAdd(host, 'Add checklist item');
    expect(host.textContent).not.toContain('#   ');
    expect(await itemRepo.children(item.id)).toHaveLength(1);
    await clickButton(host, 'Save');
    const saved = (await itemRepo.get(item.id))!;
    expect(saved.tags).toEqual(['first', 'second']);
    expect(saved.checklist.map((c) => c.text)).toEqual(['Via Enter']);
    await mounted.unmount();
  });

  it('inherits occurrence-scope gating on every Add button', async () => {
    const item = recurringItem();
    item.checklist = [{ id: 'a', text: 'Alpha', done: false }];
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item, '2026-07-20');
    const mounted = await mountEditor();
    const host = mounted.host;

    for (const label of ['Add tag', 'Add subtask', 'Add checklist item']) {
      expect(isFieldDisabled(addButton(host, label)!), label).toBe(true);
    }
    expect(addButton(host, 'Add tag')!.disabled).toBe(true);

    const tagInput = host.querySelector<HTMLInputElement>('input[placeholder="Add tag…"]')!;
    await editInput(tagInput, 'sneaky');
    await act(async () => {
      addButton(host, 'Add tag')!.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true }),
      );
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    expect(host.textContent).not.toContain('#sneaky');

    const checklistInput = host.querySelector<HTMLInputElement>(
      'input[aria-label="Add checklist item"]',
    )!;
    await editInput(checklistInput, 'Sneaky entry');
    await act(async () => {
      addButton(host, 'Add checklist item')!.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true }),
      );
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    expect(host.querySelector('input[aria-label="Edit checklist item: Sneaky entry"]')).toBeNull();

    await clickButton(host, 'Save');
    const saved = (await itemRepo.get(item.id))!;
    expect(saved.tags).toEqual([]);
    expect(saved.checklist.map((c) => c.text)).toEqual(['Alpha']);
    expect(await itemRepo.children(item.id)).toHaveLength(0);

    // Widening the scope re-enables the Add buttons with their inputs.
    useUiStore.getState().openEditor((await itemRepo.get(item.id))!, '2026-07-20');
    await tick();
    await clickButton(host, 'All occurrences');
    for (const label of ['Add tag', 'Add subtask', 'Add checklist item']) {
      expect(isFieldDisabled(addButton(host, label)!), label).toBe(false);
    }
    await mounted.unmount();
  });
});

describe('ItemEditorSheet Duplicate (#183)', () => {
  it('duplicates, opens the clone for rename, and discard leaves it undoable', async () => {
    const item = recurringItem();
    item.status = 'done';
    item.completedAt = 99;
    item.tags = ['work'];
    item.history = [
      { id: 'h1', timestamp: 1, field: 'Status', oldValue: 'todo', newValue: 'done', user: 'User' },
    ];
    await itemRepo.create(item);
    const child = createItem({ kind: 'task', title: 'Sub', parentId: item.id });
    await itemRepo.create(child);
    useUiStore.getState().openEditor(item, '2026-07-20');
    const mounted = await mountEditor();
    await clickButton(mounted.host, 'All occurrences');
    const dupBtn = [...mounted.host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Duplicate'),
    )!;
    await act(async () => {
      dupBtn.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    const rows = await itemRepo.all();
    const clone = rows.find((i) => i.id !== item.id && i.parentId === null)!;
    expect(clone).toBeDefined();
    expect(clone.title).toBe('Standup');
    expect(clone).toMatchObject({ status: 'todo', completedAt: null, tags: ['work'] });
    expect(clone.history).toEqual([]);
    expect(clone.occurrences).toEqual({});
    expect((await itemRepo.children(clone.id)).map((c) => c.title)).toEqual(['Sub']);
    // Clone is now open in the editor, pristine (discardable via #125 flow).
    expect(useUiStore.getState().editor.item?.id).toBe(clone.id);
    expect((mounted.host.querySelector('input.input') as HTMLInputElement).value).toBe('Standup');
    await tick();
    await clickButton(mounted.host, 'Cancel');
    expect(await itemRepo.get(clone.id)).toBeDefined();
    expect((await itemRepo.get(item.id))!.status).toBe('done');
    await mounted.unmount();
  });

  it('disables Duplicate in occurrence scope and enables it for the whole series', async () => {
    const item = recurringItem();
    await itemRepo.create(item);
    useUiStore.getState().openEditor(item, '2026-07-20');
    const mounted = await mountEditor();
    const dupBtn = [...mounted.host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Duplicate'),
    )!;
    expect(dupBtn).toBeDefined();
    expect((dupBtn as HTMLButtonElement).disabled).toBe(true);
    expect(mounted.host.textContent).toContain('Duplicate is unavailable here');
    await clickButton(mounted.host, 'All occurrences');
    expect(
      (
        [...mounted.host.querySelectorAll('button')].find((b) =>
          b.textContent?.includes('Duplicate'),
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
    await mounted.unmount();
  });
});
