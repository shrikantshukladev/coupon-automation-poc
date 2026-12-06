/**
 * Run coupons once, print results + rankings, exit.
 *   npm run run-once            # all mock stores (real stores are skipped)
 *   npm run run-once -- engwe   # only this store (works for real stores too)
 */
import { startMockStores } from '../mock-stores/index.ts';
import { closeBrowser } from '../automation/runTest.ts';
import { enqueue, whenIdle } from '../engine/queue.ts';
import { coupons, getStore, rankedCoupons, rankedStores, runs } from '../engine/state.ts';
import { opsStats } from '../engine/stats.ts';

const stop = await startMockStores();
const t0 = Date.now();
const only = process.argv.slice(2).find((a) => getStore(a));
enqueue(coupons().filter((c) => (only ? c.storeId === only : !getStore(c.storeId)?.manualOnly)).map((c) => c.id));
await whenIdle();

console.log('\nAll runs (including retries):');
console.table(runs.map((r) => ({
  store: r.storeId, code: r.code, status: r.status, reason: r.reason ?? r.errorType ?? '',
  before: r.totalBefore ?? '', after: r.totalAfter ?? '', saved: r.savings ?? '', ms: r.durationMs, try: r.attempt,
})));

console.log('Store ranking:');
console.table(rankedStores().map((s) => ({
  rank: s.rank, store: s.name, working: `${s.workingCodes}/${s.totalCodes}`, best: s.bestCode ?? '-',
  bestPct: s.bestSavingsPct, automation: s.automationStatus,
})));

for (const s of rankedStores().filter((s) => !only || s.id === only)) {
  console.log(`\n${s.rank}. ${s.name}`);
  for (const c of rankedCoupons(s.id))
    console.log(`   #${c.rank} ${c.code.padEnd(11)} ${String(c.lastStatus).padEnd(11)} score=${c.score.toFixed(3)} ${c.lastSavingsPct ? `-${c.lastSavingsPct}%` : ''}`);
}

const k = opsStats().kpis;
console.log(`\nKPIs: ${k.totalRuns} runs · automation ok ${((k.automationOkRate ?? 0) * 100).toFixed(0)}% · avg ${k.avgDurationMs}ms · p95 ${k.p95DurationMs}ms · wall ${((Date.now() - t0) / 1000).toFixed(1)}s`);

await closeBrowser();
await stop();
