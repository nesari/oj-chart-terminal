/**
 * ROUND349 / roadmap P12c-02 — the volume footprint aggregator.
 *
 * A footprint splits each bar into price rows and records, per row, how much
 * traded at the BID and how much at the ASK. The asymmetry (`askVol - bidVol`) is
 * the whole point: a row where buyers lifted the offer reads differently from one
 * where sellers hit the bid.
 *
 * WHAT THE DATA ALLOWS, AND WHAT IT DOES NOT
 *
 * This engine's feed pushes TICKS with bid/ask (`feed.onTick(symbol, price, time,
 * volume, bid, ask)`), so a real footprint is buildable — but only for bars that
 * arrive WHILE the app is listening. Historical bars carry OHLCV and nothing else,
 * so a footprint over old history cannot be real. The roadmap is explicit about
 * this: "on a demo without real ticks, SIMULATE EXPLICITLY AND LABEL IT".
 *
 * Hence one rule that runs through this module: every row carries `source`, which
 * is either 'tick' or 'model'. A chart that mixes the two without saying so is a
 * chart inventing data, and a `summary()` always reports how many rows were real.
 *
 * THE MODEL, when ticks are missing: split the bar's volume across its price rows
 * by a triangular distribution around the close (more volume near the close than
 * at the extremes) and split each row's bid/ask by where the close sits inside the
 * bar — a close near the high means the bar was bought, so the ask share is high.
 * That is a MODEL, it is deterministic, and it is labelled.
 *
 * @module chart/footprint
 */

/** Rows per bar. A footprint gets unreadable past ~40. */
export const DEFAULT_ROWS = 24;
export const MAX_ROWS = 60;

/**
 * Bin a bar's [low, high] into `rows` price rows.
 * @returns {{lo, hi, step, rows: number}}
 */
export function grid(bar, rows) {
  const n = Math.max(2, Math.min(MAX_ROWS, Math.trunc(rows) || DEFAULT_ROWS));
  /* `Number(null)` is 0, so a missing bar would otherwise yield a grid at price
     zero — the same nullish-vs-zero trap that has bitten three times. Guard the
     OBJECT first, then the numbers. */
  if (!bar || typeof bar !== 'object') return null;
  const lo = Number(bar.low);
  const hi = Number(bar.high);
  if (!isFinite(lo) || !isFinite(hi) || hi < lo) return null;
  const span = hi > lo ? hi - lo : Math.max(Math.abs(hi) * 1e-6, 1e-9);
  return { lo, hi: lo + span, step: span / n, rows: n };
}

/** The row index a price falls in, clamped into the grid. */
export function rowOf(price, g) {
  if (!g) return -1;
  const k = Math.floor((price - g.lo) / g.step);
  return Math.max(0, Math.min(g.rows - 1, k));
}

/**
 * Accumulate TICKS into a footprint for one bar.
 *
 * @param {Array} ticks [{ price, volume, bid, ask, time }]
 * @param {object} bar  { high, low, close }
 * @param {number} rows
 * @returns {{rows: Array, source: 'tick', total: number, delta: number, grid}|null}
 */
export function fromTicks(ticks, bar, rows) {
  const g = grid(bar, rows);
  if (!g) return null;
  const out = [];
  for (let i = 0; i < g.rows; i++) out.push({ bid: 0, ask: 0, total: 0 });
  let total = 0;
  let sawAny = 0;
  for (const t of (ticks || [])) {
    if (!t || !isFinite(t.price) || !isFinite(t.volume)) continue;
    /* a tick with no size carries no information for a footprint */
    const v = Number(t.volume);
    if (!(v > 0)) continue;
    const k = rowOf(t.price, g);
    if (k < 0) continue;
    /* Which side traded? The tick's own price against its quotes: at or above the
       ask is a BUY (lifted the offer), at or below the bid is a SELL. A tick in
       the spread has no side, so it is split evenly rather than guessed. */
    let bidShare = 0.5;
    if (isFinite(t.ask) && isFinite(t.bid) && t.ask >= t.bid) {
      if (t.price >= t.ask) bidShare = 0;
      else if (t.price <= t.bid) bidShare = 1;
    }
    out[k].ask += v * (1 - bidShare);
    out[k].bid += v * bidShare;
    out[k].total += v;
    total += v;
    sawAny++;
  }
  if (!sawAny) return null;
  for (const r of out) r.delta = r.ask - r.bid;
  /* the point of control: the row with the most volume */
  let poc = 0;
  for (let i = 1; i < out.length; i++) if (out[i].total > out[poc].total) poc = i;
  return {
    rows: out, grid: g, total, poc,
    delta: out.reduce((n, r) => n + r.delta, 0),
    source: 'tick',
  };
}

