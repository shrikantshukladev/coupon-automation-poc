/**
 * Coupon tests for real stores imported from slashcouponcode.com.
 *
 * Strategies (chosen per store by src/importers/detect.ts):
 *  - shopify-api: in a real browser page on the store, call Shopify's public
 *    AJAX cart API (the same calls the store's own "Add to cart" button makes):
 *    add the cheapest product, apply the code, read discount_codes[].applicable
 *    and the totals. Not applicable on the cheapest item → retry with the most
 *    expensive item to tell "conditions apply" apart from "not working".
 *  - link-check: open the affiliate link and record where it lands, whether a
 *    referral cookie is set and whether the code is shown/auto-applied. The code
 *    itself is UNVERIFIED (login/app/custom checkout).
 *
 * Bot checks are reported as BLOCKED (or handed to a human in assisted mode).
 * Nothing here tries to hide automation or solve a challenge.
 */
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Page } from 'playwright';
import type { CouponSeed, ErrorType, StoreConfig, TestRun } from '../types.ts';
import { BOT_WALL_RE } from './parse.ts';
import { ARTIFACTS_DIR, getBrowser } from './runTest.ts';

const NAV_TIMEOUT = Number(process.env.NAV_TIMEOUT_MS ?? 25000);
const ASSISTED = process.env.ASSISTED === '1';
const ASSIST_TIMEOUT_MS = Number(process.env.ASSIST_TIMEOUT_MS ?? 180_000);

/** Real codes look like codes: no spaces, 3–40 chars. Rejects "No coupon required", "Deal Activated"… */
export const looksLikeCode = (code: string) => /^[A-Za-z0-9][A-Za-z0-9_\-.]{2,39}$/.test(code.trim());

class Fail extends Error {
  constructor(public status: 'BLOCKED' | 'ERROR', public errorType: ErrorType, msg: string) { super(msg); }
}

async function bodyText(page: Page) {
  return (await page.locator('body').innerText({ timeout: 5000 }).catch(() => '')) ?? '';
}

async function guardBotWall(page: Page, status?: number): Promise<boolean> {
  const walled = status === 403 || status === 429 || BOT_WALL_RE.test(await bodyText(page));
  if (!walled) return false;
  if (!ASSISTED) throw new Fail('BLOCKED', 'BOT_WALL', status ? `HTTP ${status} bot check` : 'Bot check page');
  console.log(`\n🧑  Verification needed on ${new URL(page.url()).host}: please complete it in the browser window…`);
  await page.bringToFront().catch(() => undefined);
  const deadline = Date.now() + ASSIST_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await page.waitForTimeout(1500);
    if (!BOT_WALL_RE.test(await bodyText(page))) return true;
  }
  throw new Fail('BLOCKED', 'BOT_WALL', 'Bot check not completed in time');
}

async function withPage(
  store: StoreConfig, coupon: CouponSeed, attempt: number, strategy: TestRun['strategy'],
  body: (page: Page, run: TestRun) => Promise<void>,
): Promise<TestRun> {
  const id = randomUUID();
  const started = new Date();
  const run: TestRun = {
    id, couponId: coupon.id, storeId: store.id, code: coupon.code, attempt, strategy,
    status: 'ERROR', durationMs: 0, startedAt: started.toISOString(), finishedAt: '', evidence: {},
  };
  const browser = await getBrowser();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'en-US' });
  const page = await context.newPage();
  page.setDefaultTimeout(NAV_TIMEOUT);
  try {
    await body(page, run);
  } catch (err) {
    if (err instanceof Fail) Object.assign(run, { status: err.status, errorType: err.errorType, errorDetail: err.message });
    else Object.assign(run, { status: 'ERROR', errorType: /Timeout/.test(String(err)) ? 'SELECTOR_TIMEOUT' : /net::|ERR_/.test(String(err)) ? 'NAVIGATION' : 'UNKNOWN', errorDetail: String((err as Error).message).split('\n')[0].slice(0, 300) });
  }
  const shot = `${store.id}-${coupon.code.replace(/[^\w-]/g, '_')}-${id.slice(0, 8)}.png`;
  await page.screenshot({ path: path.join(ARTIFACTS_DIR, 'screenshots', shot) }).then(() => { run.screenshot = `/artifacts/screenshots/${shot}`; }, () => undefined);
  await context.close();
  const finished = new Date();
  run.finishedAt = finished.toISOString();
  run.durationMs = finished.getTime() - started.getTime();
  return run;
}

/* ------------------------------ Shopify ------------------------------ */

interface Variant { id: number; price: number; title: string }
interface CartState { total: number; original: number; discount: number; currency: string; applicable: boolean | null }
interface FetchResult { status: number; json: any; text: string; retryAfter: number | null }

