// Bundle-size budget gate (#63): fail when measured wire size exceeds a budget.
// Recalibration: build, measure, set each budget ~10% above measured, update
// constants below in the same PR as intentional growth.
import { readdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';

const dir = new URL('../dist/assets', import.meta.url).pathname;

// Wire-size (gzip) budgets in bytes, ~10% above measured at 218f26f:
// main 136,492 -> 150,200 (+10% rounded up); CSS 7,838 -> 8,700 (+11%);
// total JS 249,581 -> 274,600 (+10% rounded up).
const BUDGETS = {
  mainJs: 150_200,
  totalCss: 8_700,
  totalJs: 274_600,
};

const override = (env, fallback) => {
  const n = Number(process.env[env]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const budgets = {
  mainJs: override('SIZE_BUDGET_MAIN_JS', BUDGETS.mainJs),
  totalCss: override('SIZE_BUDGET_TOTAL_CSS', BUDGETS.totalCss),
  totalJs: override('SIZE_BUDGET_TOTAL_JS', BUDGETS.totalJs),
};

const fmt = (n) => `${n.toLocaleString('en-US')} B (${(n / 1024).toFixed(1)} KiB)`;

let files;
try {
  files = readdirSync(dir);
} catch {
  console.error(`No dist/assets at ${dir}. Run "npm run build" first.`);
  process.exit(1);
}

const rows = files
  .filter((f) => f.endsWith('.js') || f.endsWith('.css'))
  .map((name) => {
    const buf = readFileSync(join(dir, name));
    return { name, raw: buf.length, gzip: gzipSync(buf).length };
  })
  .sort((a, b) => b.gzip - a.gzip);

const main = rows.filter((r) => /^index-.*\.js$/.test(r.name));
const css = rows.filter((r) => r.name.endsWith('.css'));
const js = rows.filter((r) => r.name.endsWith('.js'));
const sum = (xs, k) => xs.reduce((a, r) => a + r[k], 0);
const actual = {
  mainJs: { label: 'main bundle (index-*.js)', gzip: sum(main, 'gzip'), raw: sum(main, 'raw') },
  totalCss: { label: 'total CSS (*.css)', gzip: sum(css, 'gzip'), raw: sum(css, 'raw') },
  totalJs: { label: 'total JS (*.js)', gzip: sum(js, 'gzip'), raw: sum(js, 'raw') },
};

console.log('Bundle sizes (gzip wire size):');
for (const r of rows) console.log(`  ${r.name.padEnd(42)} ${fmt(r.gzip)}  raw ${fmt(r.raw)}`);
console.log('');

let failed = false;
for (const key of Object.keys(budgets)) {
  const a = actual[key];
  const over = a.gzip - budgets[key];
  const ok = over <= 0;
  if (!ok) failed = true;
  console.log(
    `${ok ? 'PASS' : 'FAIL'}  ${a.label}: ${fmt(a.gzip)} / budget ${fmt(budgets[key])}` +
      (ok ? '' : ` — exceeds by ${fmt(over)}`),
  );
}

if (failed) {
  console.error('\nTop offenders (gzip):');
  for (const r of rows.slice(0, 5)) console.error(`  ${r.name}  ${fmt(r.gzip)}`);
  console.error('Bundle-size budget exceeded. See #63 recalibration note in this file.');
  process.exit(1);
}
console.log('\nAll bundle-size budgets within limit.');
