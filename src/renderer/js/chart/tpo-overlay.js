/**
 * ROUND348 / roadmap P12c-01 — the TPO overlay.
 *
 * A painter on `App.overlayMarkPainters`, for the same reason the volume profile is:
 * it is tied to a bar RANGE, not to a user-placed point. It draws the letters the
 * TPO module produces, one row per price bin, with the POC and value-area lines
 * shared with the volume profile so the two cannot disagree about where the POC is.
 *
 * THREE RULES THAT MATTER
 *
 *  1. THE PAINTER MUST BE BOUND. `push(this.paint)` loses `this`: the engine calls
 *     the painter as a bare function, `this.cfg` is undefined, the try/catch swallows
 *     the error, and NOTHING DRAWS while the settings claim it is on. That was the
 *     ROUND338 bug and the same trap is closed here (and stored, so re-init cannot
 *     stack duplicates).
 *
 *  2. THE COMPUTE IS CACHED BY A KEY. The render loop paints every frame and every
 *     price tick; rebuilding the profile each time is what makes a "nice" overlay
 *     feel like a frozen chart. The key is the bar range plus the settings, NOT time.
 *
 *  3. THE LETTERS ARE CLIPPED TO THE PROFILE BOX. A letter outside the profile's
 *     value area is still a cell, but a row wider than the box must not paint over
 *     the candle it belongs to.
 *
 * @module chart/tpo-overlay
 */

import { Log } from '../../../core/logger.js';
import { U } from '../core/util.js';
import { App } from '../../../core/state.js';
import { TPO } from './tpo.js';
import { displayBars } from './style-kinds.js';

const DEBOUNCE_MS = 220;

