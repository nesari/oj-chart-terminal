/**
 * Chart style classes (ROUND364).
 *
 * Three families decide how data reaches the series and how every consumer
 * (legend, Pine/indicators, trade marks, crosshair, axis guard) indexes it:
 *
 *   NON_TIME    synthetic unit bars with evenly spaced synthetic times
 *               (renko, range, linebreak, kagi, pnf). pane.bars holds the real
 *               time bars for live ticks; pane._ntBars holds what is DRAWN and
 *               pane.barTimes holds the synthetic axis.
 *   DERIVED     time-based styles whose series values are transformed rows
 *               (heikin, columns, hlc, vcandles). The axis is still real time.
 *   TRANSFORMED union of both — the series never equals raw OHLC, so a
 *               close-vs-close consistency check is meaningless.
 */

export const NON_TIME_STYLES = Object.freeze(['renko', 'range', 'linebreak', 'kagi', 'pnf']);
export const DERIVED_STYLES = Object.freeze(['heikin', 'columns', 'hlc', 'vcandles']);

const NON_TIME_SET = new Set(NON_TIME_STYLES);
const DERIVED_SET = new Set(DERIVED_STYLES);

export function isNonTime(style) {
  return NON_TIME_SET.has(style);
}

export function isDerived(style) {
  return DERIVED_SET.has(style);
}

export function isTransformed(style) {
  return NON_TIME_SET.has(style) || DERIVED_SET.has(style);
}

/** The bars the SERIES actually draws, in axis order. Non-time styles draw
 *  synthetic units; every time-based style draws from pane.bars. */
export function displayBars(pane) {
  if (!pane) return [];
  if (NON_TIME_SET.has(pane.style) && Array.isArray(pane._ntBars) && pane._ntBars.length) {
    return pane._ntBars;
  }
  return pane.bars || [];
}

/** Drop every per-style derived cache (called when the data source or the
 *  style itself is replaced, before setPaneData rebuilds the state). */
export function resetStyleState(pane) {
  if (!pane) return;
  pane._ntBars = null;
  pane._ntSrcT = null;
  pane._ntParamCache = null;
  pane._haPrev = null;
  pane._haLast = null;
  pane._colBase = null;
  pane._vcMaxVol = null;
  pane._hlcColors = null;
  pane._nontimeParam = null;
  pane._renkoSize = null;
}

export default { NON_TIME_STYLES, DERIVED_STYLES, isNonTime, isDerived, isTransformed, displayBars, resetStyleState };
