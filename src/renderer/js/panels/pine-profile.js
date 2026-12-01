/**
 * Lightweight Pine profiler (ROUND330 / roadmap P6-04)
 *
 * Answers one question per script: "is this costing me frames?"
 *
 *   run time      how long the last full pass took (ms)
 *   bars          how many bars that pass consumed, so runs are comparable
 *   bars/sec      throughput — the honest number, because a 5000-bar script and a
 *                 500-bar script have different run times by design
 *   runs          how many timed passes were seen, so one lucky fast run is not
 *                 mistaken for the steady state
 *   SLOW          a flag when the run exceeds a threshold
 *
 * WHY THE THRESHOLD IS ON THE RATE AS WELL AS THE TOTAL. A 20ms pass over 5000 bars
 * is 250k bars/sec and healthy; a 20ms pass over 200 bars is 10k bars/sec and the
 * script is doing something quadratic per bar. Flagging only the absolute run time
 * would blame the user with a long chart, which is exactly the wrong lesson.
 *
 * WHY A RING AND NOT A SINGLE VALUE. `lastRunMs` already exists and is a single
 * number; a single sample cannot tell "steady 40ms" from "40ms once, then 4ms" — and
 * that difference is a performance bug versus a cold cache. The ring keeps the last
 * N so median/max are meaningful.
 *
 * Pure: `record()` returns the new state, so the panel renders from data and the
 * gate can drive a hundred scenarios without a clock.
 *
 * @module panels/pine-profile
 */

const RING = 20;
/** Absolute floor: below this a pass is not a frame problem on any hardware, so a
 *  short run is never flagged for its duration alone. */
const SLOW_MS = 120;
/** Bars/sec below which a script is doing too much per bar. */
const SLOW_BARS_PER_SEC = 20000;

/** Median of a numeric list (0 for an empty one). */
function median(list) {
  const a = (list || []).filter((v) => typeof v === 'number' && isFinite(v)).slice().sort((x, y) => x - y);
  if (!a.length) return 0;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

const Profile = {
  RING, SLOW_MS, SLOW_BARS_PER_SEC,

  /** A fresh STATE for one script: the raw samples, which is what `record()` takes
   *  and returns. `view()` is the derived shape the panel renders. Keeping them
   *  distinct matters — an earlier version had `record()` accept the VIEW, which
   *  reports `runs` as a COUNT, so feeding a view back in crashed on `.slice`. */
  init() { return { runs: [], bars: [] }; },

  /**
   * Record one full pass. Returns the NEW state (never mutates the input), in the
   * STATE shape so it can be passed back in.
   *
   * `ms` is the wall time and `bars` the bars consumed. A pass with no bars is
   * ignored: bars/sec would divide by zero, and a "run" that did nothing is not
   * evidence about the script's cost.
   */
  record(state, ms, bars, at) {
    const st = (state && Array.isArray(state.runs)) ? state : this.init();
    const runMs = Number(ms);
    const nBars = Number(bars);
    if (!isFinite(runMs) || runMs < 0 || !isFinite(nBars) || nBars <= 0) {
      return { runs: (st.runs || []).slice(), bars: (st.bars || []).slice(), at: st.at || 0 };
    }
    const runs = (st.runs || []).slice();
    const barList = (st.bars || []).slice();
    runs.push(Math.round(runMs * 100) / 100);
    barList.push(nBars);
    while (runs.length > RING) runs.shift();
    while (barList.length > RING) barList.shift();
    return { runs, bars: barList, at: at == null ? Date.now() : Number(at) };
  },

  /** Everything the panel needs, computed from the STATE. */
  view(state) {
    const st = state || this.init();
    const runs = Array.isArray(st.runs) ? st.runs : [];
    const barsList = Array.isArray(st.bars) ? st.bars : [];
    const last = runs.length ? runs[runs.length - 1] : null;
    const lastBars = barsList.length ? barsList[barsList.length - 1] : 0;
    const med = median(runs);
    /* throughput from the MOST RECENT pass — the one the user just caused */
    const barsPerSec = (last != null && lastBars > 0 && last > 0)
      ? Math.round((lastBars / last) * 1000)
      : 0;
    const totalBars = runs.reduce((n, _, i) => n + (barsList[i] || 0), 0);
    const totalMs = runs.reduce((n, v) => n + v, 0);
    const avgBarsPerSec = (totalMs > 0 && totalBars > 0) ? Math.round((totalBars / totalMs) * 1000) : 0;
    const maxMs = runs.length ? Math.max.apply(null, runs) : 0;
    const slow = this.isSlow(last, barsPerSec, runs.length);
    return {
      runs: runs.length,
      last,
      lastBars,
      median: Math.round(med * 100) / 100,
      max: Math.round(maxMs * 100) / 100,
      barsPerSec,
      avgBarsPerSec,
      at: st.at || 0,
      slow,
      /* a short human summary the panel can print without re-deriving anything */
      note: this.note(last, lastBars, barsPerSec, runs.length, slow),
    };
  },

  /**
   * Is this script slow? Either the pass takes longer than a frame budget by a wide
   * margin, OR the throughput is poor. Both need at least two samples before the
   * flag is trusted — one cold run is not evidence, and a flag that flickers on the
   * first render teaches the user to ignore it.
   */
  isSlow(lastMs, barsPerSec, samples) {
    if (lastMs == null || !isFinite(lastMs)) return false;
    if ((samples || 0) < 2) return false;
    if (lastMs >= SLOW_MS) return true;
    return barsPerSec > 0 && barsPerSec < SLOW_BARS_PER_SEC;
  },

  /** One line for the panel. */
  note(lastMs, bars, barsPerSec, samples, slow) {
    if (lastMs == null) return 'no full run yet';
    if (!samples || samples < 2) return 'timing…';
    const ms = Math.round(lastMs * 10) / 10;
    const rate = barsPerSec >= 1000
      ? (Math.round(barsPerSec / 100) / 10) + 'k bars/s'
      : barsPerSec + ' bars/s';
    return ms + ' ms · ' + bars + ' bars · ' + rate + (slow ? ' · SLOW' : '');
  },

  /**
   * Order the rows worst-first for the panel: a profiler whose list is in insertion
   * order makes the user find the problem, which is the work the profiler was
   * supposed to do.
   */
  rank(rows) {
    return (rows || []).slice().sort((a, b) => {
      /* slow first, then the slowest last pass, then the worst throughput */
      if (!!b.slow !== !!a.slow) return b.slow ? 1 : -1;
      const am = a.last == null ? -1 : a.last;
      const bm = b.last == null ? -1 : b.last;
      if (bm !== am) return bm - am;
      return (a.barsPerSec || 0) - (b.barsPerSec || 0);
    });
  },
};

export { Profile, median, RING, SLOW_MS, SLOW_BARS_PER_SEC };
