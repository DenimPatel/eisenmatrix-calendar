// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/db/schema';
import { itemRepo } from '@/db/repository';
import { resolveOccurrenceStatus } from '@/domain/recurrence';
import { createItem, normalizeItem } from '@/domain/itemFactory';
import { formatISODate } from '@/lib/date';
import { useUiStore } from '@/store/useUiStore';
import { ReminderRuntime } from './ReminderRuntime';

(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;

async function settleUntil(assertion: () => void | Promise<void>): Promise<void> {
  let failure: unknown;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
    try {
      await assertion();
      return;
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}

async function mount(): Promise<string> {
  const occKey = formatISODate(new Date());
  await itemRepo.create(
    normalizeItem({
      ...createItem({ kind: 'task', title: 'Toast actions', start: occKey }),
      id: 'toast-actions',
      reminders: [{ id: 'due', absolute: Date.now() - 60_000, label: 'probe' }],
    }),
  );
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<ReminderRuntime />));
  await settleUntil(() =>
    expect(useUiStore.getState().toasts.some((t) => t.actions?.length === 4)).toBe(true),
  );
  return occKey;
}

async function actOnToast(label: string): Promise<void> {
  const toast = useUiStore.getState().toasts.find((t) => t.actions?.length === 4)!;
  const action = toast.actions!.find((a) => a.label === label)!;
  await act(async () => {
    await action.onAction();
  });
}

const loggedCount = async () =>
  (await db.reminderLog.toArray()).filter((row) => row.itemId === 'toast-actions').length;

beforeEach(async () => {
  await Promise.all([db.items, db.reminderLog].map((table) => table.clear()));
  useUiStore.setState({ toasts: [] });
  useUiStore.getState().closeEditor();
});

afterEach(async () => {
  if (root) await act(async () => void root!.unmount());
  root = null;
  host?.remove();
  host = null;
  useUiStore.setState({ toasts: [] });
});

describe('in-app reminder toast actions', () => {
  it.each([
    { label: 'Snooze 10m', minutes: 10 },
    { label: 'Snooze 1h', minutes: 60 },
  ])('$label writes one absolute reminder and logs delivery once', async ({ label, minutes }) => {
    await mount();
    const pressedAt = Date.now();
    await actOnToast(label);
    await settleUntil(async () => {
      const stored = await itemRepo.get('toast-actions');
      const absolutes = stored!.reminders.filter((r) => typeof r.absolute === 'number');
      expect(absolutes).toHaveLength(1);
      expect(absolutes[0].label).toBe(`Snoozed ${minutes}m`);
      expect(absolutes[0].absolute).toBeGreaterThanOrEqual(pressedAt + minutes * 60_000);
      expect(absolutes[0].absolute).toBeLessThan(pressedAt + minutes * 60_000 + 5_000);
    });
    expect(await loggedCount()).toBe(1);
  });

  it('Done completes the occurrence, Open opens its editor, logged exactly once', async () => {
    const occKey = await mount();
    await actOnToast('Done');
    await settleUntil(async () => {
      const stored = await itemRepo.get('toast-actions');
      expect(stored!.occurrences[occKey]?.status).toBe('done');
    });
    const done = await itemRepo.get('toast-actions');
    const historyLen = done!.history.length;
    const toastsBefore = useUiStore.getState().toasts.length;
    await actOnToast('Done');
    await settleUntil(async () => {
      const s = await itemRepo.get('toast-actions');
      expect(resolveOccurrenceStatus(s!, occKey).status).toBe('done');
      expect(s!.history).toHaveLength(historyLen);
      expect(useUiStore.getState().toasts.length).toBe(toastsBefore);
    });
    await actOnToast('Open');
    await settleUntil(() => {
      const editor = useUiStore.getState().editor;
      expect(editor.open).toBe(true);
      expect(editor.item?.id).toBe('toast-actions');
      expect(editor.occurrenceKey).toBe(occKey);
    });
    expect(await loggedCount()).toBe(1);
  });
});
