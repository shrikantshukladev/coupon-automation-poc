/**
 * In-memory state (no database in the POC). Seeded from static data;
 * results live for the lifetime of the process.
 */
import { COUPONS, STORES } from '../data/stores.ts';
import type { CouponSeed, StoreConfig, TestRun } from '../types.ts';
import { scoreCoupon, type CouponScore } from './scoring.ts';

const MAX_RUNS = 5000;
export const runs: TestRun[] = [];

export const stores = (): StoreConfig[] => STORES;
export const coupons = (): CouponSeed[] => COUPONS;
export const getStore = (id: string) => STORES.find((s) => s.id === id);
export const getCoupon = (id: string) => COUPONS.find((c) => c.id === id);

export function recordRun(run: TestRun) {
  runs.push(run);
  if (runs.length > MAX_RUNS) runs.splice(0, runs.length - MAX_RUNS);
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