/**
 * One browser session per store, reused for consecutive codes: the store page and
 * product list are loaded once and the product stays in the cart, so each extra
 * code costs a single cart/update.js call. Far fewer requests = polite, and it
 * avoids tripping rate limits. Sessions close after IDLE_MS without use.
 */
interface StoreSession { context: import('playwright').BrowserContext; page: Page; variants: Variant[]; inCart: number | null; timer?: NodeJS.Timeout }
const sessions = new Map<string, StoreSession>();
const IDLE_MS = 90_000;

export async function closeStoreSessions() {
  for (const [id, s] of sessions) { clearTimeout(s.timer); sessions.delete(id); await s.context.close().catch(() => undefined); }
}
function touch(storeId: string, s: StoreSession) {
  clearTimeout(s.timer);
  s.timer = setTimeout(() => { sessions.delete(storeId); s.context.close().catch(() => undefined); }, IDLE_MS);
  s.timer.unref?.();
}

/** Same-origin fetch inside the store page (exactly what the store's own JS does). */
async function shopFetch(page: Page, url: string, body?: unknown): Promise<FetchResult> {
  return page.evaluate(async ([u, b]) => {
    const r = await fetch(u as string, b === undefined ? { headers: { accept: 'application/json' } }
      : { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(b) });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    const ra = Number(r.headers.get('retry-after'));
    return { status: r.status, json, text: text.slice(0, 300), retryAfter: Number.isFinite(ra) && ra > 0 ? ra : null };
  }, [url, body] as const);
}

/** Honour HTTP 429 once: wait what the store asks (max 90 s), then retry. Still limited → BLOCKED. */
async function politeFetch(page: Page, url: string, body?: unknown): Promise<FetchResult> {
  let r = await shopFetch(page, url, body);
  if (r.status === 429) {
    const wait = Math.min(r.retryAfter ?? 30, 90);
    console.log(`   ⏳ ${new URL(page.url()).host} asked us to slow down (429): waiting ${wait}s`);
    await page.waitForTimeout(wait * 1000);
    r = await shopFetch(page, url, body);
  }
  // Still 429: the store limits how fast codes can be tried (anti code-guessing). Retry later, don't push.
  if (r.status === 429) throw new Fail('ERROR', 'RATE_LIMITED', `${url.split('?')[0]} still rate-limited after waiting`);
  if (r.status === 403 || (!r.json && BOT_WALL_RE.test(r.text)))
    throw new Fail('BLOCKED', 'BOT_WALL', `${url.split('?')[0]} HTTP ${r.status}`);
  return r;
}

function cartState(cart: any, code: string): CartState {
  const dc = (cart?.discount_codes ?? []).find((d: any) => String(d.code).toUpperCase() === code.toUpperCase());
  return {
    total: (cart?.total_price ?? 0) / 100,
    original: (cart?.original_total_price ?? cart?.items_subtotal_price ?? 0) / 100,
    discount: (cart?.total_discount ?? 0) / 100,
    currency: cart?.currency ?? '',
    applicable: dc ? Boolean(dc.applicable) : null,
  };
}

