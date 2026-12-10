// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastHost } from './ToastHost';
import { useUiStore } from '@/store/useUiStore';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

async function mountHost() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(<ToastHost />));
  return {
    toast: () =>
      host.querySelector('[data-testid="toast-stack"]')?.firstElementChild as HTMLElement,
    unmount: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}
async function advance(ms: number) {
  await act(async () => vi.advanceTimersByTime(ms));
}
async function pushDeleted() {
  await act(async () =>
    useUiStore
      .getState()
      .pushToast({ message: 'Deleted', tone: 'info', actionLabel: 'Undo', onAction: () => {} }),
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  useUiStore.setState({ undoStack: [], toasts: [] });
});
afterEach(() => {
  useUiStore.getState().toasts.forEach((t) => useUiStore.getState().dismissToast(t.id));
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('ToastHost pause', () => {
  it('pauses on pointer-enter and resumes the remainder on pointer-leave', async () => {
    const mounted = await mountHost();
    await pushDeleted();
    const el = mounted.toast();
    await act(async () => {
      vi.advanceTimersByTime(3000);
      el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
    });
    await advance(60_000);
    expect(useUiStore.getState().toasts).toHaveLength(1);
    await act(async () => {
      el.dispatchEvent(new PointerEvent('pointerout', { bubbles: true }));
    });
    await advance(6999);
    expect(useUiStore.getState().toasts).toHaveLength(1);
    await advance(1);
    expect(useUiStore.getState().toasts).toEqual([]);
    await mounted.unmount();
  });

  it('pauses on focus-in and resumes the remainder on blur', async () => {
    const mounted = await mountHost();
    await pushDeleted();
    const button = mounted.toast().querySelector('button') as HTMLButtonElement;
    await act(async () => {
      vi.advanceTimersByTime(4000);
      button.focus();
    });
    await advance(60_000);
    expect(useUiStore.getState().toasts).toHaveLength(1);
    await act(async () => button.blur());
    await advance(5999);
    expect(useUiStore.getState().toasts).toHaveLength(1);
    await advance(1);
    expect(useUiStore.getState().toasts).toEqual([]);
    await mounted.unmount();
  });

  it('clears toast timers on unmount', async () => {
    const mounted = await mountHost();
    await act(async () => useUiStore.getState().pushToast({ message: 'Saved', tone: 'success' }));
    expect(vi.getTimerCount()).toBe(1);
    await mounted.unmount();
    expect(vi.getTimerCount()).toBe(0);
    await advance(60_000);
    // Paused, not dismissed: the toast (and any undo entry) survives unmount.
    expect(useUiStore.getState().toasts).toHaveLength(1);
  });
});
