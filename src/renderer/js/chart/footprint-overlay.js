/**
 * ROUND349 / roadmap P12c-02 — the footprint overlay.
 *
 * Two jobs, and the split matters:
 *
 *  1. COLLECT TICKS for the bar that is forming, so the footprint of THAT bar is
 *     real (`source: 'tick'`). The feed pushes every tick with bid/ask; this
 *     buffers them per symbol and drops anything older than the last bar. A buffer
 *     that never trims is a slow memory leak on a long session.
 *
 *  2. PAINT the footprint of the LAST bar: a price-row grid with the bid volume on
 *     the left and the ask on the right of each row, and the delta as a bar. The
 *     asymmetry IS the feature, so the sides are drawn apart, not summed.
 *
 * THE ONE RULE IT MUST NEVER BREAK: a row that came from the MODEL is labelled.
 * History has OHLCV and no ticks, so a footprint over a past bar cannot be real —
 * the roadmap says to simulate explicitly and label it. The painter therefore draws
 * a "model" tag whenever the source is not 'tick', and never quietly mixes the two.
 *
 * The painter is BOUND (`this.paint.bind(this)`), for the same reason as the volume
 * profile and TPO overlays: an unbound method pushed onto the mark list is called
 * with `this === undefined` and silently draws nothing.
 *
 * @module chart/footprint-overlay
 */

import { Log } from '../../../core/logger.js';
import { U } from '../core/util.js';
import { App } from '../../../core/state.js';
import { Footprint } from './footprint.js';

const MAX_TICKS = 40000;   // a cap, so a fast feed cannot grow without bound

