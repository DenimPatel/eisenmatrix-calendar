import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MANIFEST_ICONS, MANIFEST_SCREENSHOTS, MANIFEST_SHORTCUTS } from './manifestMeta';
import { parseHashNewTask, stripHashParam, openNewTaskFromHash } from './newTaskShortcut';
import { useUiStore } from '@/store/useUiStore';

const imgDir = path.join(process.cwd(), 'public');

function pngSize(file: string): { width: number; height: number } {
  const png = readFileSync(file);
  expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  expect(png.subarray(12, 16).toString('ascii')).toBe('IHDR');
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

describe('PWA manifest metadata (#59)', () => {
  it('declares a narrow Today and a wide Matrix screenshot', () => {
    expect(MANIFEST_SCREENSHOTS).toHaveLength(2);
    const [today, matrix] = MANIFEST_SCREENSHOTS ?? [];
    expect(today).toMatchObject({
      sizes: '1080x1920',
      type: 'image/png',
      form_factor: 'narrow',
    });
    expect(today?.label).toBeTruthy();
    expect(matrix).toMatchObject({
      sizes: '1920x1080',
      type: 'image/png',
      form_factor: 'wide',
    });
    expect(matrix?.label).toBeTruthy();
  });

  it.each(MANIFEST_SCREENSHOTS ?? [])(
    'screenshot $src exists on disk at its declared size',
    (shot) => {
      const { width, height } = pngSize(path.join(imgDir, shot.src));
      expect(`${width}x${height}`).toBe(shot.sizes);
    },
  );

  it('keeps every icon and shortcut icon resolvable to a real file', () => {
    for (const icon of MANIFEST_ICONS ?? []) {
      expect(readFileSync(path.join(imgDir, icon.src)).byteLength).toBeGreaterThan(0);
    }
    for (const shortcut of MANIFEST_SHORTCUTS ?? []) {
      for (const icon of shortcut.icons ?? []) {
        expect(icon.src.endsWith('.png')).toBe(true);
        const { width, height } = pngSize(path.join(imgDir, icon.src));
        expect(`${width}x${height}`).toBe(icon.sizes);
      }
    }
  });

  it('ships exactly the Today and New task shortcuts', () => {
    expect(MANIFEST_SHORTCUTS?.map((s) => s.name)).toEqual(['New task', 'Today']);
    expect(MANIFEST_SHORTCUTS?.[0]?.url).toBe('/eisenmatrix-calendar/#/today?new=1');
    expect(MANIFEST_SHORTCUTS?.[1]?.url).toBe('/eisenmatrix-calendar/#/today');
  });
});

describe('new-task shortcut hash contract (#59)', () => {
  it('detects ?new=1 inside the hash-router query only', () => {
    expect(parseHashNewTask('#/today?new=1')).toBe(true);
    expect(parseHashNewTask('#/today?new=1&demo=1')).toBe(true);
    expect(parseHashNewTask('#/today')).toBe(false);
    expect(parseHashNewTask('#/today?new=0')).toBe(false);
    expect(parseHashNewTask('#/today?newer=1')).toBe(false);
  });

  it('strips new=1 without reload semantics or losing other params', () => {
    expect(stripHashParam('#/today?new=1', 'new')).toBe('#/today');
    expect(stripHashParam('#/today?new=1&demo=1', 'new')).toBe('#/today?demo=1');
    expect(stripHashParam('#/today', 'new')).toBe('#/today');
  });

  it('opens a fresh task editor exactly once for ?new=1', () => {
    useUiStore.getState().closeEditor();
    expect(openNewTaskFromHash('#/today?new=1')).toBe(true);
    const editor = useUiStore.getState().editor;
    expect(editor.open).toBe(true);
    expect(editor.item?.kind).toBe('task');
    expect(editor.item?.title).toBe('');
    // Second pass (post-strip hash) must not reopen or replace the draft.
    expect(openNewTaskFromHash('#/today')).toBe(false);
    expect(useUiStore.getState().editor.item?.id).toBe(editor.item?.id);
    useUiStore.getState().closeEditor();
  });

  it('leaves the editor closed without the param', () => {
    useUiStore.getState().closeEditor();
    expect(openNewTaskFromHash('#/today')).toBe(false);
    expect(useUiStore.getState().editor.open).toBe(false);
  });
});
