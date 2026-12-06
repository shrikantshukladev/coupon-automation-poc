import type { RunStatus, TestRun } from '../types.ts';

export const HALF_LIFE_HOURS = Number(process.env.HALF_LIFE_HOURS ?? 72);
const Z = 1.0; // ~68% one-sided Wilson bound: gentle penalty for few samples.

export interface CouponScore {
  pWork: number;        // recency-weighted Bayesian probability the code works
  confidence: number;   // Wilson lower bound of pWork
  score: number;        // final ranking score 0..1
  tests: number;        // conclusive tests (VALID/INVALID/CONDITIONAL)
  validCount: number;
  lastStatus?: RunStatus;
  lastReason?: string;
  lastMessage?: string;
  lastTestedAt?: string;
  lastScreenshot?: string;
  lastStrategy?: string;
  lastFallbackFrom?: string;
  lastEvidence?: Record<string, string | number | boolean>;
  lastValidAt?: string;
  lastSavings?: number;
  lastSavingsPct?: number;
  rankGroup: number;    // 0 working · 1 conditional · 2 untested · 3 unverifiable · 4 not working
}

const CONCLUSIVE: RunStatus[] = ['VALID', 'INVALID', 'CONDITIONAL']; // UNVERIFIED says nothing about the code

/**
 * Score one coupon from its run history (newest last).
 * Each result's weight halves every HALF_LIFE_HOURS, so old successes fade.
 * ERROR/BLOCKED runs say nothing about the code, so they are ignored.
 */
export function scoreCoupon(runs: TestRun[], now = Date.now()): CouponScore {
  let s = 0, f = 0, w = 0;
  const conclusive = runs.filter((r) => CONCLUSIVE.includes(r.status));
  for (const r of conclusive) {
    const ageH = (now - Date.parse(r.finishedAt)) / 3_600_000;
    const weight = Math.pow(0.5, ageH / HALF_LIFE_HOURS);
    w += weight;
    if (r.status === 'VALID') s += weight; else f += weight;
  }
  const pWork = (s + 1) / (s + f + 2);
  const n = w;
  const confidence = n > 0
    ? (pWork + (Z * Z) / (2 * n) - Z * Math.sqrt((pWork * (1 - pWork)) / n + (Z * Z) / (4 * n * n))) / (1 + (Z * Z) / n)
    : 0;

  const last = runs.at(-1);
  const lastConclusive = conclusive.at(-1);
  const lastValid = [...conclusive].reverse().find((r) => r.status === 'VALID');
  const savingsNorm = Math.min(1, (lastValid?.savingsPct ?? 0) / 50); // 50%+ off = max
  const score = +(confidence * 0.8 + savingsNorm * 0.2).toFixed(4);

  const status = lastConclusive?.status ?? last?.status;
  const rankGroup =
    !last ? 2
    : status === 'VALID' ? 0
    : status === 'CONDITIONAL' ? 1
    : status === 'UNVERIFIED' ? 2
    : status === 'BLOCKED' || status === 'ERROR' ? 3
    : 4;

  return {
    pWork: +pWork.toFixed(4),
    confidence: +confidence.toFixed(4),
    score,
    tests: conclusive.length,
    validCount: conclusive.filter((r) => r.status === 'VALID').length,
    lastStatus: last?.status,
    lastReason: last?.reason ?? last?.errorType,
    lastMessage: last?.message ?? last?.errorDetail,
    lastTestedAt: last?.finishedAt,
    lastScreenshot: last?.screenshot,
    lastStrategy: last?.strategy,
    lastFallbackFrom: last?.fallbackFrom,
    lastEvidence: last?.evidence,
    lastValidAt: lastValid?.finishedAt,
    lastSavings: lastValid?.savings,
    lastSavingsPct: lastValid?.savingsPct,
    rankGroup,
  };
}
