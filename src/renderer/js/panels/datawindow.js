/**
 * Data Window
 *
 * ROUND312 (roadmap P2-01): it used to show only Symbol/Time/OHLCV/Change/Volume.
 * TradingView shows EVERY plot of EVERY indicator and every sub-pane, with the
 * plot's own colour — the bridge between "the chart draws a line" and "the line
 * is 68.4". Without it a user reads the number off the legend, or does not read
 * it at all.
 *
 * Two rules this module keeps:
 *
 * 1. THE VALUES COME FROM THE ENGINE (`PineUI.valuesAt`), the same source the
 *    renderer paints from. Reading the legend's text would make a rendering bug
 *    into a wrong number and a math bug invisible.
 *
 * 2. THE CROSSHAIR WINS. When the user hovers a bar, every row shows THAT bar's
 *    value; when they are not hovering, the last settled bar. TradingView does
 *    exactly this, and it is why the panel is useful while inspecting history.
 *
 * @module panels/datawindow
 */

import { U } from '../core/util.js';
import { icon } from '../ui/icons.js';
import { TZ } from '../../../core/timezone.js';
import { App } from '../../../core/state.js';
import { EmptyState, COPY } from '../ui/empty-state.js';
import { Profiler } from './panel-profiler.js'; /* ROUND351 */

const DataWindow = {};

/** Format a plot value: price-like numbers get pane digits, ratios keep 2-4. */
function fmtValue(v, digits) {
  if (v == null) return '—';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v !== 'number') return String(v);
  if (!Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  const d = digits == null ? 5 : digits;
  /* A price-scale number looks like one: it is either large, or it has enough
     decimals to BE a price at this instrument's precision. Everything else is a
     ratio (an oscillator, a percentage, a band width) and must not be rounded to
     the price precision — RSI 68.4213 shown as "68.42" is fine, MACD 0.00012
     shown as "0.00" is a wrong number.
     `Number(v.toFixed(d)) === v` is the honest test: it means the value survives
     the price rounding exactly. */
  const priceExact = Number(v.toFixed(d)) === v;
  if (a >= 1000) return U.fmtPrice(v, d);
  if (priceExact) return U.fmtPrice(v, d);
  if (a >= 1) return v.toFixed(Math.min(4, Math.max(2, d)));
  if (a === 0) return U.fmtPrice(0, Math.min(4, d));
  return v.toPrecision(4).replace(/0+$/, '').replace(/\.$/, '');
}

/**
 * One value row with the plot's colour square.
 *
 * The colour comes from the ENGINE (the plot's own colour array), and is applied
 * through CSSOM rather than a style="" attribute — the round-81 CSP forbids inline
 * styles, and a colour square that silently disappears is worse than none.
 */
function row(box, opts) {
  const r = U.el('div', 'dw-row dw-plot', box);
  const k = U.el('span', 'dw-k', r);
  const sw = U.el('i', 'dw-swatch', k);
  if (opts.color) sw.style.background = opts.color;
  else sw.classList.add('dw-swatch-none');
  const label = U.el('span', 'dw-lbl', k);
  label.textContent = opts.title;
  const v = U.el('span', 'dw-v', r);
  v.textContent = opts.text;
  if (opts.dir) v.classList.add(opts.dir);
  return r;
}

/**
 * @param pane  the active pane
 * @param bar   the bar under the crosshair, or the last settled one
 * @param atIndex  the bar INDEX the crosshair is on (undefined = last)
 */
DataWindow.update = function (pane, bar, atIndex) {
  /* ROUND351 / P13-01: time this panel when the profiler is on. `measure` is a
     bare call when it is off, so the tax is one boolean test. */
  if (Profiler.on()) return Profiler.measure('Data Window', () => dataWindowUpdate(pane, bar, atIndex));
  return dataWindowUpdate(pane, bar, atIndex);
};

