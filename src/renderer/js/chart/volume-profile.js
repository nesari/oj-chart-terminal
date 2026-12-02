/**
 * Automatic Volume Profile: per-session and visible-range (ROUND338 / roadmap P8-02)
 *
 * The app already had a volume-profile ENGINE (drawing/tools2/analysis.js, ROUND289)
 * but only as two DRAGGABLE TOOLS: you anchor one by hand and it stays where you put
 * it. What the roadmap asks for is the automatic overlay TradingView draws — a session
 * profile that follows the day, and a visible-range profile that recomputes as you pan.
 *
 * This module is the COMPUTATION, extracted so it is pure, cacheable and testable:
 *   rows()   bins of volume over a price range
 *   poc()    the point of control and the value area
 *   cacheKey the identity of a computation, so a pan does not re-bin 5000 bars
 *
 * FOUR DECISIONS THAT DECIDE WHETHER THE OVERLAY IS HONEST:
 *
 *  1. WHICH BARS BELONG TO A SESSION. "The day" is the BROKER's day, not the user's
 *     timezone — a session profile that splits at local midnight draws two half
 *     profiles for a market that never closed. `sessionStartOf` takes the broker
 *     offset and buckets by it.
 *
 *  2. WHERE A BAR'S VOLUME GOES. A bar spans a RANGE and has one volume. Putting the
 *     whole volume at the midpoint is what the old engine does, and it is fine for a
 *     hand-drawn tool; for an automatic overlay it visibly pegs every session's POC to
 *     the middle of the range. This distributes across every bin the bar TOUCHES,
 *     weighted by overlap — the standard "range distribution" — so a wide bar feeds
 *     the whole zone it traded through.
 *
 *  3. WHAT HAPPENS WITH NO VOLUME. A feed can send 0 (or nothing). Weighting by the
 *     bar count is a documented approximation; weighting by 1 per bar is the old
 *     behaviour and makes a volume profile of a volume-less feed look like a time
 *     profile, which is fine as long as it is not presented as volume.
 *
 *  4. CACHING BY IDENTITY, NOT BY TIME. The visible profile must recompute on pan and
 *     NOT on a tick that changed nothing. The cache key is derived from the inputs
 *     (bar range, bin count, VA%), so an unrelated re-render is free.
 *
 * @module chart/volume-profile
 */

/** Value-area default: TV uses 70%. */
const VA_DEFAULT = 70;
const BINS_DEFAULT = 24;

/**
 * The broker-session day that contains `t` (epoch seconds), as the day's START.
 * `serverOffSec` is the same offset the chart axis uses, so the profile's day is the
 * day the market closed on, not the user's.
 */
function sessionStartOf(t, serverOffSec, daySec) {
  const off = Number(serverOffSec) || 0;
  const day = Number(daySec) > 0 ? Number(daySec) : 86400;
  const shifted = Number(t) + off;
  return Math.floor(shifted / day) * day - off;
}

/** True when `t` is in the same broker session as `anchor`. */
function sameSession(t, anchor, serverOffSec, daySec) {
  return sessionStartOf(t, serverOffSec, daySec) === sessionStartOf(anchor, serverOffSec, daySec);
}

/**
 * Bin the bars in `[i0..i1]` into a profile.
 *
 * Distribution: every bin the bar's [low, high] TOUCHES gets a share of its volume
 * proportional to how much of the bar's range falls in that bin. A bar entirely inside
 * one bin puts everything there; a bar spanning four bins splits four ways by overlap.
 *
 * Returns `{ bins, n, step, lo, hi, maxV, totV, approximated }` or null when the range
 * is degenerate (no bars, or hi == lo with nothing to bin).
 */
function rows(bars, i0, i1, opts) {
  const o = opts || {};
  const list = bars || [];
  const a = Math.max(0, Math.floor(i0 == null ? 0 : i0));
  const b = Math.min(list.length - 1, Math.floor(i1 == null ? list.length - 1 : i1));
  if (b < a || !list.length) return null;
  let lo = Infinity, hi = -Infinity;
  for (let i = a; i <= b; i++) {
    const bar = list[i];
    if (!bar) continue;
    if (isFinite(bar.low) && bar.low < lo) lo = bar.low;
    if (isFinite(bar.high) && bar.high > hi) hi = bar.high;
  }
  if (!isFinite(lo) || !isFinite(hi)) return null;
  if (!(hi > lo)) hi = lo + 1e-9;          /* a flat window still needs a scale */
  const NB = Math.max(2, Math.min(200, Math.round(Number(o.bins) || BINS_DEFAULT)));
  const step = (hi - lo) / NB;
  const bins = new Array(NB).fill(0);
  let maxV = 0, totV = 0;
  /* did any bar carry a real volume? if none did, the profile is a TIME profile and
     the caller must be told rather than presenting it as volume */
  let sawVolume = false;
  for (let i = a; i <= b; i++) {
    const bar = list[i];
    if (!bar || !isFinite(bar.high) || !isFinite(bar.low)) continue;
    const v = Number(bar.volume);
    const weight = (isFinite(v) && v > 0) ? v : 1;
    if (isFinite(v) && v > 0) sawVolume = true;
    const bl = bar.low, bh = bar.high;
    /* ROUND338 BUGFIX: `span` was clamped up to `step * 1e-6` for a zero-range bar,
       but that fake span then became the DENOMINATOR for every bar — so a one-cent
       bar inside a ten-cent bin distributed across all ten bins at 1/10 each instead
       of landing in one. The guard belongs on the DIVISOR only, after the real span
       has been measured. */
    const realSpan = bh - bl;
    const first = Math.max(0, Math.min(NB - 1, Math.floor((bl - lo) / step)));
    const last = Math.max(0, Math.min(NB - 1, Math.floor((bh - lo) / step)));
    /* split the weight across the bins the bar's range covers, by overlap */
    let given = 0;
    for (let k = first; k <= last; k++) {
      const binLo = lo + k * step;
      const binHi = binLo + step;
      const ov = Math.max(0, Math.min(bh, binHi) - Math.max(bl, binLo));
      /* a zero-range bar owns the ONE bin it sits in; otherwise share by overlap */
      const share = realSpan > 1e-12 ? (ov / realSpan) : (k === first ? 1 : 0);
      if (share <= 0) continue;
      bins[k] += weight * share;
      given += share;
    }
    /* a bar that touched nothing (rounding at the edge) goes to its midpoint bin */
    if (given <= 1e-12) {
      const mid = (bl + bh) / 2;
      const bi = Math.max(0, Math.min(NB - 1, Math.floor((mid - lo) / step)));
      bins[bi] += weight;
    }
    totV += weight;
  }
  for (const v of bins) if (v > maxV) maxV = v;
  if (!(maxV > 0)) return null;
  return {
    bins, n: b - a + 1, step, lo, hi, maxV, totV,
    approximated: !sawVolume,
    from: a, to: b,
  };
}

