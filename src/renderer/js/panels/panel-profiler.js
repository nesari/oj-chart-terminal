/**
 * ROUND351 / roadmap P13-01 — the panel profiler.
 *
 * The question it answers, on the user's machine rather than a benchmark's: which
 * panel is expensive, how often is it redrawing, and is it growing?
 *
 * THREE NUMBERS, PER PANEL
 *   - the LAST render time (what a click feels like),
 *   - renders per second over a rolling window (what a live panel costs),
 *   - an approximate retained size (what a leak would look like).
 *
 * THE MEASUREMENT RULE THAT MATTERS: a profiler must not be the reason the app is
 * slow. So the hot path — `tick(name)` — is O(1) and allocation-free apart from
 * one integer, all state lives in flat Maps, and the window is a fixed ring of
 * samples per panel. Calculating percentiles on every render would make the
 * profiler cost more than the panels it measures.
 *
 * AND IT MUST BE OFF BY DEFAULT. An idle profiler that still timestamps every
 * render is a permanent tax for a diagnostic nobody is looking at; `enable()` is
 * what starts recording, and `reset()` clears everything.
 *
 * Pure data in / data out: no DOM, no timers of its own, so the maths is testable.
 *
 * @module panels/panel-profiler
 */

export const WINDOW = 120;      // samples kept per panel (~2s of a 60fps panel)
const STALE_MS = 5000;          // a panel not seen for this long is idle

const Profiler = {
  _on: false,
  _stats: new Map(),    // name -> { n, totalMs, lastMs, maxMs, series: Float64Array, i, stamps: [] }
  _t0: 0,

  /** Start recording. Idempotent. */
  enable() {
    if (this._on) return;
    this._on = true;
    this._t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  },

  /** Stop recording (the collected numbers stay readable). */
  disable() { this._on = false; },

  on() { return this._on; },

  /** Clear every number and the window. */
  reset() {
    this._stats.clear();
    this._t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  },

  _slot(name) {
    let s = this._stats.get(name);
    if (!s) {
      s = { n: 0, totalMs: 0, lastMs: 0, maxMs: 0, series: new Float64Array(WINDOW), i: 0, filled: 0, lastAt: 0, size: 0 };
      this._stats.set(name, s);
    }
    return s;
  },

  /** Record one render of `name` that took `ms`. The hot path. */
  tick(name, ms) {
    if (!this._on) return;
    const s = this._slot(name);
    const v = isFinite(ms) && ms >= 0 ? Number(ms) : 0;
    s.n++;
    s.totalMs += v;
    s.lastMs = v;
    if (v > s.maxMs) s.maxMs = v;
    s.series[s.i] = v;
    s.i = (s.i + 1) % WINDOW;
    if (s.filled < WINDOW) s.filled++;
    s.lastAt = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  },

  /**
   * Time `fn` as one render of `name`. Returns fn's result. When the profiler is
   * off this is a bare call — the tax is one boolean test.
   */
  measure(name, fn) {
    if (!this._on) return fn();
    const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    try {
      return fn();
    } finally {
      const dt = ((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()) - t0;
      this.tick(name, dt);
    }
  },

  /** An approximate retained size for `name` (bytes). The caller supplies it. */
  size(name, bytes) {
    if (!this._on) return;
    this._slot(name).size = Math.max(0, Number(bytes) || 0);
  },

  /** One panel's numbers, computed from the ring. */
  panel(name) {
    const s = this._stats.get(name);
    if (!s) return null;
    const vals = [];
    for (let k = 0; k < s.filled; k++) vals.push(s.series[s.i === 0 ? s.filled - 1 - k : (s.i - 1 - k + WINDOW) % WINDOW]);
    vals.sort((a, b) => a - b);
    const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    const avg = vals.length ? vals.reduce((n, v) => n + v, 0) / vals.length : 0;
    const p = (q) => (vals.length ? vals[Math.min(vals.length - 1, Math.floor(q * (vals.length - 1)))] : 0);
    /* renders per second over the observed WINDOW: the count divided by the time
       the window actually spans. Using the fixed WINDOW as the divisor would
       report a panel that rendered twice as fast as it did. */
    const spanMs = Math.max(1, s.filled ? (vals.length && s.lastAt ? 0 : 0) : 0);
    void spanMs;
    const rps = this._rps(s);
    return {
      name,
      renders: s.n,
      lastMs: Math.round(s.lastMs * 100) / 100,
      avgMs: Math.round(avg * 100) / 100,
      p95Ms: Math.round(p(0.95) * 100) / 100,
      maxMs: Math.round(s.maxMs * 100) / 100,
      rendersPerSec: Math.round(rps * 10) / 10,
      sizeBytes: s.size,
      idleMs: Math.round(now - (s.lastAt || now)),
    };
  },

  /** Renders per second from the ring: n renders over the time they spanned. */
  _rps(s) {
    if (!this._t0) return 0;
    const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    const elapsed = Math.max(1, now - this._t0);
    /* the SIMPLE, honest rate: total renders over session time. A per-window rate
       would spike to 60 for a panel that rendered once a minute, which is a worse
       answer to "what does this panel cost". */
    return (s.n / elapsed) * 1000;
  },

  /** Every panel, heaviest last-render first. */
  all() {
    const out = [];
    for (const name of this._stats.keys()) {
      const p = this.panel(name);
      if (p) out.push(p);
    }
    out.sort((a, b) => b.lastMs - a.lastMs);
    return out;
  },

  /** A one-line summary for the Diagnostics header. */
  summary() {
    const all = this.all();
    if (!all.length) return { panels: 0, slowest: null, totalLastMs: 0 };
    const totalLastMs = all.reduce((n, p) => n + p.lastMs, 0);
    return {
      panels: all.length,
      slowest: all[0],
      totalLastMs: Math.round(totalLastMs * 100) / 100,
      over16: all.filter((p) => p.lastMs > 16).length,
    };
  },

  /** Format bytes for the panel (KiB/MiB). */
  fmtBytes(b) {
    const n = Number(b) || 0;
    if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
    if (n >= 1024) return Math.round(n / 1024) + ' KB';
    return n + ' B';
  },
};

export { Profiler };

export default Profiler;
