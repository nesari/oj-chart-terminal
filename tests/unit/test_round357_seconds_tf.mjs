/**
 * test_round357_seconds_tf.mjs — the seconds-timeframe stall (client contract).
 *
 * USER REPORT: switching to S30 on a real broker froze the app for ~a minute,
 * then the log filled with errors before the chart appeared.
 *
 * The provider-side fix (sliced, budgeted tick builds) is pinned by
 * `tests/provider/test_mt5_provider.py`, which can make a tick fetch cost time.
 * This file pins the CLIENT half of the same contract, because the two halves
 * drift apart silently:
 *
 *   - the renderer asks for `COUNT_FOR[tf]` bars, and seconds bars are built
 *     from raw ticks, so that number IS the tick-window size;
 *   - the provider caps the same number at `SEC_TF_MAX_BARS[tf]`.
 *
 * If COUNT_FOR goes back to 2500 for S30 while the provider keeps a 1200 cap,
 * the request is silently truncated (the chart looks short and "Load older"
 * behaves oddly); if the provider cap goes up while COUNT_FOR stays, the
 * 21-hour download is back. The two tables must be equal, and this test is the
 * only place that says so.
 *
 * Run: node tests/unit/test_round357_seconds_tf.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ok  ' + label); }
  else { fail++; console.log('  FAIL ' + label + (extra === undefined ? '' : ' - ' + JSON.stringify(extra))); }
};

const state = read('src/core/state.js');
const mt5 = read('provider/mt5.py');
const history = read('src/renderer/js/chart/manager/history.js');
const e2e = read('tests/archive/e2e/e2e_round357_seconds_tf.py');

/** `{ S1: 900, ... }` out of a JS or Python literal. */
function table(src, name) {
  const i = src.indexOf(name + ' = {');
  const body = src.slice(src.indexOf('{', i) + 1, src.indexOf('}', i));
  const out = {};
  for (const m of body.matchAll(/['"]?([A-Z0-9]+)['"]?\s*:\s*(\d+)/g)) out[m[1]] = Number(m[2]);
  return out;
}

const client = table(state, 'COUNT_FOR');
const provider = table(mt5, 'SEC_TF_MAX_BARS');

console.log('[1] the client and the provider agree on the seconds budget');
{
  for (const tf of ['S1', 'S5', 'S15', 'S30']) {
    ok(client[tf] > 0 && client[tf] === provider[tf],
      `${tf}: COUNT_FOR === SEC_TF_MAX_BARS (${client[tf]} / ${provider[tf]})`);
    ok(client[tf] <= 1200, `${tf}: the request stays within the 1200-bar seconds budget`, client[tf]);
  }
  ok(Object.keys(provider).length === 4, 'the provider caps exactly the four seconds timeframes', Object.keys(provider));
  /* non-seconds timeframes are native bars: no tick download, no such cap */
  ok(client.M15 === 3000 && client.H1 === 2500, 'native timeframes keep their depth');
}

console.log('[2] the request path really uses that table');
{
  const line = history.match(/const count = App\.COUNT_FOR\[pane\.tf\][^;]*;/);
  ok(!!line, 'loadBars asks for App.COUNT_FOR[pane.tf] for a native timeframe', line && line[0]);
  ok(!/COUNT_FOR\.S30\s*\|\|\s*2500/.test(history), 'no hard-coded S30=2500 fallback is left');
  const compare = read('src/renderer/js/chart/compare.js');
  ok(/App\.COUNT_FOR\[tf\] \|\| 1500/.test(compare),
    'the compare overlay shares the same table (it loads the SAME symbol/tf)');
}

console.log('[3] the provider builds seconds bars in bounded, GIL-friendly slices');
{
  ok(/SEC_TF_MAX_BARS = \{/.test(mt5), 'the cap table exists');
  ok(/TAIL_TICK_SLICE = \{/.test(mt5), 'the slice table exists');
  const slices = table(mt5, 'TAIL_TICK_SLICE');
  for (const tf of ['S1', 'S5', 'S15', 'S30']) {
    ok(slices[tf] >= 30 && slices[tf] <= 3600,
      `${tf}: a slice is at most one hour of ticks (${slices[tf]}s)`);
  }
  const budget = Number((mt5.match(/TICK_BUILD_BUDGET = ([\d.]+)/) || [])[1]);
  ok(budget > 0 && budget <= 10, 'one build is capped by a wall-clock budget (<= 10s)', budget);
  /* The old shape: build a tight window, then a SECOND full-span window when it
     came up short. That is the double download the user waited through. */
  ok(!/tight = min\(span/.test(mt5), 'the old "tight window then full 7-day span" pair is gone');
  ok(/_tick_bars_window\(/.test(mt5), 'there is one window builder that walks slices');
  ok(/if time\.time\(\) - t0 > TICK_BUILD_BUDGET:/.test(mt5),
    'the builder checks the budget before every slice');
  ok(/TICK_TAIL_MISS/.test(mt5),
    'an empty tail result is remembered (the client retries four times)');
  ok(/tt >= limit/.test(mt5), 'a page request still excludes its own `to` bar');
  /* ROUND359 (user report: S5 candles stopped drawing, only the price line
     moved, log full of AttributeError '... has no attribute _tick_bars_span').
     ROUND357 renamed the builder and missed this ONE call site inside
     fetch_range. Every rebuild of the forming bar answered [], so the last
     candle froze forever while ticks kept moving the price line. Pin the call
     site itself, not just "some builder exists". */
  ok(!/_tick_bars_span\b/.test(mt5.replace(/^[ \t]*#.*$/gm, '')),
    'no call site still uses the pre-ROUND357 method name');
  ok(/out\.extend\(self\._tick_bars_window\(sym, tf, MAX_BARS_REQ, b - a, to=b\)\)/.test(mt5),
    'fetch_range builds each slice with the real builder');
}

console.log('[4] the work still runs off the event loop');
{
  const common = read('provider/provider_common.py');
  ok(/max_workers=1/.test(common), 'one MT5 worker (the terminal package is not thread-safe)');
  ok(/run_in_executor\(self\._data_exec/.test(common), 'provider data hooks run in that worker');
  ok(/ThreadPoolExecutor/.test(common), 'and it is a real executor, not inline work');
}

console.log('[5] the live gate would go red on a revert');
{
  ok(/SEC_TF_MAX_BARS/.test(e2e), 'the E2E reads the provider cap from mt5.py');
  ok(/the request is capped at the provider budget/.test(e2e),
    'the E2E compares COUNT_FOR with the provider cap');
  ok(/a frozen provider takes ~60s/.test(e2e) && /20000/.test(e2e),
    'the E2E bounds the switch time');
  ok(/an unrelated M1 request answered during the switch/.test(e2e),
    'the E2E proves the provider is still responsive during the load');
  ok(/provider stalled/.test(e2e), 'the E2E rejects the stall log line');
}

console.log('');
if (fail) { console.log(`round357 seconds: ${fail} FAILED, ${pass} passed`); process.exit(1); }
console.log(`round357 seconds: all green (${pass} checks)`);
