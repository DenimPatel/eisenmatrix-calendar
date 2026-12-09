// @vitest-environment jsdom
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DndContext } from '@dnd-kit/core';
import { MatrixView } from './MatrixView';
import { itemRepo, settingsRepo } from '@/db/repository';
import { db } from '@/db/schema';
import { createItem } from '@/domain/itemFactory';
import { DEFAULT_SETTINGS, type AppSettings } from '@/types/settings';

interface Mounted {
  host: HTMLElement;
  root: Root;
}

async function mountMatrix(): Promise<Mounted> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <DndContext>
        <MatrixView />
      </DndContext>,
    );
  });
  return { host, root };
}

async function unmount({ host, root }: Mounted): Promise<void> {
  await act(async () => {
    root.unmount();
  });
  host.remove();
}

async function waitUntil(check: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    if (check()) return;
  }
  throw new Error(label);
}

function hideDoneCheckbox(host: HTMLElement): HTMLInputElement {
  const box = host.querySelector<HTMLInputElement>('input[type="checkbox"]');
  expect(box).not.toBeNull();
  return box!;
}

beforeEach(async () => {
  await itemRepo.replaceAll([
    createItem({ kind: 'task', title: 'Open matrix task' }),
    createItem({ kind: 'task', title: 'Done matrix task', status: 'done' }),
  ]);
  await settingsRepo.set('app', { ...DEFAULT_SETTINGS });
});

afterAll(async () => {
  await db.delete();
});

describe('MatrixView hideDone persistence', () => {
  it('persists Hide completed off across remount', async () => {
    const mounted = await mountMatrix();
    await waitUntil(
      () =>
        hideDoneCheckbox(mounted.host).checked &&
        (mounted.host.textContent ?? '').includes('Open matrix task') &&
        !(mounted.host.textContent ?? '').includes('Done matrix task'),
      'matrix did not render with done items hidden',
    );

    await act(async () => {
      hideDoneCheckbox(mounted.host).click();
    });
    for (let attempt = 0; attempt < 200; attempt++) {
      const s = await settingsRepo.get<AppSettings>('app', DEFAULT_SETTINGS);
      if (s.matrixHideDone === false) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (attempt === 199) throw new Error('matrixHideDone was not persisted');
    }
    await unmount(mounted);

    const remounted = await mountMatrix();
    await waitUntil(
      () =>
        !hideDoneCheckbox(remounted.host).checked &&
        (remounted.host.textContent ?? '').includes('Done matrix task'),
      'matrixHideDone preference was not restored',
    );
    expect(hideDoneCheckbox(remounted.host).checked).toBe(false);
    await unmount(remounted);
  });
});
