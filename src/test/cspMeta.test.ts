import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

function readText(relative: string): string {
  return readFileSync(path.join(process.cwd(), relative), 'utf8');
}

const POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'";

describe('Content-Security-Policy meta (#89)', () => {
  const html = readText('index.html');

  it('ships the pinned policy in a single meta tag early in <head>', () => {
    expect(html).toContain(
      `<meta\n      http-equiv="Content-Security-Policy"\n      content="${POLICY}"\n    />`,
    );
    expect(html.match(/http-equiv="Content-Security-Policy"/g)).toHaveLength(1);
    expect(html.indexOf('http-equiv="Content-Security-Policy"')).toBeLessThan(
      html.indexOf('name="viewport"'),
    );
  });

  it('has no wildcard or inline escapes that would weaken the policy', () => {
    expect(POLICY).not.toContain('*');
    expect(POLICY).not.toContain("'unsafe-inline'");
    expect(POLICY).not.toContain("'unsafe-eval'");
    expect(POLICY).not.toContain('frame-ancestors');
  });

  it('states every required directive', () => {
    for (const directive of [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' data:",
      "font-src 'self'",
      "connect-src 'self'",
      "worker-src 'self'",
      "manifest-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'none'",
    ]) {
      expect(POLICY).toContain(directive);
    }
  });

  it('keeps the noscript fallback styled via an external stylesheet, not inline styles', () => {
    expect(html).toContain('<link rel="stylesheet" href="./noscript.css" />');
    expect(html).not.toContain('style="');
    expect(html).toContain('class="noscript-wrap"');
    expect(existsSync(path.join(process.cwd(), 'public/noscript.css'))).toBe(true);
    const css = readText('public/noscript.css');
    expect(css).toContain('.noscript-wrap');
    expect(css).toContain('.noscript-title');
    expect(css).toContain('.noscript-text');
    expect(css).toContain('.noscript-link');
  });
});
