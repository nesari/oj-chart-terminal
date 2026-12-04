/**
 * ROUND348 / roadmap P12c-01 — TPO (Time Price Opportunity) profiles.
 *
 * A TPO profile is the VOLUME profile's sibling with a different currency: instead
 * of summing volume per price level it counts TIME — how many bars (or time
 * periods) traded at each level. Everything else is the same shape: bin the range,
 * find the POC, grow the value area, draw letters.
 *
 * Reusing `volume-profile.js` for the binning is the point of this module. The
 * distribution rule there is already correct and already gated: a bar shares its
 * weight across every bin its range touches, proportional to the overlap. Writing
 * a second binner for TPO is exactly the "two implementations drift" mistake P8-02
 * was written to avoid — and a TPO whose bins disagree with the profile drawn
 * beside it is a chart that contradicts itself.
 *
 * What is genuinely different, and lives here:
 *
 *  1. THE WEIGHT IS TIME, NOT VOLUME. One bar contributes 1 (or its share of one),
 *     so a volume-less feed is not "approximated" — a TPO chart is meaningful with
 *     no volume at all. That is why this does not report `approximated`.
 *
 *  2. THE LETTERS. Each bar is labelled with a letter cycling A-Z through a
 *     period (a session, or a configurable period length). Two bars in the same
 *     period at the same level show as two letters stacked in one cell — which is
 *     what "TPO" means on a TradingView profile.
 *
 *  3. THE CELL GRID, because a letter grid needs to know which rows have content
 *     and how wide each row is. Drawing that from the bins at paint time would
 *     make the letters drift from the histogram the moment either changed.
 *
 * @module chart/tpo
 */

import { rows as vpRows, poc as vpPoc } from './volume-profile.js';

export const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export const DEFAULT_PERIOD_BARS = 30;   // bars per letter (TradingView's default is time-based)

/**
 * Count time per price bin over `[i0..i1]`.
 *
 * @param {Array} bars
 * @param {number} i0
 * @param {number} i1
 * @param {object} [opts]  { bins, periodBars, serverOffSec, daySec }
 * @returns {{prof, letters, rows, periodBars, periods}|null}
 */
export function build(bars, i0, i1, opts) {
  const o = opts || {};
  const periodBars = Math.max(1, Math.trunc(Number(o.periodBars) || DEFAULT_PERIOD_BARS));
  const a = Math.max(0, Math.floor(i0 == null ? 0 : i0));
  const b = Math.min((bars || []).length - 1, Math.floor(i1 == null ? (bars || []).length - 1 : i1));
  if (b < a) return null;

  /* ROUND348: the binner is asked for a TIME profile by passing volume-less bars.
     `rows()` already falls back to weight 1 when no bar carries volume, but passing
     the bars with `volume: 0` makes the intent explicit and keeps the result
     independent of whatever the feed happens to report. */
  const timeBars = [];
  for (let i = a; i <= b; i++) {
    const bar = bars[i];
    if (!bar) continue;
    timeBars.push({ high: bar.high, low: bar.low, close: bar.close, open: bar.open, time: bar.time, volume: 0 });
  }
  const prof = vpRows(timeBars, 0, timeBars.length - 1, { bins: o.bins });
  if (!prof) return null;

  const va = vpPoc(prof, o.vaPct);
  const nb = prof.bins.length;
  /* the value area is a BIN RANGE (vaLo..vaHi). Spread it into the list of bin
     indices the legend and the painter iterate. */
  const valueArea = [];
  if (va && isFinite(va.vaLo) && isFinite(va.vaHi)) {
    for (let k = va.vaLo; k <= va.vaHi; k++) if (k >= 0 && k < nb) valueArea.push(k);
  }
  /* letter index per bar: A-Z cycling within the window, one letter per PERIOD */
  const letters = [];
  let periods = 0;
  for (let i = a; i <= b; i++) {
    const k = Math.floor((i - a) / periodBars);
    letters.push({
      letter: LETTERS[k % LETTERS.length],
      period: k,
      time: bars[i] ? bars[i].time : null,
    });
    if (i === a || Math.floor((i - 1 - a) / periodBars) !== k) periods = k + 1;
  }

  /* the cell grid: for each bar, the bins its range covers (the same rule rows()
     used), so a painter's letters land on exactly the histogram's rows */
  const step = prof.step;
  const grid = [];
  for (let i = a; i <= b; i++) {
    const bar = bars[i];
    if (!bar || !isFinite(bar.high) || !isFinite(bar.low)) continue;
    const first = Math.max(0, Math.min(nb - 1, Math.floor((bar.low - prof.lo) / step)));
    const last = Math.max(0, Math.min(nb - 1, Math.floor((bar.high - prof.lo) / step)));
    grid.push({ binFrom: first, binTo: last, letter: letters[i - a] ? letters[i - a].letter : '?' });
  }

  /* per-row occupancy: how many letters each bin row holds, and its width in cells */
  const cells = new Array(nb).fill(0);
  for (const g of grid) for (let k = g.binFrom; k <= g.binTo; k++) cells[k]++;
  const maxCells = cells.reduce((m, c) => Math.max(m, c), 0);

  return {
    prof, va, letters, grid, cells, maxCells, periodBars, periods,
    lo: prof.lo, hi: prof.hi, step, bins: nb,
    /* the same anchors a volume profile exposes, named for time.
       `poc` is the PRICE (what a legend shows); `pocIndex` is the bin. */
    poc: va ? va.pocPrice : null,
    pocIndex: va ? va.poc : null,
    valueArea,
    /* `approximated` is deliberately NOT forwarded: this chart asked the binner
       for TIME, so a feed without volume is normal, not degraded. */
  };
}

/** The abbreviations a profile legend shows. */
export function summary(tpo) {
  if (!tpo) return { poc: null, vah: null, val: null, periods: 0, letters: 0 };
  const va = tpo.valueArea || [];
  let vah = null, val = null;
  if (va.length) {
    vah = Math.max(...va);
    val = Math.min(...va);
  }
  return {
    poc: tpo.poc,
    vah, val,
    periods: tpo.periods,
    letters: tpo.letters.length,
  };
}

export const TPO = { LETTERS, DEFAULT_PERIOD_BARS, build, summary };

export default TPO;