async function openSession(store: StoreConfig): Promise<StoreSession> {
  const existing = sessions.get(store.id);
  if (existing && !existing.page.isClosed()) return existing;
  const browser = await getBrowser();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'en-US' });
  const page = await context.newPage();
  page.setDefaultTimeout(NAV_TIMEOUT);
  const session: StoreSession = { context, page, variants: [], inCart: null };
  try {
    const resp = await page.goto(store.baseUrl, { waitUntil: 'domcontentloaded' });
    // Some stores bounce through a login/geo redirect on first visit: let it settle on the store again.
    await page.waitForLoadState('load', { timeout: 15000 }).catch(() => undefined);
    await page.waitForTimeout(2500);
    await guardBotWall(page, resp?.status());

    // Third-party checkouts run their own discount engine: Shopify's cart API cannot judge their codes.
    const html = await page.content();
    const tp = /gokwik|shopflo|fastrr|shiprocket|zecpe|razorpay.{0,20}magic/i.exec(html)?.[0];
    if (tp) throw new Fail('ERROR', 'API_UNSUPPORTED', `Third-party checkout (${tp}) handles discounts: cart API cannot verify codes`);

    const toVariants = (products: any[]): Variant[] => products
      .filter((p: any) => !/gift ?card|warranty|insurance|protection|shipping|sample/i.test(`${p.product_type ?? p.type ?? ''} ${p.title}`))
      .flatMap((p: any) => (p.variants ?? []).filter((v: any) => v.available && Number(v.price) > 0)
        // products.json gives "12.00" (major units); /products/<h>.js gives 1200 (minor units)
        .map((v: any) => ({ id: v.id, price: typeof v.price === 'number' ? v.price / 100 : Number(v.price), title: `${p.title}${v.title && v.title !== 'Default Title' ? ` – ${v.title}` : ''}` })))
      .sort((a: Variant, b: Variant) => a.price - b.price);

    // 1st choice: the public product feed. Fallback: products linked on the home page.
    const feed = await shopFetch(page, '/products.json?limit=250');
    session.variants = feed.status === 200 ? toVariants(feed.json?.products ?? []) : [];
    if (!session.variants.length) {
      const handles = await page.$$eval('a[href*="/products/"]', (as) => [...new Set(as.map((a) => new URL((a as HTMLAnchorElement).href).pathname.split('/products/')[1]?.split(/[/?#]/)[0]).filter(Boolean))].slice(0, 6));
      const found: any[] = [];
      for (const h of handles) {
        const r = await politeFetch(page, `/products/${h}.js`);
        if (r.json) found.push(r.json);
        if (found.length >= 3) break;
      }
      session.variants = toVariants(found);
    }
    if (!session.variants.length) throw new Fail('ERROR', 'NO_PRODUCT', `No purchasable product found (products.json HTTP ${feed.status}, no product links on home page)`);
  } catch (e) {
    await context.close().catch(() => undefined);
    throw e;
  }
  sessions.set(store.id, session);
  return session;
}

async function ensureInCart(s: StoreSession, v: Variant) {
  if (s.inCart === v.id) return;
  await politeFetch(s.page, '/cart/clear.js', {});
  const add = await politeFetch(s.page, '/cart/add.js', { items: [{ id: v.id, quantity: 1 }] });
  if (add.status >= 400) throw new Fail('ERROR', 'NO_PRODUCT', `cart/add.js HTTP ${add.status}: ${add.json?.description ?? add.text}`);
  s.inCart = v.id;
}

async function applyCode(s: StoreSession, v: Variant, code: string): Promise<CartState> {
  await ensureInCart(s, v);
  const upd = await politeFetch(s.page, '/cart/update.js', { discount: code });
  if (!upd.json) throw new Fail('ERROR', 'API_UNSUPPORTED', `cart/update.js returned no JSON (HTTP ${upd.status})`);
  const st = cartState(upd.json, code);
  if (st.applicable === null) throw new Fail('ERROR', 'API_UNSUPPORTED', 'Cart API does not report discount codes on this store');
  return st;
}

export async function runShopifyApiTest(store: StoreConfig, coupon: CouponSeed, attempt = 1): Promise<TestRun> {
  const id = randomUUID();
  const started = new Date();
  const run: TestRun = {
    id, couponId: coupon.id, storeId: store.id, code: coupon.code, attempt, strategy: 'shopify-api',
    status: 'ERROR', durationMs: 0, startedAt: started.toISOString(), finishedAt: '', evidence: {},
  };
  let session: StoreSession | undefined;
  try {
    if (!looksLikeCode(coupon.code)) throw new Fail('ERROR', 'NOT_A_CODE', `"${coupon.code}" is not a coupon code (listing text)`);
    session = await openSession(store);
    const cheap = session.variants[0];
    const pricey = session.variants[session.variants.length - 1];
    let st = await applyCode(session, cheap, coupon.code);
    let product = cheap;
    // Not applicable on the cheapest item: try the most expensive one to detect min-spend / product rules.
    if (!st.applicable && pricey.price > cheap.price * 1.5) {
      const st2 = await applyCode(session, pricey, coupon.code);
      if (st2.applicable) { st = st2; product = pricey; }
    }
    await politeFetch(session.page, '/cart/update.js', { discount: '' }); // remove code before the next one
    Object.assign(run.evidence!, { product: product.title, currency: st.currency, method: 'Shopify cart API' });
    run.totalBefore = st.original || undefined;
    run.totalAfter = st.total || undefined;
    if (st.applicable) {
      const saved = +(st.original - st.total).toFixed(2);
      run.savings = saved > 0 ? saved : undefined;
      run.savingsPct = saved > 0 && st.original ? +((saved / st.original) * 100).toFixed(1) : undefined;
      if (product !== cheap) Object.assign(run, { status: 'CONDITIONAL', reason: 'MIN_SPEND_OR_PRODUCT', message: `Not valid on the cheapest item; applies to "${product.title}" (${product.price})` });
      else Object.assign(run, {
        status: 'VALID', reason: saved > 0 ? 'APPLIED' : 'APPLIES_AT_CHECKOUT',
        message: saved > 0 ? `Shopify applied ${coupon.code}: -${saved} ${st.currency}` : 'Accepted by Shopify; no cart-level saving (likely free shipping or a checkout discount)',
      });
    } else {
      // Control test showed advertised codes (e.g. "new customers only") also report not applicable in the cart,
      // so this is NOT proof the code is dead: report it honestly as inconclusive.
      Object.assign(run, { status: 'UNVERIFIED', reason: 'CART_CHECK_INCONCLUSIVE', message: 'Shopify cart says "not applicable" (cheapest and priciest item). Could be invalid, or limited to new/logged-in customers: confirm at checkout (assisted mode)' });
    }
    touch(store.id, session);
  } catch (err) {
    if (err instanceof Fail) Object.assign(run, { status: err.status, errorType: err.errorType, errorDetail: err.message });
    else Object.assign(run, { status: 'ERROR', errorType: /Timeout/.test(String(err)) ? 'SELECTOR_TIMEOUT' : /net::|ERR_/.test(String(err)) ? 'NAVIGATION' : 'UNKNOWN', errorDetail: String((err as Error).message).split('\n')[0].slice(0, 300) });
    if (session && run.status !== 'ERROR') touch(store.id, session);
    else if (session) { sessions.delete(store.id); await session.context.close().catch(() => undefined); }
  }
  if (session && !session.page.isClosed()) {
    const shot = `${store.id}-${coupon.code.replace(/[^\w-]/g, '_')}-${id.slice(0, 8)}.png`;
    await session.page.screenshot({ path: path.join(ARTIFACTS_DIR, 'screenshots', shot) }).then(() => { run.screenshot = `/artifacts/screenshots/${shot}`; }, () => undefined);
  }
  const finished = new Date();
  run.finishedAt = finished.toISOString();
  run.durationMs = finished.getTime() - started.getTime();
  return run;
}

/* ----------------------------- Link check ----------------------------- */

export function runLinkCheck(store: StoreConfig, coupon: CouponSeed, attempt = 1, fallbackFrom?: string): Promise<TestRun> {
  return withPage(store, coupon, attempt, 'link-check', async (page, run) => {
    run.fallbackFrom = fallbackFrom;
    const url = coupon.affiliateUrl || store.affiliateUrl || store.baseUrl;
    const resp = await page.goto(url, { waitUntil: 'domcontentloaded' }).catch((e) => {
      throw new Fail('ERROR', 'LINK_BROKEN', `Affiliate link failed to load: ${String(e.message).split('\n')[0]}`);
    });
    await page.waitForTimeout(2500); // JS redirects (affiliate networks) and cookie scripts
    await guardBotWall(page, resp?.status());
    const status = resp?.status() ?? 0;
    const landing = page.url();
    const text = await bodyText(page);
    const cookies = await page.context().cookies();
    const refCookie = cookies.find((c) => /ref|aff|partner|utm|discount|coupon|sca_|gfp/i.test(c.name));
    const autoApplied = cookies.find((c) => /discount|coupon/i.test(c.name) && decodeURIComponent(c.value).toUpperCase().includes(coupon.code.toUpperCase()));
    const codeShown = looksLikeCode(coupon.code) && text.toUpperCase().includes(coupon.code.toUpperCase());
    const expectedHost = new URL(store.baseUrl).hostname.replace(/^www\./, '');
    const landedHost = new URL(landing).hostname.replace(/^www\./, '');
    Object.assign(run.evidence!, {
      landingUrl: landing.slice(0, 200), httpStatus: status, landedOnStore: landedHost.endsWith(expectedHost) || expectedHost.endsWith(landedHost),
      referralCookie: refCookie ? `${refCookie.name}=${refCookie.value.slice(0, 40)}` : '', codeShownOnPage: codeShown, codeAutoApplied: Boolean(autoApplied),
    });
    if (status >= 400 || /page not found|404 not found|this page (?:doesn.t|does not) exist/i.test(text.slice(0, 3000)))
      throw new Fail('ERROR', 'LINK_BROKEN', `Affiliate link landed on an error page (HTTP ${status})`);
    if (!looksLikeCode(coupon.code)) {
      Object.assign(run, { status: 'UNVERIFIED', reason: 'NOT_A_CODE', message: `Listing text "${coupon.code}" is not a code; link works` });
      return;
    }
    Object.assign(run, {
      status: 'UNVERIFIED',
      reason: autoApplied ? 'AUTO_APPLIED_BY_LINK' : codeShown ? 'CODE_SHOWN_ON_SITE' : 'LINK_OK',
      message: autoApplied ? `Link stores the code in a cookie (${autoApplied.name}), applied automatically at checkout`
        : codeShown ? 'Link works and the store shows this code on the landing page'
        : `Link works (lands on ${landedHost}); code needs a login or app checkout to verify`,
    });
  });
}
