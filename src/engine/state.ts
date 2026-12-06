/**
 * In-memory state (no database in the POC). Seeded from static data;
 * results live for the lifetime of the process.
 */
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { COUPONS as MOCK_COUPONS, STORES as MOCK_STORES } from '../data/stores.ts';
import { loadImported } from '../data/imported.ts';
import type { CouponSeed, StoreConfig, TestRun } from '../types.ts';
import { scoreCoupon, type CouponScore } from './scoring.ts';

const imported = loadImported();
const STORES: StoreConfig[] = [...MOCK_STORES, ...imported.stores];
const COUPONS: CouponSeed[] = [...MOCK_COUPONS, ...imported.coupons];

const MAX_RUNS = 20000;
export const runs: TestRun[] = [];

/** Results for real stores are kept in a JSON file so they survive restarts (still no database). */
const REAL_RUNS_FILE = path.resolve('artifacts/real-runs.json');
const isReal = (storeId: string) => Boolean(STORES.find((s) => s.id === storeId)?.source);
if (existsSync(REAL_RUNS_FILE)) {
  try { runs.push(...(JSON.parse(readFileSync(REAL_RUNS_FILE, 'utf8')) as TestRun[]).filter((r) => isReal(r.storeId))); } catch { /* ignore corrupt file */ }
}
/**
 * Pick up results written by another process (e.g. `npm run test:real` in a second
 * terminal) so the dashboard updates live. Merges by run id; never drops runs.
 */
let lastMtime = 0;
export function watchRealRuns(everyMs = 10_000) {
  const t = setInterval(() => {
    try {
      if (!existsSync(REAL_RUNS_FILE)) return;
      const m = statSync(REAL_RUNS_FILE).mtimeMs;
      if (m === lastMtime) return;
      lastMtime = m;
      const known = new Set(runs.map((r) => r.id));
      const incoming = (JSON.parse(readFileSync(REAL_RUNS_FILE, 'utf8')) as TestRun[]).filter((r) => !known.has(r.id) && isReal(r.storeId));
      if (incoming.length) {
        runs.push(...incoming);
        runs.sort((x, y) => x.finishedAt.localeCompare(y.finishedAt));
        console.log(`[results] loaded ${incoming.length} new real-store result(s) from ${path.basename(REAL_RUNS_FILE)}`);
      }
    } catch { /* file mid-write: try next tick */ }
  }, everyMs);
  t.unref?.();
}

let saveTimer: NodeJS.Timeout | null = null;
function saveRealRuns() {
  saveTimer ??= setTimeout(() => {
    saveTimer = null;
    writeMerged();
  }, 500);
}
/** Write our real-store runs merged with whatever is already in the file (two processes may write). */
function writeMerged() {
  const byId = new Map<string, TestRun>();
  if (existsSync(REAL_RUNS_FILE)) {
    try { for (const r of JSON.parse(readFileSync(REAL_RUNS_FILE, 'utf8')) as TestRun[]) byId.set(r.id, r); } catch { /* ignore */ }
  }
  for (const r of runs) if (isReal(r.storeId)) byId.set(r.id, r);
  writeFileSync(REAL_RUNS_FILE, JSON.stringify([...byId.values()].sort((x, y) => x.finishedAt.localeCompare(y.finishedAt))));
}
export function flushRealRuns() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  writeMerged();
}

export const stores = (): StoreConfig[] => STORES;
export const coupons = (): CouponSeed[] => COUPONS;
export const getStore = (id: string) => STORES.find((s) => s.id === id);
export const getCoupon = (id: string) => COUPONS.find((c) => c.id === id);

export function recordRun(run: TestRun) {
  runs.push(run);
  if (runs.length > MAX_RUNS) runs.splice(0, runs.length - MAX_RUNS);
  if (isReal(run.storeId)) saveRealRuns();
}

/** Dashboard ranking order for coupons (shared with the verify CLI). */
export const compareCoupons = (a: CouponScore, b: CouponScore) =>
  a.rankGroup - b.rankGroup || b.score - a.score || (b.lastSavingsPct ?? 0) - (a.lastSavingsPct ?? 0);

const runsFor = (couponId: string) => runs.filter((r) => r.couponId === couponId);

export function rankedCoupons(storeId: string) {
  return COUPONS.filter((c) => c.storeId === storeId)
    .map((c) => ({ ...c, ...scoreCoupon(runsFor(c.id)) }))
    .sort(compareCoupons)
    .map((c, i) => ({ ...c, rank: i + 1 }));
}

export function rankedStores() {
  return STORES.map((s) => {
    const list = rankedCoupons(s.id);
    const working = list.filter((c) => c.rankGroup === 0);
    const storeRuns = runs.filter((r) => r.storeId === s.id);
    const conclusive = storeRuns.filter((r) => ['VALID', 'INVALID', 'CONDITIONAL'].includes(r.status));
    const lastRun = storeRuns.at(-1);
    return {
      id: s.id,
      name: s.name,
      domain: s.domain,
      category: s.category,
      platform: s.platform,
      currency: s.currency,
      note: s.note,
      source: s.source,
      strategy: s.strategy ?? 'ui',
      affiliateUrl: s.affiliateUrl,
      totalCodes: list.length,
      workingCodes: working.length,
      bestSavingsPct: Math.max(0, ...working.map((c) => c.lastSavingsPct ?? 0)),
      bestCode: working[0]?.code,
      successRate: conclusive.length ? conclusive.filter((r) => r.status === 'VALID').length / conclusive.length : null,
      lastTestedAt: lastRun?.finishedAt,
      automationStatus: !lastRun ? 'untested' : lastRun.status === 'BLOCKED' ? 'blocked' : lastRun.status === 'ERROR' ? 'error' : 'ok',
    };
  })
    .sort((a, b) => b.workingCodes - a.workingCodes || b.bestSavingsPct - a.bestSavingsPct || (b.successRate ?? -1) - (a.successRate ?? -1))
    .map((s, i) => ({ ...s, rank: i + 1 }));
}
