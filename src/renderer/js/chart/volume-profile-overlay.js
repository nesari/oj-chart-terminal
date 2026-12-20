/**
 * The automatic Volume Profile overlay (ROUND338 / roadmap P8-02)
 *
 * Draws a horizontal histogram on the price pane, either for the current BROKER
 * SESSION or for the VISIBLE RANGE, with POC and value-area lines. The computation is
 * in `volume-profile.js` (pure, tested); this module owns the pixels and the caching.
 *
 * WHY IT IS A PAINTER ON `App.overlayMarkPainters` RATHER THAN A DRAWING TOOL. The
 * app already has two volume-profile TOOLS: you drag an anchor and it stays. What the
 * roadmap asks for is the automatic overlay, which must follow the session and
 * recompute as you pan — a drawing is anchored to TIME, and an automatic profile is
 * anchored to nothing the user can see. The mark-painter hook already runs inside the
 * plot clip on every frame, which is exactly the contract.
 *
 * THE CACHE IS THE PERFORMANCE CONTRACT. The render loop paints every frame, and
 * binning 5000 bars per frame would drop the chart to single digits. The key is the
 * bar range + settings (see `cacheKey`), so a tick that did not change the window
 * costs one string compare.
 *
 * THE DEBOUNCE IS NOT FOR THE CACHE, IT IS FOR THE EYES: recomputing the visible
 * profile on every intermediate pan frame makes the bars flicker as the edges land on
 * different bins. A short trailing debounce means the profile settles once the pan
 * stops, which is what TradingView does.
 *
 * @module chart/volume-profile-overlay
 */

import { U } from '../core/util.js';
import { App } from '../../../core/state.js';
import { Log } from '../../../core/logger.js';
import { displayBars } from './style-kinds.js';
import {
  rows, poc, cacheKey, rangeFor, VA_DEFAULT, BINS_DEFAULT,
} from './volume-profile.js';

const CFG_KEY = 'mt5_vprofile_cfg';
/** Trailing debounce for the VISIBLE mode (ms). The session mode does not move on a
 *  pan, so it is computed immediately. */
const DEBOUNCE_MS = 120;

const DEF_CFG = {
  on: false,
  /* 'session' (default, TV's most useful) or 'visible' */
  mode: 'session',
  bins: BINS_DEFAULT,
  vaPct: VA_DEFAULT,
  /** width as a fraction of the plot, so it follows the panel */
  widthPct: 26,
  /* the side the histogram hangs from: TV puts it on the right by default */
  side: 'right',
};

