/**
 * ROUND350 / roadmap P12d — the deep backtest.
 *
 * A "deep" backtest runs a strategy over a LONG range (many thousands of bars)
 * instead of the tester's default window. The roadmap's three requirements shape
 * this module:
 *
 *  1. RUN IT OFF THE UI THREAD. A long run blocks the renderer for seconds — a
 *     frozen chart, not a slow one. The WORK is therefore in a pure function
 *     (`run`) that a Web Worker can call, and the worker wrapper only exists to
 *     move it off the main thread.
 *
 *  2. PROGRESS + CANCEL. A run that cannot be cancelled is a modal dialog the user
 *     cannot escape. `run` takes an `onProgress` callback (called every chunk of
 *     bars) and a `cancelled` predicate, both polled BETWEEN chunks so the worker
 *     can post progress without slowing the loop down.
 *
 *  3. THE SAME METRICS AS THE TESTER. The result is a report in the SAME shape
 *     `panels/tester-csv.js::perfRows` consumes, so the deep run's numbers land in
 *     the existing 27-row table instead of a parallel summary that drifts.
 *
 * WHERE THE STRATEGY COMES FROM. This engine's strategy execution lives in the
 * Pine interpreter (`strategy.*`). Re-implementing it here would be the "two
 * implementations" mistake; instead the caller supplies a `step(bar, i, state)`
 * function that produces orders, exactly like a Pine strategy would. That keeps
 * this module pure, testable, and honest about what it does: it is the SCHEDULER,
 * progress and report assembly for a long run, not a second strategy engine.
 *
 * @module chart/deep-backtest
 */

export const DEFAULT_CHUNK = 500;      // bars between progress reports
export const MAX_BARS = 500000;        // a hard ceiling: 500k bars is minutes, not hours

/**
 * Run `step` over `bars` in chunks.
 *
 * @param {Array} bars
 * @param {object} opts
 *   step(bar, i, state) -> order|order[]|null
 *     an order is { side: 'buy'|'sell', qty, price?, reason? }
 *   onProgress?(done, total)      called between chunks
 *   cancelled?()                   polled between chunks
 *   chunk                          bars per chunk
 *   startEquity                    initial cash (default 10000)
 * @returns {{orders, equity, trades, closed, cancelled, bars, ms}}
 */
/** Let the event loop breathe, so a caller (the worker) can RECEIVE a message. */
function yieldNow() {
  return new Promise((resolve) => {
    if (typeof setImmediate === 'function') setImmediate(resolve);
    else setTimeout(resolve, 0);
  });
}

export async function run(bars, opts) {
  const o = opts || {};
  const list = Array.isArray(bars) ? bars : [];
  const n = Math.min(list.length, MAX_BARS);
  const step = o.step;
  if (typeof step !== 'function') throw new Error('deep-backtest: step() is required');
  const chunk = Math.max(1, Math.trunc(Number(o.chunk) || DEFAULT_CHUNK));
  const startEquity = isFinite(o.startEquity) ? Number(o.startEquity) : 10000;

  const t0 = Date.now();
  const state = {
    cash: startEquity,
    equity: startEquity,
    position: null,          // { side, qty, entry, openedAt }
    closed: [],              // [{ side, qty, entry, exit, pnl, bar }]
    orders: [],
    peak: startEquity,
    maxDD: 0,
    curve: [],               // [{ i, equity }]
  };
  let cancelled = false;

  for (let i = 0; i < n; i++) {
    if (i > 0 && i % chunk === 0) {
      if (typeof o.onProgress === 'function') {
        try { o.onProgress(i, n); } catch (e) { /* a UI callback must not break the run */ }
      }
      /* YIELD. A worker that is mid-loop CANNOT receive a postMessage: the message
         handler only runs when the synchronous work returns. Without this await the
         cancel message sat in the queue until the whole run finished, so "cancel"
         did nothing — which the E2E showed as `asked: true, cancelled: false`.
         Yielding between chunks is what makes cancellation possible at all. */
      await yieldNow();
      if (typeof o.cancelled === 'function' && o.cancelled()) { cancelled = true; break; }
    }
    const bar = list[i];
    if (!bar) continue;
    let sig = null;
    try { sig = step(bar, i, state); } catch (e) { sig = { error: String(e && e.message) }; }
    /* a step may return one order or a list; normalise so the caller can emit both */
    const orders = Array.isArray(sig) ? sig : (sig ? [sig] : []);
    for (const ord of orders) {
      if (!ord || ord.error || !ord.side) continue;
      applyOrder(state, ord, bar, i);
    }
    /* mark to market on every bar, so the drawdown is a real running maximum */
    const px = Number(bar.close);
    if (isFinite(px)) {
      const eq = state.cash + (state.position ? positionValue(state.position, px) : 0);
      state.equity = eq;
      if (eq > state.peak) state.peak = eq;
      const dd = state.peak - eq;
      if (dd > state.maxDD) state.maxDD = dd;
      state.curve.push({ i, equity: eq });
    }
  }

  /* an open position at the end is CLOSED at the last price, the way a tester
     reports a live trade rather than dropping it */
  if (state.position && n > 0) {
    const last = list[n - 1];
    if (last && isFinite(last.close)) {
      applyOrder(state, { side: state.position.side === 'buy' ? 'sell' : 'buy', qty: state.position.qty, price: last.close, reason: 'end' }, last, n - 1);
    }
  }

  const ranBars = cancelled ? state.curve.length : n;
  const rep = report(state, startEquity, { bars: ranBars, cancelled, ms: Date.now() - t0, from: 0, to: Math.max(0, ranBars - 1) });
  rep.curve = state.curve;
  rep.orders = state.orders;
  rep.closed = state.closed;
  return rep;
}

