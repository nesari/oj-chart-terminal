/**
 * ROUND345 / roadmap P11-01 — the screener engine.
 *
 * The roadmap's constraint is the reason this exists: "the feed is a WebSocket —
 * do not parallelise it". So the assertions here are about the QUEUE and the
 * BOUNDS, not about computing a value:
 *
 *   - requests are strictly SERIAL (a parallel implementation would pass a naive
 *     "did it produce rows" test and still flood the socket),
 *   - one slow symbol cannot stall the scan (the timeout is enforced),
 *   - one failing symbol does not lose the rest of the table,
 *   - the bar count and symbol count are CLAMPED rather than trusted,
 *   - cancellation happens between symbols, never mid-request.
 *
 * Run: node tests/unit/test_round345_screener.mjs
 */
import { readFileSync } from 'node:fs';
import {
  MAX_SYMBOLS, MAX_BARS, DEFAULT_BARS, clampBars, normalizeSymbols, makeRow,
  withTimeout, scan, sortRows,
} from '../../src/renderer/js/screener/engine.js';

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ok  ' + label); }
  else { fail++; console.log('  FAIL ' + label + (extra !== undefined ? ' - ' + JSON.stringify(extra) : '')); }
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log('[1] bounds are enforced, not trusted');
{
  ok(clampBars(0) === DEFAULT_BARS, 'zero bars falls back to the default', clampBars(0));
  ok(clampBars(-10) === DEFAULT_BARS, 'a negative count falls back', clampBars(-10));
  ok(clampBars('abc') === DEFAULT_BARS, 'a non-number falls back', clampBars('abc'));
  ok(clampBars(1) === 50, 'a tiny count is raised to the warm-up floor (50)', clampBars(1));
  ok(clampBars(1e9) === MAX_BARS, 'a huge count is capped at MAX_BARS', clampBars(1e9));
  ok(clampBars(321.7) === 322, 'a float is rounded', clampBars(321.7));
  ok(clampBars(500) === 500, 'a normal count passes through', clampBars(500));
}

console.log('\n[2] the symbol list is normalised');
{
  const r = normalizeSymbols(['EURUSD', ' eurusd ', '', null, 'XAUUSD', 'EURUSD']);
  ok(JSON.stringify(r.symbols) === JSON.stringify(['EURUSD', 'XAUUSD']),
    'duplicates (case-insensitive) and blanks are dropped', r.symbols);
  ok(r.dropped.length === 4, 'every dropped entry is reported', r.dropped);
  ok(r.capped === 0, 'a short list reports no capping', r.capped);

  const many = Array.from({ length: MAX_SYMBOLS + 8 }, (_, i) => 'S' + i);
  const c = normalizeSymbols(many);
  ok(c.symbols.length === MAX_SYMBOLS, 'the MVP cap is applied', c.symbols.length);
  ok(c.capped === 8, 'and the number of capped symbols is reported', c.capped);
  ok(normalizeSymbols(null).symbols.length === 0, 'a missing list is empty, not a crash');
  ok(normalizeSymbols('EURUSD').symbols.length === 0, 'a bare string is not treated as a list');
}

console.log('\n[3] the queue is SERIAL (the roadmap constraint)');
{
  let inFlight = 0;
  let maxInFlight = 0;
  const order = [];
  const load = async (symbol) => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    order.push('start:' + symbol);
    await sleep(5);
    inFlight--;
    order.push('end:' + symbol);
    return { bars: [{ time: 1, close: 5 }] };
  };
  const run = (bars) => ({ value: bars[bars.length - 1].close, barTime: bars[0].time });
  const r = await scan({ symbols: ['A', 'B', 'C'], tf: 'M1', load, run });
  ok(maxInFlight === 1, 'never more than ONE request in flight', maxInFlight);
  ok(JSON.stringify(order) === JSON.stringify([
    'start:A', 'end:A', 'start:B', 'end:B', 'start:C', 'end:C',
  ]), 'each symbol starts only after the previous one ENDED', order);
  ok(r.rows.length === 3 && r.ran === 3, 'all three rows are ok', [r.rows.length, r.ran]);
}

console.log('\n[4] one bad symbol does not lose the table');
{
  const load = async (symbol) => {
    if (symbol === 'BAD') throw new Error('symbol not found');
    if (symbol === 'EMPTY') return { bars: [] };
    return { bars: [{ time: 42, close: 7 }] };
  };
  const run = (bars) => ({ value: bars[bars.length - 1].close });
  const r = await scan({ symbols: ['OK1', 'BAD', 'EMPTY', 'OK2'], tf: 'M1', load, run });
  ok(r.rows.length === 4, 'every symbol still gets a row', r.rows.length);
  ok(r.ran === 2 && r.failed === 2, 'the good ones ran, the bad ones failed', [r.ran, r.failed]);
  const bad = r.rows.find((x) => x.symbol === 'BAD');
  ok(bad.status === 'error' && /symbol not found/.test(bad.error || ''),
    'the thrown message is recorded, not swallowed', bad);
  const empty = r.rows.find((x) => x.symbol === 'EMPTY');
  ok(/no bars/.test(empty.error || ''), 'an empty response is an error, not a zero value', empty.error);
  const ok2 = r.rows.find((x) => x.symbol === 'OK2');
  ok(ok2.value === 7 && ok2.status === 'ok', 'the symbol AFTER a failure still runs', ok2);
  ok(ok2.barTime === 42, 'the bar time is taken from the bars', ok2.barTime);
}

