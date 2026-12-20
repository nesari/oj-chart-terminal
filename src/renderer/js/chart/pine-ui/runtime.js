/**
 * Pine instance manager — runtime concern.
 *
 * Moved verbatim out of chart/pine-ui.js in F4.3 (no logic changes).
 *
 * @module chart/pine-ui/runtime
 */
import { U } from '../../core/util.js';
import { icon } from '../../ui/icons.js';
import { App } from '../../../../core/state.js';
import { Log } from '../../../../core/logger.js';
import { Manager } from '../manager.js';
import { compile } from '../../../../core/pine/compile.js';
import { toColor } from '../../../../core/pine/types.js';
import { nextInstanceId } from '../../../../core/instance-id.js';
import { drawingCensus } from '../../../../core/pine/stdlib/objects.js';
import { brokerStats, downsample, tradeMarkers } from '../../../../core/pine/stdlib/strategy.js';
import { buildHtfBars, remapOut, lowerWindowForChart } from '../../../../core/pine/mtf.js';
import { tfSeconds } from '../../../../core/pine/stdlib/request.js';
import { PineRenderAdapter } from '../pine-render-adapter.js';
import { PineScriptsStore } from '../../panels/pine-scripts-store.js';
import { LWC, RT } from './shared.js';
import { displayBars } from '../style-kinds.js'; /* ROUND364: drawn-axis bars */
import { add, onTickPane, rebuild, recomputePine, remove, runFull, toggleVisible, updateRowValues } from './panel.js';
import { ensureM1Cache, state } from './data.js';
import { openSettingsDialog } from './templates.js';

/* ROUND279 (Pine alerts): panel.js (history/full-pass cursor) and the Alerts
   panel (notification sink) meet here without a new import cycle. */
let pineAlertSink = null;
function setPineAlertSink(fn) { pineAlertSink = typeof fn === 'function' ? fn : null; }

/* ------------------------------ pane teardown ------------------------- */

function dropPane(pane) {
  const map = RT.get(pane);
  if (map) {
    for (const [, st] of map) { try { if (st.adapter) st.adapter.detach(); } catch (e) {} }
    RT.delete(pane);
  }
}

/** per-frame canvas repaint hook (manager loop) */
function framePane(pane, force) {
  const map = RT.get(pane);
  if (!map || !map.size) return;
  /* ROUND302 (BUG: sub-pane indicators blanked, intermittently per run):
     the shared pine canvases are cleared by the FIRST painter of a
     generation, so a per-adapter "my key did not change, skip" decision could
     end a cycle with A cleared + drawn while B/C/D were skipped — their pixels
     were erased and never came back (nothing dirties them until their own key
     changes, which for an oscillator is only on a new bar).
     A paint cycle is therefore ALL-OR-NOTHING: ask every adapter first, and
     force the whole set when any one of them needs it. Cost is unchanged in
     the common idle case (nobody needs it -> zero work) and on a real change
     (everybody repaints, exactly as the forced path already did). */
  if (!force) {
    let any = false;
    for (const [, st] of map) {
      try { if (st.adapter && st.rt && st.adapter.needsPaint()) { any = true; break; } } catch (e) {}
    }
    if (!any) return;
    force = true;
  }
  /* ROUND141: one generation per full paint cycle — the first painter of
     each shared canvas clears it, siblings overpaint (see adapter). */
  pane._pineGen = (pane._pineGen || 0) + 1;
  for (const [, st] of map) { try { if (st.adapter && st.rt) st.adapter.frame(force); } catch (e) {} }
}

/* ROUND140 (user report: lines still float on VERTICAL drags): a vertical
   pan/zoom changes only the price scale — no time-range event fires, so the
   ROUND139 settle never runs and the overlay paints from the persistent
   loop BEFORE LWC's redraw (stale y) for the whole gesture. The manager
   loop calls this while a gesture is active; each adapter's coalesced
   post-LWC paint then converges it the same frame. */
function settlePane(pane) {
  const map = RT.get(pane);
  if (!map || !map.size) return;
  for (const [, st] of map) { try { if (st.adapter && st.rt) st.adapter._settlePaint(); } catch (e) {} }
}

function updateHover(pane, hoverTime) { updateRowValues(pane, hoverTime); }

