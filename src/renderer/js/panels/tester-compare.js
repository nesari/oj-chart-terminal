/**
 * Compare two strategies (ROUND327 / roadmap P5-04)
 *
 * Two reports side by side, a delta per metric, and both equity curves on one chart.
 *
 * WHY THE MATH IS PURE AND HERE. "Which one is better" is not a number, it is a set
 * of comparisons whose SIGN matters: a lower drawdown is better, a higher profit
 * factor is better, and a delta of "0.00" on a metric where one strategy is
 * undefined (no losing trades, so no profit factor) is a LIE dressed as a tie. So
 * each row carries a `dir` — which way is better — and a `cmp()` that returns
 * `better | worse | same | n/a`, never a bare subtraction.
 *
 * TWO THINGS THAT ARE DELIBERATELY NOT COMPARED WITH A DELTA:
 *   - the trade COUNT. 200 trades at +$10 each is not "better" than 20 at +$100, and
 *     a green delta on it tells the user nothing true.
 *   - anything with no denominator. A profit factor of Infinity (wins, no losses)
 *     minus a finite one is Infinity; showing "+∞" is honest, showing a number is
 *     not. `cmp` reports those as `n/a` with the reason attached so the panel can
 *     say why instead of printing a dash.
 *
 * @module panels/tester-compare
 */

import { summaryOf } from './tester-csv.js';

/** Which direction is better for a metric: +1 higher, -1 lower, 0 neither. */
const BETTER = {
  net: 1, grossP: 1, grossL: -1, maxDD: -1, maxDDpct: -1, maxRU: 1,
  sharpe: 1, sortino: 1, profitFactor: 1, winPct: 1, avg: 1, avgW: 1,
  avgL: 1, ratio: 1, largestW: 1, largestL: 1,
  trades: 0, wins: 0, losses: 0, bars: 0,
};

/** The metrics the comparison shows, in reading order. `get` reads the summary. */
const METRICS = [
  { key: 'net', label: 'Net Profit', get: (S) => S.all.net, money: true },
  { key: 'ret', label: 'Return', get: (S, r) => ((r.initialCapital > 0) ? (S.all.net / r.initialCapital) * 100 : NaN), pct: true },
  { key: 'maxDDpct', label: 'Max Drawdown %', get: (S) => S.shared.maxDDPct, pct: true },
  { key: 'profitFactor', label: 'Profit Factor', get: (S) => S.all.profitFactor, num: 3 },
  { key: 'sharpe', label: 'Sharpe', get: (S) => S.all.sharpe, num: 3 },
  { key: 'sortino', label: 'Sortino', get: (S) => S.all.sortino, num: 3 },
  { key: 'winPct', label: 'Percent Profitable', get: (S) => S.all.winPct, pct: true },
  { key: 'avg', label: 'Avg Trade', get: (S) => S.all.avg, money: true },
  { key: 'ratio', label: 'Avg Win / Avg Loss', get: (S) => S.all.ratio, num: 3 },
  { key: 'trades', label: 'Closed Trades', get: (S) => S.all.n, int: true },
  { key: 'maxRU', label: 'Max Run-up', get: (S) => S.shared.maxRU, money: true },
  { key: 'grossP', label: 'Gross Profit', get: (S) => S.all.grossP, money: true },
  { key: 'grossL', label: 'Gross Loss', get: (S) => S.all.grossL, money: true },
];

