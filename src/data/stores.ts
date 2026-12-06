import type { CouponSeed, StoreConfig } from '../types.ts';

/**
 * Static seed data (no database in the POC).
 *
 * The baseUrls point at the local mock merchants in src/mock-stores, each on its
 * own port so they behave like separate websites with different checkout UIs.
 * To test a real merchant, add a StoreConfig with its real URL and selectors.
 */
const MOCK_BASE = Number(process.env.MOCK_PORT_BASE ?? 4100);
export const MOCK_PORTS = {
  shopwave: MOCK_BASE + 1,
  cartnest: MOCK_BASE + 2,
  trendify: MOCK_BASE + 3,
  guardmart: MOCK_BASE + 4,
  pixelpeak: MOCK_BASE + 5,
} as const;

const local = (port: number) => `http://localhost:${port}`;

const shopifyLike = {
  addToCart: 'button[name=add]',
  cartPath: '/cart',
  couponInput: 'input[name=discount]',
  applyButton: "button:has-text('Apply')",
  total: '[data-total]',
  successMsg: '.discount-applied',
  errorMsg: '.field__message--error',
};

export const STORES: StoreConfig[] = [
  {
    id: 'shopwave',
    name: 'ShopWave Apparel',
    domain: 'shopwave.example',
    baseUrl: local(MOCK_PORTS.shopwave),
    platform: 'shopify',
    category: 'Fashion',
    currency: 'USD',
    productPath: '/products/classic-hoodie',
    selectors: shopifyLike,
    minDelayMs: 500,
    enabled: true,
    note: 'Shopify-style server-rendered cart (form posts)',
  },
  {
    id: 'cartnest',
    name: 'CartNest Home',
    domain: 'cartnest.example',
    baseUrl: local(MOCK_PORTS.cartnest),
    platform: 'woocommerce',
    category: 'Home & Kitchen',
    currency: 'INR',
    productPath: '/product/ceramic-mug-set',
    selectors: {
      addToCart: 'button.single_add_to_cart_button',
      cartPath: '/cart',
      couponInput: '#coupon_code',
      applyButton: 'button[name=apply_coupon]',
      total: '.order-total .amount',
      successMsg: '.woocommerce-message',
      errorMsg: '.woocommerce-error',
    },
    minDelayMs: 500,
    enabled: true,
    note: 'WooCommerce-style AJAX coupon form, INR prices',
  },
  {
    id: 'trendify',
    name: 'Trendify Sneakers',
    domain: 'trendify.example',
    baseUrl: local(MOCK_PORTS.trendify),
    platform: 'custom',
    category: 'Footwear',
    currency: 'EUR',
    productPath: '/p/street-runner',
    selectors: {
      addToCart: '[data-testid=add-to-bag]',
      cartPath: '/bag',
      revealCoupon: '#promo-toggle',
      couponInput: '[data-testid=promo-input]',
      applyButton: '[data-testid=promo-apply]',
      total: '#grand-total',
      successMsg: '[data-testid=promo-feedback].success',
      errorMsg: '[data-testid=promo-feedback].error',
    },
    minDelayMs: 500,
    enabled: true,
    note: 'Custom SPA: hidden promo field, slow API responses',
  },
  {
    id: 'guardmart',
    name: 'GuardMart Electronics',
    domain: 'guardmart.example',
    baseUrl: local(MOCK_PORTS.guardmart),
    platform: 'custom',
    category: 'Electronics',
    currency: 'USD',
    productPath: '/products/wireless-earbuds',
    selectors: shopifyLike,
    minDelayMs: 500,
    enabled: true,
    note: 'Behind a bot wall: BLOCKED when automated, works in human-assisted mode (npm run assist -- guardmart)',
  },
  {
    id: 'pixelpeak',
    name: 'PixelPeak Gadgets',
    domain: 'pixelpeak.example',
    baseUrl: local(MOCK_PORTS.pixelpeak),
    platform: 'shopify',
    category: 'Electronics',
    currency: 'USD',
    productPath: '/products/phone-stand',
    // Site was "redesigned": its button now says "Redeem", config still says "Apply".
    selectors: shopifyLike,
    minDelayMs: 500,
    enabled: true,
    note: 'Stale selector config: shows the ERROR / selector-drift path',
  },
  {
    // ---- REAL MERCHANT ----
    id: 'engwe',
    name: 'ENGWE (real store)',
    domain: 'engwe.com',
    baseUrl: 'https://engwe.com',
    platform: 'shopify',
    category: 'E-bikes',
    currency: 'EUR',
    productPath: '/products/engwe-p20', // cheapest in-stock e-bike (€999) at time of setup
    selectors: {
      addToCart: 'button[name=add]',
      cartPath: '/cart',
      goToCheckout: 'button[name=checkout]',
      // Standard Shopify checkout selectors: NOT yet verified on engwe.com,
      // because the bot check on /cart stopped the first test run (HTTP 429).
      couponInput: 'input[name=reductions], input[placeholder*="discount" i]',
      applyButton: "button[type=submit]:has-text('Apply'), button[aria-label*='Apply' i]",
      // Falls back to a generic "Total" row lookup if this selector is not found.
      total: '[data-checkout-payment-due-target]',
      // {code} is replaced with the coupon code: Shopify shows the applied code as a tag/row.
      successMsg: 'button[aria-label*="{code}" i], [role=row]:has-text("{code}"), li:has-text("{code}")',
      errorMsg: '#error-for-reductions, [id^=error-for-reductions], p:has-text("valid discount code")',
    },
    minDelayMs: 60_000, // at most one test per minute on a real site
    enabled: true,
    manualOnly: true,
    // Klaviyo newsletter/sale popups (they change by campaign, so match the Klaviyo class, not the label)
    dismissPopups: [
      '[role=dialog][aria-modal=true][class*="kl-private"]',
      '[role=dialog][aria-label="Choose your country!"]',
    ],
    note: 'Real Shopify store. Bot check (HTTP 429) on /cart: test with npm run assist -- engwe',
  },
];

