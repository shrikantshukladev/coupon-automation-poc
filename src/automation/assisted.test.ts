/**
 * End-to-end check of human-assisted mode against the local GuardMart mock.
 * The "human" here is a test stand-in that clicks the mock's own "I'm human"
 * button, so the bot's pause → wait → continue logic can be tested in CI.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.MOCK_PORT_BASE = '4200'; // separate ports so a running `npm start` doesn't interfere
const { startMockStores } = await import('../mock-stores/index.ts');
const { runCouponTest, closeBrowser } = await import('./runTest.ts');
const { STORES } = await import('../data/stores.ts');

const stop = await startMockStores();
after(async () => { await closeBrowser(); await stop(); });

const guardmart = STORES.find((s) => s.id === 'guardmart')!;
const coupon = { id: 't-guard10', storeId: 'guardmart', code: 'GUARD10', description: '', source: 'manual' as const };

test('bot wall without a human → BLOCKED', async () => {
  const run = await runCouponTest(guardmart, coupon);
  assert.equal(run.status, 'BLOCKED');
  assert.equal(run.assisted, undefined);
});

test('bot wall with a human completing the check → test continues and is marked assisted', async () => {
  let asked = 0;
  const run = await runCouponTest(guardmart, coupon, 1, {
    onChallenge: async (page) => { asked++; await page.click('#human-check'); },
  });
  assert.equal(asked, 1, 'human asked exactly once (cookie keeps them verified for the session)');
  assert.equal(run.status, 'VALID');
  assert.equal(run.savings, 8);
  assert.equal(run.assisted, true);
});

test('human never completes the check → BLOCKED, not a false result', async () => {
  const run = await runCouponTest(guardmart, coupon, 1, { onChallenge: async () => undefined });
  assert.equal(run.status, 'BLOCKED');
});