const Compare = {
  METRICS, BETTER,

  /**
   * `cmp(a, b, dir)` — the ONLY place a comparison is decided.
   *
   * Returns `{ kind, delta }`:
   *   kind  'better' | 'worse' | 'same' | 'n/a'
   *   delta a - b when both are real; null otherwise
   *
   * `dir` is the metric's BETTER direction (+1 / -1 / 0). A `dir` of 0 means the
   * metric is descriptive (a trade count, an average bar count): it can be shown
   * side by side but "better" has no meaning, so the kind is 'same' with a null
   * delta rather than a false winner.
   */
  cmp(a, b, dir) {
    /* `Number(null)` is 0 and `Number('')` is 0, so a missing value would silently
       become a real zero and compare as "this strategy made nothing". Reject the
       nullish/empty forms FIRST. */
    const missing = (v) => v == null || v === '' || (typeof v === 'number' && !isFinite(v));
    if (missing(a) || missing(b)) return { kind: 'n/a', delta: null };
    const fa = Number(a), fb = Number(b);
    if (!isFinite(fa) || !isFinite(fb)) {
      /* Infinity is a REAL value for profit factor / ratio (no losing trades). It is
         not comparable arithmetically, so say so instead of printing Infinity-1. */
      return { kind: 'n/a', delta: null };
    }
    if (dir === 0) return { kind: 'same', delta: null };
    const d = fa - fb;
    /* an epsilon relative to the magnitudes: two Sharpe ratios of 1.2345678901 and
       1.23456789011 are the same number on screen and must not paint one green. */
    const scale = Math.max(1, Math.abs(fa), Math.abs(fb));
    if (Math.abs(d) <= 1e-9 * scale) return { kind: 'same', delta: 0 };
    return { kind: (d * dir > 0) ? 'better' : 'worse', delta: d };
  },

  /** The summary of a report, tolerating a null report (an empty slot). */
  summaryOf(rep) { try { return summaryOf(rep || {}); } catch (e) { return null; } },

  /**
   * The rows for the panel: `{ key, label, a, b, cmp, sampleA, sampleB }` where
   * `a`/`b` are pre-formatted strings and `cmp` is `{ kind, delta, deltaText }`.
   *
   * A missing report yields em dashes and an 'n/a' comparison — never a zero, which
   * would read as "this strategy made nothing".
   */
  rows(repA, repB, opts) {
    const o = opts || {};
    const fmt = o.format || ((v, m) => String(v));
    const A = repA ? this.summaryOf(repA) : null;
    const B = repB ? this.summaryOf(repB) : null;
    return METRICS.map((m) => {
      const va = A ? m.get(A, repA) : NaN;
      const vb = B ? m.get(B, repB) : NaN;
      const dir = BETTER[m.key] != null ? BETTER[m.key] : 0;
      const c = this.cmp(va, vb, dir);
      /* the delta is formatted with the metric's own formatter, so "+5.20" means
         five dollars on a money row and five points on a Sharpe row */
      let deltaText = '';
      if (c.delta != null && c.delta !== 0) {
        const sign = c.delta > 0 ? '+' : '';
        deltaText = sign + fmt(Math.abs(c.delta), m).replace(/^-/, c.delta < 0 ? '-' : '');
        /* fmt() may itself be signed; strip and re-apply so the sign is once */
      }
      return {
        key: m.key, label: m.label, dir,
        a: fmt(va, m), b: fmt(vb, m),
        cmp: { kind: c.kind, delta: c.delta, deltaText },
        sampleA: va, sampleB: vb,
      };
    });
  },

  /**
   * Overlay both equity curves, normalised to PERCENT return so two strategies with
   * different capital (or a different number of bars) are comparable at all.
   * Returns `{ series: [{ name, points: [{ t, v }] }], mn, mx }` with `t` normalised
   * to 0..1 of each series' own span, so the x axis is "time since start".
   */
  overlay(repA, repB) {
    const one = (rep) => {
      if (!rep) return null;
      const perf = rep.perf || {};
      const cap = (typeof perf.capital === 'number' && isFinite(perf.capital) && perf.capital > 0)
        ? perf.capital : (rep.initialCapital || 0);
      const eq = (perf.equity || [])
        .filter((p) => p && isFinite(p.t) && typeof p.v === 'number' && isFinite(p.v));
      if (eq.length < 2 || !(cap > 0)) return null;
      const t0 = eq[0].t, t1 = eq[eq.length - 1].t;
      const points = eq.map((p) => ({
        t: (p.t - t0) / Math.max(1e-9, t1 - t0),
        v: ((p.v - cap) / cap) * 100,
      }));
      return { name: String(rep.title || 'strategy'), points };
    };
    const a = one(repA), b = one(repB);
    const series = [];
    let mn = Infinity, mx = -Infinity;
    for (const s of [a, b]) {
      if (!s) continue;
      series.push(s);
      for (const p of s.points) { if (p.v < mn) mn = p.v; if (p.v > mx) mx = p.v; }
    }
    if (!series.length) return { series: [], mn: 0, mx: 0 };
    if (!isFinite(mn)) mn = 0;
    if (!isFinite(mx)) mx = 0;
    if (mx - mn < 1e-9) { mn -= 1; mx += 1; }
    return { series, mn, mx };
  },
};

export { Compare, METRICS };
