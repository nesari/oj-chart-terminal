/**
 * Indicator settings templates (ROUND308 / roadmap P0-04)
 *
 * Drawings already had templates (`App.toolTemplates`, keyed by tool type, stored
 * in `mt5_tool_tpl`). Indicators had none: a user who tuned RSI to length 21 with
 * a purple line had to retype that into every new RSI instance.
 *
 * TradingView's model, which this copies:
 *
 *   - a template is PER TYPE, not per instance. "My RSI" applies to every future
 *     RSI on every chart; it is a preset for the tool, not a saved object.
 *   - three verbs in the dialog: **Save as…**, **Apply template ▾**, **Default**.
 *     Save is available always; Apply is available only when the type has at
 *     least one template (otherwise it is a dead menu); Default resets the
 *     control values to the script's factory defaults.
 *   - renaming and deleting live in the Apply menu, next to the entries they act
 *     on — a separate "manage templates" screen is one screen too many.
 *
 * Storage: `mt5_ind_tpl = { [type]: [{ name, inputs, style }] }` — the same shape
 * as the drawing templates, so a reader who knows one knows the other.
 *
 * What a template deliberately does NOT carry: `vis` (visibility is per-instance),
 * the indicator timeframe, and any live engine state. A template is a starting
 * point, not a cloned object.
 *
 * @module chart/ind-templates
 */

import { U } from '../core/util.js';
import { icon } from '../ui/icons.js';

const STORE_KEY = 'mt5_ind_tpl';
const MAX_PER_TYPE = 30;

const IndTemplates = {
  /** All templates for a type: `[{ name, inputs, style }]`. */
  list(type) {
    const all = U.lsGet(STORE_KEY, {}) || {};
    const arr = all[String(type)];
    return Array.isArray(arr) ? arr : [];
  },

  /** Every type that has at least one template (used by the E2E and by the
   *  palette, so both read the same truth). */
  types() {
    const all = U.lsGet(STORE_KEY, {}) || {};
    return Object.keys(all).filter((t) => Array.isArray(all[t]) && all[t].length);
  },

  /** Save (or overwrite) a template for a type. Returns false on bad input. */
  save(type, name, snapshot) {
    const t = String(type || '').trim();
    const n = String(name || '').trim();
    if (!t || !n) return false;
    if (n.length > 60) return false;
    const all = U.lsGet(STORE_KEY, {}) || {};
    const arr = Array.isArray(all[t]) ? all[t].slice() : [];
    const rec = { name: n, inputs: deepCopy(snapshot && snapshot.inputs), style: deepCopy(snapshot && snapshot.style) };
    const i = arr.findIndex((x) => x.name === n);
    if (i >= 0) arr[i] = rec; else arr.push(rec);
    /* A per-type cap keeps a runaway loop (a test, or a very patient user) from
       filling storage; 30 is far more than anyone browses. */
    if (arr.length > MAX_PER_TYPE) arr.splice(0, arr.length - MAX_PER_TYPE);
    all[t] = arr;
    U.lsSet(STORE_KEY, all);
    return true;
  },

  remove(type, name) {
    const all = U.lsGet(STORE_KEY, {}) || {};
    const t = String(type);
    if (!Array.isArray(all[t])) return false;
    const before = all[t].length;
    all[t] = all[t].filter((x) => x.name !== String(name));
    if (!all[t].length) delete all[t];
    U.lsSet(STORE_KEY, all);
    return all[t] ? all[t].length < before : before > 0;
  },

  rename(type, from, to) {
    const n = String(to || '').trim();
    if (!n || n.length > 60) return false;
    const all = U.lsGet(STORE_KEY, {}) || {};
    const t = String(type);
    const arr = Array.isArray(all[t]) ? all[t] : [];
    const rec = arr.find((x) => x.name === String(from));
    if (!rec) return false;
    if (rec.name === n) return true;
    if (arr.some((x) => x.name === n)) return false; // name taken
    rec.name = n;
    U.lsSet(STORE_KEY, all);
    return true;
  },

  get(type, name) {
    return this.list(type).find((x) => x.name === String(name)) || null;
  },
};

function deepCopy(v) {
  if (v == null) return {};
  try { return JSON.parse(JSON.stringify(v)); } catch (e) { return {}; }
}

/* ---------- the dialog controls ---------- */

/**
 * Build the Save-as / Apply-template / Default row.
 *
 * `ctx` is:
 *   { type, actions, onApply(snapshot), onDefault(), toast(msg, kind) }
 * where `snapshot()` (inside `actions`) returns `{ inputs, style }` of the
 * CURRENT dialog state — so Save captures exactly what is on screen, not what
 * was persisted last time.
 *
 * Returns the container element (the caller appends it to the actions bar).
 */
