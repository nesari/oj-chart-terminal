/**
 * Time & Sales (round 17; ROUND332 = roadmap P7-01)
 *
 * Live tick table for the ACTIVE chart symbol: Time / Bid / Ask / Last / Vol, fed
 * ONLY by the existing tick stream.
 *
 * WHAT THIS ROUND ADDED, and why each piece exists:
 *
 *   - A REAL GRID. The panel had `#ts-list`, `.ts-cols` and `.ts-row` with NO CSS
 *     at all, so every row was a `display:block` div stacking its five spans
 *     vertically — five lines of text per tick instead of one row. It "worked" only
 *     because nobody looked at the layout closely. The columns are now declared
 *     once and shared by the header and the rows, so they cannot drift.
 *
 *   - BUY/SELL COLOURING that survives a feed which never crosses the spread (see
 *     `ts-filter.js`: the tick rule is the fallback), plus a relative "large trade"
 *     highlight.
 *
 *   - PAUSE that actually stops the buffer growing, not just the painting: a pause
 *     that keeps collecting is a pause the user cannot trust when they resume.
 *
 *   - rAF BATCHING. A tick arrived -> mutate an array -> paint on a timer, which
 *     meant a burst of ticks rebuilt the whole list repeatedly. Now ticks only
 *     append, and ONE paint per animation frame redraws at most once per frame.
 *
 * @module panels/timesales
 */

import { U } from '../core/util.js';
import { TZ } from '../../../core/timezone.js';
import { App } from '../../../core/state.js';
import { EmptyState, COPY } from '../ui/empty-state.js';
import { UI } from '../drawing/ui.js';
import { Log } from '../../../core/logger.js';
import {
  classify, filter, largeThreshold, summary, toCsv, fileName,
} from './ts-filter.js';

const MAX = 4000;      /* the ring: enough history for a filter to be useful */
const SHOW = 80;       /* rows painted at once */
const MIN_KEY = 'mt5_ts_minvol';
const PAUSE_KEY = 'mt5_ts_paused';

