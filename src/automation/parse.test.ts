import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify, parsePrice } from './parse.ts';
import { scoreCoupon } from '../engine/scoring.ts';
import type { TestRun } from '../types.ts';

test('parsePrice handles common formats', () => {
  assert.equal(parsePrice('$1,234.56'), 1234.56);
  assert.equal(parsePrice('₹1,499.00'), 1499);
  assert.equal(parsePrice('129,00 €'), 129);
  assert.equal(parsePrice('1.234,56 €'), 1234.56);
  assert.equal(parsePrice('USD 60'), 60);
  assert.equal(parsePrice('₹12,34,567'), 1234567);
  assert.equal(parsePrice('free'), null);
});

test('classify', () => {
  assert.equal(classify({ totalBefore: 60, totalAfter: 54, successShown: true, message: 'applied' }).status, 'VALID');
  assert.deepEqual(classify({ totalBefore: 60, totalAfter: 60, successShown: false, message: 'This discount code has expired.' }), { status: 'INVALID', reason: 'EXPIRED' });
  assert.deepEqual(classify({ totalBefore: 60, totalAfter: 60, successShown: false, message: 'Spend at least $150.00 to use this code' }), { status: 'CONDITIONAL', reason: 'MIN_SPEND' });
  assert.deepEqual(classify({ totalBefore: 60, totalAfter: 60, successShown: false, message: 'Only valid for new customers on their first order.' }), { status: 'CONDITIONAL', reason: 'RESTRICTED' });
  assert.deepEqual(classify({ totalBefore: 60, totalAfter: 60, successShown: false, message: 'Enter a valid discount code' }), { status: 'INVALID', reason: 'NOT_VALID' });
});

const run = (status: TestRun['status'], hoursAgo: number, savingsPct?: number): TestRun => {
  const t = new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
  return { id: 'x', couponId: 'c', storeId: 's', code: 'C', status, savingsPct, durationMs: 1, attempt: 1, startedAt: t, finishedAt: t };
};

test('scoring: repeated recent success beats a single success', () => {
  const one = scoreCoupon([run('VALID', 0, 10)]);
  const many = scoreCoupon([run('VALID', 2, 10), run('VALID', 1, 10), run('VALID', 0, 10)]);
  assert.ok(many.score > one.score);
});

test('scoring: recent failure outweighs old successes', () => {
  const s = scoreCoupon([run('VALID', 400), run('VALID', 300), run('INVALID', 0)]);
  assert.equal(s.rankGroup, 4);
  assert.ok(s.pWork < 0.6);
});

test('scoring: ERROR/BLOCKED are ignored for probability', () => {
  const s = scoreCoupon([run('VALID', 1, 20), run('ERROR', 0)]);
  assert.equal(s.tests, 1);
  assert.equal(s.rankGroup, 0); // still ranked as working: last conclusive result was VALID
});
