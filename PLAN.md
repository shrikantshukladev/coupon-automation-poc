# Coupon Verification Automation: POC Plan

**Status:** Draft, waiting for review. Implementation starts after sign-off.
**Date:** 2026-12-06

---

## 1. Goal

Build an application that:

1. Opens merchant websites automatically with **Playwright**.
2. Adds a product to the cart, applies a coupon code and checks whether it works (did the total drop, and by how much).
3. **Ranks** coupons: codes that work and were checked recently go to the top.
4. Shows a **public-style dashboard** of stores and coupons in ranked order.
5. Shows an **operations dashboard** with Playwright run statistics (runs, pass/fail, errors, duration, per-merchant health).

---

## 2. Reference research

The live sites (simplycodes.com, tenereteam.com, wethrift.com) all returned **HTTP 403 to automated fetches**. This is an early sign of the main POC risk: merchant sites will push back on bots too (see §9). The findings below come from the companies' own published material and from public reviews.

| | SimplyCodes | Wethrift | Tenereteam |
|---|---|---|---|
| How codes are verified | Real shoppers test codes on merchant sites. A code needs several confirmations to be marked "verified". AI checks plus regular re-tests. | Checkout results plus shopper feedback, turned into a "chance this code works". | No published method. |
| Ranking signal | Success rate, how recent the check is, and whether it is verified. They publish a ranking explainer. | Probability of working. **Recent results count more**, so old successes fade. Says so when no code looks good. | Labels such as "verified" and usage counts. Method unknown. |
| Published stats | Says it publishes a success rate. Its figures disagree: 95% (marketing) vs **81.5% from automated testing across 33k merchants (Mar 2026)**. | No published rate. | ~30k retailers (third-party listing). |
| Notes | Browser extension plus app. Community of shoppers who test codes. | Stopped accepting user-submitted codes (2024–25). | Mixed Trustpilot reviews. |

**What we take from this:**
- Rank by **evidence**: a success rate weighted by how recent each result is, not a "verified" flag that never expires.
- Show **when the code was last tested** and **how many times**, and store proof (a screenshot).
- Be honest when no code works. That builds trust.
- Expect real success rates around 70–85%, even for the best players.

---

## 3. POC scope

| In scope | Out of scope (later phases) |
|---|---|
| 5–8 merchants (mix of Shopify, WooCommerce and 1–2 custom sites) | Hundreds of merchants |
| ~50–100 coupon codes, entered by hand or from CSV | Scraping codes from other sites |
| Apply the coupon in the cart or checkout, read the result, **stop before payment** | Placing orders or entering payment details |
| Scoring and ranking engine | User accounts, browser extension |
| Ranked store and coupon dashboard plus an ops stats dashboard | Affiliate monetisation, SEO pages |
| Runs on a single machine | Distributed workers or cloud scaling |

**Hard rule: the bot never submits payment or places an order.**

---

## 4. Architecture

```
┌──────────────┐    ┌──────────────┐    ┌───────────────────────┐
│ Admin / CSV  │───▶│  API (Next.js│───▶│  Job Queue (BullMQ +   │
│ add stores & │    │  route hdlrs)│    │  Redis) or in-proc POC │
│ coupons      │    └──────┬───────┘    └──────────┬────────────┘
└──────────────┘           │                       │
                           ▼                       ▼
                    ┌─────────────┐      ┌────────────────────────┐
                    │ PostgreSQL  │◀─────│ Playwright Worker      │
                    │ (Prisma)    │      │  • Merchant adapters   │
                    └──────┬──────┘      │  • Verify engine       │
                           │             │  • Screenshot / trace  │
                           ▼             └────────────────────────┘
                    ┌─────────────┐
                    │ Scoring job │  (recompute rank after each run)
                    └──────┬──────┘
                           ▼
              ┌────────────────────────────┐
              │ Dashboard (Next.js)        │
              │  • Ranked stores/coupons   │
              │  • Playwright ops stats    │
              └────────────────────────────┘
```

### Tech stack

