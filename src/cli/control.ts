/** Control test: verify the Shopify method on a store with a publicly advertised code. */
import { runShopifyApiTest } from '../automation/realStore.ts';
import { closeBrowser } from '../automation/runTest.ts';
import { getStore } from '../engine/state.ts';

const [storeId, ...codes] = process.argv.slice(2);
const store = getStore(storeId);
if (!store) throw new Error(`unknown store ${storeId}`);
for (const [i, code] of codes.entries()) {
  if (i) await new Promise((r) => setTimeout(r, 60_000)); // space codes a full minute apart
  const r = await runShopifyApiTest(store, { id: `control-${code}`, storeId, code, description: 'control', source: 'manual' });
  console.log(code.padEnd(16), r.status.padEnd(11), r.reason ?? r.errorType ?? '', '|', r.message ?? r.errorDetail ?? '', '|', r.totalBefore, '→', r.totalAfter, r.evidence?.currency ?? '', '|', r.evidence?.product ?? '');
}
await closeBrowser();