function positionValue(pos, price) {
  const d = (price - pos.entry) * pos.qty;
  return pos.side === 'buy' ? d : -d;
}

function applyOrder(state, ord, bar, i) {
  const side = ord.side === 'buy' ? 'buy' : (ord.side === 'sell' ? 'sell' : null);
  if (!side) return;
  const qty = Math.max(0, Number(ord.qty) || 1);
  if (!(qty > 0)) return;
  const raw = ord.price != null && isFinite(ord.price) ? Number(ord.price) : Number(bar.close);
  if (!isFinite(raw) || raw <= 0) return;
  const price = raw;

  if (!state.position) {
    state.position = { side, qty, entry: price, openedAt: i };
    state.orders.push({ side, qty, price, bar: i, kind: 'open', reason: ord.reason || '' });
    return;
  }
  /* a position is FLAT or REVERSING: close it, then open the remainder */
  const p = state.position;
  if (p.side === side) {
    /* scaling into the same side averages the entry — a second buy is not a
       no-op, and treating it as one silently loses the added size */
    const total = p.qty + qty;
    p.entry = (p.entry * p.qty + price * qty) / total;
    p.qty = total;
    state.orders.push({ side, qty, price, bar: i, kind: 'add', reason: ord.reason || '' });
    return;
  }
  const pnl = positionValue(p, price);
  state.cash += pnl;
  state.closed.push({ side: p.side, qty: p.qty, entry: p.entry, exit: price, pnl, bar: i, openedAt: p.openedAt });
  state.orders.push({ side: p.side === 'buy' ? 'sell' : 'buy', qty: p.qty, price, bar: i, kind: 'close', reason: ord.reason || '' });
  state.position = null;
  /* the reversal's REMAINDER opens the other side */
  const rest = qty - p.qty;
  if (rest > 0) {
    state.position = { side, qty: rest, entry: price, openedAt: i };
    state.orders.push({ side, qty: rest, price, bar: i, kind: 'open', reason: ord.reason || '' });
  }
}

/**
 * Assemble a report in the shape `panels/tester-csv.js::perfRows` expects.
 *
 * The fields that file reads are: `summary` (per side: n/wins/grossP/grossL/net/
 * profitFactor/sharpe/sortino), `shared` (maxRU/maxDD/maxLong/maxShort/fees/bhNet),
 * `openProfit`, `ranged`, `position.open`. Building them here — rather than a
 * bespoke deep-backtest summary — is what keeps the two tables from disagreeing.
 */