function dataWindowUpdate(pane, bar, atIndex) {
  const box = document.getElementById('dw-rows');
  if (!box) return;
  /* ROUND314: mark the state so "copy row" can tell "hovering a bar" from
     "showing the last bar" — the button means the former. */
  box._hovering = atIndex != null;
  /* ROUND309: an empty data window used to be a blank box. */
  if (!bar) {
    if (!EmptyState.showing(box)) EmptyState.render(box, COPY.datawindow);
    return;
  }
  const f = (v) => U.fmtPrice(v, pane.digits);
  const chg = bar.close - bar.open;
  const pct = bar.open ? (chg / bar.open) * 100 : 0;
  const cls = chg >= 0 ? 'up' : 'down';

  /* A cheap signature: rebuilding eight rows per tick is wasted work, but the
     indicator rows change only when the bar or the hover index does. */
  const indicatorSig = String(atIndex == null ? 'last' : atIndex) + '|' + bar.time + '|'
    + ((pane.pineScripts || []).length) + '|' + ((pane.indicators || []).length);
  const sameBar = box._sig === indicatorSig;

  if (box._sym !== pane.symbol) {
    box.innerHTML = '';
    box._sym = pane.symbol;
    box._sig = null;
  }

  const groups = (() => {
    try {
      const api = (typeof window !== 'undefined' && window.__app && window.__app.PineUI) || null;
      if (api && api.valuesAt) return api.valuesAt(pane, atIndex) || [];
    } catch (e) {}
    return [];
  })();

  const head = `
      <div class="dw-row dw-head"><span class="dw-k">Symbol</span><span class="dw-v">${U.esc(pane.symbol)} · ${U.esc((App.tfById[pane.tf] || {}).label || pane.tf)}</span></div>
      <div class="dw-row"><span class="dw-k">Time (${U.esc(TZ.shortLabel(App.tz))})</span><span class="dw-v">${U.esc(TZ.fullLabel(App.tz, bar.time))}</span></div>
      <div class="dw-sec">Price</div>
      <div class="dw-row"><span class="dw-k">Open</span><span class="dw-v">${f(bar.open)}</span></div>
      <div class="dw-row"><span class="dw-k">High</span><span class="dw-v">${f(bar.high)}</span></div>
      <div class="dw-row"><span class="dw-k">Low</span><span class="dw-v">${f(bar.low)}</span></div>
      <div class="dw-row"><span class="dw-k">Close</span><span class="dw-v">${f(bar.close)}</span></div>
      <div class="dw-row"><span class="dw-k">Change</span><span class="dw-v ${cls}">${chg >= 0 ? '+' : ''}${f(chg)} (${chg >= 0 ? '+' : ''}${pct.toFixed(2)}%)</span></div>
      <div class="dw-row"><span class="dw-k">Volume</span><span class="dw-v">${bar.volume != null ? bar.volume.toLocaleString('en-US') : '—'}</span></div>`;

  /* The price block is the stable part; the indicator rows are appended after it
     so a rebuild does not repaint the price numbers (they would flicker). */
  if (!sameBar || !box.querySelector('.dw-ind-group')) {
    box.innerHTML = head;
    for (const g of groups) {
      const sec = U.el('div', 'dw-sec dw-ind-group', box);
      sec.textContent = g.name + (g.pane === 'main' ? '' : ' · pane');
      for (const r of g.rows) {
        row(box, {
          title: r.title,
          text: fmtValue(r.value, pane.digits),
          color: r.color,
          /* direction only makes sense for a price-scale plot; an oscillator
             value has no "up" colour, and painting it green/red would invent
             meaning */
          dir: null,
        });
      }
    }
    box._sig = indicatorSig;
  }
  /* always refresh the price numbers: the bar under the cursor can change
     without the signature changing (a live tick on the last bar) */
  else {
    const rows = box.querySelectorAll('.dw-row:not(.dw-plot)');
    const vals = [f(bar.open), f(bar.high), f(bar.low), f(bar.close), bar.volume != null ? bar.volume.toLocaleString('en-US') : '—'];
    let k = 0;
    for (const r of rows) {
      if (r.classList.contains('dw-head') || r.querySelector('.dw-k').textContent === 'Symbol') continue;
      const keyEl = r.querySelector('.dw-k');
      const label = keyEl ? keyEl.textContent : '';
      const vEl = r.querySelector('.dw-v');
      if (!vEl) continue;
      if (label === 'Open') vEl.textContent = vals[0];
      else if (label === 'High') vEl.textContent = vals[1];
      else if (label === 'Low') vEl.textContent = vals[2];
      else if (label === 'Close') vEl.textContent = vals[3];
      else if (label === 'Volume') vEl.textContent = vals[4];
      else if (label === 'Change') {
        vEl.textContent = `${chg >= 0 ? '+' : ''}${f(chg)} (${chg >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
        vEl.classList.toggle('up', chg >= 0);
        vEl.classList.toggle('down', chg < 0);
      } else if (label.startsWith('Time')) vEl.textContent = TZ.fullLabel(App.tz, bar.time);
      k++;
    }
  }
};

/* ROUND314 (roadmap P2-02): copy the table or one row as TSV — the format a
 * spreadsheet pastes without a dialog. "Copy" reads the RENDERED rows, so what
 * the user sees is exactly what they get (a copy that disagrees with the screen
 * is worse than no copy). */
DataWindow.copyAsText = function (onlyRow) {
  const box = document.getElementById('dw-rows');
  if (!box) return '';
  /* "Copy row" only makes sense while the crosshair is on a bar; otherwise the
     rows describe `now` and there is no "under the cursor" row to copy. */
  if (onlyRow && !box._hovering) return '';
  const rows = [...box.querySelectorAll('.dw-row')];
  const lines = [];
  for (const r of rows) {
    const k = r.querySelector('.dw-k');
    const v = r.querySelector('.dw-v');
    if (!k || !v) continue;
    /* The colour swatch is decorative; the label is the `dw-lbl` when present. */
    const label = (r.querySelector('.dw-lbl') || k).textContent.trim();
    lines.push(label + '\t' + v.textContent.trim());
  }
  return lines.join('\n');
};

DataWindow.copy = function (onlyRow) {
  const text = DataWindow.copyAsText(!!onlyRow);
  if (!text) {
    if (U.toast) U.toast(onlyRow ? 'Hover a bar first' : 'Nothing to copy', 'warn');
    return false;
  }
  const done = () => { if (U.toast) U.toast(onlyRow ? 'Row copied' : 'Table copied', 'ok'); };
  try {
    navigator.clipboard.writeText(text).then(done, () => {
      /* a browser without clipboard permission must still be able to copy */
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        done();
      } catch (e) { if (U.toast) U.toast('Copy failed', 'err'); }
    });
  } catch (e) { if (U.toast) U.toast('Copy failed', 'err'); }
  return true;
};

/** Wire the two buttons. Idempotent so a re-init cannot double-bind. */
DataWindow.init = function () {
  const c = document.getElementById('dw-copy');
  if (c && !c._wired) {
    c._wired = true;
    c.innerHTML = icon('doc');
    c.addEventListener('click', () => DataWindow.copy(false));
  }
  const r = document.getElementById('dw-copy-row');
  if (r && !r._wired) {
    r._wired = true;
    r.innerHTML = icon('save');
    r.addEventListener('click', () => DataWindow.copy(true));
  }
};

export { DataWindow, fmtValue };
