/**
 * Multi-condition alert editor (ROUND317 / roadmap P3-02)
 *
 * The engine learned AND/OR in R315, but the dialog still created ONE condition,
 * so a user could not reach the feature. This module is the missing editor:
 *
 *   ┌ Condition 1 ──────────────────────── [×]
 *   │ [Crossing Up ▾] [price] [lo] [pct] [bars]
 *   └
 *   ┌ Condition 2 ──────────────────────── [×]
 *   ...
 *   [+ Add condition]      Match: (•) All ( ) Any
 *
 * Design decisions that the tests rely on:
 *
 * 1. A ROW OWNS ITS OWN FIELDS. Adding a percent condition does not re-layout the
 *    others; each row shows exactly what its condition needs. That is what makes
 *    five conditions readable instead of a wall of inputs.
 *
 * 2. THE VALIDATION MIRRORS THE ENGINE, not the row. A percent condition needs
 *    `pct` and `withinBars`; a channel condition needs both bounds; a level
 *    condition needs one. Asking for a price on a percent condition is why forms
 *    feel broken.
 *
 * 3. ADDING A ROW COPIES NOTHING. A new row starts at the last price, because
 *    that is the value the user is looking at — copying the previous row's
 *    condition would silently produce "greater than 100 AND greater than 100".
 *
 * @module panels/alert-editor
 */

import { U } from '../core/util.js';
import { icon } from '../ui/icons.js';
import { App } from '../../../core/state.js';
import * as Conds from './alert-conditions.js';

const MAX_CONDITIONS = 5;

/** Which extra inputs a condition needs. One function, used by row + validation. */
function needsFor(id) {
  return {
    level: !Conds.needsChannel(id) && !/^moving_(up|dn)_pct$/.test(id),
    channel: Conds.needsChannel(id),
    pct: /^moving_(up|dn)_pct$/.test(id),
  };
}

/** Read one row's values into the shape the engine wants. */
function readRow(rowEl) {
  const id = rowEl.querySelector('.ae-cond').value;
  const n = needsFor(id);
  const num = (sel) => {
    const el = rowEl.querySelector(sel);
    if (!el) return null;
    const v = parseFloat(el.value);
    return isFinite(v) ? v : null;
  };
  const out = { id };
  if (n.level || n.channel) out.value = num('.ae-price');
  if (n.channel) out.value2 = num('.ae-lo');
  if (n.pct) {
    out.pct = num('.ae-pct');
    const b = num('.ae-bars');
    /* ROUND317 BUGFIX: `b != null && b >= 1 ? round(b) : 5` silently turned a
       user's `0` into 5, so an invalid window was accepted and the alert looked
       fine while comparing against a window the user never chose. The value is
       passed through and validation rejects it. */
    out.withinBars = b == null ? 5 : Math.round(b);
  }
  return out;
}

/** Validate one row against the engine's needs. Returns a sentence or null. */
function validateRow(c) {
  const n = needsFor(c.id);
  const label = (Conds.BY_ID.get(c.id) || {}).label || c.id;
  if (n.level || n.channel) {
    if (c.value == null || c.value <= 0) return `${label}: enter a price`;
  }
  if (n.channel) {
    if (c.value2 == null) return `${label}: enter the lower bound`;
    if (c.value2 >= c.value) return `${label}: the lower bound must be below the upper`;
  }
  if (n.pct) {
    if (c.pct == null || c.pct <= 0) return `${label}: enter a percentage`;
    if (!(c.withinBars >= 1)) return `${label}: the window must be at least 1 bar`;
  }
  return null;
}

/**
 * Build the whole editor body inside `dlg`.
 *
 * Returns `{ collect, addRow, rows }` so the caller can read the result and the
 * suite can drive it without a click simulation.
 */
