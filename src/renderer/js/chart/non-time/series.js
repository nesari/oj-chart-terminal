/**
 * ROUND346 / roadmap P12a-01 — the shared non-time series builder.
 *
 * Renko already worked (`data.js::renkoBricks`): generate a synthetic bar series,
 * give each unit an evenly spaced time so the chart can place it, and let the
 * style paint it. Range bars, Line Break and Kagi are the same shape, so this
 * module GENERALISES that path instead of adding three more copies of it.
 *
 * Every builder here takes REAL time bars and returns bars of the same shape
 * ({ time, open, high, low, close, volume }), which is what the rest of the chart
 * — crosshair, sub-panes, alerts, layout persistence — already understands. The
 * one difference is that `time` is SYNTHETIC: evenly spaced unit positions ending
 * at the last real bar, so the time axis can still label "when" each unit closed.
 *
 * The three properties that make a non-time series correct, and that a naive
 * implementation gets wrong:
 *
 *  1. EACH UNIT IS DRIVEN BY ONE RULE. A range bar closes when the range is
 *     reached; a line-break line only reverses after N consecutive closes on the
 *     other side; a Kagi line reverses only on a `reversal`-sized move. Mixing
 *     "the price moved" with "the bar closed" gives a series that depends on the
 *     time frame, which is the whole thing these charts exist to avoid.
 *
 *  2. THE OUTPUT IS BOUNDED. A pathological feed can produce thousands of units
 *     from one bar; every loop here has a hard guard, so a bad tick cannot hang
 *     the chart.
 *
 *  3. NO NaN / NO DEGENERATE UNITS. A unit with open == close and high == low
 *     cannot be painted and shows up as a gap; builders never emit one.
 *
 * Pure data in / data out — no canvas, no chart — so the geometry is unit-testable.
 *
 * @module chart/non-time/series
 */

/** Hard cap on units generated from a single time bar (a bad tick guard). */
export const MAX_UNITS_PER_BAR = 5000;

/** Give `units` evenly spaced times ending at `endT`, like renkoBricks does. */
function stampTimes(units, endT, stepSec) {
  const step = Math.max(1, stepSec || 60);
  const n = units.length;
  for (let i = 0; i < n; i++) {
    const u = units[i];
    u.time = endT - (n - 1 - i) * step;
    if (u.high == null) u.high = Math.max(u.open, u.close);
    if (u.low == null) u.low = Math.min(u.open, u.close);
    if (u.volume == null) u.volume = 0;
  }
  return units;
}

/**
 * Range bars: a bar closes when high - low reaches `range`, and the next bar
 * opens exactly where the last one closed.
 *
 * TradingView's definition walks the CLOSE of each time bar and opens a new range
 * bar whenever the accumulated move from the current bar's open reaches `range`.
 * Implemented here the same way, one unit per full range step.
 *
 * @param {Array} bars  real time bars
 * @param {number} range the price range of one unit (must be > 0)
 * @param {number} stepSec synthetic spacing
 */
