import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const TITLE = 'EisenMatrix Calendar';
const DESCRIPTION =
  'EisenMatrix Calendar — a local-first personal operating system for goals, habits, tasks, bills, groceries and reminders.';
const OG_IMAGE = 'https://denimpatel.github.io/eisenmatrix-calendar/og.png';
const OG_URL = 'https://denimpatel.github.io/eisenmatrix-calendar/';

function readText(relative: string): string {
  return readFileSync(path.join(process.cwd(), relative), 'utf8');
}

describe('Open Graph / Twitter meta (#35)', () => {
  const html = readText('index.html');

  it('keeps the existing meta tags and title untouched', () => {
    expect(html).toContain('<meta charset="UTF-8" />');
    expect(html).toContain('name="viewport"');
    expect(html).toContain('<meta name="theme-color" content="#4f46e5" />');
    expect(html).toContain(`content="${DESCRIPTION}"`);
    expect(html).toContain(`<title>${TITLE}</title>`);
  });

  it('declares the required Open Graph tags', () => {
    expect(html).toContain('<meta property="og:type" content="website" />');
    expect(html).toContain(`<meta property="og:title" content="${TITLE}" />`);
    expect(html).toContain('property="og:description"');
    expect(html).toContain(`property="og:image"`);
    expect(html).toContain(`content="${OG_IMAGE}"`);
    expect(html).toContain(`<meta property="og:url" content="${OG_URL}" />`);
    expect(html).toContain('<meta property="og:image:width" content="1200" />');
    expect(html).toContain('<meta property="og:image:height" content="630" />');
    expect(html).toContain('<meta property="og:image:type" content="image/png" />');
  });

  it('declares the required Twitter card tags', () => {
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image" />');
    expect(html).toContain(`<meta name="twitter:title" content="${TITLE}" />`);
    expect(html).toContain('name="twitter:description"');
    expect(html).toContain('name="twitter:image"');
    expect(html).toContain(`content="${OG_IMAGE}"`);
  });
});

describe('public/og.png (#35)', () => {
  const png = readFileSync(path.join(process.cwd(), 'public/og.png'));

  it('is a valid PNG measuring exactly 1200x630 (IHDR)', () => {
    const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    expect([...png.subarray(0, 8)]).toEqual(signature);
    expect(png.readUInt32BE(8)).toBe(13);
    expect(png.subarray(12, 16).toString('ascii')).toBe('IHDR');
    expect(png.readUInt32BE(16)).toBe(1200);
    expect(png.readUInt32BE(20)).toBe(630);
  });

  it('stays within the 200KB share-image budget', () => {
    expect(png.byteLength).toBeLessThanOrEqual(200 * 1024);
  });
});
