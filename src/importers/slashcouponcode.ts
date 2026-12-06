/**
 * Import the top N stores (with their active coupon codes and affiliate links)
 * from slashcouponcode.com via its public WordPress REST API, then detect each
 * store's platform so the right test strategy can be chosen.
 *
 *   npm run import:scc               # top 100
 *   npm run import:scc -- --limit 20
 *
 * Output: data/imported/slashcouponcode-top.json
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { detectPlatform, type Detection } from './detect.ts';

const API = 'https://slashcouponcode.com/wp-json/wp/v2/coupons';
const LIMIT = Number(process.argv.find((a, i, all) => all[i - 1] === '--limit') ?? 100);
const OUT = path.resolve('data/imported/slashcouponcode-top.json');
const TODAY = new Date().toISOString().slice(0, 10);

export interface ImportedCode {
  sourceId: number;
  code: string;
  title: string;
  affiliateUrl: string;
  sourceLink: string;
  uses: number;
  validTill: string;
}
export interface ImportedStore {
  sourceId: number;
  name: string;
  storeUrl: string;
  affiliateUrl: string;
  popular: boolean;
  uses: number;
  codes: ImportedCode[];
  deals: number;
  detection?: Detection;
}

const decode = (s: string) =>
  s.replace(/&#0?38;|&amp;/g, '&').replace(/&#8217;/g, '’').replace(/&#8211;/g, '–').replace(/&quot;/g, '"').replace(/&#039;/g, "'");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fetchAllCoupons(): Promise<any[]> {
  const all: any[] = [];
  for (let page = 1; ; page++) {
    const url = `${API}?per_page=100&page=${page}&_fields=id,link,title,stores,cmd_stores,cmd_meta`;
    const res = await fetch(url);
    if (res.status === 400) break; // past the last page
    if (!res.ok) throw new Error(`${res.status} ${url}`);
    const batch = (await res.json()) as any[];
    all.push(...batch);
    process.stdout.write(`\rDownloaded ${all.length} coupons`);
    if (batch.length < 100) break;
    await sleep(400); // be gentle with our own server
  }
  console.log();
  return all;
}

/** A store URL that points back at slashcouponcode.com is useless: fall back to the affiliate link's host. */
function realStoreUrl(storeUrl: string, aff: string): string {
  const bad = (u: string) => !/^https?:\/\//.test(u) || /slashcouponcode\.com/.test(u);
  if (!bad(storeUrl)) return storeUrl;
  if (!bad(aff)) return new URL(aff).origin + '/';
  return storeUrl;
}

export function groupTopStores(coupons: any[], limit: number): ImportedStore[] {
  const stores = new Map<number, ImportedStore>();
  for (const c of coupons) {
    const st = c.cmd_stores;
    const m = c.cmd_meta ?? {};
    if (!st || typeof st !== 'object' || !st.id) continue;
    const o = st.options ?? {};
    let s = stores.get(st.id);
    if (!s) {
      s = {
        sourceId: st.id, name: decode(st.name), popular: o.popular === 'yes',
        storeUrl: realStoreUrl(o.store_url ?? '', o.store_aff_url ?? ''), affiliateUrl: o.store_aff_url || o.store_url || '',
        uses: 0, codes: [], deals: 0,
      };
      stores.set(st.id, s);
    }
    const code = String(m.cmd_code ?? '').trim();
    const isCode = (m.cmd_type === 'code' || m.cmd_type === 'coupon') && code;
    const expired = m.cmd_valid_till && m.cmd_valid_till < TODAY;
    if (!isCode) { s.deals++; continue; }
    if (expired) continue;
    if (s.codes.some((x) => x.code.toUpperCase() === code.toUpperCase())) continue; // duplicate code
    const uses = Number(m.scc_uses_total ?? 0);
    s.codes.push({
      sourceId: c.id, code, title: decode(c.title?.rendered ?? ''), affiliateUrl: m.cmd_url || s.affiliateUrl,
      sourceLink: c.link, uses, validTill: m.cmd_valid_till ?? '',
    });
    s.uses += uses;
  }
  return [...stores.values()]
    .filter((s) => s.codes.length)
    .sort((a, b) => Number(b.popular) - Number(a.popular) || b.uses - a.uses || b.codes.length - a.codes.length)
    .slice(0, limit);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const coupons = await fetchAllCoupons();
  const top = groupTopStores(coupons, LIMIT);
  console.log(`Top ${top.length} stores · ${top.reduce((a, s) => a + s.codes.length, 0)} active codes. Detecting platforms…`);

  // Detect platforms, 6 stores at a time (one or two light requests per store).
  let done = 0;
  const queue = [...top];
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let s = queue.shift(); s; s = queue.shift()) {
      s.detection = await detectPlatform(s.storeUrl);
      process.stdout.write(`\rDetected ${++done}/${top.length}`);
    }
  }));
  console.log();

  const by = (k: keyof Detection) => top.reduce<Record<string, number>>((acc, s) => { const v = String(s.detection?.[k]); acc[v] = (acc[v] ?? 0) + 1; return acc; }, {});
  console.log('Platforms:', by('platform'));
  console.log('Strategy: ', by('strategy'));

  await mkdir(path.dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify({ source: 'slashcouponcode.com', importedAt: new Date().toISOString(), stores: top }, null, 1));
  console.log(`Saved ${path.relative(process.cwd(), OUT)}`);
}