export function rangeBars(bars, range, stepSec) {
  const out = [];
  if (!Array.isArray(bars) || !bars.length || !(range > 0)) return out;
  let open = bars[0].open;
  let hi = open, lo = open;
  let lastT = bars[0].time;
  let vol = 0;
  /* Closing a unit RESETS the running extremes to the new open: leaving the old
     high/low behind makes the next unit's high < its body, which cannot be
     painted (and was a real bug: 240 of 427 units had a body outside its range). */
  const flush = (close) => {
    out.push({ open, close, high: Math.max(hi, close, open), low: Math.min(lo, close, open), volume: vol, time: lastT });
    open = close;
    hi = close; lo = close;
    vol = 0;
  };
  for (const b of bars) {
    if (b == null || typeof b.close !== 'number' || !isFinite(b.close)) continue;
    lastT = b.time;
    vol += (isFinite(b.volume) ? b.volume : 0);
    if (b.high > hi) hi = b.high;
    if (b.low < lo) lo = b.low;
    let guard = 0;
    /* One range step at a time, so a single huge bar produces several units
       instead of one unit with a 10x range.
       The loop MUST be able to stop: after a flush the open moves to the new
       close, and re-seeding the extremes from the SAME bar would keep
       `hi - lo >= range` true forever for a tiny range — the guard then burned
       MAX_UNITS_PER_BAR iterations on EVERY bar (5000 x 13000 = a hung tab). The
       step is therefore bounded by how far the CLOSE still is from the open. */
    while (hi - lo >= range && guard++ < MAX_UNITS_PER_BAR && out.length < MAX_UNITS_PER_BAR) {
      const up = b.close >= open;
      flush(open + (up ? range : -range));
      hi = Math.max(open, b.close);
      lo = Math.min(open, b.close);
      if (Math.abs(b.close - open) < range) break;   // no further step is possible
    }
    if (b.high > hi) hi = b.high;
    if (b.low < lo) lo = b.low;
  }
  /* the tail (an unfinished range) is emitted only when it has a real body, so
     the last unit is paintable */
  if (hi > lo) {
    const close = (hi + lo) / 2;
    out.push({ open, close, high: hi, low: lo, volume: vol, time: lastT });
  }
  return stampTimes(out.filter((u) => u.high > u.low).slice(0, MAX_UNITS_PER_BAR), bars[bars.length - 1].time, stepSec);
}

/**
 * Line Break: a new line is drawn when the close breaks the previous line's
 * extreme, and a reversal needs `lines` consecutive closes beyond it.
 *
 * TradingView's Line Break with `lines = N`: prices must close beyond the extreme
 * of the last N lines. N=1 is the classic three-line break; N=3 needs three
 * consecutive closes, which produces FEWER, longer lines.
 *
 * @param {Array} bars
 * @param {number} lines 1..N consecutive closes required to reverse
 * @param {number} stepSec
 */
export function lineBreak(bars, lines, stepSec) {
  const out = [];
  if (!Array.isArray(bars) || !bars.length) return out;
  const need = Math.max(1, Math.min(10, Math.trunc(lines) || 3));

  /* Line Break, the way TradingView defines it: keep the HIGH of the last `need`
     lines and the LOW of them. A close above that high starts (or continues) an
     up-line; a close below the low starts a down-line. The first bar seeds the
     window, so the series has a direction before the first line is emitted. */
  const highs = [];   // the high of each line, newest last
  const lows = [];
  let dir = 0;
  let vol = 0;
  const pushLine = (from, to, t) => {
    out.push({
      open: from, close: to,
      high: Math.max(from, to), low: Math.min(from, to),
      volume: vol, time: t,
    });
    vol = 0;
    highs.push(Math.max(from, to));
    lows.push(Math.min(from, to));
    while (highs.length > need) { highs.shift(); lows.shift(); }
  };

  let prev = null;
  for (const b of bars) {
    if (b == null || typeof b.close !== 'number' || !isFinite(b.close)) continue;
    vol += (isFinite(b.volume) ? b.volume : 0);
    const c = b.close;
    if (prev == null) {
      /* seed the comparison window with the first close */
      highs.push(c);
      lows.push(c);
      while (highs.length > need) { highs.shift(); lows.shift(); }
      prev = c;
      continue;
    }
    const hi = Math.max(...highs);
    const lo = Math.min(...lows);
    if (dir === 0) {
      if (c > hi + 1e-12) { dir = 1; pushLine(lo, c, b.time); }
      else if (c < lo - 1e-12) { dir = -1; pushLine(hi, c, b.time); }
    } else if (dir === 1) {
      if (c > hi + 1e-12) pushLine(prev, c, b.time);
      else if (c < lo - 1e-12) { dir = -1; pushLine(hi, c, b.time); }
    } else {
      if (c < lo - 1e-12) pushLine(prev, c, b.time);
      else if (c > hi + 1e-12) { dir = 1; pushLine(lo, c, b.time); }
    }
    prev = c;
  }
  return stampTimes(out, bars[bars.length - 1].time, stepSec);
}