| Layer | Choice | Why |
|---|---|---|
| Language | TypeScript (Node 20+) | One language for the worker, the API and the UI. Playwright's best-supported SDK. |
| Browser automation | **Playwright** (Chromium) | Traces, screenshots, auto-waits, parallel contexts |
| Queue | BullMQ + Redis (POC fallback: `p-queue` in-process) | Retries, concurrency limits, rate limiting per merchant |
| DB | PostgreSQL + Prisma (SQLite is fine for day 1) | Relational data, easy aggregate queries for stats |
| Dashboard | Next.js 15 + Tailwind + shadcn/ui + Recharts | Fast to build, with SSR for public pages |
| Artifacts | Local `/artifacts` folder (S3 later) | Screenshots and Playwright traces as evidence |
| Scheduler | `node-cron` / BullMQ repeatable jobs | Re-test codes on a schedule |

---

## 5. Verification workflow (core of the POC)

```
 ┌─────────┐   ┌──────────────┐   ┌──────────────┐   ┌───────────────┐
 │ Job:    │──▶│ Open product │──▶│ Add to cart  │──▶│ Go to cart /  │
 │ store + │   │ URL (config) │   │              │   │ checkout page │
 │ code    │   └──────────────┘   └──────────────┘   └───────┬───────┘
 └─────────┘                                                 │
        ┌────────────────────────────────────────────────────┘
        ▼
 ┌──────────────┐   ┌──────────────┐   ┌──────────────┐   ┌──────────────┐
 │ Read BEFORE  │──▶│ Type code,   │──▶│ Wait for     │──▶│ Read AFTER   │
 │ total        │   │ click Apply  │   │ response/msg │   │ total + msg  │
 └──────────────┘   └──────────────┘   └──────────────┘   └──────┬───────┘
                                                                 ▼
                                   ┌──────────────────────────────────────┐
                                   │ Decide result:                        │
                                   │  VALID    total dropped / success msg │
                                   │  INVALID  error msg / no change       │
                                   │  CONDITIONAL  "min spend", "new users"│
                                   │  BLOCKED  captcha / 403 / bot wall    │
                                   │  ERROR    selector/timeout/crash      │
                                   └──────────────────┬───────────────────┘
                                                      ▼
                          Save TestRun (+ screenshot, trace, duration, savings)
                                                      ▼
                                   Recompute coupon score → dashboard
```

### Merchant adapters

Generic flows plus per-store config, so most stores need **config only, not code**:

```ts
// adapters/config/example-store.json
{
  "storeId": "example-store",
  "platform": "shopify",            // shopify | woocommerce | custom
  "productUrl": "https://example.com/products/cheap-item",
  "selectors": {
    "addToCart": "button[name=add]",
    "cartUrl": "/cart",
    "couponInput": "input[name=discount]",
    "applyButton": "button:has-text('Apply')",
    "total": "[data-checkout-payment-due-target]",
    "successMsg": ".discount-applied",
    "errorMsg": ".field__message--error"
  },
  "rateLimit": { "maxPerHour": 20, "minDelayMs": 15000 }
}
```

- **ShopifyAdapter / WooCommerceAdapter:** shared logic for the two most common platforms. This covers a large share of small and mid-size stores.
- **CustomAdapter:** a TypeScript class for stores with unusual flows.
- Message classifier: keyword rules first (`"expired"`, `"minimum"`, `"not valid"`, `"applied"`). An LLM fallback for unclear messages can come later.

### Run rules
- One fresh browser context per test, so no state leaks between codes.
- Rate limits and delays per merchant, with **max 1 concurrent job per merchant**.
- Retry `ERROR` up to 2 times. **Never retry `BLOCKED`**: mark the merchant "needs manual" instead.
- Always save a screenshot. Save a Playwright trace on failure.

---

## 6. Ranking and scoring

Each test result counts less as it ages (Wethrift-style recency). Score each code:

