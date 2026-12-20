/**
 * Chart manager — data concern.
 *
 * Moved verbatim out of chart/manager.js in F4.3 (pure move: functions and
 * their Manager.* assignments only; no logic changes).
 *
 * @module chart/manager/data
 */
import { U } from '../../core/util.js';
import { Log } from '../../../../core/logger.js';
import { AppErr } from '../../../../core/errors.js';
import { icon } from '../../ui/icons.js';
import { buildNonTime, autoRange } from '../non-time/series.js';
import { TZ } from '../../../../core/timezone.js';
import {
  columns as styleColumns, columnBase,
  hlc as styleHlc, volumeCandles as styleVolumeCandles, maxVolume,
} from '../styles.js'; /* ROUND337 (P8-01): columns / HLC area / volume candles */
import { isNonTime } from '../style-kinds.js';
import { Theme } from '../../core/theme.js';
import { App } from '../../../../core/state.js';
import { Settings } from '../settings.js';
import { Engine } from '../../drawing/engine.js';
import { Indicators } from '../../../../core/indicators.js';
import { IndicatorsUI, recompute as indRecompute, tickRecompute as indTickRecompute, updateIndicatorRows as indUpdateRows, dropPane as indDropPane } from '../indicators-ui.js';
import { PineUI } from '../pine-ui.js';
import { Toolbar } from '../toolbar.js';
import { UI } from '../../drawing/ui.js';
import { Watchlist } from '../../panels/watchlist.js';
import { Alerts } from '../../panels/alerts.js';
import { DataWindow } from '../../panels/datawindow.js';
import { ObjectTree } from '../../panels/objects.js';
import { Replay } from '../../panels/replay.js';
import { Manager, LWC } from './shared.js';
import { insertDayGaps } from '../../../../core/session-math.js';

  function chartOptions(pane) {
    const tf = App.tfById[pane.tf];
    const isSec = tf.sec < 60;
    const isIntraday = tf.sec < 86400;
    const S = Settings ? Settings.conf : {};
    /* ROUND40: the map MUST follow LWC's LineStyle enum (Solid=0, Dotted=1,
       Dashed=2, LargeDashed=3, SparseDotted=4). The old dotted:3/largedashed:4
       rendered the horzLine as sparse dots while the engine-painted vertLine
       dashed — the user's "vertical one style, horizontal another" report. */
    const crossStyle = { solid: 0, dotted: 1, dashed: 2, largedashed: 3 }[S.crossStyle] ?? 3;
    return {
      // transparent canvas so the watermark layer (behind the chart) shows through;
      // the user background lives on the host element (see Settings.applyPane)
      layout: { background: { type: 'solid', color: 'rgba(0,0,0,0)' }, textColor: S.scaleText || '#d1d4dc', fontSize: S.scaleFont || 11, fontFamily: "'Segoe UI', Arial, sans-serif", attributionLogo: false },
      grid: {
        /* BUG-002: vertical grid is drawn by the engine at the ONE uniform
           axis cadence (Engine.render, from the same tick positions as the
           labels) — the native vertical lines follow lightweight-charts'
           index-based ticks and would no longer match the labels */
        vertLines: { color: S.gridColor || 'rgba(42,46,57,.55)', visible: false },
        horzLines: { color: S.gridColor || 'rgba(42,46,57,.55)', visible: S.hGrid !== false },
      },
      rightPriceScale: { borderColor: S.scaleLines || '#2a2e39', visible: true, scaleMargins: priceMargins() },
      leftPriceScale: { borderColor: S.scaleLines || '#2a2e39', visible: false, scaleMargins: priceMargins() },
      timeScale: chartTimeScaleOpts(pane),
      crosshair: {
        /* Normal = the horzLine follows the RAW mouse price (Magnet — the lib
           default — would snap it to bar values). Round 31: the native
           vertLine is DISABLED. It painted on the lib canvas UNDER the
           .tax-ext DOM strip (covered by the static labels), and — the
           round-31 report — LWC clamps its crosshair index to the LAST BAR
           for future times (timeToIndex findNearest), so the line got pinned
           at the live market and could not follow the cursor into the future
           margin. The engine now owns the whole vertical: line (raw cursor x)
           + .tax-live pill (Engine._updateCrossBubble). The horzLine + its
           price label stay native — they track the raw mouse price on the
           price axis correctly. */
        mode: LightweightCharts.CrosshairMode.Normal,
        vertLine: { color: S.crossColor || '#758696', width: 1, style: crossStyle, labelBackgroundColor: '#363a45', labelVisible: false, visible: false },
        horzLine: { color: S.crossColor || '#758696', width: 1, style: crossStyle, labelBackgroundColor: '#363a45', visible: S.crosshair !== false },
      },
      localization: {
        locale: 'en',
        /* round 34: crosshair time label carries the date too (TV parity) —
           "Mon 07 Sep '26  12:51"; date-only on D/W/M charts */
        timeFormatter: (time) => TZ.crossLabel(App.tz, time, isSec, !isIntraday),
      },
      handleScroll: { mouseWheel: false, pressedMouseMove: true, horzTouchDrag: false, vertTouchDrag: false },
      // pressedMouseMove lets LWC pan the chart on BOTH axes natively — the engine
      // forwards the initial body-drag mousedown when auto-scale is off (free pan);
      // price-axis drag/zoom is implemented in the engine (margins) because the
      // lib's own price-axis gesture chain is inert in this build
      // price-axis drag-zoom (used synthetically for TV-like wheel-over-price-scale)
      handleScale: {
        mouseWheel: false, pinch: false,
        axisPressedMouseMove: { time: true, price: true },
        axisDoubleClickReset: { time: true, price: true },
      },
      autoSize: false,
    };
  }

  /* time-scale options (shared by chartOptions and Settings.applyPane) */
  function chartTimeScaleOpts(pane) {
    const tf = App.tfById[pane.tf];
    const isSec = tf.sec < 60;
    const isIntraday = tf.sec < 86400;
    const S = Settings ? Settings.conf : {};
    return {
      borderColor: S.scaleLines || '#2a2e39', rightOffset: U.clamp(S.marginRight != null ? S.marginRight : 10, 0, 100), barSpacing: 8,
      timeVisible: isIntraday, secondsVisible: isSec,
      /* BUG-002: native tick TEXT is suppressed. lightweight-charts picks its
         ticks per index and RESTARTS the run at every day boundary, and never
         labels the right-offset (future) area — the axis ended up with three
         different steps (90 / 60 / 45 min in the report). The engine now owns
         the WHOLE strip with one uniform, grid-aligned cadence
         (Engine._updateTaxExt); the native labels would only double-print
         over it. Crosshair bubble / timeFormatter above are untouched. */
      tickMarkFormatter: () => '',
    };
  }
  Manager.chartTimeScaleOpts = chartTimeScaleOpts;
  Manager.defaultPriceMargins = priceMargins;

  /* price-scale margins from the Canvas > Margins settings (%) */
  function priceMargins() {
    const S = Settings ? Settings.conf : {};
    const t = U.clamp((S.marginTop != null ? S.marginTop : 8) / 100, 0, 0.6);
    const b = U.clamp((S.marginBottom != null ? S.marginBottom : 8) / 100, 0, 0.6);
    return { top: t, bottom: Math.min(b, 1 - t - 0.05) };
  }
  Manager.priceMargins = priceMargins;

  /* candle/bar colors + toggles from the Symbol settings */
  function styleColors() {
    const S = Settings ? Settings.conf : {};
    const single = S.colorPrevClose === false; // one color for every bar
    return {
      up: S.upColor || '#089981',
      down: single ? (S.upColor || '#089981') : (S.downColor || '#f23645'),
      borderUp: single ? (S.upColor || '#089981') : (S.borderUpColor || '#089981'),
      borderDown: single ? (S.upColor || '#089981') : (S.borderDownColor || '#f23645'),
      wickUp: single ? (S.upColor || '#089981') : (S.wickUpColor || '#089981'),
      wickDown: single ? (S.upColor || '#089981') : (S.wickDownColor || '#f23645'),
      borders: S.bordersOn !== false,
      body: S.bodyOn !== false,
      wick: S.wickOn !== false,
    };
  }

  function seriesOptions() {
    const c = styleColors();
    return {
      upColor: c.body ? c.up : 'rgba(0,0,0,0)',
      downColor: c.body ? c.down : 'rgba(0,0,0,0)',
      wickUpColor: c.wick ? c.wickUp : 'rgba(0,0,0,0)',
      wickDownColor: c.wick ? c.wickDown : 'rgba(0,0,0,0)',
      borderUpColor: c.borders ? c.borderUp : 'rgba(0,0,0,0)',
      borderDownColor: c.borders ? c.borderDown : 'rgba(0,0,0,0)',
      borderVisible: c.borders,
    };
  }

  /* ---------- style engine (TV chart types) ---------- */
  /* Deep price-axis zoom (TV): the engine zooms the price window about an anchor
     and every series of the pane reports that window through its
     autoscaleInfoProvider — the scale then renders EXACTLY the zoomed window
     (margins from the settings still apply inside it). No margins-based cap. */
  Manager.priceZoomProvider = function (pane) {
    return function (base) {
      const pz = pane && pane.pz;
      if (pz && pz.active && isFinite(pz.span) && pz.span > 0 && isFinite(pz.center)) {
        /* LWC AutoscaleInfo contract: { priceRange: {minValue, maxValue}, margins? } */
        return { priceRange: { minValue: pz.center - pz.span / 2, maxValue: pz.center + pz.span / 2 } };
      }
      return base ? base() : null;
    };
  };
  function makeSeries(chart, style, pane) {
    const so = seriesOptions();
    const prov = pane ? Manager.priceZoomProvider(pane) : null;
    const opt = (o) => (prov ? Object.assign({ autoscaleInfoProvider: prov }, o) : o);
    /* ROUND337 (roadmap P8-01): the three styles the engine did not have. */
    if (style === 'columns') {
      /* a NATIVE histogram: the column is `close - base`, so `base` must be the same
         value the transform subtracted or the column is drawn from the wrong line */
      return chart.addHistogramSeries(opt({
        base: 0, lineWidth: 1, priceLineVisible: false, lastValueVisible: false,
        priceFormat: { type: 'volume' },
      }));
    }
    if (style === 'hlc') {
      /* two lines, filled by the caller; the high line is the visible one */
      return chart.addLineSeries(opt({ color: '#089981', lineWidth: 1, priceLineVisible: false, lastValueVisible: false }));
    }
    if (style === 'vcandles') {
      /* a candle series whose open/close are the BODY EDGES (already clipped by
         volume in the transform), so no extra geometry is needed here */
      return chart.addCandlestickSeries(opt(so));
    }
    if (style === 'line' || style === 'linemarkers') return chart.addLineSeries(opt({ color: '#2962ff', lineWidth: 2, priceLineVisible: true, lastValueVisible: true }));
    if (style === 'step') return chart.addLineSeries(opt({ color: '#2962ff', lineWidth: 2, lineType: LightweightCharts.LineType.WithSteps }));
    if (style === 'area') return chart.addAreaSeries(opt({ lineColor: '#2962ff', topColor: 'rgba(41,98,255,.35)', bottomColor: 'rgba(41,98,255,0)', lineWidth: 2 }));
    if (style === 'baseline') {
      return chart.addBaselineSeries(opt({
        baseValue: 0,
        topLineColor: '#2962ff', topFillColor1: 'rgba(41,98,255,.28)', topFillColor2: 'rgba(41,98,255,.03)',
        bottomLineColor: '#f23645', bottomFillColor1: 'rgba(242,54,69,.03)', bottomFillColor2: 'rgba(242,54,69,.28)',
      }));
    }
    if (style === 'bars') return chart.addBarSeries(opt({ upColor: so.upColor, downColor: so.downColor, openVisible: true, thinLineWidth: 2 }));
    if (style === 'highlow') return chart.addBarSeries(opt({ upColor: so.upColor, downColor: so.downColor, openVisible: true, thinLineWidth: 1 }));
    /* ROUND346: Kagi is a single CONTINUOUS line, so it gets the line series; the
       other two are bar-shaped. Renko and the rest stay candlesticks. */
    if (style === 'kagi') return chart.addLineSeries(opt({ lineWidth: 2, color: so.upColor || '#2962ff', priceLineVisible: false }));
    /* Point & Figure columns are bar-shaped (open -> close spans the boxes); a
       dedicated X/O painter is a later refinement, but the SERIES must be right
       first — a wrong series with pretty glyphs is still a wrong chart. */
    if (style === 'pnf') return chart.addBarSeries(opt({ upColor: so.upColor, downColor: so.downColor, openVisible: true, thinLineWidth: 2 }));
    return chart.addCandlestickSeries(opt(so)); // candles / hollow / heikin / renko / range / linebreak
  }

  /* ROUND364: one Heikin-Ashi row from a raw bar and the PREVIOUS HA row.
     transformData and the live tick path share this exact formula. */
  function heikinRow(b, prev) {
    const hc = (b.open + b.high + b.low + b.close) / 4;
    const ho = prev ? (prev.open + prev.close) / 2 : (b.open + b.close) / 2;
    return { time: b.time, open: ho, close: hc, high: Math.max(b.high, ho, hc), low: Math.min(b.low, ho, hc) };
  }

  function transformData(style, bars, ctx) {
    /* ROUND337 (roadmap P8-01): the three new styles delegate to the pure module,
       so the geometry is testable without a chart handle. ROUND364: ctx lets a
       single-row tick update pass the WINDOW state (base / maxVol) instead of
       recomputing it from the one changed bar. */
    const o = ctx || {};
    if (style === 'columns') {
      const base = (o.base != null && isFinite(Number(o.base))) ? Number(o.base) : columnBase(bars);
      return styleColumns(bars, base);
    }
    if (style === 'vcandles') {
      const mv = (o.maxVol != null && isFinite(Number(o.maxVol))) ? Number(o.maxVol) : maxVolume(bars);
      return styleVolumeCandles(bars, mv, o.colors || styleColors());
    }
    if (style === 'hlc') return styleHlc(bars, o.colors || styleColors()).high;
    /* ROUND346: Kagi is a LINE series — every row must carry `value`. Sending
       OHLC rows without `value` made LWC throw "Value is null" on every tick. */
    if (style === 'kagi') return bars.map((b) => ({ time: b.time, value: b.close }));
    if (style === 'line' || style === 'area' || style === 'step' || style === 'linemarkers' || style === 'baseline') {
      return bars.map((b) => ({ time: b.time, value: b.close }));
    }
    if (style === 'hollow') {
      const c = styleColors();
      const upB = c.wick ? c.borderUp : 'rgba(0,0,0,0)';
      const dnB = c.wick ? c.borderDown : 'rgba(0,0,0,0)';
      return bars.map((b) => {
        const up = b.close >= b.open;
        return {
          time: b.time, open: b.open, high: b.high, low: b.low, close: b.close,
          color: up ? 'rgba(0,0,0,0)' : (c.body ? c.borderDown : 'rgba(0,0,0,0)'),
          borderColor: up ? upB : dnB,
          wickColor: up ? upB : dnB,
        };
      });
    }
    if (style === 'heikin') {
      const out = [];
      for (let i = 0; i < bars.length; i++) {
        /* ROUND364: a single-row tick update passes the previous HA row in
           ctx.prev so the forming bar keeps the full-history chain instead of
           resetting its open to (open+close)/2. */
        out.push(heikinRow(bars[i], i ? out[i - 1] : (o.prev || null)));
      }
      return out;
    }
    return bars.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close }));
  }

  /* ----- renko ----- */
  function snapNice(a) {
    if (!(a > 0)) return 0;
    const p = Math.pow(10, Math.floor(Math.log10(a)));
    const r = a / p;
    return (r >= 5 ? 5 : r >= 2.5 ? 2.5 : r >= 2 ? 2 : 1) * p;
  }
  function atrBrickSize(bars, digits) {
    const n = Math.min(bars.length - 1, 120);
    if (n < 2) return 0;
    let sum = 0, cnt = 0;
    for (let i = bars.length - n; i < bars.length; i++) {
      const b = bars[i], p = bars[i - 1];
      if (!p) continue;
      sum += Math.max(b.high - b.low, Math.abs(b.high - p.close), Math.abs(b.low - p.close));
      cnt++;
    }
    if (!cnt) return 0;
    return snapNice(sum / cnt);
  }
  function renkoSizeFor(pane, srcBars) {
    const manual = Settings && Settings.conf.renkoBrick ? parseFloat(Settings.conf.renkoBrick) : 0;
    if (manual > 0) return manual;
    if (!pane._renkoSize) pane._renkoSize = atrBrickSize(srcBars || pane.bars, pane.digits) || U.pointSize(pane.digits || 5) * 20;
    return pane._renkoSize;
  }
  function renkoBricks(bars, size, stepSec) {
    const out = [];
    if (!bars.length || !(size > 0)) return out;
    let base = bars[0].open;
    for (const b of bars) {
      let guard = 0;
      while (b.close >= base + size && guard++ < 5000) {
        out.push({ open: base, close: base + size, up: true });
        base += size;
      }
      guard = 0;
      while (b.close <= base - size && guard++ < 5000) {
        out.push({ open: base, close: base - size, up: false });
        base -= size;
      }
    }
    // even spacing (TV-like): bricks are placed by index, ending at the last bar time
    const step = Math.max(1, stepSec || 60);
    const endT = bars[bars.length - 1].time;
    const nb = out.length;
    for (let i = 0; i < nb; i++) {
      const bk = out[i];
      const t = endT - (nb - 1 - i) * step;
      bk.time = t;
      bk.high = Math.max(bk.open, bk.close);
      bk.low = Math.min(bk.open, bk.close);
    }
    return out;
  }

  /* ---------- data feeding (single entry point) ---------- */
  /* BUG-007 root-cause guard: the series (price scale) and pane.bars (legend)
     must NEVER diverge. A payload with non-finite OHLC or non-ascending /
     duplicate timestamps makes lightweight-charts setData/update throw, which
     used to leave the OLD series data on screen (a previous symbol's scale —
     e.g. a ~2.0 cross deep-zoomed into a degenerate window) while the legend
     already showed the new symbol: the axis then rendered one constant value
     (~1.99998) for every level. Sanitize BEFORE feeding, retry once after a
     failed setData, and reset the stale deep-zoom window on every reload. */
  /* AUDIT FIX (bug root cause): the previous guard used isFinite(b.open) etc.
     to reject bad bars, but isFinite(null) === true in JS (null coerces to
     0), so a bar with a literal null OHLC field — which is exactly what a
     provider sends mid-reconnect when a bar arrives with a field still
     unset — sailed straight through this guard and reached
     lightweight-charts, which throws "Value is null" and aborts the paint.
     finiteNum() closes that loophole with an explicit typeof check. */
  function finiteNum(v) { return typeof v === 'number' && isFinite(v); }

  function sanitizeBars(bars, symbol, tfId) {
    if (!Array.isArray(bars)) return [];
    const out = [];
    let dropped = 0, merged = 0;
    for (const b of bars) {
      if (!b || !finiteNum(b.time) || !finiteNum(b.open) || !finiteNum(b.high) ||
          !finiteNum(b.low) || !finiteNum(b.close)) { dropped++; continue; }
      const prev = out[out.length - 1];
      if (prev && b.time < prev.time) { dropped++; continue; } // never reorder history
      if (prev && b.time === prev.time) {
        // duplicate stamp: fold into the previous bar (real data kept, merged)
        prev.high = Math.max(prev.high, b.high);
        prev.low = Math.min(prev.low, b.low);
        prev.close = b.close;
        prev.volume = (prev.volume || 0) + (b.volume || 0);
        merged++;
        continue;
      }
      out.push({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume || 0 });
    }
    if (dropped || merged) { try { Log.warn('data', 'data-guard: sanitized bars', { symbol, tf: tfId, dropped, merged }); } catch (e) {} }
    return out;
  }
  Manager.sanitizeBars = sanitizeBars;

  /* ROUND145 (hunt for the "Value is null" spam): last-line gate before
     every write to the MAIN series. LWC throws "Value is null" on a
     null/NaN OHLC field and the throw used to surface only as a vendor
     stack with zero app context (55 identical log lines, no pane identity).
     The gate logs symbol/tf/style + op + the offending row, then the caller
     SKIPS the write (same discipline as sanitizeBars: never poison the
     series). U.firstBadRow mirrors exactly what LWC accepts, so valid
     traffic can never trip it. */
  function seriesWriteOk(pane, op, rows) {
    let bad = -1;
    try { bad = U.firstBadRow(rows); } catch (e) { bad = -2; }
    if (bad < 0) return true;
    try {
      const row = Array.isArray(rows) ? rows[bad] : null;
      let dump = '';
      try { dump = JSON.stringify(row).slice(0, 300); } catch (e) { dump = String(row).slice(0, 300); }
      if (Log) Log.error('data', 'series write blocked: bad row would throw in LWC', {
        symbol: pane && pane.symbol, tf: pane && pane.tf, style: pane && pane.style,
        op, idx: bad, rows: Array.isArray(rows) ? rows.length : -1, row: dump,
      });
    } catch (e) {}
    return false;
  }
  Manager.seriesWriteOk = seriesWriteOk;

  /* ROUND184: marker-only refresh — the same merge as setPaneData without
     rewriting series data. Strategy rebuilds/removals and the dock toggle
     call this; data loads go through setPaneData (which calls it too). */
  function applyPaneMarkers(pane) {
    if (!pane || !pane.series || !pane.bars) return;
    try {
      const style = pane.style || 'candles';
      const mkBase = style === 'linemarkers'
        ? pane.bars.map((b) => ({ time: b.time, position: 'inBar', shape: 'circle', color: '#2962ff', size: 1 }))
        : [];
      const mkHist = (Manager.tradeHistoryMarkers ? Manager.tradeHistoryMarkers(pane) : []);
      const mkStrat = (Manager.strategyMarkers ? Manager.strategyMarkers(pane) : []);
      if (pane.series.setMarkers) pane.series.setMarkers(mkBase.concat(mkHist, mkStrat));
    } catch (e) { Log.debug('chart', 'pane markers apply failed', e) }
  }
  Manager.applyPaneMarkers = applyPaneMarkers;

  /* ROUND288: is the "Session breaks" setting on? Read from Settings.conf so
     the value survives reloads and follows the dialog live. */
  function breaksEnabled() {
    try {
      const c = (Settings && Settings.conf) || {};
      return c.sessionBreaks !== false;
    } catch (e) { return true; }
  }

  /* ROUND288: build the series rows for a chart WITH session breaks. Two
     whitespace slots are inserted at each calendar-day boundary, exactly like
     TV's "Session breaks". The gap-inclusive time axis is stored on the pane
     (`_sessWithGapTimes` + `_sessGapIdx`) because the drawing engine, the Pine
     adapter and trade history all map time→pixel through it. */
  function sessionBreaksRows(pane, bars) {
    const style = pane.style || 'candles';
    const gapBars = 3;
    const { bars: withGaps, gaps } = insertDayGaps(bars, gapBars, null);
    if (!gaps) {
      /* a single day segment: nothing to break, fall through to plain data */
      pane._sessWithGapTimes = null;
      pane._sessGapIdx = null;
      return false;
    }
    /* ROUND364: HLC feeds a second LOW series that must carry the SAME gap
       rows as the high series, otherwise the two axes disagree. */
    const hlcAll = style === 'hlc' ? styleHlc(bars, styleColors()) : null;
    const mapped = hlcAll ? hlcAll.high : transformData(style, bars);
    const rows = [];
    const lowRows = hlcAll ? [] : null;
    let i = 0;
    for (const r of withGaps) {
      if (Object.keys(r).length === 1) {
        rows.push({ time: r.time });
        if (lowRows) lowRows.push({ time: r.time });
      } else {
        rows.push(mapped[i]);
        if (lowRows) lowRows.push(hlcAll.low[i]);
        i++;
      }
    }
    if (hlcAll) {
      pane._hlcColors = hlcAll.colors;
      try {
        const low = Manager.ensureHlcLow(pane);
        if (low) low.setData(lowRows);
      } catch (e) {}
    }
    rememberStyleState(pane, style, bars, mapped, hlcAll);
    seriesWriteOk(pane, 'breaks-setData', rows);
    try { pane.series.setData(rows); } catch (e) {}
    pane._sessWithGapTimes = withGaps.map((r) => r.time);
    const gapIdx = new Uint8Array(withGaps.length);
    for (let k = 0; k < withGaps.length; k++) if (Object.keys(withGaps[k]).length === 1) gapIdx[k] = 1;
    pane._sessGapIdx = gapIdx;
    pane._sessBreaksOnly = true;
    pane.barTimes = bars.map((b) => b.time);
    Manager.applyPaneMarkers(pane);
    if (style === 'baseline') {
      try { pane.series.applyOptions({ baseValue: pane.baseVal != null ? pane.baseVal : (bars.length ? bars[0].close : 0) }); } catch (e) {}
    }
    return true;
  }

  /* ROUND364: remember the per-style cache every tick update needs, from the
     exact rows that were just written (one place, both feed paths). */
  function rememberStyleState(pane, style, bars, rows, hlcAll) {
    pane._ntBars = null;
    if (style === 'columns') {
      pane._colBase = columnBase(bars);
      try { pane.series.applyOptions({ base: pane._colBase }); } catch (e) {}
    } else if (style === 'vcandles') {
      pane._vcMaxVol = maxVolume(bars);
    } else if (style === 'hlc') {
      const h = hlcAll || styleHlc(bars, styleColors());
      pane._hlcColors = h.colors;
    } else if (style === 'heikin') {
      const hd = rows || transformData('heikin', bars);
      const n = hd.length;
      pane._haLast = n ? { time: hd[n - 1].time, open: hd[n - 1].open, close: hd[n - 1].close } : null;
      pane._haPrev = n > 1 ? { time: hd[n - 2].time, open: hd[n - 2].open, close: hd[n - 2].close } : null;
    }
  }
  Manager.rememberStyleState = rememberStyleState;

  /** ROUND337 (P8-01): create the LOW line for the HLC style, once per pane.
   *  Idempotent and cheap when the style is not HLC (it removes a stale line). */
  Manager.ensureHlcLow = function (pane) {
    if (!pane || !pane.chart) return null;
    if (pane.style !== 'hlc') {
      if (pane._hlcLow) {
        try { pane.chart.removeSeries(pane._hlcLow); } catch (e) {}
        pane._hlcLow = null;
      }
      return null;
    }
    if (pane._hlcLow) return pane._hlcLow;
    try {
      const so = styleColors();
      pane._hlcLow = pane.chart.addLineSeries({
        color: so.down || '#f23645', lineWidth: 1,
        priceLineVisible: false, lastValueVisible: false,
        /* the fill between the two lines is drawn by the overlay engine, which has
           the canvas; the series only carries the geometry */
        crosshairMarkerVisible: false,
      });
    } catch (e) { pane._hlcLow = null; }
    return pane._hlcLow;
  };

  /** ROUND337: feed the LOW line from the same pure helper that produced the high. */
  Manager.setHlcLow = function (pane, bars) {
    const low = Manager.ensureHlcLow(pane);
    if (!low) return false;
    try {
      const r = styleHlc(bars, styleColors());
      low.setData(r.low);
      /* the colours ride on the pane so the overlay fill can read them per bar */
      pane._hlcColors = r.colors;
      return true;
    } catch (e) { return false; }
  };

  /* ROUND364: one builder entry for both the full series pass and the live tick
     diff. Renko keeps its own atr-sized brick rule; the other non-time styles
     read their parameter from Settings. When the setting is left on AUTO (0),
     the derived parameter is computed ONCE per pane/style/history and FROZEN:
     autoRange() averages the last 200 bars, so recomputing it on every tick
     (the forming bar's high-low moves) or on every appended bar changed the
     whole unit geometry each time — the series reflowed, the count jumped and
     every indicator/Pine run restarted on a moving target. */
  function nonTimeOpts(pane, bars) {
    const S = (Settings && Settings.conf) || {};
    const style = pane.style || 'candles';
    const rangeSet = parseFloat(S.rangeSize) || 0;
    const revSet = parseFloat(S.kagiReversal) || 0;
    const boxSet = parseFloat(S.pnfBox) || 0;
    const lines = parseInt(S.lineBreakLines, 10) || 0;
    const pnfRev = parseInt(S.pnfReversal, 10) || 0;
    const key = style + '|' + pane.tf + '|' + pane.symbol + '|' + rangeSet + '|' + revSet + '|' + boxSet;
    let cache = pane._ntParamCache;
    if (!cache || cache.key !== key) {
      cache = { key };
      pane._ntParamCache = cache;
    }
    let range = rangeSet, reversal = revSet, box = boxSet;
    if (style === 'range' && !(range > 0)) {
      if (!(cache.range > 0)) cache.range = autoRange(bars);
      range = cache.range;
    } else if (style === 'kagi' && !(reversal > 0)) {
      if (!(cache.reversal > 0)) cache.reversal = autoRange(bars) * 2;
      reversal = cache.reversal;
    } else if (style === 'pnf' && !(box > 0)) {
      if (!(cache.box > 0)) cache.box = autoRange(bars) / 2;
      box = cache.box;
    }
    return {
      range, lines, reversal, box, pnfReversal: pnfRev,
      stepSec: App.tfById[pane.tf] ? App.tfById[pane.tf].sec : 60,
    };
  }

  function buildNonTimeSeries(pane, style, bars) {
    if (style !== 'renko') return buildNonTime(style, bars, nonTimeOpts(pane, bars));
    const tf = App.tfById[pane.tf];
    const size = renkoSizeFor(pane, bars);
    return { units: renkoBricks(bars, size, tf ? tf.sec : 60), param: size };
  }

  function nonTimeRows(style, units, bars) {
    if (!units.length) {
      /* an empty synthetic series must not blank the chart: fall back to the
         time bars so the user sees data and the parameter, not a void — in the
         style's OWN row shape (a line style needs `value`, never raw OHLC). */
      return style === 'kagi'
        ? bars.map((b) => ({ time: b.time, value: b.close }))
        : bars.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close }));
    }
    return style === 'kagi'
      ? units.map((u) => ({ time: u.time, value: u.close }))
      : units.map((u) => ({ time: u.time, open: u.open, high: u.high, low: u.low, close: u.close }));
  }

  function sameUnit(a, b) {
    return !!(a && b && a.time === b.time && a.open === b.open && a.high === b.high &&
      a.low === b.low && a.close === b.close && a.volume === b.volume && a.up === b.up);
  }

  function setPaneData(pane, bars) {
    const style = pane.style || 'candles';
    if (style === 'renko') {
      /* ROUND288: renko has no continuous time axis — no day breaks */
      pane._sessWithGapTimes = null;
      pane._sessGapIdx = null;
      pane._sessBreaksOnly = false;
      const size = renkoSizeFor(pane, bars);
      const bricks = renkoBricks(bars, size, App.tfById[pane.tf].sec);
      const rows = bricks.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close }));
      seriesWriteOk(pane, 'renko-setData', rows); // ROUND145: logs context on poison, never blocks
      try { pane.series.setData(rows); } catch (e) {}
      /* ROUND364: remember the DRAWN bars — every consumer that indexes the
         synthetic axis (legend, Pine, crosshair) reads these, not pane.bars. */
      pane._ntBars = bricks;
      pane._ntSrcT = bars.length ? bars[bars.length - 1].time : null;
      pane.barTimes = bricks.map((b) => b.time);
      return;
    }
    /* ROUND346 / roadmap P12a: the other non-time styles go through the SAME path
       as renko — build a synthetic series, write it, and keep the unit times for
       the crosshair and the axis. One branch, one behaviour, so a fix to renko's
       plumbing cannot leave range/line-break/kagi behind. */
    if (isNonTime(style)) {
      /* The parameter lives in Settings.conf like renkoBrick, so it PERSISTS with
         the user's settings. Reading `pane.opt` (which no pane owns) silently fed
         `undefined` to every builder, so every style produced the SAME series and
         the roadmap's "count changes with the parameter" could never hold.
         ROUND364: the same builder entry as the tick path, with the AUTO parameter
         frozen per pane/style so ticks never reflow the whole chart. */
      const built = buildNonTimeSeries(pane, style, bars);
      const units = built.units || [];
      /* ROUND364: a non-time chart never has day gaps — clear stale axes on
         EVERY exit (the empty fallback used to return without clearing them). */
      pane._sessWithGapTimes = null;
      pane._sessGapIdx = null;
      pane._sessBreaksOnly = false;
      pane._nontimeParam = built.param;
      pane._ntSrcT = bars.length ? bars[bars.length - 1].time : null;
      if (!units.length) {
        const fb = nonTimeRows(style, [], bars);
        pane._ntBars = bars;
        seriesWriteOk(pane, 'nontime-empty', fb);
        try { pane.series.setData(fb); } catch (e) {}
        pane.barTimes = bars.map((b) => b.time);
        return;
      }
      const rows = nonTimeRows(style, units, bars);
      pane._ntBars = units;
      seriesWriteOk(pane, 'nontime-setData:' + style, rows);
      try { pane.series.setData(rows); } catch (e) {}
      pane.barTimes = units.map((u) => u.time);
      return;
    }
    /* ROUND288 (TV parity): Session breaks. When the setting is on, the same
       whitespace-row pipeline the Replay/Custom-Session mode already used is
       applied to the plain series, so bars after a day boundary get a small
       visual gap. Custom Session keeps priority (it owns the series when
       active), and a single-day loading window simply falls through. */
    const hook = (typeof App !== 'undefined' && App.sessionHook) || null;
    const customSessionOn = !!(hook && hook.active && hook.active());
    if (!customSessionOn && breaksEnabled()) {
      try {
        if (sessionBreaksRows(pane, bars)) return;
      } catch (e) { Log.debug('chart', 'session breaks skipped', e); }
    }
    /* ROUND288: the plain path must also CLEAR any gap axis a previous breaks
       pass published — otherwise the drawing engine keeps mapping time→pixel
       through a stale gap-inclusive axis after the user turns the setting off
       (and `_sessBreaksOnly` would keep the pane marked as broken). */
    pane._sessWithGapTimes = null;
    pane._sessGapIdx = null;
    pane._sessBreaksOnly = false;
    const rows = transformData(style, bars);
    pane._ntBars = null;
    /* ROUND337 (P8-01): the columns transform subtracts a base, so the SERIES must
       be told the same base or the column grows from the wrong line. Set it on every
       data pass (the window's low changes as the user scrolls). */
    if (style === 'columns') {
      pane._colBase = columnBase(bars);
      try { pane.series.applyOptions({ base: columnBase(bars) }); } catch (e) {}
    }
    /* ROUND337: the HLC style needs TWO lines and a fill; the transform gave the high
       series, so the low series is fed here from the same pure helper. */
    if (style === 'hlc') {
      try { Manager.setHlcLow(pane, bars); } catch (e) {}
    }
    if (style === 'vcandles') pane._vcMaxVol = maxVolume(bars);
    seriesWriteOk(pane, 'setData', rows); // ROUND145: logs context on poison, never blocks
    try { pane.series.setData(rows); } catch (e) {}
    pane.barTimes = bars.map((b) => b.time);
    /* ROUND98: markers = style base (linemarkers circles) + the trade-history
       markers registered by trade/history.js (Manager.tradeHistoryMarkers,
       empty until that module boots / when its toggle is off). One merge
       point so the two providers can never fight over setMarkers.
       ROUND184: strategy trade markers join the same merge. */
    Manager.applyPaneMarkers(pane);
    if (style === 'baseline') {
      try { pane.series.applyOptions({ baseValue: pane.baseVal != null ? pane.baseVal : (bars.length ? bars[0].close : 0) }); } catch (e) {}
    }
    rememberStyleState(pane, style, bars, rows, null);
  }
  Manager.setPaneData = setPaneData;

  /* ROUND364: one live-tick update path per style family.
     - NON-TIME: the synthetic unit series must be rebuilt from pane.bars; a raw
       single-row update dropped `value` for kagi (LWC "Value is null") and
       desynced every derived builder from its full-history chain.
     - DERIVED: update the forming row WITH the cached window state (HA prev,
       column base, volume max, HLC low + colours); a state change (new low /
       new max volume) or a session-gap axis needs the full setPaneData pass.
     - Plain time-based styles keep the single-row series.update. */
  function tickUpdate(pane, changed, isNewBar) {
    const style = pane.style || 'candles';
    if (isNonTime(style)) {
      const bars = pane.bars;
      const old = Array.isArray(pane._ntBars) ? pane._ntBars : [];
      const srcT = bars.length ? bars[bars.length - 1].time : null;
      let fresh = null;
      try { fresh = buildNonTimeSeries(pane, style, bars); } catch (e) { fresh = null; }
      const units = (fresh && fresh.units) || [];
      /* ROUND364: the builder can legitimately return ZERO units (a dead-flat
         or too-quiet window). setPaneData then draws the real bars in this
         style's own row shape as a fallback; keep the live tick on a single-row
         update too instead of re-writing the whole fallback on every tick. */
      if (!units.length && bars.length && Array.isArray(pane._ntBars) &&
          pane._ntBars === bars && Array.isArray(pane.barTimes) &&
          (pane.barTimes.length === bars.length || pane.barTimes.length === bars.length - 1)) {
        const lb = bars[bars.length - 1];
        const row = nonTimeRows(style, [], [lb])[0];
        if (row && seriesWriteOk(pane, 'tick-update', [row])) {
          try { pane.series.update(row); } catch (e) {}
          if (pane.barTimes.length === bars.length - 1) pane.barTimes.push(row.time);
          else pane.barTimes[pane.barTimes.length - 1] = row.time;
          pane._ntSrcT = srcT;
          if (fresh) pane._nontimeParam = fresh.param;
          return;
        }
      }
      /* Within one real bar the synthetic axis is stable and the builders are
         deterministic: if every unit except the last is unchanged, one row
         update is exactly equivalent to a full rebuild. */
      if (units.length && old.length === units.length && pane._ntSrcT === srcT &&
          Array.isArray(pane.barTimes) && pane.barTimes.length === units.length) {
        let samePrefix = true;
        for (let i = 0; i < units.length - 1; i++) {
          if (!sameUnit(old[i], units[i])) { samePrefix = false; break; }
        }
        if (samePrefix) {
          const lastOld = old[units.length - 1];
          const lastNew = units[units.length - 1];
          if (sameUnit(lastOld, lastNew)) return;
          const row = nonTimeRows(style, [lastNew], [])[0];
          if (row && seriesWriteOk(pane, 'tick-update', [row])) {
            try { pane.series.update(row); } catch (e) {}
            old[units.length - 1] = lastNew;
            pane.barTimes[pane.barTimes.length - 1] = lastNew.time;
            if (fresh) pane._nontimeParam = fresh.param;
            return;
          }
        }
      }
      /* Full rebuild: a new unit or a new real bar re-stamps the whole synthetic
         axis. Keep the user's viewport (follow the live edge only if they were
         already there) so the rebuild never looks like a jump. */
      let lr = null;
      try { lr = pane.chart.timeScale().getVisibleLogicalRange(); } catch (e) {}
      setPaneData(pane, bars);
      if (Manager.realignCompares) { try { Manager.realignCompares(pane); } catch (e) {} }
      if (lr) {
        try {
          const ts = pane.chart.timeScale();
          const cur = ts.getVisibleLogicalRange();
          const n0 = old.length;
          const n1 = pane._ntBars ? pane._ntBars.length : (pane.barTimes || []).length;
          if (!cur || Math.abs(cur.from - lr.from) > 0.5 || Math.abs(cur.to - lr.to) > 0.5) {
            const atRight = n0 > 0 && lr.to >= n0 - 1.5;
            const shift = atRight ? (n1 - n0) : 0;
            ts.setVisibleLogicalRange({ from: Math.max(0, lr.from + shift), to: Math.max(1, lr.to + shift) });
          }
        } catch (e) {}
      }
      return;
    }
    if (style === 'heikin') {
      /* pane._haPrev is the HA row BEFORE the forming bar; when a new real bar
         starts, the previous forming row (pane._haLast) is now final. */
      let prev = pane._haPrev;
      const last = pane._haLast;
      if (!last || last.time !== changed.time) {
        if (last) { pane._haPrev = last; prev = last; }
      }
      if (isNewBar && pane._sessGapIdx) { setPaneData(pane, pane.bars); return; }
      const row = heikinRow(changed, prev);
      pane._haLast = { time: row.time, open: row.open, close: row.close };
      if (seriesWriteOk(pane, 'tick-update', [row])) {
        try { pane.series.update(row); } catch (e) {}
      }
      return;
    }
    if (style === 'columns') {
      if (isNewBar && pane._sessGapIdx) { setPaneData(pane, pane.bars); return; }
      const base = columnBase(pane.bars);
      if (pane._colBase == null || Math.abs(base - pane._colBase) > 1e-12) {
        setPaneData(pane, pane.bars); // the base moved: every column value shifts
        return;
      }
      const row = transformData('columns', [changed], { base: pane._colBase })[0];
      if (row && !(isNewBar && pane._sessGapIdx) && seriesWriteOk(pane, 'tick-update', [row])) {
        try { pane.series.update(row); } catch (e) {}
      }
      return;
    }
    if (style === 'hlc') {
      if (isNewBar && pane._sessGapIdx) { setPaneData(pane, pane.bars); return; }
      const bars = pane.bars;
      const i = bars.length - 1;
      const b = bars[i];
      const c = styleColors();
      const prevClose = i > 0 ? bars[i - 1].close : null;
      const isUp = prevClose == null ? (b.close >= b.open) : (b.close > prevClose);
      const hi = { time: b.time, value: b.high };
      const lo = { time: b.time, value: b.low };
      const col = { time: b.time, color: isUp ? c.up : c.down, up: isUp };
      if (seriesWriteOk(pane, 'tick-update', [hi])) {
        try { pane.series.update(hi); } catch (e) {}
      }
      try {
        const lowS = pane._hlcLow || Manager.ensureHlcLow(pane);
        if (lowS) lowS.update(lo);
      } catch (e) {}
      if (Array.isArray(pane._hlcColors)) {
        const lastC = pane._hlcColors[pane._hlcColors.length - 1];
        if (lastC && lastC.time === b.time) pane._hlcColors[pane._hlcColors.length - 1] = col;
        else pane._hlcColors.push(col);
      }
      return;
    }
    if (style === 'vcandles') {
      if (isNewBar && pane._sessGapIdx) { setPaneData(pane, pane.bars); return; }
      const mv = maxVolume(pane.bars);
      if (pane._vcMaxVol == null || Math.abs(mv - pane._vcMaxVol) > 1e-12) {
        setPaneData(pane, pane.bars); // a new volume maximum rescales every body
        return;
      }
      const row = transformData('vcandles', [changed], { maxVol: pane._vcMaxVol, colors: styleColors() })[0];
      if (row && seriesWriteOk(pane, 'tick-update', [row])) {
        try { pane.series.update(row); } catch (e) {}
      }
      return;
    }
    /* plain time-based styles */
    const urow = transformData(style, [changed])[0];
    if (urow && seriesWriteOk(pane, 'tick-update', [urow])) {
      try { pane.series.update(urow); } catch (e) {}
    }
  }
  Manager.tickUpdate = tickUpdate;

  /* legacy single-bar transform (used by tick updates and Replay)'s forming row */
  function seriesDataFor(style, bars, ctx) {
    return transformData(style, bars, ctx);
  }

  function styleName(id) {
    const s = App.STYLES.find((x) => x.id === id);
    return s ? s.name : id;
  }

export { chartOptions, chartTimeScaleOpts, priceMargins, styleColors, seriesOptions, makeSeries, transformData, snapNice, atrBrickSize, renkoSizeFor, renkoBricks, finiteNum, sanitizeBars, seriesWriteOk, applyPaneMarkers, setPaneData, tickUpdate, seriesDataFor, styleName };