/**
 * Kagi: one continuous line that changes thickness with the trend and reverses
 * only after a `reversal` move against it. The series is emitted as bars whose
 * open/close are the line's endpoints, so the chart's line painter draws it.
 *
 * @param {Array} bars
 * @param {number} reversal price move that flips the line (must be > 0)
 * @param {number} stepSec
 */
export function kagi(bars, reversal, stepSec) {
  const out = [];
  if (!Array.isArray(bars) || !bars.length || !(reversal > 0)) return out;
  let dir = 0;
  let last = bars[0].close;
  let hi = last, lo = last;     // the extent of the current leg
  let vol = 0;
  const emit = (from, to, t) => {
    if (from === to) return;
    out.push({
      open: from, close: to, high: Math.max(from, to), low: Math.min(from, to),
      volume: vol, time: t, up: dir > 0,   // the painter uses this for thickness
    });
    vol = 0;
  };
  for (const b of bars) {
    if (b == null || typeof b.close !== 'number' || !isFinite(b.close)) continue;
    vol += (isFinite(b.volume) ? b.volume : 0);
    const c = b.close;
    if (dir === 0) {
      if (c >= last + reversal) { dir = 1; hi = c; emit(last, c, b.time); last = c; }
      else if (c <= last - reversal) { dir = -1; lo = c; emit(last, c, b.time); last = c; }
      continue;
    }
    if (dir === 1) {
      if (c > hi) { hi = c; emit(last, c, b.time); last = c; }
      else if (c <= hi - reversal) {
        dir = -1; lo = c; emit(last, c, b.time); last = c;
      }
    } else {
      if (c < lo) { lo = c; emit(last, c, b.time); last = c; }
      else if (c >= lo + reversal) {
        dir = 1; hi = c; emit(last, c, b.time); last = c;
      }
    }
  }
  return stampTimes(out, bars[bars.length - 1].time, stepSec);
}

/**
 * Point & Figure: the chart is a grid of COLUMNS, each a run of X's (up) or O's
 * (down) one `box` apart. A column only starts when price moves `reversal` boxes
 * AGAINST the current direction, which is why a bigger reversal gives fewer
 * columns — the roadmap's own acceptance test.
 *
 * Emitting bars keeps the chart's plumbing intact: a column becomes a bar whose
 * open/close are the first and last box of the run, and `pnf` carries what the
 * X/O painter needs (column index, direction, box count, the box size).
 *
 * @param {Array}  bars     real time bars
 * @param {number} box      price per box (> 0)
 * @param {number} reversal boxes needed to reverse (1..10)
 * @param {number} stepSec  synthetic spacing
 */
export function pointFigure(bars, box, reversal, stepSec) {
  const out = [];
  if (!Array.isArray(bars) || !bars.length || !(box > 0)) return out;
  const rev = Math.max(1, Math.min(10, Math.trunc(reversal) || 3));

  /* Work in BOX UNITS, not prices: every comparison becomes an integer step, so
     floating-point drift cannot create a phantom column.
     The reversal test is measured from the column's EXTREME in boxes:
       - an X column reverses when price falls `rev` boxes below its HIGH;
       - an O column reverses when price rises `rev` boxes above its LOW.
     Measuring from the body (the previous bug) made rev 1, 2 and 3 identical,
     because the first box was consumed by the column boundary. */
  const unit = (p) => Math.round(p / box);
  let dir = 0;
  let hiU = 0, loU = 0;          // the column's box extremes
  let colStartPrice = null;
  let colTime = null;
  let vol = 0;
  let column = 0;

  const emit = (price) => {
    if (colStartPrice == null) return;
    const boxes = Math.abs(unit(price) - unit(colStartPrice)) || 1;
    out.push({
      open: colStartPrice, close: price,
      high: Math.max(colStartPrice, price), low: Math.min(colStartPrice, price),
      volume: vol, time: colTime,
      pnf: { column, dir, boxes, box },
    });
    vol = 0;
  };

  for (const b of bars) {
    if (b == null || typeof b.close !== 'number' || !isFinite(b.close)) continue;
    vol += (isFinite(b.volume) ? b.volume : 0);
    const u = unit(b.close);
    if (dir === 0) {
      dir = 1; hiU = u; loU = u; colStartPrice = b.close; colTime = b.time;
      continue;
    }
    if (dir === 1) {
      if (u > hiU) { hiU = u; continue; }          // extend the X column
      if (hiU - u >= rev) {                         // reverse to O
        emit(hiU * box);
        dir = -1;
        /* The new O column's TOP is the old high minus ONE box, so the columns
           touch instead of sharing a box. `hiU` keeps that top; `loU` starts at
           the box that caused the reversal. Carrying `top` (rather than just
           `u`) is what keeps the two columns adjacent on the very next bar. */
        const top = hiU - 1;
        hiU = top; loU = u;
        colStartPrice = top * box;
        colTime = b.time;
        column++;
      }
    } else {
      if (u < loU) { loU = u; continue; }           // extend the O column
      if (u - loU >= rev) {                         // reverse to X
        emit(loU * box);
        dir = 1;
        /* mirror of the O case: the X column starts one box above the old low */
        const bottom = loU + 1;
        loU = bottom; hiU = u;
        colStartPrice = bottom * box;
        colTime = b.time;
        column++;
      }
    }
  }
  if (colStartPrice != null) emit(dir === 1 ? hiU * box : loU * box);
  return stampTimes(out, bars[bars.length - 1].time, stepSec);
}

