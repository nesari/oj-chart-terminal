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
 *   - ONE menu button ("Defaults ▾") holds every verb: reset the controls, save
 *     them as this script's default, save them as a template, apply a template,
 *     rename it, delete it. ROUND358: this used to be three buttons plus a
 *     dialog's own hidden "Defaults" button, and the user reported both the
 *     duplication and a menu that opened in the top-left corner of the screen.
 *   - nothing in the menu opens another popup: naming and renaming are inline
 *     inputs, and deleting is an inline confirm. A settings dialog that stacks
 *     dialogs on itself is how the two-prompt-layer bug happened.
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
 * Build the single "Defaults ▾" control and its menu.
 *
 * `ctx` is:
 *   { type, snapshot(), onApply(snap), onReset(), onSaveDefault(), toast(msg, kind) }
 * where `snapshot()` returns `{ inputs, style }` of the CURRENT dialog state —
 * so Save captures exactly what is on screen, not what was persisted last time.
 *
 * Returns the container element (the caller appends it to the dialog).
 */
export function buildTemplateRow(ctx) {
  const wrap = U.el('div', 'ind-tpl');
  const type = String(ctx.type || '');
  const notify = (msg, kind) => { if (ctx.toast) ctx.toast(msg, kind); };

  /* The holder is `position: relative` in CSS and the menu is an absolutely
     positioned child, so the menu opens AT the button with no coordinate math.
     ROUND358: the old menu was appended to the dialog and positioned from
     `getBoundingClientRect()` of a button that was `display:none` (the row had
     hidden it), so every rect was 0 and the menu landed in the top-left corner. */
  const holder = U.el('div', 'ind-tpl-holder', wrap);
  const open = U.el('button', 'dlg-btn dlg-ghost ind-tpl-open', holder);
  open.type = 'button';
  open.title = 'Templates and defaults for this indicator type';
  open.setAttribute('aria-haspopup', 'menu');
  open.setAttribute('aria-expanded', 'false');
  open.innerHTML = 'Defaults <span class="ind-tpl-caret">\u25BE</span>';

  const menu = U.el('div', 'popup ind-tpl-menu hidden', holder);
  menu.setAttribute('role', 'menu');

  const item = (html, cls) => {
    const b = U.el('button', 'pu-item ' + (cls || ''), menu);
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    b.innerHTML = html;
    return b;
  };

  /* --- reset / default / save-as-template: always present --- */
  const reset = item(`<span class="ic">${icon('undo')}</span><span>Reset to script defaults</span>`, 'ind-tpl-reset');
  reset.addEventListener('click', () => {
    close();
    if (ctx.onReset) ctx.onReset();
  });

  const saveDefault = item(`<span class="ic">${icon('save')}</span><span>Save current as default</span>`, 'ind-tpl-savedef');
  saveDefault.addEventListener('click', () => {
    close();
    if (ctx.onSaveDefault) ctx.onSaveDefault();
  });

  /* Save the CURRENT values as a named template. The name is typed inline: the
     user asked for no extra popup, and an inline field is also what removed the
     nested-dialog failure mode. */
  const saveItem = item(`<span class="ic">${icon('save')}</span><span>Save current settings as template…</span>`, 'ind-tpl-save');
  const form = U.el('div', 'ind-tpl-form hidden', menu);
  const input = U.el('input', 'ind-tpl-input', form);
  input.type = 'text';
  input.placeholder = 'Template name';
  input.maxLength = 60;
  const formOk = U.el('button', 'ind-tpl-form-btn ind-tpl-form-ok', form);
  formOk.type = 'button';
  formOk.textContent = 'Save';
  const formNo = U.el('button', 'ind-tpl-form-btn ind-tpl-form-no', form);
  formNo.type = 'button';
  formNo.textContent = 'Cancel';

  saveItem.addEventListener('click', (e) => {
    e.stopPropagation();
    form.classList.remove('hidden');
    input.value = (IndTemplates.list(type)[0] || {}).name || ('My ' + type);
    try { input.focus(); input.select(); } catch (err) {}
  });
  formNo.addEventListener('click', (e) => { e.stopPropagation(); hideForm(); });
  formOk.addEventListener('click', (e) => { e.stopPropagation(); commitSave(); });
  input.addEventListener('keydown', (e) => {
    /* The dialog closes itself on Escape at document level; the menu owns the
       key while it is open, so a name can be abandoned without closing the
       settings dialog. */
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); commitSave(); }
    else if (e.key === 'Escape') { e.preventDefault(); hideForm(); }
  });

  function hideForm() {
    form.classList.add('hidden');
    input.value = '';
  }

  function commitSave() {
    const n = String(input.value || '').trim();
    if (!n) return;
    if (IndTemplates.list(type).length >= MAX_PER_TYPE) {
      notify('Template limit reached for ' + type, 'err');
      return;
    }
    const snap = ctx.snapshot ? ctx.snapshot() : {};
    if (IndTemplates.save(type, n, snap)) {
      notify('Template saved: ' + n, 'ok');
      hideForm();
      renderList();
    } else {
      notify('Could not save that template', 'err');
    }
  }

  /* --- the saved templates --- */
  const sep = U.el('div', 'pu-sep ind-tpl-sep hidden', menu);
  const title = U.el('div', 'pu-title ind-tpl-title hidden', menu);
  title.textContent = 'Templates';
  const listWrap = U.el('div', 'ind-tpl-list', menu);
  const foot = U.el('div', 'ind-tpl-foot hidden', menu);
  const clear = U.el('button', 'ind-tpl-clear', foot);
  clear.type = 'button';
  clear.textContent = 'Clear all templates for this indicator';

  clear.addEventListener('click', (e) => {
    e.stopPropagation();
    const list = IndTemplates.list(type);
    U.clear(foot);
    const ask = U.el('div', 'ind-tpl-confirm', foot);
    const q = U.el('span', 'ind-tpl-ask', ask);
    q.textContent = 'Delete all ' + list.length + '?';
    const yes = U.el('button', 'ind-tpl-yes', ask);
    yes.type = 'button'; yes.textContent = 'Delete';
    const no = U.el('button', 'ind-tpl-no', ask);
    no.type = 'button'; no.textContent = 'Cancel';
    yes.addEventListener('click', (ev) => {
      ev.stopPropagation();
      for (const t of list.slice()) IndTemplates.remove(type, t.name);
      notify('Cleared ' + list.length + ' templates', 'ok');
      renderList();
    });
    no.addEventListener('click', (ev) => { ev.stopPropagation(); renderList(); });
  });

  function renderList() {
    const list = IndTemplates.list(type);
    U.clear(listWrap);
    sep.classList.toggle('hidden', !list.length);
    title.classList.toggle('hidden', !list.length);
    /* clearing EVERY template is a different verb from deleting one, and it
       lives at the bottom of the same list, away from the per-row controls.
       One template needs no "clear all" — deleting that one is the same act.
       Rebuild the foot each time: an inline confirm must not survive a rerender. */
    U.clear(foot);
    const showFoot = list.length > 1;
    foot.classList.toggle('hidden', !showFoot);
    if (showFoot) foot.appendChild(clear);

    for (const tpl of list) {
      const row = U.el('div', 'ind-tpl-row', listWrap);
      const pick = U.el('button', 'pu-item ind-tpl-pick', row);
      pick.type = 'button';
      pick.setAttribute('role', 'menuitem');
      pick.innerHTML = `<span class="ic">${icon('save')}</span><span class="ind-tpl-name">${U.esc(tpl.name)}</span>`;
      pick.title = 'Apply "' + tpl.name + '"';
      pick.addEventListener('click', () => {
        close();
        if (ctx.onApply) ctx.onApply(deepCopy({ inputs: tpl.inputs, style: tpl.style }));
      });

      const rn = U.el('button', 'ind-tpl-ren', row);
      rn.type = 'button';
      rn.innerHTML = icon('pencil');
      rn.title = 'Rename';
      rn.addEventListener('click', (e) => {
        e.stopPropagation();
        startRename(row, pick, tpl);
      });

      const dl = U.el('button', 'ind-tpl-del', row);
      dl.type = 'button';
      dl.innerHTML = icon('trash');
      dl.title = 'Delete';
      dl.addEventListener('click', (e) => {
        e.stopPropagation();
        startDelete(row, tpl);
      });
    }
  }

  /* Inline rename: no second dialog, no window.prompt (Electron has neither). */
  function startRename(row, pick, tpl) {
    if (row.querySelector('.ind-tpl-rename')) return;
    const inputEl = U.el('input', 'ind-tpl-input ind-tpl-rename', row);
    inputEl.type = 'text';
    inputEl.maxLength = 60;
    inputEl.value = tpl.name;
    pick.classList.add('hidden');
    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      const to = String(inputEl.value || '').trim();
      inputEl.remove();
      pick.classList.remove('hidden');
      if (!commit || !to || to === tpl.name) return;
      if (IndTemplates.rename(type, tpl.name, to)) {
        notify('Renamed to ' + to, 'ok');
        renderList();
      } else {
        notify('That name is taken or invalid', 'err');
      }
    };
    inputEl.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    inputEl.addEventListener('blur', () => finish(true));
    try { inputEl.focus(); inputEl.select(); } catch (err) {}
  }

  /* Inline delete confirm: a native confirm() is a popup the user did not ask
     for (and Electron's is a blocking modal). */
  function startDelete(row, tpl) {
    U.clear(row);
    const ask = U.el('div', 'ind-tpl-confirm', row);
    const q = U.el('span', 'ind-tpl-ask', ask);
    q.textContent = 'Delete "' + tpl.name + '"?';
    const yes = U.el('button', 'ind-tpl-yes', ask);
    yes.type = 'button'; yes.textContent = 'Delete';
    const no = U.el('button', 'ind-tpl-no', ask);
    no.type = 'button'; no.textContent = 'Cancel';
    yes.addEventListener('click', (e) => {
      e.stopPropagation();
      IndTemplates.remove(type, tpl.name);
      notify('Deleted ' + tpl.name, 'ok');
      renderList();
    });
    no.addEventListener('click', (e) => { e.stopPropagation(); renderList(); });
  }

  /* --- open / close --- */
  function close() {
    menu.classList.add('hidden');
    open.setAttribute('aria-expanded', 'false');
  }
  function show() {
    menu.classList.remove('hidden');
    open.setAttribute('aria-expanded', 'true');
    renderList();
  }

  open.addEventListener('click', (e) => {
    e.stopPropagation();
    if (menu.classList.contains('hidden')) show(); else close();
  });

  /* One document listener for the whole control. It removes itself as soon as
     the dialog goes away, so no listener survives a closed dialog. */
  const away = (ev) => {
    if (!holder.isConnected) { document.removeEventListener('mousedown', away, true); return; }
    /* ROUND358: do NOT remove this listener on the first outside click. It used
       to remove itself, so a menu that had been dismissed once could no longer be
       dismissed — the next outside click left it open over the dialog. It stays
       registered for the holder's lifetime and unregisters when the dialog's
       U.clear(layer) detaches the holder (the isConnected branch above). */
    if (!holder.contains(ev.target)) { close(); hideForm(); }
  };
  document.addEventListener('mousedown', away, true);

  /* Enter/Escape belong to this control while it is open: the dialog's own
     Escape handler lives on `document` and would close the whole settings
     dialog. Listening on the holder (button + menu) covers the case where focus
     is still on the button after it opened the menu; the inline input stops
     propagation itself so its own Esc-abandons-the-name still works. */
  holder.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !menu.classList.contains('hidden')) {
      e.stopPropagation();
      if (!form.classList.contains('hidden')) hideForm(); else close();
      try { open.focus(); } catch (err) {}
    }
  });

  renderList();
  return wrap;
}

export { IndTemplates, STORE_KEY, MAX_PER_TYPE };
