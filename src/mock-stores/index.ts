/**
 * Local mock merchants so the POC runs end-to-end without hitting real sites.
 * Each store runs on its own port (= separate origin) and imitates a different
 * checkout UI: Shopify-style form posts, WooCommerce-style AJAX, a custom SPA
 * with a hidden promo field, a bot-walled site, and a "redesigned" site whose
 * selectors no longer match the config.
 */
import express, { type Request, type Response } from 'express';
import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { MOCK_PORTS } from '../data/stores.ts';

type Currency = 'USD' | 'INR' | 'EUR';

interface MockCode {
  type: 'percent' | 'fixed';
  value: number;
  minSpend?: number;
  expired?: boolean;
  conditionMsg?: string;
}

interface Session {
  qty: number;
  code?: string;
  discount: number;
  flash?: { kind: 'ok' | 'err'; text: string };
}

interface MockStoreDef {
  name: string;
  currency: Currency;
  product: { slug: string; name: string; price: number };
  codes: Record<string, MockCode>;
  invalidMsg: (code: string) => string;
  latencyMs?: number;
}

export function formatMoney(amount: number, currency: Currency): string {
  const locale = currency === 'INR' ? 'en-IN' : currency === 'EUR' ? 'de-DE' : 'en-US';
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(amount);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function sessions() {
  const map = new Map<string, Session>();
  return (req: Request, res: Response): Session => {
    const sid = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
    if (sid && map.has(sid)) return map.get(sid)!;
    const id = randomUUID();
    const s: Session = { qty: 0, discount: 0 };
    map.set(id, s);
    res.setHeader('Set-Cookie', `sid=${id}; Path=/; HttpOnly`);
    return s;
  };
}

function applyCode(def: MockStoreDef, s: Session, raw: string): { ok: boolean; text: string } {
  const code = raw.trim().toUpperCase();
  const subtotal = def.product.price * s.qty;
  const rule = def.codes[code];
  if (!code) return { ok: false, text: 'Please enter a code.' };
  if (s.qty === 0) return { ok: false, text: 'Your cart is empty.' };
  if (!rule) return { ok: false, text: def.invalidMsg(raw.trim()) };
  if (rule.expired) return { ok: false, text: 'This discount code has expired.' };
  if (rule.conditionMsg) return { ok: false, text: rule.conditionMsg };
  if (rule.minSpend && subtotal < rule.minSpend)
    return { ok: false, text: `Spend at least ${formatMoney(rule.minSpend, def.currency)} to use this code (minimum order not met).` };
  const discount = rule.type === 'percent' ? +(subtotal * rule.value / 100).toFixed(2) : Math.min(rule.value, subtotal);
  s.code = code;
  s.discount = discount;
  return { ok: true, text: `Discount ${code} applied: -${formatMoney(discount, def.currency)}` };
}

const totals = (def: MockStoreDef, s: Session) => {
  const subtotal = def.product.price * s.qty;
  return { subtotal, total: Math.max(0, subtotal - s.discount) };
};

const page = (title: string, accent: string, body: string) => `<!doctype html>
<html><head><meta charset="utf-8"><title>${title}</title>
<style>
 body{font-family:system-ui,sans-serif;margin:0;background:#fafafa;color:#222}
 header{background:${accent};color:#fff;padding:14px 24px;font-weight:700;font-size:20px}
 main{max-width:640px;margin:32px auto;background:#fff;padding:24px;border-radius:12px;box-shadow:0 1px 4px #0001}
 button{background:${accent};color:#fff;border:0;padding:10px 18px;border-radius:8px;cursor:pointer;font-size:15px}
 input{padding:9px;border:1px solid #ccc;border-radius:8px;font-size:15px}
 .row{display:flex;justify-content:space-between;margin:8px 0}
 .ok{color:#0a7a1f}.err{color:#c62828}
</style></head><body><header>${title}</header><main>${body}</main></body></html>`;

/* ---------- Shopify-style: server-rendered forms (ShopWave, PixelPeak) ---------- */
function shopifyStore(def: MockStoreDef, accent: string, applyLabel = 'Apply') {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  const sess = sessions();
  app.get('/', (_req, res) => res.redirect(`/products/${def.product.slug}`));
  app.get(`/products/${def.product.slug}`, (req, res) => {
    sess(req, res);
    res.send(page(def.name, accent, `
      <h2>${def.product.name}</h2><p>${formatMoney(def.product.price, def.currency)}</p>
      <form method="post" action="/cart/add"><button name="add" type="submit">Add to cart</button></form>`));
  });
  app.post('/cart/add', (req, res) => { sess(req, res).qty += 1; res.redirect('/cart'); });
  app.post('/cart/discount', (req, res) => {
    const s = sess(req, res);
    const r = applyCode(def, s, String(req.body.discount ?? ''));
    s.flash = { kind: r.ok ? 'ok' : 'err', text: r.text };
    res.redirect('/cart');
  });
  app.get('/cart', (req, res) => {
    const s = sess(req, res);
    const t = totals(def, s);
    const flash = s.flash;
    s.flash = undefined;
    res.send(page(`${def.name} · Cart`, accent, `
      <div class="row"><span>${def.product.name} × ${s.qty}</span><span>${formatMoney(t.subtotal, def.currency)}</span></div>
      ${s.discount ? `<div class="row"><span>Discount (${s.code})</span><span>-${formatMoney(s.discount, def.currency)}</span></div>` : ''}
      <form method="post" action="/cart/discount" style="margin:16px 0;display:flex;gap:8px">
        <input name="discount" placeholder="Discount code"><button type="submit">${applyLabel}</button>
      </form>
      ${flash?.kind === 'ok' ? `<div class="discount-applied ok">${flash.text}</div>` : ''}
      ${flash?.kind === 'err' ? `<p class="field__message--error err">${flash.text}</p>` : ''}
      <div class="row"><strong>Total</strong><strong data-total>${formatMoney(t.total, def.currency)}</strong></div>`));
  });
  return app;
}

/* ---------- WooCommerce-style: AJAX coupon (CartNest) ---------- */
function wooStore(def: MockStoreDef, accent: string) {
  const app = express();
  app.use(express.json());
  const sess = sessions();
  app.get('/', (_req, res) => res.redirect(`/product/${def.product.slug}`));
  app.get(`/product/${def.product.slug}`, (req, res) => {
    sess(req, res);
    res.send(page(def.name, accent, `
      <h2>${def.product.name}</h2><p class="price">${formatMoney(def.product.price, def.currency)}</p>
      <button class="single_add_to_cart_button" onclick="fetch('/api/cart/add',{method:'POST'}).then(()=>{document.getElementById('n').hidden=false})">Add to cart</button>
      <div id="n" hidden class="woocommerce-notices">Added. <a class="wc-forward" href="/cart">View cart</a></div>`));
  });
  app.post('/api/cart/add', (req, res) => { sess(req, res).qty += 1; res.json({ ok: true }); });
  app.post('/api/cart/coupon', (req, res) => {
    const s = sess(req, res);
    const r = applyCode(def, s, String(req.body.coupon_code ?? ''));
    res.json({ ...r, total: formatMoney(totals(def, s).total, def.currency) });
  });
  app.get('/cart', (req, res) => {
    const s = sess(req, res);
    const t = totals(def, s);
    res.send(page(`${def.name} · Cart`, accent, `
      <div id="notices"></div>
      <div class="row"><span>${def.product.name} × ${s.qty}</span><span>${formatMoney(t.subtotal, def.currency)}</span></div>
      <div style="margin:16px 0;display:flex;gap:8px">
        <input id="coupon_code" placeholder="Coupon code"><button name="apply_coupon" id="apply">Apply coupon</button>
      </div>
      <div class="row order-total"><strong>Total</strong><strong class="amount">${formatMoney(t.total, def.currency)}</strong></div>
      <script>
        document.getElementById('apply').onclick = async () => {
          const r = await fetch('/api/cart/coupon',{method:'POST',headers:{'content-type':'application/json'},
            body: JSON.stringify({coupon_code: document.getElementById('coupon_code').value})}).then(r=>r.json());
          document.querySelector('.order-total .amount').textContent = r.total;
          document.getElementById('notices').innerHTML = r.ok
            ? '<div class="woocommerce-message ok"></div>' : '<ul class="woocommerce-error err"><li></li></ul>';
          (document.querySelector('.woocommerce-message') || document.querySelector('.woocommerce-error li')).textContent = r.text;
        };
      </script>`));
  });
  return app;
}

/* ---------- Custom SPA: hidden promo field + slow API (Trendify) ---------- */
function customStore(def: MockStoreDef, accent: string) {
  const app = express();
  app.use(express.json());
  const sess = sessions();
  app.get('/', (_req, res) => res.redirect(`/p/${def.product.slug}`));
  app.get(`/p/${def.product.slug}`, (req, res) => {
    sess(req, res);
    res.send(page(def.name, accent, `
      <h2>${def.product.name}</h2><p>${formatMoney(def.product.price, def.currency)}</p>
      <button data-testid="add-to-bag" onclick="fetch('/api/bag',{method:'POST'}).then(()=>location.href='/bag')">Add to bag</button>`));
  });
  app.post('/api/bag', async (req, res) => { await sleep(def.latencyMs ?? 0); sess(req, res).qty += 1; res.json({ ok: true }); });
  app.post('/api/promo', async (req, res) => {
    await sleep(def.latencyMs ?? 0);
    const s = sess(req, res);
    const r = applyCode(def, s, String(req.body.code ?? ''));
    res.json({ ...r, total: formatMoney(totals(def, s).total, def.currency) });
  });
  app.get('/bag', (req, res) => {
    const s = sess(req, res);
    const t = totals(def, s);
    res.send(page(`${def.name} · Bag`, accent, `
      <div class="row"><span>${def.product.name} × ${s.qty}</span><span>${formatMoney(t.subtotal, def.currency)}</span></div>
      <a href="#" id="promo-toggle" onclick="document.getElementById('promo').hidden=false;this.hidden=true;return false">Have a promo code?</a>
      <div id="promo" hidden style="margin:16px 0;display:flex;gap:8px">
        <input data-testid="promo-input" placeholder="Promo code"><button data-testid="promo-apply">Redeem</button>
      </div>
      <p data-testid="promo-feedback" hidden></p>
      <div class="row"><strong>Grand total</strong><strong id="grand-total">${formatMoney(t.total, def.currency)}</strong></div>
      <script>
        document.querySelector('[data-testid=promo-apply]').onclick = async () => {
          const code = document.querySelector('[data-testid=promo-input]').value;
          const r = await fetch('/api/promo',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code})}).then(r=>r.json());
          const fb = document.querySelector('[data-testid=promo-feedback]');
          fb.hidden = false; fb.className = r.ok ? 'success ok' : 'error err'; fb.textContent = r.text;
          document.getElementById('grand-total').textContent = r.total;
        };
      </script>`));
  });
  return app;
}

/* ---------- Bot-walled store (GuardMart) ----------
 * Every page is behind a "verify you are human" wall until a person clicks the
 * button (sets a cookie). Behind the wall is a normal Shopify-style shop.
 * Plain automated runs see BLOCKED; assisted runs continue after the human click. */
function botWallStore(def: MockStoreDef, accent: string) {
  const app = express();
  app.post('/__verify', express.urlencoded({ extended: false }), (req, res) => {
    res.setHeader('Set-Cookie', 'human=1; Path=/; HttpOnly');
    res.redirect(String(req.body.back || '/'));
  });
  app.use((req, res, next) => {
    if (/(?:^|;\s*)human=1/.test(req.headers.cookie ?? '')) return next();
    res.status(403).send(page('GuardMart', accent, `
      <h2>Checking your browser…</h2><p>Please verify you are human to continue.</p>
      <form method="post" action="/__verify"><input type="hidden" name="back" value="${req.originalUrl}">
        <button id="human-check" type="submit">☐ I'm human</button></form>`));
  });
  app.use(shopifyStore(def, accent));
  return app;
}

const STORE_DEFS = {
  shopwave: {
    name: 'ShopWave Apparel', currency: 'USD' as Currency,
    product: { slug: 'classic-hoodie', name: 'Classic Hoodie', price: 60 },
    codes: {
      SAVE10: { type: 'percent', value: 10 },
      WELCOME15: { type: 'percent', value: 15 },
      FLAT5: { type: 'fixed', value: 5 },
      SUMMER20: { type: 'percent', value: 20, expired: true },
      BIGSPEND50: { type: 'fixed', value: 50, minSpend: 150 },
    },
    invalidMsg: () => 'Enter a valid discount code',
  },
  cartnest: {
    name: 'CartNest Home', currency: 'INR' as Currency,
    product: { slug: 'ceramic-mug-set', name: 'Ceramic Mug Set (4)', price: 1499 },
    codes: {
      NEST20: { type: 'percent', value: 20 },
      FLAT200: { type: 'fixed', value: 200 },
      DIWALI30: { type: 'percent', value: 30, expired: true },
      FIRSTBUY: { type: 'percent', value: 25, conditionMsg: 'This coupon is only valid for new customers on their first order.' },
    },
    invalidMsg: (c: string) => `Coupon "${c.toLowerCase()}" does not exist!`,
  },
  trendify: {
    name: 'Trendify Sneakers', currency: 'EUR' as Currency,
    product: { slug: 'street-runner', name: 'Street Runner', price: 129 },
    codes: {
      TREND25: { type: 'percent', value: 25 },
      STYLE10: { type: 'percent', value: 10 },
      VIP40: { type: 'percent', value: 40, conditionMsg: 'This code is only valid for VIP members.' },
      OLD2023: { type: 'percent', value: 15, expired: true },
    },
    invalidMsg: () => "Sorry, this promo code isn't valid.",
    latencyMs: 1200,
  },
  guardmart: {
    name: 'GuardMart Electronics', currency: 'USD' as Currency,
    product: { slug: 'wireless-earbuds', name: 'Wireless Earbuds', price: 80 },
    codes: { GUARD10: { type: 'percent', value: 10 }, GUARD20: { type: 'percent', value: 20, expired: true } },
    invalidMsg: () => 'Enter a valid discount code',
  },
  pixelpeak: {
    name: 'PixelPeak Gadgets', currency: 'USD' as Currency,
    product: { slug: 'phone-stand', name: 'Aluminium Phone Stand', price: 25 },
    codes: { PEAK15: { type: 'percent', value: 15 } },
    invalidMsg: () => 'Enter a valid discount code',
  },
} satisfies Record<string, MockStoreDef>;

export async function startMockStores(): Promise<() => Promise<void>> {
  const apps: [number, express.Express][] = [
    [MOCK_PORTS.shopwave, shopifyStore(STORE_DEFS.shopwave, '#1f6feb')],
    [MOCK_PORTS.cartnest, wooStore(STORE_DEFS.cartnest, '#7f54b3')],
    [MOCK_PORTS.trendify, customStore(STORE_DEFS.trendify, '#111111')],
    [MOCK_PORTS.guardmart, botWallStore(STORE_DEFS.guardmart, '#b71c1c')],
    [MOCK_PORTS.pixelpeak, shopifyStore(STORE_DEFS.pixelpeak, '#00897b', 'Redeem')],
  ];
  const started = await Promise.all(
    apps.map(([port, app]) => new Promise<Server | null>((resolve, reject) => {
      const s = app.listen(port, () => resolve(s));
      s.on('error', (err: NodeJS.ErrnoException) => {
        // Already served by another process (e.g. `npm start` running): reuse it.
        if (err.code === 'EADDRINUSE') resolve(null); else reject(err);
      });
    })),
  );
  const servers = started.filter((s): s is Server => s !== null);
  if (servers.length < apps.length) console.log(`[mock-stores] ${apps.length - servers.length} port(s) already in use, reusing the running mock stores`);
  return async () => { await Promise.all(servers.map((s) => new Promise((r) => s.close(r)))); };
}
