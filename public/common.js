export const $ = (s, el = document) => el.querySelector(s);
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export async function api(path, opts) {
  const r = await fetch(path, opts);
  if (!r.ok) throw new Error(`${r.status} ${path}`);
  return r.json();
}

export const runTests = (body = {}) =>
  api('/api/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export function ago(iso) {
  if (!iso) return 'never';
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return `${Math.round(s)}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

export const pct = (x, d = 0) => (x === null || x === undefined ? '–' : `${(x * 100).toFixed(d)}%`);
export const ms = (x) => (x === null || x === undefined ? '–' : x >= 1000 ? `${(x / 1000).toFixed(1)}s` : `${x}ms`);

const LABELS = {
  VALID: 'Working', CONDITIONAL: 'Conditions apply', INVALID: 'Not working', UNVERIFIED: 'Link OK · code unverified',
  BLOCKED: 'Blocked', ERROR: 'Test error', UNTESTED: 'Not tested yet',
};
export const statusBadge = (st) => `<span class="badge st-${st ?? 'UNTESTED'}">${LABELS[st ?? 'UNTESTED']}</span>`;
export const runBadge = (st) => `<span class="badge st-${st}">${st}</span>`;

export function money(amount, currency) {
  if (amount === null || amount === undefined) return '–';
  const locale = currency === 'INR' ? 'en-IN' : currency === 'EUR' ? 'de-DE' : 'en-US';
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(amount);
}

export function toast(msg) {
  let t = $('.toast');
  if (!t) { t = document.createElement('div'); t.className = 'toast'; document.body.append(t); }
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove('show'), 1800);
}

/** Poll a render function; shows "updated Xs ago" in the header. */
export function poll(fn, everyMs = 3000) {
  const live = $('.live');
  let last = 0;
  const tick = async () => {
    try { await fn(); last = Date.now(); } catch (e) { console.error(e); }
  };
  tick();
  setInterval(tick, everyMs);
  setInterval(() => { if (live && last) live.textContent = `Live · updated ${Math.round((Date.now() - last) / 1000)}s ago`; }, 1000);
}

export const header = (active) => `
  <header class="top">
    <span class="brand">🏷️ CouponCheck POC</span>
    <nav>
      <a href="/" class="${active === 'coupons' ? 'active' : ''}">Top Stores</a>
      <a href="/ops.html" class="${active === 'ops' ? 'active' : ''}">Playwright Ops</a>
    </nav>
    <span class="live">Connecting…</span>
  </header>`;