/* ROUND80 (perf on TF switch): the lower-TF (M1) fetch used to START only
   after the new timeframe's own history had fully arrived (runFull awaits
   ensureM1Cache before the first bar runs) — two serial network round-trips
   per switch. The manager now fires this at the START of loadBars so both
   fetches overlap; the runFull-time call then hits a warm cache. */
async function prefetchM1(pane) {
  if (!pane || !pane.pineScripts || !pane.pineScripts.length) return;
  const needs = pane.pineScripts.some((i) => {
    const sc = PineScriptsStore.get(i.scriptId);
    return !!(sc && sc.source && (sc.source.indexOf('request.security_lower_tf') >= 0 ||
      /* ROUND192: warm the M1 cache early for magnifier strategies too. */
      sc.source.indexOf('use_bar_magnifier') >= 0));
  });
  if (needs) await ensureM1Cache(pane, false);
}

/**
 * ROUND312: the engine stores colours as `{ r, g, b, a }` (see core/pine/types).
 * A CSS string is what `style.background` needs; assigning the object writes
 * "[object Object]" and the swatch silently disappears.
 */
function toCssColor(c) {
  if (c == null) return null;
  if (typeof c === 'string') return c;
  if (typeof c === 'object' && c.r != null) {
    const a = (c.a == null) ? 1 : c.a;
    return `rgba(${Math.round(c.r)},${Math.round(c.g)},${Math.round(c.b)},${a})`;
  }
  return null;
}

