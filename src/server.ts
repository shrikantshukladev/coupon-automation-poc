import express from 'express';
import path from 'node:path';
import { startMockStores } from './mock-stores/index.ts';
import { closeBrowser, ARTIFACTS_DIR } from './automation/runTest.ts';
import { enqueue, onRun, queueState } from './engine/queue.ts';
import { coupons, getStore, rankedCoupons, rankedStores, runs, watchRealRuns } from './engine/state.ts';
import { opsStats } from './engine/stats.ts';

const PORT = Number(process.env.PORT ?? 3000);
const RETEST_MINUTES = Number(process.env.RETEST_MINUTES ?? 5);
const AUTO_RUN = process.env.AUTO_RUN !== '0';
/** Mock stores only: real merchants are tested by hand (button / API), never automatically. */
const autoIds = () => coupons().filter((c) => !getStore(c.storeId)?.manualOnly).map((c) => c.id);

const app = express();
app.use(express.json());
app.use(express.static(path.resolve('public')));
app.use('/artifacts', express.static(ARTIFACTS_DIR));
app.get('/vendor/chart.js', (_req, res) => res.sendFile(path.resolve('node_modules/chart.js/dist/chart.umd.js')));

app.get('/api/stores', (_req, res) => {
  const list = rankedStores();
  res.json({
    stores: list,
    summary: {
      stores: list.length,
      codes: coupons().length,
      working: list.reduce((a, s) => a + s.workingCodes, 0),
      lastTestedAt: runs.at(-1)?.finishedAt ?? null,
    },
  });
});

app.get('/api/stores/:id', (req, res) => {
  const store = getStore(req.params.id);
  if (!store) return res.status(404).json({ error: 'store not found' });
  const summary = rankedStores().find((s) => s.id === store.id);
  res.json({ store: summary, coupons: rankedCoupons(store.id) });
});

app.get('/api/stats', (_req, res) => res.json(opsStats()));
app.get('/api/runs', (req, res) => res.json(runs.slice(-Number(req.query.limit ?? 100)).reverse()));
app.get('/api/queue', (_req, res) => res.json(queueState()));

/** Trigger tests: body { couponId } | { storeId } | {} (all). */
app.post('/api/run', (req, res) => {
  const { couponId, storeId } = req.body ?? {};
  const ids = couponId ? [couponId] : coupons().filter((c) => !storeId || c.storeId === storeId).map((c) => c.id);
  res.json({ queued: enqueue(ids), queue: queueState() });
});

onRun((r) => {
  const extra = r.savings !== undefined ? ` saved ${r.savings}` : r.errorType ? ` ${r.errorType}` : '';
  console.log(`[run] ${r.storeId.padEnd(10)} ${r.code.padEnd(11)} ${r.status.padEnd(11)} ${String(r.durationMs).padStart(5)}ms${extra}`);
});

watchRealRuns();
const stopMocks = await startMockStores();
const server = app.listen(PORT, () => {
  console.log(`\nDashboard:   http://localhost:${PORT}`);
  console.log(`Ops stats:   http://localhost:${PORT}/ops.html`);
  console.log('Mock stores: http://localhost:4101 … 4105\n');
  if (AUTO_RUN) enqueue(autoIds());
});

const interval = RETEST_MINUTES > 0
  ? setInterval(() => enqueue(autoIds()), RETEST_MINUTES * 60_000)
  : null;

async function shutdown() {
  if (interval) clearInterval(interval);
  server.close();
  await stopMocks();
  await closeBrowser();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