const TpoOverlay = {
  cfg: {
    on: false,
    side: 'right',      // 'left' | 'right'
    widthPct: 22,       // width of the profile box, percent of the price area
    bins: 24,
    periodBars: TPO.DEFAULT_PERIOD_BARS,
    vaPct: 70,
    letterColour: '#d1d4dc',
    pocColour: '#f7c948',
    vaColour: 'rgba(41,98,255,.75)',
    showLetters: true,
    showHistogram: true,
    boxColour: 'rgba(41,98,255,.18)',
  },

  _cache: new Map(),
  _lastPlan: null,
  _pending: null,

  init() {
    App.overlayMarkPainters = App.overlayMarkPainters || [];
    if (!this._boundPaint) this._boundPaint = this.paint.bind(this);
    if (!App.overlayMarkPainters.includes(this._boundPaint)) {
      App.overlayMarkPainters.push(this._boundPaint);
    }
  },

  set(patch) {
    if (patch && typeof patch === 'object') Object.assign(this.cfg, patch);
    this._cache.clear();
  },

  /** The bar window + settings this paint depends on. Time is deliberately absent. */
  plan(pane) {
    /* ROUND364: build the profile from the DRAWN bars (synthetic units on
       non-time styles), same grid as the time scale and session anchors. */
    const bars = (pane && displayBars(pane)) || [];
    if (!bars.length) return null;
    const n = bars.length;
    /* the SESSION window: from the last day boundary to the end, the same anchor
       the volume profile uses for its session mode. A TPO over all history is not
       what a trader means by "TPO profile". */
    const off = ((App.feed && App.feed.serverOffSec) || 0) * 1000;
    const last = bars[n - 1].time * 1000;
    const day = 86400000;
    const dayStart = Math.floor((last + off) / day) * day - off;
    let i0 = n - 1;
    while (i0 > 0 && bars[i0 - 1].time * 1000 >= dayStart) i0--;
    if (i0 >= n - 1) i0 = Math.max(0, n - 1);   // a single-bar session is still valid
    const c = this.cfg;
    return {
      i0, i1: n - 1,
      key: [pane.tf, i0, n - 1, c.bins, c.periodBars, c.vaPct].join('|'),
    };
  },

  compute(pane, plan) {
    const hit = this._cache.get(plan.key);
    if (hit) return hit;
    const out = TPO.build(displayBars(pane), plan.i0, plan.i1, {
      bins: this.cfg.bins,
      periodBars: this.cfg.periodBars,
      vaPct: this.cfg.vaPct,
    });
    if (!out) return null;
    if (this._cache.size > 24) this._cache.clear();
    this._cache.set(plan.key, out);
    return out;
  },

  paint(pane, v, ctx) {
    try {
      if (!this.cfg || !this.cfg.on) return;
      const plan = this.plan(pane);
      if (!plan) return;
      const res = this.compute(pane, plan);
      if (!res) return;
      this._lastPlan = plan;
      this._draw(pane, v, ctx, res);
    } catch (e) {
      Log.debug('chart', 'TPO paint failed', e);
    }
  },

  _draw(pane, v, ctx, tpo) {
    if (!v || typeof v.yOf !== 'function') return;
    const { prof } = tpo;
    if (!prof || !prof.bins || !prof.bins.length) return;
    const W = v.w || (v.pw || 0);
    if (!(W > 0)) return;
    const maxW = Math.max(24, W * (this.cfg.widthPct / 100));
    const left = this.cfg.side === 'left';
    const x0 = left ? 0 : W - maxW;
    const yOf = (p) => v.yOf(p);

    ctx.save();
    /* the box behind the letters, so they read against candles */
    const yTopPx = yOf(tpo.hi), yBotPx = yOf(tpo.lo);
    if (isFinite(yTopPx) && isFinite(yBotPx)) {
      ctx.fillStyle = this.cfg.boxColour;
      ctx.fillRect(x0, Math.min(yTopPx, yBotPx), maxW, Math.abs(yBotPx - yTopPx));
    }

    const rowH = Math.max(7, Math.abs(yOf(tpo.lo) - yOf(tpo.lo + tpo.step)) || 8);
    ctx.font = Math.max(7, Math.min(11, Math.round(rowH - 1))) + 'px "Segoe UI", Arial, sans-serif';
    ctx.textBaseline = 'top';

    for (let i = 0; i < prof.bins.length; i++) {
      const val = prof.bins[i];
      if (!(val > 0)) continue;
      const priceLo = prof.lo + i * prof.step;
      const priceHi = priceLo + prof.step;
      const yTop = yOf(priceHi);
      const yBot = yOf(priceLo);
      if (!isFinite(yTop) || !isFinite(yBot)) continue;
      const rowY = Math.min(yTop, yBot);
      const h = Math.max(0.6, Math.abs(yBot - yTop));

      if (this.cfg.showHistogram) {
        const w = (val / prof.maxV) * maxW;
        ctx.save();
        ctx.globalAlpha = 0.22;
        ctx.fillStyle = '#2962ff';
        ctx.fillRect(left ? 0 : W - w, rowY, w, h);
        ctx.restore();
      }
      if (this.cfg.showLetters) {
        /* the letters for this row: every bar whose range covers the bin, in order.
           Drawn from the box edge inward, one character per cell. */
        const letters = [];
        for (let k = 0; k < tpo.grid.length; k++) {
          const g = tpo.grid[k];
          if (i >= g.binFrom && i <= g.binTo) letters.push(g.letter);
        }
        ctx.save();
        ctx.fillStyle = this.cfg.letterColour;
        ctx.textAlign = left ? 'left' : 'right';
        const stepX = Math.max(6, Math.round(ctx.measureText('W').width));
        const startX = left ? x0 + 3 : x0 + maxW - 3;
        /* a row longer than the box is CUT with an ellipsis marker, not drawn over
           the candles */
        const maxCells = Math.max(1, Math.floor((maxW - 6) / stepX));
        const shown = letters.length > maxCells ? maxCells - 1 : letters.length;
        for (let c = 0; c < shown; c++) {
          const px = left ? startX + c * stepX : startX - c * stepX;
          ctx.fillText(letters[c], px, rowY + Math.max(0, (h - rowH) / 2));
        }
        if (letters.length > maxCells) {
          const px = left ? startX + shown * stepX : startX - shown * stepX;
          ctx.fillText('\u2026', px, rowY + Math.max(0, (h - rowH) / 2));
        }
        ctx.restore();
      }
    }

    /* the POC and the value area, from the SHARED profile maths */
    const line = (price, colour, width, dash) => {
      const y = yOf(price);
      if (!isFinite(y)) return;
      ctx.save();
      ctx.strokeStyle = colour;
      ctx.lineWidth = width;
      if (dash) { try { ctx.setLineDash(dash); } catch (e) {} }
      ctx.beginPath();
      ctx.moveTo(x0, y);
      ctx.lineTo(x0 + maxW, y);
      ctx.stroke();
      ctx.restore();
    };
    if (tpo.poc != null) line(tpo.poc, this.cfg.pocColour, 1.5, null);
    if (tpo.va) {
      line(tpo.va.vaLoPrice, this.cfg.vaColour, 1, [3, 3]);
      line(tpo.va.vaHiPrice, this.cfg.vaColour, 1, [3, 3]);
    }

    try {
      if (tpo.poc != null) {
        const y = yOf(tpo.poc);
        if (isFinite(y)) {
          ctx.save();
          ctx.font = '600 9px "Segoe UI", Arial, sans-serif';
          ctx.fillStyle = this.cfg.pocColour;
          ctx.textAlign = left ? 'left' : 'right';
          ctx.fillText('POC ' + U.fmtPrice(tpo.poc, (pane && pane.digits) || 5),
            left ? x0 + 4 : x0 + maxW - 4, y - 10);
          ctx.restore();
        }
      }
    } catch (e) {}
    ctx.restore();
  },
};

export { TpoOverlay };