export function report(state, startEquity, meta) {
  const closed = state.closed || [];
  const wins = closed.filter((t) => t.pnl > 0);
  const loss = closed.filter((t) => t.pnl <= 0 && t.pnl !== 0);
  const grossP = wins.reduce((n, t) => n + t.pnl, 0);
  const grossL = loss.reduce((n, t) => n + Math.abs(t.pnl), 0);
  const net = closed.reduce((n, t) => n + t.pnl, 0);
  const sideOf = (dir) => {
    const list = closed.filter((t) => t.side === dir);
    const w = list.filter((t) => t.pnl > 0).reduce((n, t) => n + t.pnl, 0);
    const l = list.filter((t) => t.pnl <= 0 && t.pnl !== 0).reduce((n, t) => n + Math.abs(t.pnl), 0);
    const nn = list.reduce((n, t) => n + t.pnl, 0);
    return {
      n: list.length,
      wins: list.filter((t) => t.pnl > 0).length,
      grossP: w, grossL: l, net: nn,
      profitFactor: l > 0 ? w / l : (w > 0 ? Infinity : 0),
      /* the SHAPE the tester needs; the ratios are computed by that module */
      rets: list.map((t) => t.pnl),
      sharpe: 0, sortino: 0,
    };
  };
  const eq = state.equity;
  const all = sideOf('buy');
  const short = sideOf('sell');
  /* "all" is every closed trade, whichever side */
  const allSide = {
    n: closed.length, wins: wins.length, grossP, grossL, net,
    profitFactor: grossL > 0 ? grossP / grossL : (grossP > 0 ? Infinity : 0),
    sharpe: 0, sortino: 0, rets: closed.map((t) => t.pnl),
  };
  /* THE TESTER'S SHAPE, exactly. `tester-csv.js::perfRows` reads `rep.trades` as an
     ARRAY of trade objects (it runs its own summary over them), not a count — so a
     deep report that carried a NUMBER here produced a table with zero trades. That
     is the whole reason this report is assembled in the tester's shape rather than
     a bespoke one: the two tables cannot disagree about the same field. */
  const trades = closed.map((t) => ({
    side: t.side,
    qty: t.qty,
    entry: t.entry,
    exit: t.exit,
    profit: t.pnl,
    entryBar: t.openedAt,
    exitBar: t.bar,
  }));
  return {
    /* the summary block the tester's own summaryOf() consumes */
    summary: {
      all: allSide,
      long: all,
      short,
      shared: {
        maxDD: state.maxDD || 0,
        maxRUPct: 0,
        maxLong: 0, maxShort: 0,
        fees: 0,
        bhNet: 0,
      },
    },
    shared: {
      maxDD: state.maxDD || 0,
      maxRU: 0, maxRUPct: 0,
      maxLong: 0, maxShort: 0,
      fees: 0, bhNet: 0,
    },
    /* the fields summaryOf() actually reads */
    trades,
    initialCapital: startEquity,
    openProfit: 0,
    ranged: false,
    position: { open: state.position ? 1 : 0 },
    equity: eq,
    startEquity,
    returnPct: startEquity > 0 ? ((eq - startEquity) / startEquity) * 100 : 0,
    /* convenience counts (not what the table reads, but useful to a caller) */
    tradeCount: closed.length,
    winCount: wins.length,
    net,
    meta: meta || {},
  };
}

/** A tiny always-online crossover strategy, used by the tests and the E2E. */
export function smaCross(fast, slow) {
  const F = Math.max(1, Math.trunc(fast) || 10);
  const S = Math.max(F + 1, Math.trunc(slow) || 30);
  let sumF = 0, sumS = 0;
  const buf = [];
  return (bar, i, state) => {
    buf.push(Number(bar.close));
    if (buf.length > S) buf.shift();
    sumF = 0; sumS = 0;
    for (let k = 0; k < buf.length; k++) {
      sumS += buf[k];
      if (k >= buf.length - F) sumF += buf[k];
    }
    if (buf.length < S) return null;
    const f = sumF / F, s = sumS / S;
    const prev = state._cross || { f: f, s: s };
    state._cross = { f, s };
    /* cross UP: go long; cross DOWN: go short — a reversal, which exercises the
       close-then-open path */
    if (prev.f <= prev.s && f > s) return { side: 'buy', qty: 1, reason: 'cross-up' };
    if (prev.f >= prev.s && f < s) return { side: 'sell', qty: 1, reason: 'cross-down' };
    return null;
  };
}

export const DeepBacktest = { DEFAULT_CHUNK, MAX_BARS, run, report, smaCross };

export default DeepBacktest;
