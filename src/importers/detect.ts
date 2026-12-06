/**
 * Detect a store's e-commerce platform with one or two light HTTP requests,
 * and pick the best coupon-test strategy for it.
 */
import { BOT_WALL_RE } from '../automation/parse.ts';

export type Platform = 'shopify' | 'woocommerce' | 'other' | 'unreachable';
export type Strategy = 'shopify-api' | 'woo-api' | 'link-check';

export interface Detection {
  platform: Platform;
  strategy: Strategy;
  origin: string;          // final origin after redirects
  httpStatus?: number;
  botWall: boolean;
  currency?: string;
  note?: string;
  checkedAt: string;
}

export const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) CouponCheckPOC/0.1';
const HEADERS = { 'user-agent': UA, accept: 'text/html,application/json;q=0.9,*/*;q=0.8', 'accept-language': 'en-US,en;q=0.9' };

export async function get(url: string, timeoutMs = 15000): Promise<{ res?: Response; text: string; error?: string }> {
  try {
    const res = await fetch(url, { headers: HEADERS, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
    const text = (await res.text()).slice(0, 400_000);
    return { res, text };
  } catch (e) {
    return { text: '', error: (e as Error).message };
  }
}

const isJson = (t: string) => { try { return JSON.parse(t); } catch { return null; } };

export async function detectPlatform(storeUrl: string): Promise<Detection> {
  const checkedAt = new Date().toISOString();
  const home = await get(storeUrl);
  if (!home.res) return { platform: 'unreachable', strategy: 'link-check', origin: storeUrl, botWall: false, note: home.error, checkedAt };

  const origin = new URL(home.res.url).origin;
  const status = home.res.status;
  const botWall = [403, 429, 503].includes(status) && (BOT_WALL_RE.test(home.text) || /cloudflare|cf-ray|captcha|akamai|perimeterx|datadome/i.test(home.text + JSON.stringify([...home.res.headers])));
  const h = (name: string) => home.res!.headers.get(name) ?? '';

  // Shopify: markers in HTML/headers, confirmed by the public products feed.
  if (/cdn\.shopify\.com|Shopify\.shop|shopify-section/i.test(home.text) || h('x-shopid') || /shopify/i.test(h('powered-by'))) {
    const feed = await get(`${origin}/products.json?limit=1`);
    const json = isJson(feed.text);
    const currency = /Shopify\.currency\s*=\s*\{"active":"([A-Z]{3})"/.exec(home.text)?.[1];
    if (json?.products) return { platform: 'shopify', strategy: 'shopify-api', origin, httpStatus: status, botWall, currency, checkedAt };
    return { platform: 'shopify', strategy: 'link-check', origin, httpStatus: status, botWall, currency, note: `products.json not available (${feed.res?.status ?? feed.error})`, checkedAt };
  }

  // WooCommerce: markers, confirmed by the public Store API.
  if (/woocommerce|wc-block|wp-content\/plugins\/woocommerce/i.test(home.text)) {
    const api = await get(`${origin}/wp-json/wc/store/v1/products?per_page=1`);
    if (Array.isArray(isJson(api.text))) return { platform: 'woocommerce', strategy: 'woo-api', origin, httpStatus: status, botWall, checkedAt };
    return { platform: 'woocommerce', strategy: 'link-check', origin, httpStatus: status, botWall, note: `Store API not available (${api.res?.status ?? api.error})`, checkedAt };
  }

  return {
    platform: 'other', strategy: 'link-check', origin, httpStatus: status, botWall,
    note: botWall ? 'bot wall on homepage' : 'no public cart API (SaaS/app/login or custom checkout)', checkedAt,
  };
}