const TimeSales = {
  _buf: [],
  _paused: false,
  _minVol: 0,
  _raf: 0,
  _dirty: false,
  _rows: [],          /* the last painted rows, for the CSV */

  init() {
    this._minVol = Number(U.lsGet(MIN_KEY, 0)) || 0;
    this._paused = U.lsGet(PAUSE_KEY, false) === true;
    App.feed.onTick.push((symbol, price, time, volume, bid, ask) => {
      const pane = App.activePane;
      if (!pane || pane.symbol !== symbol) return;
      /* a paused panel must not collect: resuming should show what happened AFTER
         the pause, not a burst of everything the user tried to stop watching */
      if (this._paused) return;
      this._buf.push({ time, price, volume, bid, ask });
      if (this._buf.length > MAX) this._buf.splice(0, this._buf.length - MAX);
      this._dirty = true;
      this._schedule();
    });
    this._build();
    /* one paint per frame at most, and a slow heartbeat while idle so the paused /
       empty state still reflects a symbol change */
    setInterval(() => this._schedule(), 500);
  },

  /** Coalesce paints into an animation frame. */
  _schedule() {
    if (this._raf) return;
    const run = () => {
      this._raf = 0;
      try { this.render(); } catch (e) { Log.debug('panel', 'T&S render failed', e); }
    };
    if (typeof requestAnimationFrame === 'function') this._raf = requestAnimationFrame(run);
    else this._raf = setTimeout(run, 16);
  },

  /** The visible rows, newest first, after the volume filter and classification. */
  _visible() {
    const list = filter(this._buf, { minVol: this._minVol });
    const rows = [];
    /* classify against the PREVIOUS tick IN THE BUFFER (not in the filtered list):
       the tick rule is about price movement, and a filtered-out tick still moved the
       price. Classifying inside the filtered list made a narrow filter report
       everything as "buy" because every surviving print looked like a rise. */
    const idx = new Map();
    this._buf.forEach((t, i) => idx.set(t, i));
    for (const t of list) {
      const i = idx.get(t);
      const prev = i > 0 ? this._buf[i - 1].price : null;
      rows.push(Object.assign({}, t, {
        side: classify(t, prev),
        label: TZ.tickLabel(App.tz, t.time, 'time', false),
      }));
    }
    return rows.slice(-SHOW).reverse();
  },

  _build() {
    const head = document.getElementById('ts-head');
    const pane = document.getElementById('tab-timesales');
    if (!head || !pane || head.querySelector('.ts-tools')) return;
    const tools = U.el('span', 'ts-tools', head);
    /* min volume */
    const volWrap = U.el('label', 'ts-min', tools);
    U.el('span', '', volWrap).textContent = 'Min vol';
    const vol = U.el('input', 'ts-min-inp', volWrap);
    vol.type = 'number';
    vol.min = '0';
    vol.step = '1';
    vol.value = String(this._minVol || '');
    vol.title = 'Hide ticks below this volume';
    vol.addEventListener('change', () => {
      const v = Number(vol.value);
      this._minVol = isFinite(v) && v > 0 ? v : 0;
      U.lsSet(MIN_KEY, this._minVol);
      this._dirty = true;
      this._schedule();
    });
    /* pause */
    const pause = U.el('button', 'mini-btn ts-pause', tools);
    pause.type = 'button';
    pause.title = 'Pause / resume the tape';
    const paintPause = () => {
      pause.textContent = this._paused ? '▶' : '❚❚';
      pause.classList.toggle('on', this._paused);
      pause.title = this._paused ? 'Resume the tape' : 'Pause the tape';
    };
    pause.addEventListener('click', () => {
      this._paused = !this._paused;
      U.lsSet(PAUSE_KEY, this._paused);
      paintPause();
      this._dirty = true;
      this._schedule();
    });
    paintPause();
    /* CSV */
    const csv = U.el('button', 'mini-btn ts-csv', tools);
    csv.type = 'button';
    csv.textContent = 'CSV';
    csv.title = 'Export the visible rows';
    csv.addEventListener('click', () => this.exportCsv());
    /* the summary line: proof the filter and the classifier are alive. It is
       appended to the PANEL, not to the tools span — an unattached element is
       created but never rendered, which is how the first version "had" a summary
       that nothing could see. */
    const sum = U.el('div', 'ts-sum', pane);
    this._sum = sum;
  },

  exportCsv() {
    const rows = this._rows && this._rows.length ? this._rows : this._visible();
    if (!rows.length) { UI.toast('No ticks to export', ''); return null; }
    const pane = App.activePane;
    const text = toCsv(rows, { digits: pane ? pane.digits : 5 });
    const name = fileName(pane ? pane.symbol : 'ticks');
    try {
      if (window.electronAPI && window.electronAPI.saveTextFile) {
        window.electronAPI.saveTextFile(text, name)
          .then((r) => { if (r && r.ok) UI.toast('Exported ' + rows.length + ' ticks', 'ok'); })
          .catch(() => UI.toast('Export failed', 'err'));
      } else {
        const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = name;
        a.click();
        setTimeout(() => { try { URL.revokeObjectURL(a.href); } catch (e) {} }, 500);
        UI.toast('Exported ' + rows.length + ' ticks', 'ok');
      }
    } catch (e) { Log.warn('panel', 'T&S CSV failed', e); }
    return { name, rows: rows.length };
  },

  render() {
    const list = document.getElementById('ts-list');
    if (!list) return;
    const tab = document.getElementById('tab-timesales');
    if (!tab || tab.classList.contains('hidden')) return; // render only when visible
    const pane = App.activePane;
    if (!this._dirty && this._paintedFor === (pane && pane.symbol)) return;
    this._dirty = false;
    this._paintedFor = pane && pane.symbol;

    const head = document.getElementById('ts-head');
    if (head && pane) {
      let sym = head.querySelector('.ts-sym');
      if (!sym) { sym = U.el('span', 'ts-sym', head); }
      sym.textContent = pane.symbol;
    }

    /* ROUND309 (roadmap P0-05): an empty tick buffer used to render a blank list,
       which reads as "broken", not "waiting". One shared empty state. */
    if (!this._buf.length) {
      this._rows = [];
      if (!EmptyState.showing(list)) EmptyState.render(list, COPY.timesales);
      this._paintSum(null);
      return;
    }

    const rows = this._visible();
    this._rows = rows;
    if (!rows.length) {
      /* a FILTER emptied the view: say so, and say how to get back. A blank list
         here would read as "market is dead" when the truth is "your filter". */
      U.clear(list);
      const none = U.el('div', 'ts-filtered', list);
      none.textContent = 'No ticks at or above volume ' + this._minVol + '.';
      const clear = U.el('button', 'mini-btn', none);
      clear.type = 'button';
      clear.textContent = 'Clear filter';
      clear.addEventListener('click', () => {
        this._minVol = 0;
        U.lsSet(MIN_KEY, 0);
        const inp = document.querySelector('.ts-min-inp');
        if (inp) inp.value = '';
        this._dirty = true;
        this._schedule();
      });
      this._paintSum(null);
      return;
    }

    /* the highlight threshold is relative to the VISIBLE window, not to all history:
       "large" should mean large for what is on screen */
    const big = largeThreshold(rows, 0.5, 0);
    U.clear(list);
    const digits = pane ? pane.digits : 5;
    let prev = null;
    for (const t of rows) {
      const dir = prev == null ? '' : (t.price > prev ? ' up' : t.price < prev ? ' down' : '');
      const sideCls = t.side === 'buy' ? ' ts-buy' : (t.side === 'sell' ? ' ts-sell' : '');
      const bigCls = Number(t.volume) >= big && big > 0 && big !== Infinity ? ' ts-big' : '';
      const r = U.el('div', 'ts-row' + dir + sideCls + bigCls, list);
      /* the cells are declared once in CSS; building spans here with the same order
         as the header is what keeps the two aligned */
      U.el('span', 'ts-c-time', r).textContent = t.label;
      U.el('span', 'ts-c-bid', r).textContent = t.bid ? U.fmtPrice(t.bid, digits) : '—';
      U.el('span', 'ts-c-ask', r).textContent = t.ask ? U.fmtPrice(t.ask, digits) : '—';
      U.el('span', 'ts-c-last', r).textContent = U.fmtPrice(t.price, digits);
      U.el('span', 'ts-c-vol', r).textContent = t.volume != null ? Math.round(Number(t.volume)) : '';
      prev = t.price;
    }
    this._paintSum(summary(rows));
  },

  _paintSum(s) {
    const el = this._sum || document.querySelector('.ts-sum');
    if (!el) return;
    if (!s || !s.n) { el.textContent = this._paused ? 'Paused' : ''; el.classList.toggle('ts-paused', this._paused); return; }
    const pct = s.buyPct == null ? '—' : (s.buyPct + '%');
    el.textContent = s.n + ' ticks · ' + s.vol + ' vol · buy ' + pct
      + (this._paused ? ' · PAUSED' : '');
    el.classList.toggle('ts-paused', this._paused);
  },

  /* --- test/introspection seams ------------------------------------------------ */
  buffer() { return this._buf.slice(); },
  setMinVol(v) {
    const n = Number(v);
    this._minVol = isFinite(n) && n > 0 ? n : 0;
    U.lsSet(MIN_KEY, this._minVol);
    this._dirty = true;
    this._schedule();
    return this._minVol;
  },
  minVol() { return this._minVol; },
  togglePause() {
    this._paused = !this._paused;
    U.lsSet(PAUSE_KEY, this._paused);
    this._dirty = true;
    this._schedule();
    return this._paused;
  },
  paused() { return this._paused; },
  visibleRows() { return this._visible(); },
  reset() { this._buf = []; this._rows = []; this._dirty = true; },
};

export { TimeSales };
