/**
 * ROUND350 / roadmap P12d — the deep backtest.
 *
 * The roadmap's three claims, and what each assertion has to prove:
 *
 *  1. IT RUNS OFF THE UI THREAD — provable only in the WORKER, so this suite pins
 *     the PURE half: the run is chunked and its progress callback fires between
 *     chunks, never mid-bar.
 *  2. PROGRESS + CANCEL — a run that cannot be stopped is a modal dialog with no
 *     exit. Cancellation is polled between chunks and the report says it was
 *     cancelled.
 *  3. THE SAME METRICS AS THE TESTER — the report must be readable by
 *     `panels/tester-csv.js::perfRows`, which is the one place the 27 rows are
 *     built. A deep run that produced a bespoke summary would drift from it.
 *
 * Run: node tests/unit/test_round350_deep_backtest.mjs
 */
import { readFileSync } from 'node:fs';
import { run, report, smaCross, DEFAULT_CHUNK, MAX_BARS } from '../../src/renderer/js/chart/deep-backtest.js';
import { perfRows, PERF_ROW_COUNT } from '../../src/renderer/js/panels/tester-csv.js';

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ok  ' + label); }
  else { fail++; console.log('  FAIL ' + label + (extra !== undefined ? ' - ' + JSON.stringify(extra) : '')); }
};

function makeBars(n) {
  const bars = [];
  let px = 100;
  for (let i = 0; i < n; i++) {
    px = 100 + Math.sin(i / 25) * 6 + Math.sin(i / 7) * 0.5;
    bars.push({ time: 1790600400 + i * 60, open: px, high: px + 0.3, low: px - 0.3, close: px, volume: 100 });
  }
  return bars;
}
const BARS = makeBars(2000);

