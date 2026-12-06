import type { CouponSeed, StoreConfig } from '../types.ts';

/**
 * Static seed data (no database in the POC).
 *
 * The baseUrls point at the local mock merchants in src/mock-stores, each on its
 * own port so they behave like separate websites with different checkout UIs.
 * To test a real merchant, add a StoreConfig with its real URL and selectors.
 */
export const MOCK_PORTS = {
  shopwave: 4101,
  cartnest: 4102,
  trendify: 4103,
  guardmart: 4104,
  pixelpeak: 4105,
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
    productPath: '/item/earbuds',
    selectors: shopifyLike,
    minDelayMs: 500,
    enabled: true,
    note: 'Sits behind a bot wall: shows the BLOCKED path (no bypass attempted)',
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
];
