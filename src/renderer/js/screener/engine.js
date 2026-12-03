/**
 * ROUND345 / roadmap P11-01 — the screener engine.
 *
 * Run ONE saved script across N symbols and collect a value per symbol. The
 * roadmap's constraint is the reason this module exists at all:
 *
 *   "the feed is a WEBSOCKET — do not parallelise it."
 *
 * Every `bars()` request travels one socket, and the provider answers in order.
 * Firing 50 requests at once does not make it 50x faster, it floods the single
 * channel (and the chart's own history requests share it), so the queue here is
 * strictly serial with a configurable pause between symbols.
 *
 * The three bounds the roadmap asks for, and what each prevents:
 *
 *  1. A CANDLE CAP. A script needs history to warm up (a 200-period MA needs
 *     200 bars), but 50 symbols x 5000 bars is a lot of JSON. The cap is the
 *     caller's, with a sane default.
 *
 *  2. A TIMEOUT PER SYMBOL. One symbol that never answers must not stall the
 *     scan; it is recorded as an error and the queue moves on.
 *
 *  3. A SYMBOL CAP (50 in the MVP). On a real broker with 500 symbols a full
 *     scan is minutes of socket traffic, so the MVP refuses to start one by
 *     accident.
 *
 * Nothing here touches the DOM or the socket: the caller passes a `load` function
 * (symbol, tf, count) -> { bars } or throws, and a `run` function that executes
 * the compiled script over those bars. That keeps the queue, the timeouts and the
 * result shape unit-testable in Node, which is where the interesting behaviour
 * is.
 *
 * @module screener/engine
 */

export const MAX_SYMBOLS = 50;      // the MVP ceiling from the roadmap
export const DEFAULT_BARS = 500;
export const MAX_BARS = 5000;
export const DEFAULT_TIMEOUT_MS = 15000;
export const DEFAULT_PAUSE_MS = 0;

/** Clamp a requested bar count into the supported range. */
export function clampBars(n) {
  const v = Number(n);
  if (!isFinite(v) || v <= 0) return DEFAULT_BARS;
  return Math.max(50, Math.min(MAX_BARS, Math.round(v)));
}

/**
 * Normalise a symbol list: trim, drop empties and duplicates (case-insensitively,
 * keeping the first spelling), and enforce the MVP cap.
 * @returns {{symbols: string[], dropped: string[], capped: number}}
 */
export function normalizeSymbols(list) {
  const out = [];
  const seen = new Set();
  const dropped = [];
  for (const raw of (Array.isArray(list) ? list : [])) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) { dropped.push(String(raw)); continue; }
    const key = s.toUpperCase();
    if (seen.has(key)) { dropped.push(s); continue; }
    seen.add(key);
    out.push(s);
  }
  const capped = Math.max(0, out.length - MAX_SYMBOLS);
  return { symbols: out.slice(0, MAX_SYMBOLS), dropped, capped };
}

/** One row of the result table — the four columns the roadmap names. */
export function makeRow(symbol) {
  return { symbol, value: null, barTime: null, error: null, ms: 0, status: 'pending' };
}

/**
 * Wrap a promise with a timeout that REJECTS (so the queue can move on).
 * A rejection is used rather than a sentinel because the caller's `load` may
 * throw for its own reasons and both become an error row.
 */
export function withTimeout(promise, ms, label) {
  const t = Number(ms);
  if (!isFinite(t) || t <= 0) return Promise.resolve(promise);
  return new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      reject(new Error((label || 'operation') + ' timed out after ' + t + 'ms'));
    }, t);
    Promise.resolve(promise).then(
      (v) => { if (done) return; done = true; clearTimeout(timer); resolve(v); },
      (e) => { if (done) return; done = true; clearTimeout(timer); reject(e); },
    );
  });
}

