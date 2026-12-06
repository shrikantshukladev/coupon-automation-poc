import { chromium, errors, type Browser, type Page } from 'playwright';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { CouponSeed, ErrorType, StoreConfig, TestRun } from '../types.ts';
import { BOT_WALL_RE, classify, parsePrice } from './parse.ts';

export const ARTIFACTS_DIR = path.resolve('artifacts');
const STEP_TIMEOUT = Number(process.env.STEP_TIMEOUT_MS ?? 8000);

let browserPromise: Promise<Browser> | null = null;
export function getBrowser(): Promise<Browser> {
  browserPromise ??= chromium.launch({ headless: process.env.HEADED !== '1' });
  return browserPromise;
}
export async function closeBrowser() {
  if (browserPromise) (await browserPromise).close();
  browserPromise = null;
}

class BlockedError extends Error {}

async function assertNotBlocked(page: Page, status: number | undefined) {
  if (status === 403 || status === 429) throw new BlockedError(`HTTP ${status}`);
  const text = (await page.locator('body').innerText({ timeout: STEP_TIMEOUT }).catch(() => '')) ?? '';
  if (BOT_WALL_RE.test(text)) throw new BlockedError('Bot wall / CAPTCHA detected');
}

/**
 * Generic config-driven coupon test:
 * product page → add to cart → cart → read total → apply code → read result.
 * Never proceeds to payment.
 */
export async function runCouponTest(store: StoreConfig, coupon: CouponSeed, attempt = 1): Promise<TestRun> {
  const id = randomUUID();
  const started = new Date();
  const sel = store.selectors;
  const browser = await getBrowser();
  // Fresh, isolated context per test: no cookies/cart leak between codes.
  const context = await browser.newContext({ viewport: { width: 1100, height: 800 } });
  await context.tracing.start({ screenshots: true, snapshots: true });
  const page = await context.newPage();
  page.setDefaultTimeout(STEP_TIMEOUT);

  const base: Omit<TestRun, 'status' | 'durationMs' | 'finishedAt'> = {
    id, couponId: coupon.id, storeId: store.id, code: coupon.code, attempt, startedAt: started.toISOString(),
  };
  let result: TestRun;
  let keepTrace = false;

  try {
    const resp = await page.goto(store.baseUrl + store.productPath, { waitUntil: 'domcontentloaded' });
    await assertNotBlocked(page, resp?.status());

    await page.locator(sel.addToCart).first().click();
    await page.waitForLoadState('networkidle');
    if (!new URL(page.url()).pathname.startsWith(sel.cartPath)) {
      const cartResp = await page.goto(store.baseUrl + sel.cartPath, { waitUntil: 'domcontentloaded' });
      await assertNotBlocked(page, cartResp?.status());
    }

    const totalBefore = parsePrice(await page.locator(sel.total).first().innerText());
    if (totalBefore === null || totalBefore <= 0) throw Object.assign(new Error('Could not read cart total'), { errorType: 'PRICE_PARSE' });

    if (sel.revealCoupon) await page.locator(sel.revealCoupon).first().click();
    await page.locator(sel.couponInput).first().fill(coupon.code);
    await page.locator(sel.applyButton).first().click();

    // Wait for either feedback element (works for full reloads and AJAX alike).
    const feedback = page.locator(`${sel.successMsg}, ${sel.errorMsg}`).first();
    await feedback.waitFor({ state: 'visible' });
    const successShown = await page.locator(sel.successMsg).first().isVisible();
    const message = (await feedback.innerText()).trim();
    const totalAfter = parsePrice(await page.locator(sel.total).first().innerText());

    const c = classify({ totalBefore, totalAfter, successShown, message });
    const savings = c.status === 'VALID' && totalAfter !== null ? +(totalBefore - totalAfter).toFixed(2) : undefined;
    result = {
      ...base,
      status: c.status,
      reason: c.reason,
      message,
      totalBefore,
      totalAfter: totalAfter ?? undefined,
      savings,
      savingsPct: savings !== undefined ? +((savings / totalBefore) * 100).toFixed(1) : undefined,
      durationMs: 0,
      finishedAt: '',
    };
  } catch (err) {
    keepTrace = true;
    if (err instanceof BlockedError) {
      result = { ...base, status: 'BLOCKED', errorType: 'BOT_WALL', errorDetail: err.message, durationMs: 0, finishedAt: '' };
    } else {
      const e = err as Error & { errorType?: ErrorType };
      const errorType: ErrorType =
        e.errorType ?? (err instanceof errors.TimeoutError ? 'SELECTOR_TIMEOUT' : /net::|ERR_/.test(e.message) ? 'NAVIGATION' : 'UNKNOWN');
      result = { ...base, status: 'ERROR', errorType, errorDetail: e.message.split('\n')[0].slice(0, 300), durationMs: 0, finishedAt: '' };
    }
  }

  const shotName = `${store.id}-${coupon.code}-${id.slice(0, 8)}.png`;
  await page.screenshot({ path: path.join(ARTIFACTS_DIR, 'screenshots', shotName), fullPage: true }).then(
    () => { result.screenshot = `/artifacts/screenshots/${shotName}`; },
    () => undefined,
  );
  if (keepTrace) {
    const traceName = `${store.id}-${coupon.code}-${id.slice(0, 8)}.zip`;
    await context.tracing.stop({ path: path.join(ARTIFACTS_DIR, 'traces', traceName) });
    result.trace = `/artifacts/traces/${traceName}`;
  } else {
    await context.tracing.stop();
  }
  await context.close();

  const finished = new Date();
  result.finishedAt = finished.toISOString();
  result.durationMs = finished.getTime() - started.getTime();
  return result;
}
