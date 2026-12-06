# How to run and test the POC

## 0. One-time setup

Node is installed in `~/.local/node`. Put it on your PATH, permanently:

```bash
echo 'export PATH="$HOME/.local/node/bin:$PATH"' >> ~/.zshrc
source ~/.zshrc
node -v && npm -v          # should print v26.x and a version number
```

Then install dependencies (already done once, safe to repeat):

```bash
cd ~/Desktop/coupon-automation-poc
npm run setup
```

## 1. Unit tests (2 seconds)

```bash
npm test
```

These check the price parser (`$1,234.56`, `₹1,499.00`, `129,00 €`), the result classifier, and the ranking score. Expect `pass 5, fail 0`.

## 2. Accuracy check on the test dataset (about 15 seconds)

```bash
npm run verify
```

This runs the real Playwright bot on every case in [data/test-dataset.json](data/test-dataset.json) and compares the result with the expected one:

| Cases | Store | What it checks |
|---|---|---|
| T01–T07 | ShopWave (Shopify-like, $) | 3 working codes, lower-case input, expired, min spend, unknown code |
| T08–T11 | CartNest (WooCommerce-like, ₹) | % and fixed discounts, new-customer-only, expired |
| T12–T15 | Trendify (custom site, €) | hidden promo field, slow responses, European number format, members-only |
| T16 | GuardMart | bot wall must be reported as **BLOCKED** (not bypassed) |
| T17 | PixelPeak | changed button must be reported as **ERROR** (no false "invalid") |

It also checks **ranking**: the top code for each store must be the one with the biggest working saving.

Expected output ends with:

```
Cases:    17/17 passed  (accuracy 100.0%, POC target ≥ 90%)
Ranking:  3/3 passed
```

A full JSON report is written to `artifacts/verify-report.json`, and every case gets a screenshot in `artifacts/screenshots/`. The command exits with code 1 if anything fails, so it can run in CI.

### Add your own test cases

Copy a line in `data/test-dataset.json` and change `storeId`, `code` and `expect`:

```json
{ "id": "T18", "storeId": "cartnest", "code": "MUG5", "expect": { "status": "INVALID", "reason": "NOT_VALID" } }
```

- `status`: `VALID` · `INVALID` · `CONDITIONAL` · `BLOCKED` · `ERROR`
- `reason` (optional): `EXPIRED` · `NOT_VALID` · `MIN_SPEND` · `RESTRICTED`
- `savings` (optional): the amount the total should drop by

Or keep a separate file: `npm run verify -- data/my-cases.json`.

The codes each mock store accepts are defined in `STORE_DEFS` in [src/mock-stores/index.ts](src/mock-stores/index.ts).

## 3. Run the dashboard

```bash
npm start
```

Open:

- http://localhost:3000: stores ranked by working coupons. Click a store to see its coupons in ranked order.
- http://localhost:3000/ops.html: Playwright statistics (runs, success rate, durations, failure reasons, merchant health, recent runs with screenshots).

On startup it tests all 20 seeded coupons (takes about 25 s) and re-tests every 5 minutes. Watch the terminal for `[run] ...` lines. Press `Ctrl+C` to stop.

Useful variations:

```bash
RETEST_MINUTES=1 npm start    # fill the ops charts faster
AUTO_RUN=0 npm start          # start idle, trigger tests from the UI buttons
```

### What to check in the dashboard

1. **Top Stores:** ShopWave #1 (3 working), then Trendify and CartNest (2 each), then GuardMart ("Bot wall · manual") and PixelPeak ("Test failing").
2. **ShopWave store page:** WELCOME15 > SAVE10 > FLAT5 (Working), then BIGSPEND50 (Conditions apply), then SUMMER20 and FAKECODE (Not working, greyed). Click **screenshot** to see the proof, **Re-test** to run one code again, and the code itself to copy it.
3. **Ops page:** about 22 runs after the first pass (the 2 PixelPeak codes are retried once), around 73% automation success, 3/5 merchants healthy, 1 blocked. Failure reasons are split into "why coupons didn't work" and "automation errors". Failed runs have a **trace** link. Open a trace with `npx playwright show-trace artifacts/traces/<file>.zip`.

## 3b. Watch the browser work

```bash
npm run verify:watch   # the 17 test cases in visible Chrome windows (one per store, side by side)
npm run demo           # dashboard on http://localhost:3001, one visible browser, tests one by one
```

The browser is slowed down, and a banner at the bottom of each page says what the bot is doing: adding to cart, the total before, applying the code, then a green ✅ or red ❌ result. Each result stays on screen for 1.5 s.

`npm run demo` uses port **3001**, so it can run next to a normal `npm start` on 3000. Open http://localhost:3001 to watch the rankings update live while the browser works, and click **Re-test** on any code to watch that one test.

Tune the speed: `SLOW_MO=800 RESULT_PAUSE_MS=3000 npm run demo` (slower) or `SLOW_MO=100 npm run demo` (faster).

## 4. Check the bot against a manual test (the real POC test)

The POC's success criterion is that the bot agrees with a human. Do 3–4 by hand:

1. Open http://localhost:4101 (ShopWave) while `npm start` is running.
2. Click **Add to cart**, type `SAVE10` and click **Apply**. The total goes from $60.00 to $54.00.
3. Try `SUMMER20` (expired) and `BIGSPEND50` (min spend) and compare with the dashboard.
4. Repeat on http://localhost:4102 (CartNest) and http://localhost:4103 (Trendify: click "Have a promo code?" first).
5. Open http://localhost:4104 to see the bot wall, and http://localhost:4105 to see the "Redeem" button that breaks the PixelPeak config.

## 5. One-shot run without the dashboard

```bash
npm run run-once
```

This tests all seeded coupons once and prints every run, the store ranking and the KPIs, then exits.

## Troubleshooting

| Problem | Fix |
|---|---|
| `zsh: command not found: npm` | Do step 0 (PATH), or run `export PATH="$HOME/.local/node/bin:$PATH"` in this terminal |
| `EADDRINUSE :3000` | Another `npm start` is running: `pkill -f "tsx src/server.ts"` |
| `Executable doesn't exist ... chromium` | `npx playwright install chromium` |
| `ENOENT ... /#` when running verify | Don't paste the `# comments` from the docs into zsh (fixed: verify now ignores them) |
| Many `SELECTOR_TIMEOUT` errors on a slow machine | `STEP_TIMEOUT_MS=15000 npm start` |
