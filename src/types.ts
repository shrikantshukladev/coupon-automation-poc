export type RunStatus = 'VALID' | 'INVALID' | 'CONDITIONAL' | 'BLOCKED' | 'ERROR';

export type ErrorType =
  | 'SELECTOR_TIMEOUT'
  | 'NAVIGATION'
  | 'PRICE_PARSE'
  | 'BOT_WALL'
  | 'HTTP_ERROR'
  | 'NO_FEEDBACK'
  | 'UNKNOWN';

/** Selectors the generic, config-driven adapter needs to run a coupon test. */
export interface StoreSelectors {
  addToCart: string;
  /** Path of the cart/checkout page that holds the coupon field. */
  cartPath: string;
  /** Optional click from the cart to the checkout page (Shopify puts the discount field there). */
  goToCheckout?: string;
  /** Optional click needed to reveal the coupon field ("Have a promo code?"). */
  revealCoupon?: string;
  couponInput: string;
  applyButton: string;
  total: string;
  successMsg: string;
  errorMsg: string;
}

export interface StoreConfig {
  id: string;
  name: string;
  /** Domain shown on the dashboard. */
  domain: string;
  /** Where the automation actually navigates. */
  baseUrl: string;
  platform: 'shopify' | 'woocommerce' | 'custom';
  category: string;
  currency: 'USD' | 'INR' | 'EUR';
  productPath: string;
  selectors: StoreSelectors;
  /** Minimum gap between two tests on the same merchant (politeness). */
  minDelayMs: number;
  enabled: boolean;
  /** Real merchant: test only when triggered by hand, never on startup or the timer. */
  manualOnly?: boolean;
  /** Popups/overlays to close automatically when they cover the page (newsletter, cookie banner…). */
  dismissPopups?: string[];
  note?: string;
}

export interface CouponSeed {
  id: string;
  storeId: string;
  code: string;
  description: string;
  source: 'manual' | 'csv' | 'partner';
}

export interface TestRun {
  id: string;
  couponId: string;
  storeId: string;
  code: string;
  status: RunStatus;
  /** Finer-grained reason, e.g. EXPIRED, MIN_SPEND, NOT_VALID. */
  reason?: string;
  errorType?: ErrorType;
  errorDetail?: string;
  message?: string;
  totalBefore?: number;
  totalAfter?: number;
  savings?: number;
  savingsPct?: number;
  durationMs: number;
  attempt: number;
  /** A human completed a verification step (bot check) during this run. */
  assisted?: boolean;
  screenshot?: string;
  trace?: string;
  startedAt: string;
  finishedAt: string;
}
