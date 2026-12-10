import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useUiStore } from './useUiStore';

beforeEach(() => {
  useUiStore.getState().toasts.forEach((t) => useUiStore.getState().dismissToast(t.id));
  useUiStore.setState({ undoStack: [], toasts: [] });
});

describe('pushUndo / undo', () => {
  it('returns a stable id and undo(id) runs and removes that entry', async () => {
    const runA = vi.fn();
    const runB = vi.fn();
    const idA = useUiStore.getState().pushUndo({ label: 'A', run: runA });
    useUiStore.getState().pushUndo({ label: 'B', run: runB });

    expect(await useUiStore.getState().undo(idA)).toBe(true);

    expect(runA).toHaveBeenCalledTimes(1);
    expect(runB).not.toHaveBeenCalled();
    expect(useUiStore.getState().undoStack.map((entry) => entry.label)).toEqual(['B']);
  });

  it('undo() with no id pops the newest entry', async () => {
    const runA = vi.fn();
    const runB = vi.fn();
    useUiStore.getState().pushUndo({ label: 'A', run: runA });
    useUiStore.getState().pushUndo({ label: 'B', run: runB });

    expect(await useUiStore.getState().undo()).toBe(true);

    expect(runB).toHaveBeenCalledTimes(1);
    expect(runA).not.toHaveBeenCalled();
    expect(useUiStore.getState().undoStack.map((entry) => entry.label)).toEqual(['A']);
  });

  it('is a no-op for an id that is no longer on the stack', async () => {
    const runA = vi.fn();
    const runB = vi.fn();
    const idA = useUiStore.getState().pushUndo({ label: 'A', run: runA });
    useUiStore.getState().pushUndo({ label: 'B', run: runB });

    // Undo A first, then the same id again — it must not fall back to the stack top.
    expect(await useUiStore.getState().undo(idA)).toBe(true);
    expect(await useUiStore.getState().undo(idA)).toBe(false);

    expect(runA).toHaveBeenCalledTimes(1);
    expect(runB).not.toHaveBeenCalled();
    expect(useUiStore.getState().undoStack.map((entry) => entry.label)).toEqual(['B']);
  });

  it('does not run an entry evicted by the 25-entry cap', async () => {
    const runs = Array.from({ length: 26 }, () => vi.fn());
    const ids = runs.map((run, i) => useUiStore.getState().pushUndo({ label: `E${i}`, run }));

    expect(useUiStore.getState().undoStack).toHaveLength(25);
    expect(useUiStore.getState().undoStack.some((entry) => entry.id === ids[0])).toBe(false);

    expect(await useUiStore.getState().undo(ids[0])).toBe(false);
    expect(runs[0]).not.toHaveBeenCalled();
    expect(useUiStore.getState().undoStack).toHaveLength(25);
  });

  it('returns false when the stack is empty', async () => {
    expect(await useUiStore.getState().undo()).toBe(false);
    expect(await useUiStore.getState().undo('missing')).toBe(false);
  });
});

describe('toast timers', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    useUiStore.getState().toasts.forEach((t) => useUiStore.getState().dismissToast(t.id));
    vi.useRealTimers();
  });

  it('gives Undo-action toasts 10s and plain toasts 4s', () => {
    const s = useUiStore.getState();
    s.pushToast({ message: 'Deleted', tone: 'info', actionLabel: 'Undo', onAction: () => {} });
    s.pushToast({ message: 'Saved', tone: 'success' });
    expect(useUiStore.getState().toasts.map((t) => t.duration)).toEqual([10_000, 4000]);

    vi.advanceTimersByTime(4000);
    expect(useUiStore.getState().toasts.map((t) => t.message)).toEqual(['Deleted']);
    vi.advanceTimersByTime(5999);
    expect(useUiStore.getState().toasts).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(useUiStore.getState().toasts).toEqual([]);
  });

  it('pause freezes the deadline and resume fires only the remainder', () => {
    const s = useUiStore.getState();
    const id = s.pushToast({
      message: 'Deleted',
      tone: 'info',
      actionLabel: 'Undo',
      onAction: () => {},
    });
    vi.advanceTimersByTime(3000);
    s.pauseToast(id);
    s.pauseToast(id);
    vi.advanceTimersByTime(60_000);
    expect(useUiStore.getState().toasts).toHaveLength(1);

    s.resumeToast(id);
    s.resumeToast(id);
    vi.advanceTimersByTime(6999);
    expect(useUiStore.getState().toasts).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(useUiStore.getState().toasts).toEqual([]);
  });

  it('dismiss clears the timer so nothing fires afterwards', () => {
    const s = useUiStore.getState();
    const id = s.pushToast({ message: 'Saved', tone: 'success' });
    s.dismissToast(id);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(60_000);
    expect(useUiStore.getState().toasts).toEqual([]);
  });

  it('caps the visible stack oldest-first without dropping undo entries', () => {
    const s = useUiStore.getState();
    s.pushUndo({ label: 'Delete “A”', run: () => {} });
    for (const message of ['m1', 'm2', 'm3', 'm4', 'm5']) s.pushToast({ message, tone: 'info' });

    expect(useUiStore.getState().toasts.map((t) => t.message)).toEqual(['m3', 'm4', 'm5']);
    expect(useUiStore.getState().undoStack.map((e) => e.label)).toEqual(['Delete “A”']);
    expect(vi.getTimerCount()).toBe(3);
  });

  it('leaves duration:0 sticky toasts untouched by timers and pause/resume', () => {
    const s = useUiStore.getState();
    const id = s.pushToast({
      message: 'A new version is available',
      tone: 'info',
      duration: 0,
      actionLabel: 'Reload',
      onAction: () => {},
    });
    expect(useUiStore.getState().toasts[0].duration).toBe(0);
    s.pauseToast(id);
    s.resumeToast(id);
    vi.advanceTimersByTime(120_000);
    expect(useUiStore.getState().toasts.map((t) => t.message)).toEqual([
      'A new version is available',
    ]);
    expect(vi.getTimerCount()).toBe(0);
    s.dismissToast(id);
    expect(useUiStore.getState().toasts).toEqual([]);
  });
});
