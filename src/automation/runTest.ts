import { chromium, errors, type Browser, type Page } from 'playwright';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { CouponSeed, ErrorType, StoreConfig, TestRun } from '../types.ts';
import { BOT_WALL_RE, classify, parsePrice } from './parse.ts';

export const ARTIFACTS_DIR = path.resolve('artifacts');
const STEP_TIMEOUT = Number(process.env.STEP_TIMEOUT_MS ?? 8000);

/** Watch mode: HEADED=1 shows the browser; SLOW_MO slows every action (ms). */
const HEADED = process.env.HEADED === '1';
const SLOW_MO = Number(process.env.SLOW_MO ?? (HEADED ? 300 : 0));
const RESULT_PAUSE_MS = Number(process.env.RESULT_PAUSE_MS ?? (HEADED ? 1500 : 0));

let browserPromise: Promise<Browser> | null = null;
export function getBrowser(): Promise<Browser> {
  browserPromise ??= chromium.launch({ headless: !HEADED, slowMo: SLOW_MO });
  return browserPromise;
}

/** In watch mode, show a banner on the page saying what the bot is doing. */
async function narrate(page: Page, text: string, tone: 'info' | 'good' | 'bad' = 'info') {
  if (!HEADED) return;
  const bg = tone === 'good' ? '#0a7a1f' : tone === 'bad' ? '#b3261e' : '#1f2937';
  await page.evaluate(([t, b]) => {
    let el = document.getElementById('__bot_banner');
    if (!el) {
      el = document.createElement('div');
      el.id = '__bot_banner';
      el.style.cssText = 'position:fixed;left:16px;bottom:16px;z-index:2147483647;padding:10px 16px;border-radius:10px;color:#fff;font:600 15px system-ui;box-shadow:0 4px 16px #0004;max-width:70vw;pointer-events:none';
      document.body.append(el);
    }
    el.style.background = b;
    el.textContent = '🤖 ' + t;
  }, [text, bg] as const).catch(() => undefined);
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

  // Close newsletter/cookie popups whenever they cover what the bot needs to click.
  for (const popupSel of store.dismissPopups ?? []) {
    const popup = page.locator(popupSel);
    await page.addLocatorHandler(popup, async () => {
      const close = popup.locator('button[aria-label*="close" i], button:has-text("No thanks"), button:has-text("×")').first();
      if (await close.count()) await close.click().catch(() => page.keyboard.press('Escape'));
      else await page.keyboard.press('Escape');
    });
  }

  const base: Omit<TestRun, 'status' | 'durationMs' | 'finishedAt'> = {
    id, couponId: coupon.id, storeId: store.id, code: coupon.code, attempt, startedAt: started.toISOString(),
  };
  let result: TestRun;
  let keepTrace = false;

  try {
    const resp = await page.goto(store.baseUrl + store.productPath, { waitUntil: 'domcontentloaded' });
    await assertNotBlocked(page, resp?.status());
    await narrate(page, `${store.name}: testing code ${coupon.code}. Adding product to cart…`);

    await page.locator(sel.addToCart).first().click();
    await page.waitForLoadState('networkidle');
    if (!new URL(page.url()).pathname.startsWith(sel.cartPath)) {
      const cartResp = await page.goto(store.baseUrl + sel.cartPath, { waitUntil: 'domcontentloaded' });
      await assertNotBlocked(page, cartResp?.status());
    }

    if (sel.goToCheckout) {
      await narrate(page, 'Going to checkout (discount field is there)…');
      await page.locator(sel.goToCheckout).first().click();
      await page.waitForURL(/checkout/, { timeout: STEP_TIMEOUT * 2 });
      await page.waitForLoadState('domcontentloaded');
      await assertNotBlocked(page, undefined);
    }

    const totalBefore = parsePrice(await page.locator(sel.total).first().innerText());
    if (totalBefore === null || totalBefore <= 0) throw Object.assign(new Error('Could not read cart total'), { errorType: 'PRICE_PARSE' });
    await narrate(page, `Cart total before: ${totalBefore}. Applying ${coupon.code}…`);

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
    await narrate(page,
      c.status === 'VALID' ? `✅ ${coupon.code} WORKS: total ${totalBefore} → ${totalAfter} (saved ${savings})`
      : `${c.status === 'CONDITIONAL' ? '⚠️' : '❌'} ${coupon.code} ${c.status} (${c.reason}): ${message}`,
      c.status === 'VALID' ? 'good' : 'bad');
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

  if (result.status === 'BLOCKED' || result.status === 'ERROR')
    await narrate(page, `${result.status}: ${result.errorType}. ${result.status === 'BLOCKED' ? 'Bot wall, not bypassing' : 'Selector not found, site may have changed'}`, 'bad');
  if (RESULT_PAUSE_MS) await page.waitForTimeout(RESULT_PAUSE_MS);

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
