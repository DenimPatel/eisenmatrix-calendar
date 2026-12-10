import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

function source(relative: string): string {
  return readFileSync(path.join(process.cwd(), relative), 'utf8');
}

/** The `@media (pointer: coarse)` block in index.css, up to its closing brace-followed-by-blank-line. */
function coarseBlock(css: string): string {
  const start = css.indexOf('@media (pointer: coarse)');
  expect(start).toBeGreaterThan(-1);
  const body = css.slice(start);
  const end = body.indexOf('\n}\n');
  expect(end).toBeGreaterThan(-1);
  return body.slice(0, end);
}

describe('coarse-pointer ergonomics (#195)', () => {
  const css = source('src/styles/index.css');
  const coarse = coarseBlock(css);

  it('floors hit areas at 44px under pointer:coarse only', () => {
    expect(coarse).toContain('min-height: 2.75rem');
    expect(coarse).toContain('min-width: 2.75rem');
    // Desktop must stay untouched: no 44px floor outside the coarse block.
    expect(css.slice(0, css.indexOf('@media (pointer: coarse)'))).not.toContain('2.75rem');
  });

  it('targets buttons, switches, pressed toggles, and native check/radio controls', () => {
    expect(coarse).toContain('.btn');
    expect(coarse).toContain('.touch-target');
    expect(coarse).toContain("button[role='switch']");
    expect(coarse).toContain('button[aria-pressed]');
    expect(coarse).toContain("input[type='checkbox']");
    expect(coarse).toContain("input[type='radio']");
  });

  it('sets 16px field text on coarse pointers to stop iOS focus zoom', () => {
    expect(coarse).toContain('input.input,');
    expect(coarse).toContain("input:not([type='checkbox']):not([type='radio'])");
    expect(coarse).toContain('select,');
    expect(coarse).toContain('textarea');
    expect(coarse).toContain('font-size: 1rem');
  });

  it('out-specificities Tailwind size utilities without !important', () => {
    // Utilities are single-class (0-1-0); these selectors (0-1-1/0-2-1) beat
    // them on specificity, which survives the CSS minifier (!important does not).
    expect(coarse).toContain('button.btn,');
    expect(coarse).toContain("button[role='switch']");
    expect(coarse).toContain('button[aria-pressed]');
    expect(coarse).not.toContain('!important');
  });

  it('gives Sheet/Dialog panels dvh heights with vh fallbacks', () => {
    expect(css).toContain('.sheet-panel');
    expect(css).toContain('height: 100dvh');
    expect(css).toContain('.dialog-panel');
    expect(css).toContain('max-height: 92dvh');
  });

  it('marks toast actions and the tag-remove button as touch targets', () => {
    const toast = source('src/components/ui/ToastHost.tsx');
    expect(toast.match(/touch-target/g)).toHaveLength(3);
    const editor = source('src/features/item/ItemEditorSheet.tsx');
    expect(editor).toContain('touch-target -m-1');
  });

  it('pads Sheet/Dialog footers above the home indicator', () => {
    for (const file of ['src/components/ui/Sheet.tsx', 'src/components/ui/Dialog.tsx']) {
      expect(source(file)).toContain('pb-[calc(1rem+env(safe-area-inset-bottom))]');
    }
    expect(source('src/components/ui/Sheet.tsx')).toContain('sheet-panel');
    expect(source('src/components/ui/Dialog.tsx')).toContain('dialog-panel');
    expect(source('src/components/ui/Dialog.tsx')).not.toContain('max-h-[92vh]');
  });
});
