/**
 * Picks the test strategy for a store and walks the fallback chain:
 *   ui           → UI flow with configured selectors (mock / hand-configured stores)
 *   shopify-api  → Shopify cart API; if unsupported, blocked, or the listing is
 *                  not a real code → link check
 *   link-check   → affiliate link + landing evidence (code UNVERIFIED)
 */
import type { CouponSeed, StoreConfig, TestRun } from '../types.ts';
import { runCouponTest } from './runTest.ts';
import { runLinkCheck, runShopifyApiTest } from './realStore.ts';

const FALL_BACK_ON = new Set(['API_UNSUPPORTED', 'NO_PRODUCT', 'NOT_A_CODE', 'BOT_WALL']);

export async function runAnyTest(store: StoreConfig, coupon: CouponSeed, attempt = 1): Promise<TestRun> {
  switch (store.strategy ?? 'ui') {
    case 'ui':
      return runCouponTest(store, coupon, attempt);
    case 'shopify-api': {
      const first = await runShopifyApiTest(store, coupon, attempt);
      if ((first.status === 'ERROR' || first.status === 'BLOCKED') && FALL_BACK_ON.has(first.errorType ?? '')) {
        const fb = await runLinkCheck(store, coupon, attempt, `shopify-api: ${first.errorType}${first.errorDetail ? ` (${first.errorDetail})` : ''}`);
        // A bot wall on the cart API stays visible as BLOCKED so it lands in the assisted queue,
        // but keeps the link-check evidence.
        if (first.errorType === 'BOT_WALL' && fb.status === 'UNVERIFIED') return { ...fb, status: 'BLOCKED', errorType: 'BOT_WALL', reason: undefined };
        return fb;
      }
      return first;
    }
    default:
      return runLinkCheck(store, coupon, attempt);
  }
}