export function buildTemplateRow(ctx) {
  const wrap = U.el('div', 'ind-tpl');
  const type = String(ctx.type || '');

  const btn = (label, cls, title) => {
    const b = U.el('button', 'dlg-btn dlg-ghost ' + (cls || ''), wrap);
    b.type = 'button';
    b.textContent = label;
    if (title) b.title = title;
    return b;
  };

  /* Save as… — always available; this is how a type gets its first template. */
  const saveBtn = btn('Save as…', 'ind-tpl-save', 'Save the current settings as a template for this indicator type');
  saveBtn.addEventListener('click', () => {
    /* ROUND357: window.prompt() does not exist in Electron's renderer — it
       returns null and logs "prompt() is not supported." (seen in the user's
       diagnostics log), so "Save as…" did nothing at all. U.promptDialog is the
       project's own replacement and resolves the same contract. */
    U.promptDialog('Template name for ' + type + ':',
      (IndTemplates.list(type)[0] || {}).name || 'My ' + type).then((name) => {
      if (name == null) return;
      const n = String(name).trim();
      if (!n) return;
      if (IndTemplates.list(type).length >= MAX_PER_TYPE) {
        ctx.toast('Template limit reached for ' + type, 'err');
        return;
      }
      const snap = ctx.snapshot ? ctx.snapshot() : {};
      if (IndTemplates.save(type, n, snap)) {
        ctx.toast('Template saved: ' + n, 'ok');
        renderApply();
      } else {
        ctx.toast('Could not save that template', 'err');
      }
    });
  });

  /* Default — factory values, applied through the caller's own reset so the
     controls and the engine stay in step.
     ROUND357: this is the ONLY reset of the control values. The dialog's own
     `ist-defaults` button is hidden while this row is present, so the two
     "Default(s)" buttons the user saw are now one. */
  const defBtn = btn('Default', 'ind-tpl-default', 'Reset these controls to the script defaults');
  defBtn.addEventListener('click', () => {
    if (ctx.onDefault) ctx.onDefault();
  });

  /* Apply template ▾ — only rendered when the type HAS templates. A permanently
     empty menu is worse than no menu.
     ROUND357: ordering. Save / Apply / Default. Apply used to be appended at
     the END of the row on every render, so the buttons reshuffled each time a
     template was saved; it is now inserted before Default so the row reads in
     the order a user acts. */
  function renderApply() {
    const old = wrap.querySelector('.ind-tpl-apply');
    if (old) old.remove();
    const list = IndTemplates.list(type);
    if (!list.length) return;

    const holder = U.el('div', 'ind-tpl-holder', wrap);
    holder.classList.add('ind-tpl-apply');
    if (defBtn && defBtn.parentNode === wrap) wrap.insertBefore(holder, defBtn);
    const ab = U.el('button', 'dlg-btn dlg-ghost ind-tpl-apply-btn', holder);
    ab.type = 'button';
    ab.innerHTML = 'Apply template <span class="ind-tpl-caret">\u25BE</span>';

    const menu = U.el('div', 'popup ind-tpl-menu hidden', holder);
    ab.addEventListener('click', (e) => {
      e.stopPropagation();
      menu.classList.toggle('hidden');
      if (!menu.classList.contains('hidden')) fillMenu();
    });
    /* one document listener per menu would leak; the menu closes on its own
       click-away handler that unregisters itself */
    const away = (ev) => {
      if (!holder.contains(ev.target)) {
        menu.classList.add('hidden');
        document.removeEventListener('mousedown', away, true);
      }
    };
    document.addEventListener('mousedown', away, true);

    function fillMenu() {
      U.clear(menu);
      for (const tpl of list) {
        const row = U.el('div', 'ind-tpl-row', menu);
        const pick = U.el('button', 'pu-item ind-tpl-pick', row);
        pick.type = 'button';
        pick.innerHTML = `<span class="ic">${icon('save')}</span><span>${U.esc(tpl.name)}</span>`;
        pick.addEventListener('click', () => {
          menu.classList.add('hidden');
          if (ctx.onApply) ctx.onApply(deepCopy({ inputs: tpl.inputs, style: tpl.style }));
        });
        const rn = U.el('button', 'pu-star ind-tpl-ren', row);
        rn.type = 'button';
        rn.innerHTML = icon('pencil');
        rn.title = 'Rename';
        rn.addEventListener('click', (e) => {
          e.stopPropagation();
          U.promptDialog('Rename template:', tpl.name).then((to) => {
            if (to == null) return;
            if (IndTemplates.rename(type, tpl.name, to)) {
              ctx.toast('Renamed to ' + String(to).trim(), 'ok');
              fillMenu();
            } else {
              ctx.toast('That name is taken or invalid', 'err');
            }
          });
        });
        const dl = U.el('button', 'pu-star ind-tpl-del', row);
        dl.type = 'button';
        dl.innerHTML = icon('trash');
        dl.title = 'Delete';
        dl.addEventListener('click', (e) => {
          e.stopPropagation();
          if (!confirm('Delete template "' + tpl.name + '"?')) return;
          IndTemplates.remove(type, tpl.name);
          ctx.toast('Deleted ' + tpl.name, 'ok');
          fillMenu();
          if (!IndTemplates.list(type).length) { holder.remove(); }
        });
      }
      /* ROUND357: clearing EVERY template of a type used to be impossible from
         here (only one at a time), and the dialog's separate "Defaults" button
         looked like it did that but reset the CONTROL values instead — the user
         reasonably read two "Default" buttons as one feature. This row clears the
         saved templates only; the control reset is the single Default button. */
      if (list.length > 1) {
        const foot = U.el('div', 'ind-tpl-foot', menu);
        const clear = U.el('button', 'ind-tpl-clear', foot);
        clear.type = 'button';
        clear.textContent = 'Clear all templates for this indicator';
        clear.addEventListener('click', (e) => {
          e.stopPropagation();
          if (!confirm('Delete all ' + list.length + ' templates for "' + type + '"?')) return;
          for (const t of list.slice()) IndTemplates.remove(type, t.name);
          ctx.toast('Cleared ' + list.length + ' templates', 'ok');
          holder.remove();
        });
      }
    }
  }

  renderApply();
  return wrap;
}

export { IndTemplates, STORE_KEY, MAX_PER_TYPE };