```
weight_i      = 0.5 ^ (age_days_i / HALF_LIFE)        // HALF_LIFE = 3 days
successes     = Σ weight_i  for VALID runs
failures      = Σ weight_i  for INVALID runs           // ERROR/BLOCKED ignored
p_work        = (successes + 1) / (successes + failures + 2)   // Bayesian prior
confidence    = Wilson lower bound on p_work
score         = confidence × 0.8 + normalized_savings × 0.2
```

**Coupon order on a store page:**
1. VALID in the last 24h, sorted by `score` (savings breaks ties)
2. CONDITIONAL (shown with its condition text)
3. Not yet tested
4. INVALID/expired (collapsed, or hidden after N failures)

**Store ranking (home page):** number of currently working codes, best savings % and store success rate.

**Badges:** `Verified today`, `Worked 3× this week`, `Saves ~₹250 / $12`, `Last tested 2h ago`.

---

## 7. Data model (Prisma sketch)

```prisma
model Store {
  id          String   @id
  name        String
  domain      String   @unique
  platform    String            // shopify | woocommerce | custom
  config      Json              // adapter selectors etc.
  status      String   @default("active") // active | blocked | paused
  coupons     Coupon[]
  runs        TestRun[]
}

model Coupon {
  id           String   @id @default(cuid())
  storeId      String
  code         String
  description  String?
  source       String?           // manual | csv | partner
  score        Float    @default(0)
  pWork        Float    @default(0.5)
  lastStatus   String?           // VALID | INVALID | CONDITIONAL ...
  lastTestedAt DateTime?
  lastSavings  Decimal?
  runs         TestRun[]
  store        Store    @relation(fields: [storeId], references: [id])
  @@unique([storeId, code])
}

model TestRun {
  id            String   @id @default(cuid())
  couponId      String
  storeId       String
  status        String            // VALID | INVALID | CONDITIONAL | BLOCKED | ERROR
  totalBefore   Decimal?
  totalAfter    Decimal?
  savings       Decimal?
  message       String?           // raw site message
  errorType     String?           // TIMEOUT | SELECTOR | CAPTCHA | HTTP_403 ...
  durationMs    Int
  screenshotUrl String?
  traceUrl      String?
  startedAt     DateTime
  finishedAt    DateTime
}
```

---

## 8. Dashboards

### 8a. Ranked coupon dashboard (public-style)
- **Home:** store cards ranked by working codes and best savings, plus search.
- **Store page:** coupon list in ranked order, each with code (copy button), status badge, savings, success %, last tested time, test count, and a "view proof" screenshot link.
- **Store stats header:** total codes, working now, avg savings, success rate over the last 7 days.

### 8b. Playwright operations dashboard (internal)
| Widget | Metric |
|---|---|
| KPI tiles | Runs today · success % · avg duration · active merchants · blocked merchants |
| Line chart | Runs per hour/day, stacked by status |
| Bar chart | Failure reasons (TIMEOUT, SELECTOR, CAPTCHA, 403…) |
| Table | Per-merchant health: last run, pass %, avg duration, status, last error |
| Run log | Live list of recent runs with screenshot and trace viewer link |
| Queue | Pending / active / failed jobs (Bull Board) |
| Button | "Re-test now" per coupon or store |

---

## 9. Risks and constraints (please review)

| Risk | Impact | Mitigation |
|---|---|---|
| **Bot protection** (Cloudflare, Akamai, CAPTCHA). The reference sites already 403 us. | High: some merchants can't be tested automatically | Mark the store `BLOCKED`, **do not bypass CAPTCHAs or use stealth/evasion tooling**. Fall back to manual or community testing (the SimplyCodes model) or merchant/affiliate APIs. |
| Merchant Terms of Service | Legal | Low request rates. Respect robots.txt. Prefer merchants you have an affiliate or partner relationship with. Get legal review before going public. |
| Selectors break when sites change | Medium | Config-driven adapters, `SELECTOR` errors shown per merchant, alert when a merchant's pass % suddenly drops |
| Coupon conditions (min cart value, first order, region) | False "invalid" | `CONDITIONAL` status, a product/cart value per store, message classifier |
| Login-only coupons | Can't test | Out of scope for POC. Flag as "untestable". |
| Pricing/currency/locale | Wrong savings | Store-level currency plus a price parser with tests |