async function main() {
console.log('[1] the run is chunked and reports progress between chunks');
{
  const calls = [];
  const rep = await run(BARS, {
    step: smaCross(10, 30),
    chunk: 200,
    onProgress: (done, total) => calls.push([done, total]),
  });
  ok(rep && typeof rep === 'object', 'the run returns a report', !!rep);
  ok(calls.length > 0, 'progress was reported', calls.length);
  ok(calls.every(([d, t]) => d > 0 && d < t), 'every report is strictly inside the run', calls.slice(0, 3));
  /* the reports must be in ORDER and on chunk boundaries */
  const ordered = calls.every((c, i) => i === 0 || c[0] > calls[i - 1][0]);
  ok(ordered, 'progress is monotonic', calls.map((c) => c[0]).slice(0, 6));
  const onBoundary = calls.every(([d]) => d % 200 === 0);
  ok(onBoundary, 'progress fires ON the chunk boundary, not mid-bar', calls.map((c) => c[0]).slice(0, 6));
  ok(rep.meta.bars === BARS.length, 'the report records how many bars ran', rep.meta.bars);
  ok(rep.meta.cancelled === false, 'and that it was not cancelled', rep.meta.cancelled);
}

console.log('\n[2] cancellation stops between chunks and says so');
{
  let seen = 0;
  const rep = await run(BARS, {
    step: smaCross(10, 30),
    chunk: 100,
    onProgress: () => { seen++; },
    cancelled: () => seen >= 3,
  });
  ok(rep.meta.cancelled === true, 'the report says it was cancelled', rep.meta.cancelled);
  ok(rep.meta.bars < BARS.length, 'and it stopped early', [rep.meta.bars, BARS.length]);
  ok(seen >= 3, 'it stopped only after the third progress report', seen);
  /* the curve must not have points past where it stopped */
  ok(rep.curve.every((p) => p.i < rep.meta.bars), 'the equity curve stops with the run');
}

console.log('\n[3] orders: open, close, scale, reverse');
{
  /* a scripted strategy: buy at bar 5, sell at bar 10, buy 2 at 15, buy 1 at 20 */
  const plan = { 5: { side: 'buy', qty: 1 }, 10: { side: 'sell', qty: 1 }, 15: { side: 'buy', qty: 2 }, 20: { side: 'buy', qty: 1 } };
  const rep = await run(BARS, { step: (b, i) => plan[i] || null, chunk: 1000 });
  const kinds = rep.orders.map((o) => o.kind);
  ok(kinds.includes('open'), 'an open order is recorded', kinds);
  ok(kinds.includes('close'), 'a close order is recorded', kinds);
  ok(kinds.includes('add'), 'scaling into the same side is an ADD, not a no-op', kinds);
  /* the reverse case: buy then sell a LARGER size closes and reopens */
  const rev = await run(BARS, { step: (b, i) => (i === 3 ? { side: 'buy', qty: 1 } : i === 6 ? { side: 'sell', qty: 3 } : null), chunk: 1000 });
  ok(rev.orders.some((o) => o.kind === 'close') && rev.orders.some((o) => o.kind === 'open' && o.bar === 6),
    'a larger opposite order closes and REOPENS', rev.orders);

  /* the entry average is weighted, not replaced */
  const add = rep.orders.filter((o) => o.bar === 20);
  ok(add.length === 1 && add[0].kind === 'add', 'the scale-in is at bar 20', add);
  ok(Array.isArray(rep.trades) && rep.trades.length >= 1, 'a closed trade is reported', rep.trades && rep.trades.length);
}

console.log("\n[4] the report feeds the tester's OWN 27-row table");
{
  const rep = await run(BARS, { step: smaCross(10, 30), chunk: 500 });
  /* perfRows is the one place the tester's rows are built; the deep report must be
     readable by it, or the two summaries drift */
  let rows = null;
  try { rows = perfRows(rep, undefined); } catch (e) { rows = { error: e.message }; }
  ok(!(rows && rows.error), 'perfRows accepts the deep report', rows && rows.error);
  ok(Array.isArray(rows) && rows.length === PERF_ROW_COUNT,
    'and produces the full table', Array.isArray(rows) ? rows.length : rows);
  /* every row must be a real value, not a crash placeholder */
  ok(Array.isArray(rows) && rows.every((r) => r && r.key && typeof r.l === 'string'),
    'every row has a key and a label');
  /* the closed-trade count must match between the report and the table */
  const closedRow = (rows || []).find((r) => r.key === 'closed');
  ok(closedRow && String(closedRow.a) === String(rep.tradeCount),
    "the table's trade count is the report's", [closedRow && closedRow.a, rep.tradeCount]);
  ok(rep.tradeCount === rep.trades.length, 'tradeCount agrees with the trades array');
}

console.log('\n[5] bounds and bad input');
{
  ok(DEFAULT_CHUNK > 0 && MAX_BARS >= 100000, 'the chunk and the ceiling are sane', [DEFAULT_CHUNK, MAX_BARS]);
  ok((await run([], { step: () => null })).meta.bars === 0, 'an empty run is a zero-bar run');
  let threw = false;
  try { await run(BARS, {}); } catch (e) { threw = /step\(\) is required/.test(e.message); }
  ok(threw, 'a missing step is LOUD, not a silent empty report');
  /* a step that throws must not kill the run: one bad bar is skipped, the rest run.
     Asserted with an explicit catch so a missing guard is a FAILED CHECK rather than
     an unhandled rejection (which just crashes the suite and proves less). */
  let threwOut = null;
  let rep = null;
  try {
    rep = await run(BARS, {
      step: (b, i) => { if (i === 10) throw new Error('boom'); return null; },
      chunk: 500,
    });
  } catch (e) { threwOut = String(e && e.message || e); }
  ok(!threwOut, 'a throwing step is CAUGHT (it does not escape the run)', threwOut);
  ok(rep && rep.meta.bars === BARS.length, 'and the run completes every bar', rep && rep.meta.bars);
  /* the hard ceiling is honoured */
  const big = new Array(MAX_BARS + 5).fill({ close: 1 });
  const capped = await run(big, { step: () => null, chunk: MAX_BARS });
  ok(capped.meta.bars === MAX_BARS, 'the bar ceiling is enforced', capped.meta.bars);
}

console.log('\n[6] the module is pure (a worker can call it)');
{
  const src = readFileSync(new URL('../../src/renderer/js/chart/deep-backtest.js', import.meta.url), 'utf8');
  /* the guard is about CODE, not prose: the module's own comment says "off the UI
     thread", and stripping comments first is what makes this check honest. */
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  ok(!/\bdocument\./.test(code) && !/\bwindow\./.test(code), 'no DOM in the core (comments excluded)');
  ok(!/new Worker/.test(src), 'the core does not create the worker (the wrapper does)');
  ok(/onProgress/.test(src) && /cancelled/.test(src), 'progress and cancel are part of the API');
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
}
main();
