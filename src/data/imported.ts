/**
 * Loads stores/codes imported from slashcouponcode.com (npm run import:scc).
 * Static JSON, no database. Missing file = no imported stores.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { CouponSeed, StoreConfig, Strategy } from '../types.ts';

const FILE = path.resolve('data/imported/slashcouponcode-top.json');

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

export function loadImported(): { stores: StoreConfig[]; coupons: CouponSeed[] } {
  if (!existsSync(FILE)) return { stores: [], coupons: [] };
  const data = JSON.parse(readFileSync(FILE, 'utf8'));
  const stores: StoreConfig[] = [];
  const coupons: CouponSeed[] = [];
  for (const s of data.stores ?? []) {
    const d = s.detection ?? {};
    const id = `scc-${slug(s.name)}`;
    const strategy: Strategy = d.strategy === 'shopify-api' ? 'shopify-api' : 'link-check';
    const baseUrl = d.origin && d.platform !== 'unreachable' ? d.origin : s.storeUrl.replace(/\/$/, '');
    stores.push({
      id,
      name: s.name,
      domain: new URL(baseUrl).hostname.replace(/^www\./, ''),
      baseUrl,
      platform: d.platform === 'shopify' ? 'shopify' : d.platform === 'woocommerce' ? 'woocommerce' : 'custom',
      category: s.popular ? 'Popular' : 'Imported',
      currency: d.currency ?? 'USD',
      productPath: '/',
      strategy,
      affiliateUrl: s.affiliateUrl,
      source: 'slashcouponcode.com',
      // Shopify limits how fast codes may be tried per visitor: space codes out on the same store.
      minDelayMs: strategy === 'shopify-api' ? Number(process.env.SHOPIFY_DELAY_MS ?? 45000) : 3000,
      enabled: true,
      manualOnly: true,
      note: `${strategy === 'shopify-api' ? 'Shopify cart API test' : 'Link check'} · ${d.platform ?? '?'}${d.note ? ` · ${d.note}` : ''}`,
    });
    for (const c of s.codes) {
      coupons.push({
        id: `${id}-${c.sourceId}`, storeId: id, code: c.code.replace(/&amp;/g, '&'), description: c.title,
        source: 'slashcouponcode', affiliateUrl: c.affiliateUrl, sourceLink: c.sourceLink, uses: c.uses,
      });
    }
  }
  return { stores, coupons };
}
