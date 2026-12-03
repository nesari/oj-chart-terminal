/**
 * ROUND345 / roadmap P11-02 — the Screener panel.
 *
 * Run one saved Pine script across a list of symbols and show the result as a
 * sortable table; a row click opens that symbol on the chart.
 *
 * Three things this panel is careful about, each because the alternative is a
 * screen that lies:
 *
 *  1. THE ENGINE DOES THE RUNNING (screener/engine.js), and it is SERIAL. A
 *     panel that fired one `bars()` per symbol at once would flood the single
 *     WebSocket the chart is also using, and the chart's own history would start
 *     timing out — the user would blame the chart.
 *
 *  2. A VALUE IS EITHER THE SCRIPT'S OUTPUT OR AN ERROR. A symbol that returned
 *     no bars, timed out, or produced no plot shows WHY in its row. A blank cell
 *     is indistinguishable from a zero.
 *
 *  3. SORTING NEVER PUTS ERRORS ON TOP. "Top 10 by RSI" starting with five blank
 *     rows is worse than unsorted, so error rows always sink (engine.sortRows).
 *
 * The list of symbols comes from the WATCHLIST when there is one (the user's own
 * set is the meaningful universe) and falls back to the demo symbols otherwise.
 *
 * @module panels/screener-panel
 */

import { U } from '../core/util.js';
import { icon } from '../ui/icons.js';
import { App } from '../../../core/state.js';
import { Screener } from '../screener/engine.js';
import { Watchlist } from './watchlist.js';
import { PineScriptsStore } from './pine-scripts-store.js';
import { compile } from '../../../core/pine/compile.js';
import { Manager } from '../chart/manager.js';

const ScreenerPanel = {};

const state = {
  rows: [],
  lastRun: 0,
  running: false,
  sortKey: 'value',
  sortDir: 'desc',
  scriptId: '',
  tf: 'M15',
  timer: null,
  intervalMin: 0,
  cancel: false,
};

/** The symbol universe: the user's watchlist when it has one, else the demo set. */
ScreenerPanel.universe = function () {
  let list = [];
  try {
    if (Watchlist && Watchlist.symbols) list = Watchlist.symbols() || [];
    else if (Watchlist && Watchlist.list) list = (Watchlist.list() || []).map((r) => r.symbol);
  } catch (e) { list = []; }
  list = (list || []).map((s) => (typeof s === 'string' ? s : (s && s.symbol) || '')).filter(Boolean);
  if (!list.length && App && Array.isArray(App.watchlist)) {
    list = App.watchlist.map((s) => (typeof s === 'string' ? s : (s && s.symbol) || '')).filter(Boolean);
  }
  return list;
};

/** The saved scripts the panel can run, newest first. */
ScreenerPanel.scripts = function () {
  try {
    const all = (PineScriptsStore && PineScriptsStore.list) ? PineScriptsStore.list() : [];
    return (all || []).filter((s) => s && s.source);
  } catch (e) { return []; }
};

/**
 * Build the `run` callback for one script: compile ONCE, then evaluate the last
 * visible plot at the last closed bar for each symbol's bars.
 *
 * Compiling once per SCAN (not per symbol) is the difference between 50
 * compiles and 1; a compile is the expensive half of a scan.
 */
ScreenerPanel.makeRunner = function (source) {
  const c = compile(source);
  if (!c.ok) {
    const msg = c.errors && c.errors.length ? c.errors[0].message : 'compile failed';
    return { error: msg };
  }
  return {
    run(bars, ctx) {
      const rt = c.createInstance({
        tfSec: (App.tfById[ctx.tf] || {}).sec || 900,
        symbol: ctx.symbol,
        mintick: 0.01,
        serverOffSec: (App.feed && App.feed.serverOffSec) || 0,
      });
      rt.runAll(bars);
      const out = rt.out || {};
      /* the first VISIBLE plot is the script's headline value — a screener column
         is one number, and a plot the script hid is not a reading */
      for (const k of (out.plotsOrder || [])) {
        const p = out.plots.get(k);
        if (!p || p.display === 'none') continue;
        const vals = p.values || [];
        for (let i = vals.length - 1; i >= 0; i--) {
          const v = vals[i];
          if (v != null && typeof v === 'number' && isFinite(v)) {
            const bar = bars[Math.min(i, bars.length - 1)] || {};
            return { value: v, barTime: bar.time != null ? bar.time : null, title: p.title || '' };
          }
        }
      }
      return null;
    },
  };
};

