// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { useTodayKey } from './useTodayKey';
function Probe({ onRender }: { onRender?: (key: string) => void }) {
  const today = useTodayKey();
  onRender?.(today);
  return null;
}
async function mountProbe(onRender?: (key: string) => void) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(<Probe onRender={onRender} />));
  return { unmount: async () => (await act(async () => root.unmount()), host.remove()) };
}
describe('useTodayKey', () => {
  afterEach(() => vi.useRealTimers());
  it.each<() => Promise<void>>([
    async () => void vi.advanceTimersByTime(30_000),
    async () =>
      void (vi.setSystemTime(new Date('2026-07-22T00:00:00')),
      document.dispatchEvent(new Event('visibilitychange'))),
  ])('rolls over at local midnight exactly once', async (drive) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-21T23:59:30'));
    const renders: string[] = [];
    const mounted = await mountProbe((key) => renders.push(key));
    expect(renders.at(-1)).toBe('2026-07-21');
    await act(drive);
    expect(renders.at(-1)).toBe('2026-07-22');
    await act(drive);
    expect(renders.at(-1)).toBe('2026-07-22');
    expect(renders.filter((key) => key === '2026-07-22')).toHaveLength(1);
    await mounted.unmount();
  });
  it('cleans up its interval and listener on unmount (no leak, no act warnings)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-21T23:59:00'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const mounted = await mountProbe();
    await mounted.unmount();
    expect(vi.getTimerCount()).toBe(0);
    vi.setSystemTime(new Date('2026-07-22T01:00:00'));
    await act(
      async () =>
        void (vi.advanceTimersByTime(60_000),
        document.dispatchEvent(new Event('visibilitychange'))),
    );
    const actWarnings = spy.mock.calls.filter((call) =>
      call.some((arg) => typeof arg === 'string' && arg.includes('not wrapped in act')),
    );
    expect(actWarnings).toHaveLength(0);
    spy.mockRestore();
  });
});
