import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('typescript config', () => {
  it('declares exactly one TypeScript compiler', () => {
    const raw = readFileSync(path.join(process.cwd(), 'package.json'), 'utf8');
    const dev = (JSON.parse(raw) as { devDependencies: Record<string, string> }).devDependencies;
    const compilers = ['typescript', '@typescript/native'].filter((name) => name in dev);
    expect(compilers).toEqual(['typescript']);
    expect(dev.typescript).not.toMatch(/^npm:/);
  });
});
