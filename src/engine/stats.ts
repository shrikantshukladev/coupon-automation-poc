import type { RunStatus } from '../types.ts';
import { queueState } from './queue.ts';
import { runs, stores } from './state.ts';

const STATUSES: RunStatus[] = ['VALID', 'INVALID', 'CONDITIONAL', 'UNVERIFIED', 'BLOCKED', 'ERROR'];

const pct = (arr: number[], p: number) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};

/** Playwright operations statistics for the ops dashboard. */
export function opsStats(bucketMinutes = 1, windowBuckets = 30) {
  const durations = runs.map((r) => r.durationMs);
  const byStatus = Object.fromEntries(STATUSES.map((s) => [s, runs.filter((r) => r.status === s).length])) as Record<RunStatus, number>;
  const automationOk = runs.length ? (runs.length - byStatus.ERROR - byStatus.BLOCKED) / runs.length : null;
  const conclusive = byStatus.VALID + byStatus.INVALID + byStatus.CONDITIONAL;

  // Timeline: runs per bucket, stacked by status.
  const bucketMs = bucketMinutes * 60_000;
  const end = Math.ceil(Date.now() / bucketMs) * bucketMs;
  const start = end - windowBuckets * bucketMs;
  const timeline = Array.from({ length: windowBuckets }, (_, i) => ({
    t: new Date(start + i * bucketMs).toISOString(),
    ...Object.fromEntries(STATUSES.map((s) => [s, 0])),
    avgMs: 0,
    n: 0,
  })) as Array<Record<string, number | string> & { t: string; avgMs: number; n: number }>;
  for (const r of runs) {
    const ts = Date.parse(r.finishedAt);
    if (ts < start || ts >= end) continue;
    const b = timeline[Math.floor((ts - start) / bucketMs)];
    (b[r.status] as number)++;
    b.avgMs = (b.avgMs * b.n + r.durationMs) / (b.n + 1);
    b.n++;
  }

  const errorTypes: Record<string, number> = {};
  for (const r of runs) if (r.errorType) errorTypes[r.errorType] = (errorTypes[r.errorType] ?? 0) + 1;
  const reasons: Record<string, number> = {};
  for (const r of runs) if (r.reason) reasons[r.reason] = (reasons[r.reason] ?? 0) + 1;

  const perStore = stores().map((s) => {
    const sr = runs.filter((r) => r.storeId === s.id);
    const count = (st: RunStatus) => sr.filter((r) => r.status === st).length;
    const last = sr.at(-1);
    const lastErr = [...sr].reverse().find((r) => r.status === 'ERROR' || r.status === 'BLOCKED');
    const okRate = sr.length ? (sr.length - count('ERROR') - count('BLOCKED')) / sr.length : null;
    return {
      id: s.id,
      name: s.name,
      platform: s.platform,
      runs: sr.length,
      valid: count('VALID'),
      invalid: count('INVALID'),
      conditional: count('CONDITIONAL'),
      blocked: count('BLOCKED'),
      errors: count('ERROR'),
      automationOkRate: okRate,
      avgDurationMs: sr.length ? Math.round(sr.reduce((a, r) => a + r.durationMs, 0) / sr.length) : null,
      lastRunAt: last?.finishedAt,
      lastError: lastErr ? `${lastErr.errorType}: ${lastErr.errorDetail ?? ''}` : null,
      health: !sr.length ? 'untested' : last?.status === 'BLOCKED' ? 'blocked' : okRate !== null && okRate < 0.8 ? 'degraded' : 'healthy',
    };
  });

  return {
    kpis: {
      totalRuns: runs.length,
      assistedRuns: runs.filter((r) => r.assisted).length,
      automationOkRate: automationOk,
      couponValidRate: conclusive ? byStatus.VALID / conclusive : null,
      avgDurationMs: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : null,
      p95DurationMs: durations.length ? pct(durations, 95) : null,
      merchantsHealthy: perStore.filter((s) => s.health === 'healthy').length,
      merchantsBlocked: perStore.filter((s) => s.health === 'blocked').length,
      merchantsTotal: perStore.length,
    },
    byStatus,
    timeline,
    errorTypes,
    reasons,
    perStore,
    queue: queueState(),
    recentRuns: runs.slice(-40).reverse(),
  };
}