/**
 * Run a scan and repaint. Exposed so the E2E can drive it without clicking.
 * @returns {Promise<object>} the engine result
 */
ScreenerPanel.run = async function (opts) {
  const o = opts || {};
  if (state.running) return { rows: state.rows, busy: true };
  state.running = true;
  state.cancel = false;
  ScreenerPanel.render(true);
  try {
    const source = o.source != null ? o.source : ScreenerPanel.sourceOf(state.scriptId);
    if (!source) {
      state.rows = [];
      state.error = 'Pick a saved script first';
      return { rows: [], error: state.error };
    }
    const runner = ScreenerPanel.makeRunner(source);
    if (runner.error) {
      state.rows = [];
      state.error = 'Script error: ' + runner.error;
      return { rows: [], error: state.error };
    }
    state.error = null;
    const symbols = o.symbols || ScreenerPanel.universe();
    const res = await Screener.scan({
      symbols,
      tf: state.tf,
      bars: o.bars || 300,
      /* the MVP ceiling: a real broker list is minutes of socket traffic */
      timeoutMs: 12000,
      pauseMs: 20,
      load: (symbol, tf, count) => App.feed.bars(symbol, tf, count),
      run: runner.run,
      cancelled: () => state.cancel,
      onRow: (row) => {
        /* show rows as they arrive: a 50-symbol scan that paints only at the end
           looks frozen, and the user reloads the page */
        const i = state.rows.findIndex((x) => x.symbol === row.symbol);
        if (i >= 0) state.rows[i] = row; else state.rows.push(row);
        ScreenerPanel.paint();
      },
    });
    state.rows = res.rows;
    state.lastRun = Date.now();
    return res;
  } finally {
    state.running = false;
    ScreenerPanel.render();
  }
};

ScreenerPanel.cancel = function () { state.cancel = true; };

ScreenerPanel.sourceOf = function (id) {
  const all = ScreenerPanel.scripts();
  const hit = all.find((s) => String(s.id) === String(id));
  return hit ? hit.source : (all[0] ? all[0].source : '');
};

ScreenerPanel.setScript = function (id) { state.scriptId = id; };
ScreenerPanel.setTf = function (tf) { state.tf = tf; };

/** Restart the scheduled run at `minutes` (0 disables). */
ScreenerPanel.schedule = function (minutes) {
  if (state.timer) { clearInterval(state.timer); state.timer = null; }
  state.intervalMin = Math.max(0, Number(minutes) || 0);
  if (state.intervalMin > 0) {
    state.timer = setInterval(() => {
      if (!state.running) ScreenerPanel.run();
      ScreenerPanel.paint();
    }, state.intervalMin * 60000);
  }
  ScreenerPanel.paint();
};

/* ------------------------------------------------------------------ view --- */