function buildEditor(dlg, opts) {
  const o = opts || {};
  const rowsBox = U.el('div', 'ae-rows', dlg);
  const lastPrice = o.lastPrice != null ? o.lastPrice : null;

  const addRow = (initial) => {
    if (rowsBox.children.length >= MAX_CONDITIONS) return null;
    const init = initial || { id: o.defaultCondition || 'cross_up', value: lastPrice };
    const n0 = needsFor(init.id);
    const row = U.el('div', 'ae-row', rowsBox);
    row.innerHTML = `
      <div class="ae-row-h">
        <span class="ae-num"></span>
        <button type="button" class="mini-btn ae-del" title="Remove this condition">${icon('x')}</button>
      </div>
      <div class="ae-row-b">
        <select class="ae-cond">${Conds.CONDITIONS.map((c) => `<option value="${c.id}">${c.label}</option>`).join('')}</select>
        <label class="ae-f ae-f-price"><span>Price</span><input type="text" class="ae-price" spellcheck="false"></label>
        <label class="ae-f ae-f-lo"><span>Low</span><input type="text" class="ae-lo" spellcheck="false"></label>
        <label class="ae-f ae-f-pct"><span>%</span><input type="text" class="ae-pct" spellcheck="false"></label>
        <label class="ae-f ae-f-bars"><span>Bars</span><input type="text" class="ae-bars" spellcheck="false"></label>
      </div>`;
    const sel = row.querySelector('.ae-cond');
    sel.value = init.id;
    const priceEl = row.querySelector('.ae-price');
    if (init.value != null) priceEl.value = String(init.value);
    const loEl = row.querySelector('.ae-lo');
    if (init.value2 != null) loEl.value = String(init.value2);
    const pctEl = row.querySelector('.ae-pct');
    pctEl.value = String(init.pct != null ? init.pct : 1);
    const barsEl = row.querySelector('.ae-bars');
    barsEl.value = String(init.withinBars != null ? init.withinBars : 5);

    const sync = () => {
      const n = needsFor(sel.value);
      row.querySelector('.ae-f-price').classList.toggle('hidden', !(n.level || n.channel));
      row.querySelector('.ae-f-lo').classList.toggle('hidden', !n.channel);
      row.querySelector('.ae-f-pct').classList.toggle('hidden', !n.pct);
      row.querySelector('.ae-f-bars').classList.toggle('hidden', !n.pct);
      /* ROUND317: a channel row's "Price" IS the upper bound, so relabel it —
         leaving "Price" next to "Low" reads as two unrelated levels. */
      const lbl = row.querySelector('.ae-f-price > span');
      if (lbl) lbl.textContent = n.channel ? 'High' : 'Price';
      renumber();
    };
    sel.addEventListener('change', sync);
    row.querySelector('.ae-del').addEventListener('click', () => {
      /* never leave zero rows: an alert with no condition cannot fire, so the
         dialog would be a form that always errors */
      if (rowsBox.children.length <= 1) return;
      row.remove();
      renumber();
    });
    sync();
    return row;
  };

  const renumber = () => {
    const rows = [...rowsBox.children];
    rows.forEach((r, i) => {
      const n = r.querySelector('.ae-num');
      if (n) n.textContent = 'Condition ' + (i + 1);
      /* only the last row's delete is disabled-looking when there is one row */
      const del = r.querySelector('.ae-del');
      if (del) del.classList.toggle('disabled', rows.length <= 1);
    });
  };

  /* ROUND317: the match mode. Two radio pills, because a select for two options
     is a drop-down for a yes/no question. */
  const matchBox = U.el('div', 'ae-match', dlg);
  matchBox.innerHTML = `
    <span class="ae-match-l">Match</span>
    <label class="ae-pill"><input type="radio" name="ae-op" value="and" checked><span>All</span></label>
    <label class="ae-pill"><input type="radio" name="ae-op" value="or"><span>Any</span></label>`;

  const addBox = U.el('div', 'ae-add', dlg);
  const addBtn = U.el('button', 'dlg-btn dlg-ghost ae-addbtn', addBox);
  addBtn.type = 'button';
  addBtn.textContent = '+ Add condition';
  addBtn.addEventListener('click', () => {
    if (!addRow()) {
      if (U.toast) U.toast('An alert can hold at most ' + MAX_CONDITIONS + ' conditions', 'warn');
    }
  });

  const noteBox = U.el('div', 'ae-note', dlg);
  noteBox.textContent = 'Values are checked against the chart as ticks arrive. '
    + 'Percent conditions compare with a bar, not the previous tick.';

  addRow();
  renumber();

  return {
    rows: () => [...rowsBox.children],
    addRow,
    /** `{ ok, conditions, op, error }` — the caller shows `error` in the dialog. */
    collect() {
      const rows = [...rowsBox.children];
      const conditions = rows.map(readRow);
      for (const c of conditions) {
        const err = validateRow(c);
        if (err) return { ok: false, error: err };
      }
      const op = (matchBox.querySelector('input[name="ae-op"]:checked') || {}).value || 'and';
      return { ok: true, conditions, op };
    },
    /** Point at the row that failed, so the user does not hunt for it. */
    markError(msg) {
      noteBox.textContent = msg;
      noteBox.classList.add('ae-err');
    },
    clearError() {
      noteBox.classList.remove('ae-err');
      noteBox.textContent = 'Values are checked against the chart as ticks arrive. '
        + 'Percent conditions compare with a bar, not the previous tick.';
    },
  };
}

/** The custom message field lives outside the editor (it is one per alert). */
function buildMessageField(dlg) {
  const wrap = U.el('div', 'ae-msg', dlg);
  wrap.innerHTML = `
    <label><span>Message</span>
      <input type="text" id="ae-message" placeholder="{{ticker}} {{condition}} at {{close}}" spellcheck="false"></label>
    <div class="ae-vars">${Conds.MESSAGE_VARS.map((v) => `<button type="button" class="ae-var" data-k="${v.key}">${v.label}</button>`).join('')}</div>`;
  const inp = wrap.querySelector('#ae-message');
  /* clicking a chip inserts the placeholder at the caret — typing `{{ticker}}`
     correctly is exactly the kind of thing a picker should spare the user */
  for (const b of wrap.querySelectorAll('.ae-var')) {
    b.addEventListener('click', () => {
      const token = '{{' + b.dataset.k + '}}';
      const s = inp.selectionStart != null ? inp.selectionStart : inp.value.length;
      const e = inp.selectionEnd != null ? inp.selectionEnd : inp.value.length;
      inp.value = inp.value.slice(0, s) + token + inp.value.slice(e);
      inp.focus();
      const at = s + token.length;
      try { inp.setSelectionRange(at, at); } catch (er) {}
    });
  }
  return { el: wrap, input: inp };
}

export { buildEditor, buildMessageField, needsFor, readRow, validateRow, MAX_CONDITIONS };