const FootprintOverlay = {
  cfg: {
    on: false,
    rows: Footprint.DEFAULT_ROWS,
    widthPct: 30,
    bidColour: '#ef5350',
    askColour: '#26a69a',
    pocColour: '#f7c948',
    textColour: '#d1d4dc',
    showNumbers: true,
    labelModel: true,
  },

  /** symbol -> ticks of the CURRENT bar */
  _ticks: new Map(),
  _lastBarTime: new Map(),
  _cache: new Map(),

  init() {
    App.overlayMarkPainters = App.overlayMarkPainters || [];
    if (!this._boundPaint) this._boundPaint = this.paint.bind(this);
    if (!App.overlayMarkPainters.includes(this._boundPaint)) {
      App.overlayMarkPainters.push(this._boundPaint);
    }
    /* subscribe ONCE: a second init must not double-count every tick */
    if (!this._wired && App.feed && Array.isArray(App.feed.onTick)) {
      App.feed.onTick.push((symbol, price, time, volume, bid, ask) => this.onTick(symbol, price, time, volume, bid, ask));
      this._wired = true;
    }
  },

  set(patch) {
    if (patch && typeof patch === 'object') Object.assign(this.cfg, patch);
    this._cache.clear();
  },

  /** Buffer one tick, trimming the buffer when the bar rolls over. */
  onTick(symbol, price, time, volume, bid, ask) {
    if (!this.cfg.on || !symbol) return;
    const t = Number(time);
    const prev = this._lastBarTime.get(symbol);
    if (prev != null && isFinite(t) && t !== prev) {
      /* a new bar started: the old bar's ticks belong to a bar that has closed, and
         keeping them would smear two bars into one footprint */
      this._ticks.set(symbol, []);
      this._lastBarTime.set(symbol, t);
    } else if (prev == null) {
      this._lastBarTime.set(symbol, isFinite(t) ? t : null);
    }
    let buf = this._ticks.get(symbol);
    if (!buf) { buf = []; this._ticks.set(symbol, buf); }
    buf.push({ price: Number(price), volume: Number(volume), bid: Number(bid), ask: Number(ask), time: t });
    if (buf.length > MAX_TICKS) buf.splice(0, buf.length - MAX_TICKS);
  },

  /** The buffered ticks for a symbol (a copy, so a caller cannot mutate the buffer). */
  ticksFor(symbol) {
    const buf = this._ticks.get(symbol);
    return buf ? buf.slice() : [];
  },

  clear(symbol) {
    if (symbol) { this._ticks.delete(symbol); this._lastBarTime.delete(symbol); }
    else { this._ticks.clear(); this._lastBarTime.clear(); }
  },

  /** Build the footprint of the last bar: ticks when we have them, model otherwise. */
  profile(pane) {
    const bars = (pane && pane.bars) || [];
    if (!bars.length) return null;
    const bar = bars[bars.length - 1];
    const ticks = this.ticksFor(pane.symbol);
    const fp = Footprint.build(bar, ticks, this.cfg.rows);
    return fp ? { fp, bar, pane } : null;
  },

  paint(pane, v, ctx) {
    try {
      if (!this.cfg || !this.cfg.on) return;
      const res = this.profile(pane);
      if (!res) return;
      this._draw(pane, v, ctx, res.fp);
    } catch (e) {
      Log.debug('chart', 'footprint paint failed', e);
    }
  },

  _draw(pane, v, ctx, fp) {
    if (!v || typeof v.yOf !== 'function' || !fp || !fp.grid) return;
    const W = v.w || (v.pw || 0);
    if (!(W > 0)) return;
    const g = fp.grid;
    /* the profile sits at the RIGHT edge of the price area, over the last bars */
    const maxW = Math.max(60, W * (this.cfg.widthPct / 100));
    const x0 = W - maxW;
    const half = maxW / 2 - 4;
    const yOf = (p) => v.yOf(p);
    const maxRow = Math.max(1, ...fp.rows.map((r) => Math.max(r.bid, r.ask)));

    ctx.save();
    /* the row grid: bid grows LEFT from the centre, ask grows RIGHT */
    for (let i = 0; i < fp.rows.length; i++) {
      const r = fp.rows[i];
      const priceLo = g.lo + i * g.step;
      const priceHi = priceLo + g.step;
      const yTop = yOf(priceHi);
      const yBot = yOf(priceLo);
      if (!isFinite(yTop) || !isFinite(yBot)) continue;
      const y = Math.min(yTop, yBot);
      const h = Math.max(0.8, Math.abs(yBot - yTop) - 0.5);
      const bw = (r.bid / maxRow) * half;
      const aw = (r.ask / maxRow) * half;
      if (bw > 0) { ctx.fillStyle = this.cfg.bidColour; ctx.globalAlpha = 0.55; ctx.fillRect(x0 + half - bw, y, bw, h); }
      if (aw > 0) { ctx.fillStyle = this.cfg.askColour; ctx.globalAlpha = 0.55; ctx.fillRect(x0 + half + 4, y, aw, h); }
      ctx.globalAlpha = 1;
    }
    /* the POC line across the profile */
    const pocPrice = g.lo + (fp.poc + 0.5) * g.step;
    const yPoc = yOf(pocPrice);
    if (isFinite(yPoc)) {
      ctx.strokeStyle = this.cfg.pocColour;
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(x0, yPoc); ctx.lineTo(x0 + maxW, yPoc); ctx.stroke();
    }
    /* the numbers on the last few rows, only when there is room for them */
    if (this.cfg.showNumbers) {
      ctx.font = '9px "Segoe UI", Arial, sans-serif';
      ctx.fillStyle = this.cfg.textColour;
      ctx.textBaseline = 'top';
      const shown = Math.min(fp.rows.length, 6);
      for (let k = 0; k < shown; k++) {
        const i = Math.floor((fp.rows.length - 1) * (k / Math.max(1, shown - 1)));
        const r = fp.rows[i];
        if (!(r.total > 0)) continue;
        const priceLo = g.lo + i * g.step;
        const y = yOf(priceLo + g.step);
        if (!isFinite(y)) continue;
        const txt = Math.round(r.bid) + ' \u00d7 ' + Math.round(r.ask);
        ctx.fillText(txt, x0 + 2, y + 1);
      }
    }
    /* THE LABEL. A modelled footprint must say so, on the chart. */
    if (this.cfg.labelModel && fp.source !== 'tick') {
      ctx.font = '600 9px "Segoe UI", Arial, sans-serif';
      ctx.fillStyle = '#ff9800';
      ctx.textBaseline = 'bottom';
      ctx.fillText('model (no ticks)', x0 + 2, yOf(g.hi) - 2);
    }
    ctx.restore();
  },
};

export { FootprintOverlay };
