/** UNVERIFIED = the link works but the code itself could not be tested (login/app/no public cart). */
export type RunStatus = 'VALID' | 'INVALID' | 'CONDITIONAL' | 'UNVERIFIED' | 'BLOCKED' | 'ERROR';

export type Strategy = 'ui' | 'shopify-api' | 'woo-api' | 'link-check';

export type ErrorType =
  | 'SELECTOR_TIMEOUT'
  | 'NAVIGATION'
  | 'PRICE_PARSE'
  | 'BOT_WALL'
  | 'HTTP_ERROR'
  | 'NO_FEEDBACK'
  | 'API_UNSUPPORTED'
  | 'NO_PRODUCT'
  | 'LINK_BROKEN'
  | 'NOT_A_CODE'
  | 'RATE_LIMITED'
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
  currency: string; // ISO code, e.g. USD, INR, EUR
  productPath: string;
  /** UI selectors: only needed for the 'ui' strategy (mock stores, hand-configured stores). */
  selectors?: StoreSelectors;
  /** How codes for this store are tested (default 'ui'). */
  strategy?: Strategy;
  affiliateUrl?: string;
  /** Where the store came from, e.g. 'slashcouponcode.com'. */
  source?: string;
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
  source: 'manual' | 'csv' | 'partner' | 'slashcouponcode';
  affiliateUrl?: string;
  sourceLink?: string;
  uses?: number;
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
  /** Strategy that produced this result, and the one that failed before it (fallback chain). */
  strategy?: Strategy;
  fallbackFrom?: string;
  /** Extra facts gathered (landing URL, referral cookie, product used…). */
  evidence?: Record<string, string | number | boolean>;
  /** A human completed a verification step (bot check) during this run. */
  assisted?: boolean;
  screenshot?: string;
  trace?: string;
  startedAt: string;
  finishedAt: string;
}