const VolumeProfileOverlay = {
  cfg: null,
  _cache: new Map(),     // cacheKey -> { prof, va }
  _pending: null,        // debounce timer
  _lastPlan: null,
  _ready: false,

  init() {
    if (this._ready) return;
    this._ready = true;
    const stored = U.lsGet(CFG_KEY, {}) || {};
    this.cfg = Object.assign({}, DEF_CFG, stored);
    /* a persisted value outside the valid set must not silently disable the overlay */
    if (this.cfg.mode !== 'session' && this.cfg.mode !== 'visible') this.cfg.mode = 'session';
    this.cfg.bins = U.clamp(Math.round(Number(this.cfg.bins) || BINS_DEFAULT), 4, 80);
    this.cfg.vaPct = U.clamp(Number(this.cfg.vaPct) || VA_DEFAULT, 1, 100);
    this.cfg.widthPct = U.clamp(Number(this.cfg.widthPct) || 26, 8, 60);
    if (this.cfg.side !== 'left') this.cfg.side = 'right';
    App.overlayMarkPainters = App.overlayMarkPainters || [];
    /* ROUND338 BUGFIX: `push(this.paint)` loses `this` — the engine calls the
       painter as a bare function, so `this.cfg` was `undefined` inside and the
       try/catch swallowed the failure: the settings said ON and NOTHING DREW. The
       painter is bound once here (and stored, so re-init cannot stack duplicates). */
    if (!this._boundPaint) this._boundPaint = this.paint.bind(this);
    if (!App.overlayMarkPainters.includes(this._boundPaint)) {
      App.overlayMarkPainters.push(this._boundPaint);
    }
  },

  save() { U.lsSet(CFG_KEY, this.cfg); },

  /** The bar range and the settings for the current pane. */
  plan(pane) {
    /* ROUND364: VISIBLE mode feeds the time scale's logical indices into this
       list — on non-time styles those indices address the synthetic units on
       screen, not the real time bars. */
    const bars = (pane && displayBars(pane)) || [];
    if (!this.cfg || !this.cfg.on || !pane || bars.length < 3) return null;
    let from = null, to = null;
    if (this.cfg.mode === 'visible') {
      try {
        const lr = pane.chart && pane.chart.timeScale().getVisibleLogicalRange();
        if (lr) { from = lr.from; to = lr.to; }
      } catch (e) { /* fall through: no range -> no visible profile */ }
    }
    const range = rangeFor(this.cfg.mode, bars, {
      from, to,
      serverOffSec: (App.feed && App.feed.serverOffSec) || 0,
    });
    if (!range) return null;
    const key = cacheKey({
      mode: this.cfg.mode, symbol: pane.symbol, i0: range.i0, i1: range.i1,
      bins: this.cfg.bins, vaPct: this.cfg.vaPct,
    });
    return { range, key };
  },

  /** Compute (or reuse) the profile for a plan. */
  compute(pane, plan) {
    if (!plan) return null;
    const hit = this._cache.get(plan.key);
    if (hit) return hit;
    const prof = rows(displayBars(pane), plan.range.i0, plan.range.i1, {
      bins: this.cfg.bins,
    });
    if (!prof) return null;
    const va = poc(prof, this.cfg.vaPct);
    const out = { prof, va, mode: this.cfg.mode };
    /* a bounded cache: a long pan would otherwise keep a profile per frame */
    if (this._cache.size > 24) this._cache.clear();
    this._cache.set(plan.key, out);
    return out;
  },

  /** The painter registered on App.overlayMarkPainters. */
  paint(pane, v, ctx) {
    try {
      if (!this.cfg || !this.cfg.on) return;
      /* the VISIBLE profile must not redraw every intermediate pan frame: schedule
         the recompute and paint whatever the last settled profile was */
      const plan = this.plan(pane);
      if (!plan) return;
      if (this.cfg.mode === 'visible' && this._lastPlan && this._lastPlan.key !== plan.key) {
        this._schedule(pane);
      }
      const res = this.compute(pane, plan) || this._cache.get((this._lastPlan || {}).key);
      if (!res) return;
      this._lastPlan = plan;
      this._draw(pane, v, ctx, res);
    } catch (e) {
      Log.debug('chart', 'volume profile paint failed', e);
    }
  },

  _schedule(pane) {
    if (this._pending) return;
    this._pending = setTimeout(() => {
      this._pending = null;
      try { this._cache.clear(); } catch (e) {}
      /* the render loop repaints; no explicit call needed */
      void pane;
    }, DEBOUNCE_MS);
  },

  /** Draw the histogram, the POC line and the value-area lines. */
  _draw(pane, v, ctx, res) {
    if (!v || typeof v.yOf !== 'function') return;
    const { prof, va } = res;
    if (!prof || !va) return;
    const W = v.w || (v.pw || 0);
    if (!(W > 0)) return;
    const maxW = Math.max(20, W * (this.cfg.widthPct / 100));
    const x0 = this.cfg.side === 'left' ? 0 : W - maxW;
    const yOf = (p) => v.yOf(p);
    ctx.save();
    ctx.globalAlpha = 0.55;
    ctx.fillStyle = '#2962ff';
    for (let i = 0; i < prof.bins.length; i++) {
      const val = prof.bins[i];
      if (!(val > 0)) continue;
      const w = (val / prof.maxV) * maxW;
      const yTop = yOf(prof.lo + (i + 1) * prof.step);
      const yBot = yOf(prof.lo + i * prof.step);
      if (!isFinite(yTop) || !isFinite(yBot)) continue;
      const h = Math.max(0.6, Math.abs(yBot - yTop));
      ctx.fillRect(this.cfg.side === 'left' ? 0 : W - w, Math.min(yTop, yBot), w, h);
    }
    ctx.globalAlpha = 1;
    /* the POC: the price that traded most, and the value area edges */
    const line = (price, colour, width, dash) => {
      const y = yOf(price);
      if (!isFinite(y)) return;
      ctx.save();
      ctx.strokeStyle = colour;
      ctx.lineWidth = width;
      if (dash) { try { ctx.setLineDash(dash); } catch (e) {} }
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.stroke();
      ctx.restore();
    };
    line(va.pocPrice, '#f7c948', 1.5, null);
    line(va.vaLoPrice, 'rgba(41,98,255,.75)', 1, [3, 3]);
    line(va.vaHiPrice, 'rgba(41,98,255,.75)', 1, [3, 3]);
    /* a compact label at the POC, so the reader knows what the line is */
    try {
      const y = yOf(va.pocPrice);
      if (isFinite(y)) {
        ctx.save();
        ctx.font = '600 9px "Segoe UI", Arial, sans-serif';
        ctx.fillStyle = '#f7c948';
        ctx.textAlign = this.cfg.side === 'left' ? 'left' : 'right';
        const lx = this.cfg.side === 'left' ? 4 : W - 4;
        ctx.fillText('POC ' + U.fmtPrice(va.pocPrice, (pane && pane.digits) || 5), lx, y - 3);
        ctx.restore();
      }
    } catch (e) {}
    /* WHEN THE FEED HAS NO VOLUME, SAY SO: a time profile drawn in the volume colour
       is the kind of silent substitution this app avoids elsewhere. */
    if (prof.approximated) {
      try {
        ctx.save();
        ctx.font = '600 9px "Segoe UI", Arial, sans-serif';
        ctx.fillStyle = 'rgba(247,201,72,.9)';
        ctx.textAlign = this.cfg.side === 'left' ? 'left' : 'right';
        const lx = this.cfg.side === 'left' ? 4 : W - 4;
        ctx.fillText('time-weighted (no volume)', lx, 12);
        ctx.restore();
      } catch (e) {}
    }
    ctx.restore();
  },

  /* --- facade for the settings UI and the gate -------------------------------- */
  set(key, val) {
    if (!this.cfg) this.init();
    if (!(key in DEF_CFG)) return false;
    this.cfg[key] = val;
    if (key === 'mode' && val !== 'session' && val !== 'visible') this.cfg.mode = 'session';
    if (key === 'bins') this.cfg.bins = U.clamp(Math.round(Number(val) || BINS_DEFAULT), 4, 80);
    if (key === 'vaPct') this.cfg.vaPct = U.clamp(Number(val) || VA_DEFAULT, 1, 100);
    if (key === 'widthPct') this.cfg.widthPct = U.clamp(Number(val) || 26, 8, 60);
    if (key === 'side') this.cfg.side = val === 'left' ? 'left' : 'right';
    this._cache.clear();
    this.save();
    return true;
  },
  get(key) { return this.cfg ? this.cfg[key] : undefined; },
  /** Test seam: compute for a pane without painting. */
  profileFor(pane) {
    const plan = this.plan(pane);
    return plan ? this.compute(pane, plan) : null;
  },
  cacheSize() { return this._cache.size; },
  reset() {
    this._cache.clear();
    this._lastPlan = null;
    if (this._pending) { clearTimeout(this._pending); this._pending = null; }
  },
};

export { VolumeProfileOverlay, DEF_CFG, CFG_KEY, DEBOUNCE_MS };