---

## 10. POC phases and timeline (~3 weeks)

| Phase | Duration | Deliverables | Exit check |
|---|---|---|---|
| **0. Setup** | 1 day | Monorepo, Prisma schema, Docker (Postgres + Redis), Playwright installed | `npm run dev` works |
| **1. Single-store spike** | 2–3 days | Hard-coded script: 1 Shopify store, apply 1 good and 1 bad code, read totals, screenshot | Correct VALID/INVALID for both |
| **2. Adapter framework** | 3–4 days | Shopify + WooCommerce + 1 custom adapter, JSON configs, result classifier, TestRun saved to DB | 5 stores × 10 codes run end-to-end |
| **3. Queue + scheduler** | 2 days | BullMQ jobs, per-merchant rate limit, retries, cron re-tests | 100 jobs run unattended overnight |
| **4. Scoring** | 1–2 days | Score function plus unit tests, recompute after each run | Ranking matches expectations on test data |
| **5. Dashboards** | 4–5 days | Ranked store/coupon UI, ops stats UI, screenshot viewer, "re-test" button | Demo-ready |
| **6. Review** | 1 day | Accuracy report: automated result vs manual check on a sample | See success criteria |

### POC success criteria
- ≥ **90% agreement** between the automated result and a manual check on a 50-code sample.
- ≥ **5 merchants** testable end-to-end without manual help.
- Avg test duration **< 30s** per code.
- Dashboard ranks working codes above non-working ones, with proof screenshots.
- Ops dashboard shows correct run counts and failure reasons.

---

## 11. Proposed folder structure

```
coupon-automation-poc/
├── apps/
│   ├── web/                 # Next.js: dashboards + API routes
│   └── worker/              # Playwright worker + scheduler
│       ├── adapters/
│       │   ├── base.ts
│       │   ├── shopify.ts
│       │   ├── woocommerce.ts
│       │   └── config/*.json
│       ├── verify/
│       │   ├── runTest.ts
│       │   └── classifyMessage.ts
│       └── queue.ts
├── packages/
│   ├── db/                  # Prisma schema + client
│   └── scoring/             # score.ts + tests
├── artifacts/               # screenshots, traces
├── docker-compose.yml       # postgres, redis
└── PLAN.md
```

---

## 12. Decisions needed before implementation

1. **Which 5–8 merchants** for the POC? Ideally stores you have an affiliate relationship with, plus a few known Shopify/WooCommerce stores.
2. **Where coupon codes come from:** manual entry/CSV, affiliate network feeds (CJ, Impact, Rakuten), or user submissions?
3. **Region/currency:** India (₹), US ($) or both? This affects store choice, price parsing and proxies/locale.
4. **Dashboard audience:** is the ranked list public (SEO site like the references) or internal only for the POC?
5. **Hosting for the POC:** local machine only, or a small VPS?
6. Is **SQLite + in-process queue** OK for week 1 (simpler), moving to Postgres + Redis in week 2?

---

### Sources
- SimplyCodes: [How SimplyCodes verifies codes](https://simplycodes.com/blog/how-simplycodes-verifies-codes), [How SimplyCodes ranks promo codes](https://simplycodes.com/blog/how-simplycodes-ranks-promo-codes), [Anatomy of a SimplyCodes coupon](https://simplycodes.com/blog/anatomy-of-simplycodes-coupon), [Why SimplyCodes is different](https://simplycodes.com/why-simplycodes-is-different), [Product Hunt](https://www.producthunt.com/p/simplycodes)
- Wethrift: [wethrift.com](https://wethrift.com), [Trustpilot](https://uk.trustpilot.com/review/wethrift.com)
- Tenereteam: [Trustpilot](https://uk.trustpilot.com/review/tenereteam.com), [reviews.io](https://reviews.io/company-reviews/store/www.tenereteam.com)
- General practice: [Coupons.com: how codes are verified](https://www.coupons.com/the-clip/inside/how-we-find-and-verify-coupon-codes-at-couponscom)
