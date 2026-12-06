/**
 * Accuracy check: run the bot on a labelled dataset and compare with the
 * expected outcome of each case.
 *
 *   npm run verify                         # uses data/test-dataset.json
 *   npm run verify -- path/to/other.json   # your own dataset
 *
 * Exits with code 1 if any case or ranking check fails (CI-friendly).
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { startMockStores } from '../mock-stores/index.ts';
import { closeBrowser, runCouponTest } from '../automation/runTest.ts';
import { getStore, compareCoupons } from '../engine/state.ts';
import { scoreCoupon } from '../engine/scoring.ts';
import type { CouponSeed, RunStatus, TestRun } from '../types.ts';

interface Case {
  id: string;
  storeId: string;
  code: string;
  expect: { status: RunStatus; reason?: string; savings?: number };
  why?: string;
}
interface Dataset {
  name: string;
  cases: Case[];
  rankingChecks?: { storeId: string; expectTopCode: string }[];
}

// Only accept a .json argument (ignores stray shell text such as a pasted '# comment').
const file = path.resolve(process.argv.slice(2).find((a) => a.endsWith('.json')) ?? 'data/test-dataset.json');
const ds: Dataset = JSON.parse(await readFile(file, 'utf8'));
console.log(`\nDataset: ${ds.name} (${ds.cases.length} cases) — ${path.relative(process.cwd(), file)}\n`);

for (const c of ds.cases) if (!getStore(c.storeId)) throw new Error(`${c.id}: unknown storeId "${c.storeId}"`);

const stopMocks = await startMockStores();
const t0 = Date.now();

// Stores in parallel, cases within a store one at a time (same politeness rule as the queue).
const byStore = Map.groupBy(ds.cases, (c) => c.storeId);
const results = new Map<string, TestRun>();
await Promise.all([...byStore].map(async ([storeId, cases]) => {
  const store = getStore(storeId)!;
  for (const c of cases) {
    const coupon: CouponSeed = { id: `verify-${c.id}`, storeId, code: c.code, description: c.why ?? '', source: 'csv' };
    const run = await runCouponTest(store, coupon);
    results.set(c.id, run);
    process.stdout.write('.');
  }
}));
console.log('\n');

const rows = ds.cases.map((c) => {
  const r = results.get(c.id)!;
  const problems: string[] = [];
  if (r.status !== c.expect.status) problems.push(`status ${r.status}≠${c.expect.status}`);
  if (c.expect.reason && r.reason !== c.expect.reason) problems.push(`reason ${r.reason ?? '-'}≠${c.expect.reason}`);
  if (c.expect.savings !== undefined && Math.abs((r.savings ?? NaN) - c.expect.savings) > 0.01)
    problems.push(`savings ${r.savings ?? '-'}≠${c.expect.savings}`);
  return { c, r, ok: problems.length === 0, problems };
});

console.table(rows.map(({ c, r, ok, problems }) => ({
  case: c.id,
  store: c.storeId,
  code: c.code,
  expected: c.expect.status + (c.expect.reason ? `/${c.expect.reason}` : '') + (c.expect.savings !== undefined ? ` -${c.expect.savings}` : ''),
  actual: r.status + (r.reason ? `/${r.reason}` : r.errorType ? `/${r.errorType}` : '') + (r.savings !== undefined ? ` -${r.savings}` : ''),
  ms: r.durationMs,
  result: ok ? 'PASS' : `FAIL: ${problems.join('; ')}`,
})));

// Ranking checks: score the verify runs exactly like the dashboard does.
const rankingRows = (ds.rankingChecks ?? []).map((chk) => {
  const scored = rows
    .filter(({ c }) => c.storeId === chk.storeId)
    .map(({ c, r }) => ({ code: c.code.toUpperCase(), ...scoreCoupon([r]) }))
    .sort(compareCoupons);
  const top = scored[0]?.code;
  return { store: chk.storeId, expectedTop: chk.expectTopCode, actualTop: top ?? '-', order: scored.map((s) => s.code).join(' > '), result: top === chk.expectTopCode.toUpperCase() ? 'PASS' : 'FAIL' };
});
if (rankingRows.length) { console.log('Ranking checks:'); console.table(rankingRows); }

const passed = rows.filter((r) => r.ok).length;
const rankPassed = rankingRows.filter((r) => r.result === 'PASS').length;
const accuracy = (passed / rows.length) * 100;
console.log(`Cases:    ${passed}/${rows.length} passed  (accuracy ${accuracy.toFixed(1)}%, POC target ≥ 90%)`);
if (rankingRows.length) console.log(`Ranking:  ${rankPassed}/${rankingRows.length} passed`);
console.log(`Duration: ${((Date.now() - t0) / 1000).toFixed(1)}s · screenshots in artifacts/screenshots/`);

const report = path.resolve('artifacts', 'verify-report.json');
await writeFile(report, JSON.stringify({ dataset: ds.name, finishedAt: new Date().toISOString(), accuracy, cases: rows.map(({ c, r, ok, problems }) => ({ ...c, actual: r, ok, problems })), ranking: rankingRows }, null, 2));
console.log(`Report:   ${path.relative(process.cwd(), report)}\n`);

await closeBrowser();
await stopMocks();
process.exit(passed === rows.length && rankPassed === rankingRows.length ? 0 : 1);