/**
 * MODEL a footprint when no ticks arrive for the bar.
 *
 * Deterministic (same bar in, same rows out), which matters because a footprint
 * that changes on every repaint is unreadable. `source: 'model'` is what makes it
 * honest.
 */
export function modelled(bar, rows) {
  const g = grid(bar, rows);
  if (!g) return null;
  const close = Number(bar.close);
  const open = isFinite(bar.open) ? Number(bar.open) : close;
  const vol = isFinite(bar.volume) && bar.volume > 0 ? Number(bar.volume) : 0;
  const out = [];
  for (let i = 0; i < g.rows; i++) out.push({ bid: 0, ask: 0, total: 0, delta: 0 });
  const cRow = rowOf(isFinite(close) ? close : g.lo, g);
  /* a triangular weight around the close: a real bar does most of its business
     near where it finished, and none of it at the very edges */
  const maxD = Math.max(1, Math.max(cRow, g.rows - 1 - cRow));
  let norm = 0;
  const weight = new Array(g.rows).fill(0);
  for (let i = 0; i < g.rows; i++) {
    const d = Math.abs(i - cRow);
    weight[i] = Math.max(0, 1 - d / (maxD + 1));
    norm += weight[i];
  }
  /* the buy/sell tilt: a bar that closed near its high was bought */
  const pos = g.hi > g.lo ? (close - g.lo) / (g.hi - g.lo) : 0.5;
  const askShare = Math.max(0, Math.min(1, 0.5 + (pos - 0.5) * 0.9));
  for (let i = 0; i < g.rows; i++) {
    const v = norm > 0 ? vol * (weight[i] / norm) : 0;
    const ask = v * askShare;
    const bid = v - ask;
    out[i] = { ask, bid, total: v, delta: ask - bid };
  }
  let poc = 0;
  for (let i = 1; i < out.length; i++) if (out[i].total > out[poc].total) poc = i;
  return {
    rows: out, grid: g, total: vol, poc,
    delta: out.reduce((n, r) => n + r.delta, 0),
    source: 'model',
    /* a hint for the legend so the reader is never in doubt */
    why: 'no ticks for this bar; split by a close-weighted model',
  };
}

/**
 * Build a footprint for one bar, preferring ticks and falling back to the model.
 * The `source` on the result is ALWAYS set: the caller can label it.
 */
export function build(bar, ticks, rows) {
  const t = (ticks && ticks.length) ? fromTicks(ticks, bar, rows) : null;
  if (t) return t;
  return modelled(bar, rows);
}

/** A legend summary: real vs modelled, and the imbalance. */
export function summary(fp) {
  if (!fp) return { source: null, total: 0, delta: 0, imbalance: 0, modelled: false };
  const total = fp.total || 0;
  return {
    source: fp.source,
    total,
    delta: fp.delta || 0,
    imbalance: total > 0 ? Math.round(((fp.delta || 0) / total) * 1000) / 10 : 0,
    modelled: fp.source === 'model',
    poc: fp.poc,
  };
}

export const Footprint = {
  DEFAULT_ROWS, MAX_ROWS, grid, rowOf, fromTicks, modelled, build, summary,
};

export default Footprint;