ScreenerPanel.render = function (busy) {
  const host = document.getElementById('screener-body');
  if (!host) return;
  const scripts = ScreenerPanel.scripts();
  const univ = ScreenerPanel.universe();
  if (!state.scriptId && scripts.length) state.scriptId = scripts[0].id;

  host.innerHTML = '';
  const bar = U.el('div', 'scr-bar', host);

  const sel = U.el('select', 'scr-select', bar);
  if (!scripts.length) {
    const o = U.el('option', 'scr-opt', sel);
    o.textContent = 'No saved scripts';
    o.value = '';
  } else {
    for (const s of scripts) {
      const o = U.el('option', 'scr-opt', sel);
      o.value = s.id;
      o.textContent = s.title || s.name || 'Script ' + s.id;
      if (String(s.id) === String(state.scriptId)) o.selected = true;
    }
  }
  sel.addEventListener('change', () => { state.scriptId = sel.value; });

  const tf = U.el('select', 'scr-select scr-tf', bar);
  for (const id of ['M5', 'M15', 'M30', 'H1', 'H4', 'D1']) {
    const t = App.tfById && App.tfById[id];
    if (!t) continue;
    const o = U.el('option', 'scr-opt', tf);
    o.value = id;
    o.textContent = t.label;
    if (id === state.tf) o.selected = true;
  }
  tf.addEventListener('change', () => { state.tf = tf.value; });

  const runBtn = U.el('button', 'scr-run', bar);
  runBtn.innerHTML = icon('play') + '<span>Scan ' + univ.length + ' symbols</span>';
  runBtn.title = 'Run the script across the watchlist (one request at a time)';
  runBtn.disabled = !!state.running || !scripts.length;
  runBtn.addEventListener('click', () => ScreenerPanel.run());

  const int = U.el('select', 'scr-select scr-int', bar);
  for (const [v, label] of [['0', 'Manual'], ['1', 'Every minute'], ['5', 'Every 5 min'], ['15', 'Every 15 min']]) {
    const o = U.el('option', 'scr-opt', int);
    o.value = v;
    o.textContent = label;
    if (Number(v) === state.intervalMin) o.selected = true;
  }
  int.addEventListener('change', () => ScreenerPanel.schedule(int.value));

  if (state.lastRun) {
    const when = U.el('span', 'scr-when', bar);
    const secs = Math.round((Date.now() - state.lastRun) / 1000);
    when.textContent = 'last run ' + (secs < 5 ? 'just now' : secs + 's ago');
    when.title = new Date(state.lastRun).toLocaleString();
  }

  if (state.error) {
    const err = U.el('div', 'scr-err', host);
    err.textContent = state.error;
  }
  if (!univ.length) {
    const note = U.el('div', 'scr-note', host);
    note.textContent = 'Add symbols to the watchlist and the scan will use them.';
  }

  const table = U.el('div', 'scr-table', host);
  ScreenerPanel.paint(table);
};

/** Repaint just the table body (called per row during a scan). */
ScreenerPanel.paint = function (host) {
  const table = host || document.querySelector('#screener-body .scr-table');
  if (!table) return;
  table.innerHTML = '';
  const head = U.el('div', 'scr-row scr-head', table);
  const cols = [['symbol', 'Symbol'], ['value', 'Value'], ['barTime', 'Bar'], ['error', 'Status']];
  for (const [k, label] of cols) {
    const c = U.el('div', 'scr-cell scr-' + k, head);
    c.textContent = label + (state.sortKey === k ? (state.sortDir === 'desc' ? ' \u25BC' : ' \u25B2') : '');
    c.addEventListener('click', () => {
      if (state.sortKey === k) state.sortDir = state.sortDir === 'desc' ? 'asc' : 'desc';
      else { state.sortKey = k; state.sortDir = k === 'symbol' ? 'asc' : 'desc'; }
      ScreenerPanel.paint();
    });
  }

  const rows = Screener.sortRows(state.rows, state.sortKey, state.sortDir);
  if (!rows.length) {
    const empty = U.el('div', 'scr-empty', table);
    empty.textContent = state.running ? 'Scanning\u2026' : 'No results yet \u2014 press Scan.';
    return;
  }
  for (const r of rows) {
    const tr = U.el('div', 'scr-row' + (r.error ? ' scr-bad' : ''), table);
    U.el('div', 'scr-cell scr-symbol', tr).textContent = r.symbol;
    const v = U.el('div', 'scr-cell scr-value', tr);
    v.textContent = r.value == null ? '\u2014' : (Math.abs(r.value) >= 1000
      ? String(Math.round(r.value * 100) / 100)
      : String(Math.round(r.value * 10000) / 10000));
    U.el('div', 'scr-cell scr-barTime', tr).textContent = r.barTime == null
      ? '\u2014'
      : new Date(r.barTime * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    U.el('div', 'scr-cell scr-error', tr).textContent = r.error || 'ok';
    /* clicking a row opens that symbol: the whole point of a screener */
    tr.title = 'Open ' + r.symbol + ' on the chart';
    tr.addEventListener('click', () => {
      try {
        const pane = App.activePane || (App.panes && App.panes[0]);
        /* the IMPORTED Manager, not App.Manager: the facade on App is not the
           module, so `App.Manager` was undefined and the click silently did
           nothing (the row still highlighted, so it looked wired). */
        if (pane) Manager.setSymbol(pane, r.symbol);
      } catch (e) { if (U.toast) U.toast('Could not open ' + r.symbol, 'warn'); }
    });
  }
};

ScreenerPanel.state = state;

export { ScreenerPanel };