/**
 * POC + value area.
 *
 * The value area grows OUTWARD FROM THE POC, always taking the heavier neighbour —
 * that is TV's rule, and it is not the same as "the bins around the POC", which would
 * include a thin bin because it happens to be adjacent.
 *
 * `vaPct` is a PERCENT (70 = 70%).
 */
function poc(prof, vaPct) {
  if (!prof || !prof.bins || !prof.bins.length) return null;
  const bins = prof.bins;
  const NB = bins.length;
  let best = 0;
  for (let i = 1; i < NB; i++) if (bins[i] > bins[best]) best = i;
  const pct = Math.max(1, Math.min(100, Number(vaPct) || VA_DEFAULT)) / 100;
  let acc = bins[best];
  let a = best, b = best;
  const target = prof.totV * pct;
  /* bounded: at most NB steps each way, so a degenerate profile cannot loop */
  for (let guard = 0; guard < NB && acc < target; guard++) {
    const left = a > 0 ? bins[a - 1] : -1;
    const right = b < NB - 1 ? bins[b + 1] : -1;
    if (left < 0 && right < 0) break;
    if (right >= left) { b++; acc += Math.max(0, right); }
    else { a--; acc += Math.max(0, left); }
  }
  const priceOf = (i) => prof.lo + (i + 0.5) * prof.step;
  return {
    poc: best, pocPrice: priceOf(best),
    vaLo: a, vaHi: b,
    vaLoPrice: prof.lo + a * prof.step,
    vaHiPrice: prof.lo + (b + 1) * prof.step,
    coverage: prof.totV > 0 ? Math.round((acc / prof.totV) * 1000) / 10 : 0,
  };
}

/**
 * The identity of a computation. The overlay re-renders on every pan frame and every
 * price tick; this key lets it skip the work when neither the bar range nor the
 * settings changed. Time is deliberately NOT part of the key.
 */
function cacheKey(opts) {
  const o = opts || {};
  return [o.mode || '', o.symbol || '', o.i0 == null ? -1 : o.i0, o.i1 == null ? -1 : o.i1,
    o.bins == null ? BINS_DEFAULT : o.bins, o.vaPct == null ? VA_DEFAULT : o.vaPct,
    o.day == null ? '' : o.day].join('|');
}

/**
 * The bar range for a mode, given the bars the pane holds.
 *
 *   session  the broker day containing `anchor` (the newest bar by default)
 *   visible  the bars on screen, from the manager's logical range
 *   all      everything loaded (the fallback when the manager has no range yet)
 *
 * Returns `{ i0, i1 }` or null when there is nothing to profile.
 */
function rangeFor(mode, bars, ctx) {
  const c = ctx || {};
  const list = bars || [];
  if (list.length < 2) return null;
  if (mode === 'session') {
    const anchorIdx = Number.isFinite(c.anchorIdx) ? c.anchorIdx : list.length - 1;
    const idx = Math.max(0, Math.min(list.length - 1, Math.floor(anchorIdx)));
    const anchorT = list[idx].time;
    let i0 = idx, i1 = idx;
    while (i0 > 0 && sameSession(list[i0 - 1].time, anchorT, c.serverOffSec, c.daySec)) i0--;
    while (i1 < list.length - 1 && sameSession(list[i1 + 1].time, anchorT, c.serverOffSec, c.daySec)) i1++;
    return (i1 - i0 >= 1) ? { i0, i1 } : null;
  }
  if (mode === 'visible') {
    const from = c.from, to = c.to;
    if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
    const i0 = Math.max(0, Math.floor(from));
    const i1 = Math.min(list.length - 1, Math.ceil(to));
    return (i1 - i0 >= 1) ? { i0, i1 } : null;
  }
  return { i0: 0, i1: list.length - 1 };
}

export {
  rows, poc, cacheKey, rangeFor, sessionStartOf, sameSession,
  VA_DEFAULT, BINS_DEFAULT,
};