const PineUI = {
  add, remove, recomputePine, rebuild, onTickPane, dropPane, framePane, settlePane, updateHover,
  toggleVisible, openSettingsDialog, prefetchM1,
  /**
   * ROUND312 (roadmap P2-01): the LATEST plot value of every script on a pane,
   * shaped for the Data Window.
   *
   * The Data Window used to show only OHLCV, so a user reading an RSI value had
   * to squint at the legend. TradingView lists every plot with its colour; this
   * is the same data, read from the ENGINE (the same source the renderer paints
   * from), never from the DOM — a rendering bug must not be able to change a
   * number, and a number must not be able to lie about the paint.
   *
   * `atIndex` lets the crosshair ask "what was it at THIS bar"; omitting it gives
   * the last settled bar. A plot with no value at that index is skipped (a
   * script that starts drawing later would otherwise show a dash row forever).
   */
  valuesAt(pane, atIndex) {
    const map = RT.get(pane);
    if (!map) return [];
    const out = [];
    for (const [instId, st] of map) {
      if (!st || !st.rt || !st.rt.out || !st.rt.out.plots) continue;
      const inst = (pane.pineScripts || []).find((i) => String(i.id) === String(instId));
      if (inst && inst.visible === false) continue;
      const scriptName = (st.rt.meta && (st.rt.meta.title || st.rt.meta.name)) || (inst && inst.scriptId) || String(instId);
      const rows = [];
      for (const [key, p] of st.rt.out.plots) {
        if (!p || !Array.isArray(p.values)) continue;
        const idx = atIndex == null ? p.values.length - 1 : atIndex;
        const v = p.values[idx];
        if (v == null || (typeof v === 'number' && !Number.isFinite(v))) continue;
        /* The colour at THIS index is the honest one (a trend-flipping plot is
           green on one bar, red on the next). When the engine has no colour for
           this bar — an un-painted tail, or a style that carries colour on the
           site rather than per bar — fall back to the plot's first colour, because
           a swatch with no colour tells the user less than a slightly stale one. */
        let color = (Array.isArray(p.colors) && p.colors[idx]) || null;
        if (!color && Array.isArray(p.colors)) {
          color = p.colors.find((c) => c != null) || null;
        }
        rows.push({
          key,
          title: (p.title && String(p.title)) || (p.style === 'columns' ? 'Volume' : 'plot'),
          value: v,
          /* The engine stores colours as `{ r, g, b, a }` (toColor), NOT as a CSS
             string — handing that object to `style.background` writes
             "[object Object]" and the swatch disappears. Convert here so the
             panel never has to know the engine's colour representation. */
          color: toCssColor(color),
          style: p.style || null,
        });
      }
      if (!rows.length) continue;
      out.push({
        instId: String(instId),
        name: String(scriptName),
        /* `inst.pane` is not set on the instance; the authoritative answer is the
           compiled script's `overlay` flag (an SMA draws on the price pane, RSI in
           its own). Falling back to 'separate' for every script labelled the SMA
           as "· pane", which is a wrong statement about where the line lives. */
        pane: (st.rt.meta && st.rt.meta.overlay) || (inst && inst.pane === 'main') ? 'main' : 'separate',
        rows,
      });
    }
    return out;
  },

  /** diagnostics/tests: read per-pane instance states without touching them */
  debug(pane) {
    const map = RT.get(pane);
    if (!map) return [];
    return Array.from(map.values()).map((st) => ({
      status: st.status,
      errors: st.errors,
      rt: st.rt || null, /* ROUND77 probe: live runtime for diagnostics */
      adapter: st.adapter || null, /* ROUND87 probe: clamp/_xOf/canvas access for the drawing tests */
      inputDefs: st.inputDefs || null, /* ROUND87: settings ids for test overrides */
      boxes: st.rt ? st.rt.store.count('box') : 0,
      lines: st.rt ? st.rt.store.count('line') : 0,
      labels: st.rt ? st.rt.store.count('label') : 0,
      plots: st.rt ? st.rt.out.plots.size : 0,
      bars: st.rt ? st.rt.totalBars : 0,
      /* ROUND78 perf/timezone observability */
      lastRunMs: st.lastRunMs != null ? st.lastRunMs : -1,
      /* ROUND283: the Pine-alert drain cursor — tests and Diagnostics need to
         prove a full pass was suppressed as history replay. */
      alertCursor: st._alertCursor != null ? st._alertCursor : 0,
      alertSeq: st.rt ? (st.rt._alertSeq || 0) : 0,
      alerts: st.rt && st.rt.out && st.rt.out.pineAlerts ? st.rt.out.pineAlerts.length : 0,
      memoHits: st.rt ? (st.rt._memoHits || 0) : 0,
      serverOffSec: st.rt && st.rt.env ? (st.rt.env.serverOffSec || 0) : null,
      intrabars: st.rt && st.rt.env.intrabars ? st.rt.env.intrabars.filter(Boolean).length : 0,
      intrabarBars: st.rt && st.rt.env.intrabars ? st.rt.env.intrabars.reduce((a, b) => a + (b ? b.length : 0), 0) : 0,
      zoneFormed: (function () {
        if (!st.rt) return -1;
        const rec = st.rt.globals.get('zoneFormed');
        return rec && rec.value && rec.value.items ? rec.value.items.filter((v) => v === true).length : -1;
      })(),
      gced: st.rt ? st.rt.store.gced : 0,
      adds: st.rt ? st.rt.store.adds : null,
      xsymPairs: st.lastXSymPairs || null, /* ROUND210 probe: static prefetch pairs */
    }));
  },
  /** snapshot for persistence (Manager.persistPanes) */
  serialize(pane) {
    return (pane.pineScripts || []).map((i) => ({
      scriptId: i.scriptId,
      inputs: (i.inputs && typeof i.inputs === 'object') ? JSON.parse(JSON.stringify(i.inputs)) : {},
      visible: i.visible !== false,
      /* ROUND78 (timezone): per-instance broker-offset override (hours) */
      ...(i.tzOffH != null && i.tzOffH !== '' ? { tzOffH: Number(i.tzOffH) } : {}),
      /* ROUND 74: sub-pane height share (pane splitter drag) persists too */
      ...(Number(i.frac) > 0 ? { frac: Number(i.frac) } : {}),
      /* ROUND143: Style-tab overrides + TF visibility + indicator timeframe */
      ...(i.style && typeof i.style === 'object' && Object.keys(i.style).length ? { style: JSON.parse(JSON.stringify(i.style)) } : {}),
      ...(i.visTF && typeof i.visTF === 'object' && Object.keys(i.visTF).length ? { visTF: Object.assign({}, i.visTF) } : {}),
      ...(i.timeframe ? { timeframe: String(i.timeframe) } : {}),
      /* ROUND263: two per-instance choices were lost across save/reload:
         - an explicit "Chart" timeframe pick (timeframe '' + _tfTouched) must
           keep beating a declaration timeframe="...";
         - strategy Properties (capital/qty/commission/slippage/margins) were
           never serialized at all, so every restart reverted the backtest to
           the declaration literals. */
      ...(i._tfTouched ? { tfTouched: true } : {}),
      ...(i.strategyProps && typeof i.strategyProps === 'object' && Object.keys(i.strategyProps).length
        ? { strategyProps: JSON.parse(JSON.stringify(i.strategyProps)) } : {}),
    }));
  },
  /** restore from a persisted pane record */
  restoreInto(pane, recs) {
    if (!Array.isArray(recs)) return;
    const store = PineScriptsStore;
    pane.pineScripts = recs
      .filter((r) => r && r.scriptId && store.get(r.scriptId))
      /* ROUND303: restore mints through the shared counter too — a restored
         layout adds every instance in one tick, which is precisely the
         same-millisecond case that made the old expression collide. */
      .map((r) => ({ id: nextInstanceId(pane), scriptId: String(r.scriptId),
        inputs: (r.inputs && typeof r.inputs === 'object') ? r.inputs : {}, visible: r.visible !== false,
        /* ROUND78 (timezone): restored broker-offset override */
        ...(r.tzOffH != null && isFinite(Number(r.tzOffH)) ? { tzOffH: Number(r.tzOffH) } : {}),
        /* ROUND 74: restored sub-pane height share */
        ...(Number(r.frac) > 0 ? { frac: Number(r.frac) } : {}),
        /* ROUND143: restored style overrides + visibility + timeframe */
        ...(r.style && typeof r.style === 'object' ? { style: JSON.parse(JSON.stringify(r.style)) } : {}),
        ...(r.visTF && typeof r.visTF === 'object' ? { visTF: Object.assign({}, r.visTF) } : {}),
        ...(r.timeframe ? { timeframe: String(r.timeframe) } : {}),
        /* ROUND263: restore the explicit Chart pick + strategy Properties
           (see serialize above) */
        ...(r.tfTouched ? { _tfTouched: true } : {}),
        ...(r.strategyProps && typeof r.strategyProps === 'object'
          ? { strategyProps: JSON.parse(JSON.stringify(r.strategyProps)) } : {}),
      }));
  },

  /* ------- test/debug facade (round133 e2e): introspect the RT map ------- */
  debugRtDump() {
    const out = { panes: 0, insts: 0, withRt: 0, boxes: 0, lines: 0, labels: 0, errors: [] };
    for (const [pane, map] of RT) {
      out.panes++;
      for (const [instId, st] of map) {
        out.insts++;
        if (st.rt) {
          out.withRt++;
          try {
            out.boxes += st.rt.store.box.size; out.lines += st.rt.store.line.size;
            out.labels += st.rt.store.label.size;
            if (st.rt.store.errors && st.rt.store.errors.length) out.errors.push(...st.rt.store.errors.slice(0, 3));
          } catch (e) { out.errors.push(String(e).slice(0, 120)); }
        } else if (st.errors && st.errors.length) out.errors.push(...st.errors.slice(0, 3));
      }
    }
    return out;
  },
  /* ROUND173 (phase 2c: Strategy Tester panel): serializable backtest
     report for one instance — stats (brokerStats) + trades with wall times
     + open position. Times come from the pane bars (seconds). */
  strategyReport(pane, instId) {
    const st = state(pane, instId);
    if (!st || !st.rt || !st.rt.broker) return null;
    const b = st.rt.broker;
    const bars = displayBars(pane);
    const t = (i) => (bars[i] && bars[i].time != null ? bars[i].time : null);
    /* ROUND175: header context — backtest span + capital/currency, like the
       TV tester toolbar (date range + capital picker readout). */
    const n = bars.length;
    /* ROUND176: performance series for the tester chart — per-bar equity
       (capital + realized + open, from the broker tape) plus the TV
       buy&hold baseline (capital deployed at the first close). Capped at
       300 points so the panel never ships ten thousand DOM nodes. */
    let perf = null;
    try {
      const cap = b.cfg.capital || 0;
      const c0 = (n && bars[0] && typeof bars[0].close === 'number' && isFinite(bars[0].close)) ? bars[0].close : NaN;
      const eqRows = [], bhRows = [];
      for (let i = 0; i < n; i++) {
        const tm = bars[i] && bars[i].time;
        if (tm == null) continue;
        const e = b.equity ? b.equity[i] : NaN;
        if (typeof e === 'number' && isFinite(e)) eqRows.push({ t: tm, v: e });
        const c = bars[i] && bars[i].close;
        if (isFinite(c0) && c0 !== 0 && typeof c === 'number' && isFinite(c)) {
          bhRows.push({ t: tm, v: cap * c / c0 });
        }
      }
      if (eqRows.length > 1) perf = { capital: cap, equity: downsample(eqRows, 300), buyHold: downsample(bhRows, 300) };
    } catch (e) { perf = null; }
    /* ROUND180: position-sign strip (TV bottom long/short bar) — strided
       sample of the broker qty tape, ≤300 segments. */
    let posBar = null;
    try {
      const qt = (b.qtyTape || []);
      if (n > 1 && qt.length) {
        const stride = Math.max(1, Math.ceil(n / 300));
        const rows = [];
        for (let i = 0; i < n; i += stride) {
          if (bars[i] && bars[i].time != null) {
            const q = qt[i] || 0;
            rows.push({ t: bars[i].time, s: q > 0 ? 1 : q < 0 ? -1 : 0 });
          }
        }
        if (rows.length > 1) posBar = rows;
      }
    } catch (e) { posBar = null; }
    /* ROUND194 (Performance Summary): live open P&L (last close vs avg) and
       max held contracts per side (from the signed qty tape magnitudes). */
    let openProfit = 0, maxLong = 0, maxShort = 0;
    try {
      const qt = (b.qtyTape || []);
      for (const q of qt) {
        if (typeof q !== 'number' || !isFinite(q)) continue;
        if (q > maxLong) maxLong = q;
        if (-q > maxShort) maxShort = -q;
      }
      const last = n ? bars[n - 1] : null;
      const lc = last && last.close;
      if (b.qty !== 0 && typeof lc === 'number' && isFinite(lc)) openProfit = (lc - b.avg) * b.qty;
    } catch (e) { openProfit = 0; }
    return {
      title: (st.rt.meta && st.rt.meta.title) || 'Strategy',
      status: st.status,
      errors: (st.errors || []).slice(0, 1),
      stats: brokerStats(b),
      position: { qty: b.qty, avg: b.avg, open: b.entries.length, pending: (b.pending || []).length },
      openProfit, maxLong, maxShort,
      marginCalls: b.marginCalls || 0, // ROUND213: maintenance count for the summary row
      initialCapital: b.cfg.capital,
      currency: b.cfg.currency || 'USD',
      marginLong: b.cfg.marginLong != null ? b.cfg.marginLong : 100, // ROUND213
      marginShort: b.cfg.marginShort != null ? b.cfg.marginShort : 100, // ROUND213
      marginCalls: b.marginCalls || 0, // ROUND213: live count for the summary row
      barCount: n,
      fromTime: n ? t(0) : null,
      toTime: n ? t(n - 1) : null,
      perf,
      posBar,
      trades: (b.trades || []).map((tr, k) => Object.assign({ n: k + 1 }, tr, {
        entryTime: t(tr.entryBar), exitTime: t(tr.exitBar),
      })),
    };
  },
  /* ROUND173 (phase 2c: Strategy Tester panel): enumerate strategy
     instances across panes for the instance picker. */
  strategyInstances() {
    const out = [];
    for (const [pane, map] of RT) {
      for (const [instId, st] of map) {
        if (st && st.rt && st.rt.meta && st.rt.meta.isStrategy) {
          out.push({ pane, instId, title: st.rt.meta.title || 'Strategy', status: st.status });
        }
      }
    }
    return out;
  },
  /* ROUND184: chart trade markers for every ok strategy on the pane
     (TV entry/exit flags). The dock checkbox flips stratMarksOn; removals
     clean up by construction (dead instances contribute nothing). */
  strategyMarkers(pane) {
    if (!stratMarksOn) return [];
    const out = [];
    try {
      const bars = (pane && displayBars(pane)) || [];
      if (!bars.length) return out;
      const timeOf = (i) => (typeof i === 'number' && bars[i] && bars[i].time != null) ? bars[i].time : null;
      const map = RT.get(pane);
      for (const [, st] of (map || new Map())) {
        if (!st || !st.rt || !st.rt.meta || !st.rt.meta.isStrategy) continue;
        if (st.status !== 'ok' || !st.rt.broker) continue;
        out.push(...tradeMarkers(st.rt.broker.trades || [], timeOf));
      }
    } catch (e) {}
    out.sort((a, b) => a.time - b.time);
    return out;
  },
  setStratMarks(on) { stratMarksOn = on !== false; },
  stratMarksOn() { return stratMarksOn; },
  initMarkers,
  /* ROUND193 (Pine Logs viewer): log.info/warning/error entries from every
     live instance — script title + wall time + level + message, oldest
     first, capped. Feeds the Diagnostics "Pine Logs" section. */
  pineLogs(maxN) {
    const out = [];
    try {
      for (const [pane, map] of RT) {
        const bars = (pane && displayBars(pane)) || [];
        for (const [, st] of map) {
          if (!st || !st.rt || !st.rt.out || !st.rt.out.pineLogs) continue;
          const title = (st.rt.meta && st.rt.meta.title) || (st.script && st.script.name) || 'Pine Script';
          for (const l of st.rt.out.pineLogs) {
            const bt = bars[l.bar] && bars[l.bar].time != null ? bars[l.bar].time : null;
            out.push({ script: title, level: l.level, msg: l.msg, bar: l.bar, t: bt });
          }
        }
      }
    } catch (e) {}
    out.sort((a, b) => (a.t || 0) - (b.t || 0));
    const n = Math.max(1, Math.min(500, Math.floor(maxN) || 200));
    return out.slice(-n);
  },
  /* ROUND279 (Pine alerts): live alertconditions across every ok instance —
     the Alerts panel renders one arm/disarm switch per entry. */
  pineAlertInventory() {
    const out = [];
    try {
      for (const [pane, map] of RT) {
        for (const [instId, st] of map) {
          if (!st || !st.rt || st.running || st.status !== 'ok' || !st.rt.out) continue;
          const script = (st.rt.meta && st.rt.meta.title) || (st.script && st.script.name) || 'Pine Script';
          const scriptId = st.scriptId || '';
          for (const a of (st.rt.out.alertconds || [])) {
            out.push({
              pane, instId, scriptId, script,
              title: a.title || '', message: a.message || '',
              key: scriptId + '|' + (a.title || ''),
            });
          }
        }
      }
    } catch (e) {}
    return out;
  },
  /* ROUND279 (Pine alerts): drain each instance's live tape past its cursor.
     Returns how many entries were forwarded to the sink. */
  pollAlerts() {
    let n = 0;
    try {
      for (const [pane, map] of RT) {
        const bars = (pane && displayBars(pane)) || [];
        for (const [instId, st] of map) {
          if (!st || !st.rt || st.status !== 'ok' || !st.rt.out) continue;
          /* A pass in flight is a history replay: its tape is discarded when
             runFull advances the cursor. Never forward mid-pass events. */
          if (st.running) continue;
          const evs = st.rt.out.pineAlerts || [];
          let cur = st._alertCursor || 0;
          for (const ev of evs) {
            if (!ev || !(ev.seq > cur)) continue;
            cur = ev.seq;
            if (!pineAlertSink) continue;
            const script = (st.rt.meta && st.rt.meta.title) || (st.script && st.script.name) || 'Pine Script';
            const scriptId = st.scriptId || '';
            const bar = bars[ev.bar];
            try {
              pineAlertSink({
                kind: ev.kind, title: ev.title || '', message: ev.message || '',
                bar: ev.bar, time: bar && bar.time != null ? bar.time : null,
                script, scriptId, key: scriptId + '|' + (ev.title || ''),
                pane, instId,
              });
            } catch (e) { Log.debug('pine', 'alert sink failed', e); }
            n++;
          }
          st._alertCursor = cur;
        }
      }
    } catch (e) {}
    return n;
  },
  setAlertSink: setPineAlertSink,
};

/* ROUND184: strategy trade markers ride the Manager marker funnel
   (trade/dock.js pattern). Registration is LAZY via PineUI.initMarkers()
   (called from Tester.init at boot) — manager.js <-> pine-ui.js form an
   import cycle, so touching Manager at module top-level throws a TDZ
   ReferenceError and the flags silently never showed (user report). */
let stratMarksOn = true;
function initMarkers() {
  try {
    if (Manager) Manager.strategyMarkers = (pane) => PineUI.strategyMarkers(pane);
  } catch (e) { Log.debug('pine', 'marker init failed', e) }
}
export { dropPane, framePane, settlePane, updateHover, prefetchM1, PineUI, stratMarksOn, initMarkers };
