# CouponCheck POC

Playwright opens merchant websites, adds a product to the cart, applies each coupon code, and decides whether it worked by comparing the cart total before and after. Working codes rank to the top of a live dashboard. A second dashboard shows Playwright run statistics.

No database: stores and coupons are static values in [src/data/stores.ts](src/data/stores.ts), and results are kept in memory while the server runs.

## Run it

```bash
export PATH=$HOME/.local/node/bin:$PATH   # Node was installed here for this POC
npm run setup        # first time only: npm install + Playwright Chromium
npm start            # dashboard on http://localhost:3000
```

- **Top Stores:** http://localhost:3000 (stores ranked by working codes), then click a store for its ranked coupons
- **Playwright Ops:** http://localhost:3000/ops.html
- `npm run run-once`: test every coupon once, print results and rankings to the terminal, exit
- `npm run verify`: run the bot on the labelled test dataset and report accuracy (see [TESTING.md](TESTING.md))
- `npm test`: unit tests (price parser, classifier, scoring)
- `HEADED=1 npm start`: watch the browser do the work

| Env var | Default | Meaning |
|---|---|---|
| `PORT` | 3000 | Dashboard port |
| `AUTO_RUN` | 1 | Test all coupons on startup (`0` to disable) |
| `RETEST_MINUTES` | 5 | Re-test everything on this interval (`0` = off) |
| `CONCURRENCY` | 3 | Parallel browser contexts (always max 1 per merchant) |
| `MAX_ATTEMPTS` | 2 | Retries for `ERROR` runs (`BLOCKED` is never retried) |
| `STEP_TIMEOUT_MS` | 8000 | Playwright wait per step |
| `HALF_LIFE_HOURS` | 72 | How fast old test results lose weight in the score |

## Mock merchants

So the POC works end to end without hitting real sites, five mock stores run locally, each on its own port with a different checkout UI:

| Store | Port | Imitates | Shows |
|---|---|---|---|
| ShopWave | 4101 | Shopify (form posts), USD | valid, expired, min-spend, invalid |
| CartNest | 4102 | WooCommerce (AJAX), INR | new-customer-only (conditional) |
| Trendify | 4103 | Custom SPA, hidden promo field, slow API, EUR `129,00 €` | reveal step, latency |
| GuardMart | 4104 | Site behind a bot wall | `BLOCKED`: detected and not bypassed |
| PixelPeak | 4105 | Shopify after a redesign ("Apply" became "Redeem") | `ERROR`: selector drift, retries, trace saved |

## Adding a real merchant

Add a `StoreConfig` (URL, product path, selectors) and its coupons in `src/data/stores.ts`. Most Shopify and WooCommerce stores only need selector changes. Use merchants whose terms allow it. The bot never goes past the cart/checkout coupon step, and never pays.

## How it works

```
queue (per-merchant serial + politeness delay)
  → runCouponTest: product page → add to cart → cart → total before
    → [reveal promo field] → type code → Apply → wait for success/error message
    → total after → classify → screenshot (+ trace on failure)
  → in-memory runs → scoring → /api/* → dashboards (poll every 3s)
```

**Results:** `VALID` (total dropped) · `INVALID` (expired / not recognised) · `CONDITIONAL` (min spend, members, first order) · `BLOCKED` (403 / CAPTCHA) · `ERROR` (timeout, selector, price parse).

**Ranking:** working codes first, then conditional, then untested, then unverifiable, then not working. Within a group, `score = 0.8 × confidence + 0.2 × savings`. Confidence is a Wilson lower bound on a Bayesian success rate in which each result's weight halves every `HALF_LIFE_HOURS`, so codes that worked repeatedly and recently rank highest.

## Layout

```
src/
  data/stores.ts          static stores + coupons
  mock-stores/            local demo merchants
  automation/runTest.ts   Playwright flow (config-driven adapter)
  automation/parse.ts     price parser + result classifier
  engine/queue.ts         in-process job queue (BullMQ later)
  engine/scoring.ts       ranking score
  engine/state.ts         in-memory store + rankings
  engine/stats.ts         ops statistics
  server.ts               Express API + static dashboards
  cli/run-once.ts         one-shot CLI run
public/                   dashboards (vanilla JS + Chart.js)
artifacts/                screenshots + traces (git-ignored)
```

See [PLAN.md](PLAN.md) for the full plan and next phases (database, real merchants, BullMQ, Next.js UI).
# coupon-automation-poc