/**
 * Run the scan.
 *
 * @param {object} opts
 * @param {string[]} opts.symbols
 * @param {string}   opts.tf
 * @param {number}   [opts.bars]
 * @param {number}   [opts.timeoutMs]
 * @param {number}   [opts.pauseMs]
 * @param {(symbol, tf, count) => Promise<{bars: any[]}>} opts.load
 * @param {(bars, ctx) => {value: number|null, barTime?: number}} opts.run
 * @param {(row, index, total) => void} [opts.onRow]   progress, one row at a time
 * @param {() => boolean} [opts.cancelled]             polled BETWEEN symbols
 * @returns {Promise<{rows: object[], ran: number, failed: number, cancelled: boolean}>}
 */
export async function scan(opts) {
  const o = opts || {};
  const norm = normalizeSymbols(o.symbols);
  const count = clampBars(o.bars);
  const timeoutMs = isFinite(o.timeoutMs) ? Number(o.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const pauseMs = isFinite(o.pauseMs) ? Math.max(0, Number(o.pauseMs)) : DEFAULT_PAUSE_MS;
  const load = o.load;
  const run = o.run;
  if (typeof load !== 'function') throw new Error('screener: load() is required');
  if (typeof run !== 'function') throw new Error('screener: run() is required');

  const rows = [];
  let cancelled = false;
  let ran = 0;
  let failed = 0;

  for (let i = 0; i < norm.symbols.length; i++) {
    /* Cancellation is checked BETWEEN symbols, never mid-request: aborting a
       socket request halfway leaves the provider answering a frame nobody reads,
       and the next symbol's response then pairs with the wrong request. */
    if (typeof o.cancelled === 'function' && o.cancelled()) { cancelled = true; break; }
    const symbol = norm.symbols[i];
    const row = makeRow(symbol);
    const t0 = Date.now();
    try {
      const resp = await withTimeout(load(symbol, o.tf, count), timeoutMs, 'bars(' + symbol + ')');
      const bars = (resp && resp.bars) || [];
      if (!bars.length) throw new Error('no bars returned');
      const res = run(bars, { symbol, tf: o.tf, index: i });
      if (!res || res.value == null) throw new Error('the script produced no value');
      row.value = res.value;
      row.barTime = res.barTime != null ? res.barTime : (bars[bars.length - 1] || {}).time || null;
      row.status = 'ok';
      ran++;
    } catch (e) {
      row.error = String((e && e.message) || e || 'failed');
      row.status = 'error';
      failed++;
    }
    row.ms = Date.now() - t0;
    rows.push(row);
    if (typeof o.onRow === 'function') { try { o.onRow(row, i, norm.symbols.length); } catch (e) { /* UI callback */ } }
    if (pauseMs > 0 && i < norm.symbols.length - 1) {
      /* the serial pause the roadmap asks for: one socket, one request at a time */
      await new Promise((r) => setTimeout(r, pauseMs));
    }
  }

  return { rows, ran, failed, cancelled, dropped: norm.dropped, capped: norm.capped };
}

/** Sort a result table by column, keeping errors at the bottom. */
export function sortRows(rows, key, dir) {
  const k = key || 'symbol';
  const sign = dir === 'desc' ? -1 : 1;
  const val = (r) => {
    if (k === 'symbol') return String(r.symbol || '');
    if (k === 'error') return r.error ? 1 : 0;
    return r[k] == null ? null : Number(r[k]);
  };
  return [...(rows || [])].sort((a, b) => {
    /* an error row has no value; it sorts last whatever the direction, because a
       "top 10 by value" list that starts with blank rows is useless */
    const ae = k !== 'error' && a.error ? 1 : 0;
    const be = k !== 'error' && b.error ? 1 : 0;
    if (ae !== be) return ae - be;
    const va = val(a), vb = val(b);
    if (va == null && vb == null) return 0;
    if (va == null) return 1;
    if (vb == null) return -1;
    if (typeof va === 'string' || typeof vb === 'string') return sign * String(va).localeCompare(String(vb));
    return sign * (va - vb);
  });
}

export const Screener = {
  MAX_SYMBOLS, DEFAULT_BARS, MAX_BARS, DEFAULT_TIMEOUT_MS, DEFAULT_PAUSE_MS,
  clampBars, normalizeSymbols, makeRow, withTimeout, scan, sortRows,
};

export default Screener;