/** The builders by chart style, so callers never branch on a string twice. */export const NON_TIME = {
  range: { label: 'Range bars', param: 'range', build: rangeBars },
  linebreak: { label: 'Line break', param: 'lines', build: lineBreak },
  kagi: { label: 'Kagi', param: 'reversal', build: kagi },
  pnf: { label: 'Point & Figure', param: 'box', build: pointFigure },
};

/**
 * Build the series for a non-time style, with the parameter read from the pane's
 * style options and a sensible default when it is missing (an unset parameter
 * must still produce a chart, not an empty one).
 *
 * @returns {{units: Array, param: number}}
 */
export function buildNonTime(style, bars, opts) {
  const o = opts || {};
  if (style === 'range') {
    const range = Number(o.range) > 0 ? Number(o.range) : autoRange(bars);
    return { units: rangeBars(bars, range, o.stepSec), param: range };
  }
  if (style === 'linebreak') {
    const lines = Math.max(1, Math.min(10, Math.trunc(Number(o.lines) || 3)));
    return { units: lineBreak(bars, lines, o.stepSec), param: lines };
  }
  if (style === 'kagi') {
    const rev = Number(o.reversal) > 0 ? Number(o.reversal) : autoRange(bars) * 2;
    return { units: kagi(bars, rev, o.stepSec), param: rev };
  }
  if (style === 'pnf') {
    const box = Number(o.box) > 0 ? Number(o.box) : autoRange(bars) / 2;
    const rev = Math.max(1, Math.min(10, Math.trunc(Number(o.pnfReversal) || 3)));
    return { units: pointFigure(bars, box, rev, o.stepSec), param: box, reversal: rev };
  }
  return { units: [], param: 0 };
}

/** A default range from the data: several average bar ranges per unit.
 *
 *  One ATR per unit is the obvious choice and it is wrong for the roadmap's own
 *  acceptance ("fewer units than time bars"): a range equal to the average bar
 *  range produces roughly ONE UNIT PER BAR, which is a time chart wearing a
 *  different hat. Three average ranges gives a genuinely coarser series while
 *  still reacting to volatility. */
export function autoRange(bars) {
  const list = (bars || []).filter((b) => b && isFinite(b.high) && isFinite(b.low)).slice(-200);
  if (!list.length) return 1;
  let sum = 0;
  for (const b of list) sum += Math.max(1e-9, b.high - b.low);
  return Math.max(1e-9, (sum / list.length) * 3);
}

export const NonTime = { MAX_UNITS_PER_BAR, rangeBars, lineBreak, kagi, pointFigure, buildNonTime, autoRange, NON_TIME };

export default NonTime;
