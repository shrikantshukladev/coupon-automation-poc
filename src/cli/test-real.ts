/**
 * Test real coupons imported from slashcouponcode.com.
 *
 *   npm run test:real                       # all imported stores
 *   npm run test:real -- --limit 10         # first 10 stores (ranked as on slashcouponcode)
 *   npm run test:real -- --store mamaearth  # stores whose name/id contains this text
 *   npm run test:real -- --stores "plum,litime,atlas"  # exact store names, comma-separated
 *   ASSISTED=1 npm run test:real -- --store engwe   # be at the screen for bot checks
 *
 * Results are saved to artifacts/real-runs.json (shown by the dashboard) and a
 * summary report to artifacts/real-report.json.
 */
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { closeBrowser } from '../automation/runTest.ts';
import { enqueue, onRun, whenIdle } from '../engine/queue.ts';
import { coupons, flushRealRuns, rankedCoupons, stores } from '../engine/state.ts';
import type { TestRun } from '../types.ts';

const arg = (name: string) => process.argv.find((_, i, all) => all[i - 1] === name);
const limit = Number(arg('--limit') ?? Infinity);
const filter = arg('--store')?.toLowerCase();
const list = arg('--stores')?.toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);

const targets = stores()
  .filter((s) => s.source)
  .filter((s) => !filter || s.id.includes(filter) || s.name.toLowerCase().includes(filter))
  .filter((s) => !list || list.some((x) => s.name.toLowerCase() === x || s.id === `scc-${x}`))
  .slice(0, limit);
if (!targets.length) { console.log('No imported stores match. Run `npm run import:scc` first.'); process.exit(1); }
const ids = new Set(targets.map((s) => s.id));
const todo = coupons().filter((c) => ids.has(c.storeId));
console.log(`Testing ${todo.length} codes across ${targets.length} stores (one store at a time per site, ${process.env.CONCURRENCY ?? 3} sites in parallel)…\n`);

const t0 = Date.now();
const fresh: TestRun[] = [];
onRun((r) => {
  fresh.push(r);
  const s = targets.find((x) => x.id === r.storeId)!;
  const extra = r.savings ? ` saved ${r.savings} ${r.evidence?.currency ?? ''}` : r.reason ? ` ${r.reason}` : r.errorType ? ` ${r.errorType}` : '';
  console.log(`[${String(fresh.length).padStart(3)}/${todo.length}] ${s.name.slice(0, 22).padEnd(22)} ${r.code.slice(0, 18).padEnd(18)} ${(r.strategy ?? '').padEnd(11)} ${r.status.padEnd(11)}${extra}${r.fallbackFrom ? `  ← fallback from ${r.fallbackFrom.split(' (')[0]}` : ''}`);
});
enqueue(todo.map((c) => c.id));
await whenIdle();
flushRealRuns();

// Final result per code = its latest run.
const latest = new Map<string, TestRun>();
for (const r of fresh) latest.set(r.couponId, r);
const count = (f: (r: TestRun) => boolean) => [...latest.values()].filter(f).length;
const byStatus = Object.fromEntries(['VALID', 'CONDITIONAL', 'INVALID', 'UNVERIFIED', 'BLOCKED', 'ERROR'].map((s) => [s, count((r) => r.status === s)]));
const reasons: Record<string, number> = {};
for (const r of latest.values()) { const k = `${r.status}:${r.reason ?? r.errorType ?? '-'}`; reasons[k] = (reasons[k] ?? 0) + 1; }

console.log('\nResult per code:', byStatus);
console.log('Breakdown:', Object.entries(reasons).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(' · '));

const top = targets.map((s) => ({ store: s.name, best: rankedCoupons(s.id)[0] }))
  .filter((x) => x.best?.lastStatus === 'VALID')
  .sort((a, b) => (b.best.lastSavingsPct ?? 0) - (a.best.lastSavingsPct ?? 0));
if (top.length) {
  console.log('\nVerified working codes:');
  console.table(top.map((x) => ({ store: x.store, code: x.best.code, saving: x.best.lastSavings ?? '(at checkout)', pct: x.best.lastSavingsPct ?? '' })));
}
const assist = [...latest.values()].filter((r) => r.status === 'BLOCKED');
if (assist.length) console.log(`\n${assist.length} code(s) hit a bot check. Re-run those stores with ASSISTED=1 to complete the check yourself.`);

const report = path.resolve('artifacts/real-report.json');
await writeFile(report, JSON.stringify({ finishedAt: new Date().toISOString(), seconds: Math.round((Date.now() - t0) / 1000), stores: targets.length, codes: todo.length, byStatus, reasons, runs: [...latest.values()] }, null, 1));
console.log(`\nDone in ${Math.round((Date.now() - t0) / 1000)}s · report: artifacts/real-report.json · dashboard: npm start`);
await closeBrowser();
process.exit(0);