console.log('\n[5] a script that returns nothing is an ERROR, not a zero');
{
  const load = async () => ({ bars: [{ time: 1, close: 5 }] });
  const run = () => null;
  const r = await scan({ symbols: ['A'], tf: 'M1', load, run });
  ok(r.rows[0].status === 'error' && /no value/.test(r.rows[0].error || ''),
    'a null result is reported as "no value"', r.rows[0]);

  /* a real zero IS a value: 0 is falsy but legitimate (an oscillator at zero) */
  const r2 = await scan({ symbols: ['A'], tf: 'M1', load, run: () => ({ value: 0 }) });
  ok(r2.rows[0].status === 'ok' && r2.rows[0].value === 0,
    'a ZERO value is kept (the null check is not a falsy check)', r2.rows[0]);
}

console.log('\n[6] the per-symbol timeout moves the queue along');
{
  const load = async (symbol) => {
    if (symbol === 'SLOW') { await sleep(200); return { bars: [{ time: 1, close: 1 }] }; }
    return { bars: [{ time: 1, close: 2 }] };
  };
  const run = (bars) => ({ value: bars[0].close });
  const t0 = Date.now();
  const r = await scan({ symbols: ['SLOW', 'FAST'], tf: 'M1', timeoutMs: 40, load, run });
  const took = Date.now() - t0;
  ok(r.rows[0].status === 'error' && /timed out/.test(r.rows[0].error || ''),
    'the slow symbol times out with a message', r.rows[0]);
  ok(r.rows[1].status === 'ok', 'the NEXT symbol still runs after a timeout', r.rows[1]);
  ok(took < 190, 'the scan did not wait for the slow response (' + took + 'ms)', took);

  /* withTimeout must also pass a resolved value straight through */
  const v = await withTimeout(Promise.resolve(7), 100, 'x');
  ok(v === 7, 'withTimeout resolves the wrapped value');
  let caught = null;
  try { await withTimeout(Promise.reject(new Error('boom')), 100, 'x'); } catch (e) { caught = e; }
  ok(caught && /boom/.test(caught.message), 'withTimeout propagates a rejection');
}

console.log('\n[7] cancellation is checked BETWEEN symbols');
{
  const seen = [];
  const load = async (symbol) => { seen.push(symbol); return { bars: [{ time: 1, close: 1 }] }; };
  const run = () => ({ value: 1 });
  let n = 0;
  const r = await scan({
    symbols: ['A', 'B', 'C', 'D'], tf: 'M1', load, run,
    cancelled: () => (++n > 1),   // cancel after the first symbol completes
  });
  ok(r.cancelled === true, 'the scan reports that it was cancelled', r.cancelled);
  ok(seen.length < 4, 'it stopped early', seen);
  ok(r.rows.length === seen.length, 'every row has a matching request', [r.rows.length, seen.length]);
  ok(r.rows.every((x) => x.status === 'ok'), 'the completed rows are still usable');
}

console.log('\n[8] sorting keeps errors at the bottom');
{
  const rows = [
    { symbol: 'C', value: 3, error: null },
    { symbol: 'A', value: 1, error: null },
    { symbol: 'BAD', value: null, error: 'nope' },
    { symbol: 'B', value: 2, error: null },
  ];
  const asc = sortRows(rows, 'value', 'asc').map((r) => r.symbol);
  ok(JSON.stringify(asc) === JSON.stringify(['A', 'B', 'C', 'BAD']),
    'ascending by value, error row last', asc);
  const desc = sortRows(rows, 'value', 'desc').map((r) => r.symbol);
  ok(JSON.stringify(desc) === JSON.stringify(['C', 'B', 'A', 'BAD']),
    'descending STILL puts the error row last (a top-10 list must not start blank)', desc);
  const bySym = sortRows(rows, 'symbol', 'asc').map((r) => r.symbol);
  ok(bySym[0] === 'A' && bySym[1] === 'B', 'sorting by symbol works', bySym);
  ok(sortRows(rows, 'value', 'asc') !== rows, 'sorting returns a COPY (the table is not mutated)');
}

console.log('\n[9] progress and the row shape');
{
  const seen = [];
  const load = async () => ({ bars: [{ time: 9, close: 4 }] });
  const run = () => ({ value: 4, barTime: 9 });
  const r = await scan({
    symbols: ['A', 'B'], tf: 'M1', load, run,
    onRow: (row, i, total) => seen.push([row.symbol, i, total]),
  });
  ok(seen.length === 2, 'onRow fired once per symbol', seen);
  ok(seen[1][2] === 2, 'onRow is told the total', seen[1]);
  const row = r.rows[0];
  const keys = Object.keys(row).sort();
  ok(JSON.stringify(keys) === JSON.stringify(['barTime', 'error', 'ms', 'status', 'symbol', 'value']),
    'the row carries exactly the four result columns plus status and timing', keys);
  ok(typeof row.ms === 'number', 'the row records how long it took', row.ms);
  ok(makeRow('X').status === 'pending', 'a fresh row starts as pending');
}

console.log('\n[10] the module is pure (no socket, no DOM)');
{
  const src = readFileSync(new URL('../../src/renderer/js/screener/engine.js', import.meta.url), 'utf8');
  ok(!/\bdocument\./.test(src) && !/\bwindow\./.test(src),
    'the engine never touches the DOM');
  ok(!/new WebSocket|\.bars\(/.test(src),
    'it never opens a socket itself — the caller supplies load()');
  ok(/ONE socket|single channel|one socket/i.test(src),
    'the serial-queue rationale is documented next to the code');
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
