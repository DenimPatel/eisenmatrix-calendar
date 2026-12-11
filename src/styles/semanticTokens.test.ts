import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

function source(relative: string): string {
  return readFileSync(path.join(process.cwd(), relative), 'utf8');
}

/** The `:root { … }` block (light theme) in index.css. */
function rootBlock(css: string): string {
  const start = css.indexOf(':root');
  expect(start).toBeGreaterThan(-1);
  const body = css.slice(start);
  const end = body.indexOf('\n  }');
  expect(end).toBeGreaterThan(-1);
  return body.slice(0, end);
}

/** The `.dark { … }` block in index.css. */
function darkBlock(css: string): string {
  const start = css.indexOf('.dark');
  expect(start).toBeGreaterThan(-1);
  const body = css.slice(start);
  const end = body.indexOf('\n  }');
  expect(end).toBeGreaterThan(-1);
  return body.slice(0, end);
}

const RAW_PALETTE =
  /\b(?:border|bg|text|ring|from|to)-((?:emerald|amber|rose|sky|slate|red|green|yellow|blue|indigo|violet|purple|fuchsia|pink|orange|lime|teal|cyan|gray|zinc|neutral|stone)-\d{2,3})/;

describe('semantic status tokens (#111 Part A)', () => {
  const css = source('src/styles/index.css');
  const root = rootBlock(css);
  const dark = darkBlock(css);

  it('defines success/warning/danger tokens in both :root and .dark', () => {
    for (const block of [root, dark]) {
      for (const name of ['success', 'warning', 'danger']) {
        expect(block).toContain(`--${name}:`);
        expect(block).toContain(`--${name}-fg:`);
        expect(block).toContain(`--${name}-soft:`);
      }
      expect(block).toContain('--accent-2:');
      expect(block).toContain('--accent-2-fg:');
      expect(block).toContain('--accent-2-soft:');
    }
  });

  it('derives the light tokens from the prior light steps and dark from the dark steps', () => {
    // Light: 700 text on 50 fill (former labels/Badge classes).
    expect(root).toContain('--success-fg: 4 120 87');
    expect(root).toContain('--success-soft: 236 253 245');
    expect(root).toContain('--warning-fg: 180 83 9');
    expect(root).toContain('--warning-soft: 255 251 235');
    expect(root).toContain('--danger-fg: 190 18 60');
    expect(root).toContain('--danger-soft: 255 241 242');
    // Dark: 300 text on 950 fill.
    expect(dark).toContain('--success-fg: 110 231 183');
    expect(dark).toContain('--success-soft: 2 44 34');
    expect(dark).toContain('--warning-fg: 252 211 77');
    expect(dark).toContain('--warning-soft: 69 26 3');
    expect(dark).toContain('--danger-fg: 253 164 175');
    expect(dark).toContain('--danger-soft: 76 5 25');
  });

  it('exposes success/warning/danger/accent2 in tailwind.config.ts', () => {
    const config = source('tailwind.config.ts');
    for (const name of ['success', 'warning', 'danger', 'accent2']) {
      expect(config).toContain(`${name}: {`);
    }
    expect(config).toContain('rgb(var(--success) / <alpha-value>)');
    expect(config).toContain('rgb(var(--warning-fg) / <alpha-value>)');
    expect(config).toContain('rgb(var(--danger-soft) / <alpha-value>)');
    expect(config).toContain('rgb(var(--accent-2) / <alpha-value>)');
  });

  it('keeps labels.ts and Badge.tsx free of raw palette classes and dark: overrides', () => {
    for (const file of ['src/lib/labels.ts', 'src/components/ui/Badge.tsx']) {
      const text = source(file);
      expect(text, file).not.toMatch(RAW_PALETTE);
      expect(text, file).not.toContain('dark:');
    }
  });

  it('keeps the Part B files free of raw palette classes (criterion 6)', () => {
    const partB = [
      'src/components/ui/Button.tsx',
      'src/components/ui/Form.tsx',
      'src/components/ui/ToastHost.tsx',
      'src/features/habits/HabitsView.tsx',
      'src/features/item/ItemCard.tsx',
      'src/features/bills/BillsView.tsx',
    ];
    for (const file of partB) {
      const text = source(file);
      expect(text, file).not.toMatch(RAW_PALETTE);
      expect(text, file).not.toMatch(/\b(?:bg|text)-white\b/);
      expect(text, file).not.toContain('dark:');
    }
  });

  it('migrates the Part B files onto the tokens (criteria 7–9)', () => {
    const button = source('src/components/ui/Button.tsx');
    expect(button).toContain("'bg-danger text-accent-fg hover:opacity-90 shadow-sm'");

    const form = source('src/components/ui/Form.tsx');
    expect(form).toContain('text-xs text-danger');
    expect(form).toContain('bg-accent-fg');

    const toast = source('src/components/ui/ToastHost.tsx');
    expect(toast).toContain('text-success');
    expect(toast).toContain('text-danger');

    const habits = source('src/features/habits/HabitsView.tsx');
    expect(habits).toContain("'bg-success/25'");
    expect(habits).toContain("'bg-success/50'");
    expect(habits).toContain("'bg-success/75'");
    expect(habits).toContain("'bg-success'");
    expect(habits).toContain("'bg-warning/40'");
    expect(habits).toContain('ring-success-fg');

    const itemCard = source('src/features/item/ItemCard.tsx');
    expect(itemCard).toContain("'border-success bg-success text-accent-fg'");
    expect(itemCard).toContain("overdue ? 'text-danger' : 'text-muted'");

    const bills = source('src/features/bills/BillsView.tsx');
    expect(bills).toContain('className="text-success"');
    expect(bills).toContain('className="text-danger"');
    expect(bills).toContain("'border-success bg-success text-accent-fg'");
  });

  it('migrates Badge status tones and labels helpers onto the tokens', () => {
    const badge = source('src/components/ui/Badge.tsx');
    expect(badge).toContain('bg-success-soft');
    expect(badge).toContain('bg-warning-soft');
    expect(badge).toContain('bg-danger-soft');
    // Untouched tones stay on their existing tokens.
    expect(badge).toContain('border-border bg-elevated text-muted');
    expect(badge).toContain('border-accent/30 bg-accent-soft text-accent');

    const labels = source('src/lib/labels.ts');
    expect(labels).toContain('bg-success-soft');
    expect(labels).toContain('bg-accent2-soft');
    expect(labels).toContain('bg-danger-soft');
  });
});
