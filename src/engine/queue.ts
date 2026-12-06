/**
 * Tiny in-process job queue (stand-in for BullMQ in the POC):
 * - global concurrency limit
 * - at most one job per merchant at a time + per-merchant min delay
 * - retries ERROR runs, never retries BLOCKED
 * - de-duplicates coupons already queued or running
 */
import { runAnyTest } from '../automation/runner.ts';
import type { TestRun } from '../types.ts';
import { getCoupon, getStore, recordRun } from './state.ts';

const CONCURRENCY = Number(process.env.CONCURRENCY ?? 3);
const MAX_ATTEMPTS = Number(process.env.MAX_ATTEMPTS ?? 2);

interface Job { couponId: string; attempt: number; enqueuedAt: number; }

const pending: Job[] = [];
const active = new Map<string, Job>();      // couponId -> job
const busyStores = new Set<string>();
const lastStoreRun = new Map<string, number>();
let completed = 0;
let failedJobs = 0;
const listeners = new Set<(r: TestRun) => void>();
const idleWaiters: (() => void)[] = [];

export function onRun(fn: (r: TestRun) => void) { listeners.add(fn); return () => listeners.delete(fn); }

export function enqueue(couponIds: string[]): number {
  let added = 0;
  for (const couponId of couponIds) {
    const coupon = getCoupon(couponId);
    if (!coupon || !getStore(coupon.storeId)?.enabled) continue;
    if (active.has(couponId) || pending.some((j) => j.couponId === couponId)) continue;
    pending.push({ couponId, attempt: 1, enqueuedAt: Date.now() });
    added++;
  }
  pump();
  return added;
}

export function queueState() {
  return {
    pending: pending.length,
    active: [...active.values()].map((j) => ({ couponId: j.couponId, attempt: j.attempt })),
    completed,
    failedJobs,
    concurrency: CONCURRENCY,
  };
}

export function whenIdle(): Promise<void> {
  if (!pending.length && !active.size) return Promise.resolve();
  return new Promise((r) => idleWaiters.push(r));
}

let timer: NodeJS.Timeout | null = null;
function pump() {
  while (active.size < CONCURRENCY) {
    const now = Date.now();
    const idx = pending.findIndex((j) => {
      const store = getStore(getCoupon(j.couponId)!.storeId)!;
      return !busyStores.has(store.id) && now - (lastStoreRun.get(store.id) ?? 0) >= store.minDelayMs;
    });
    if (idx === -1) break;
    const [job] = pending.splice(idx, 1);
    void execute(job);
  }
  // Jobs waiting only on a merchant's politeness delay: check again shortly.
  if (pending.length && !timer) timer = setTimeout(() => { timer = null; pump(); }, 250);
  if (!pending.length && !active.size) idleWaiters.splice(0).forEach((r) => r());
}

async function execute(job: Job) {
  const coupon = getCoupon(job.couponId)!;
  const store = getStore(coupon.storeId)!;
  active.set(job.couponId, job);
  busyStores.add(store.id);
  try {
    const run = await runAnyTest(store, coupon, job.attempt);
    recordRun(run);
    listeners.forEach((fn) => fn(run));
    // Rate limits are not retried in the same run: hammering a store that said "slow down" is never OK.
    const transient = ['SELECTOR_TIMEOUT', 'NAVIGATION', 'UNKNOWN'].includes(run.errorType ?? '');
    if (run.status === 'ERROR' && transient && job.attempt < MAX_ATTEMPTS) {
      pending.push({ ...job, attempt: job.attempt + 1 });
    } else {
      completed++;
      if (run.status === 'ERROR') failedJobs++;
    }
  } catch (err) {
    failedJobs++;
    console.error(`[queue] job crashed for ${coupon.code}:`, err);
  } finally {
    active.delete(job.couponId);
    busyStores.delete(store.id);
    lastStoreRun.set(store.id, Date.now());
    pump();
  }
}