let n = 0;
const c = (storeId: string, code: string, description: string, source: CouponSeed['source'] = 'manual'): CouponSeed => ({
  id: `${storeId}-${code.toLowerCase()}-${++n}`,
  storeId,
  code,
  description,
  source,
});

export const COUPONS: CouponSeed[] = [
  c('shopwave', 'SAVE10', '10% off sitewide'),
  c('shopwave', 'WELCOME15', '15% off your order', 'partner'),
  c('shopwave', 'FLAT5', '$5 off any order'),
  c('shopwave', 'SUMMER20', '20% summer sale'),
  c('shopwave', 'BIGSPEND50', '$50 off orders over $150', 'csv'),
  c('shopwave', 'FAKECODE', 'Rumoured 30% off', 'csv'),

  c('cartnest', 'NEST20', '20% off kitchenware', 'partner'),
  c('cartnest', 'FLAT200', '₹200 off'),
  c('cartnest', 'DIWALI30', '30% festive offer'),
  c('cartnest', 'FIRSTBUY', '25% off first order', 'csv'),
  c('cartnest', 'MUG5', '5% off mugs', 'csv'),

  c('trendify', 'TREND25', '25% off sneakers', 'partner'),
  c('trendify', 'STYLE10', '10% off'),
  c('trendify', 'VIP40', '40% off for members'),
  c('trendify', 'OLD2023', 'Old season code', 'csv'),
  c('trendify', 'XYZ999', 'Unknown code', 'csv'),

  c('guardmart', 'GUARD10', '10% off electronics'),
  c('guardmart', 'GUARD20', '20% off audio'),

  c('pixelpeak', 'PEAK15', '15% off accessories'),
  c('pixelpeak', 'PEAKFREE', 'Free gift code'),

  // Real merchant: creator/affiliate code (also auto-applied by https://engwe.com/?ref=SLASH)
  c('engwe', 'SHRIKANTSHUKLA', 'Creator code (affiliate link ?ref=SLASH)', 'partner'),
];
