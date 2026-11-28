/**
 * Object Tree (TradingView-style): list, select, hide, lock, delete drawings
 *
 * @module panels/objects
 */

import { U } from '../core/util.js';
import { icon } from '../ui/icons.js';
import { App } from '../../../core/state.js';
import { DrawSettings } from '../drawing/settings.js';
import { TOOLS } from '../drawing/tools.js';
import { Manager } from '../chart/manager.js';
import { UI } from '../drawing/ui.js';
import { RightPanel } from '../ui/rightpanel.js';
import { EmptyState, COPY } from '../ui/empty-state.js'; /* ROUND309: shared empty state */

const ObjectTree = {};
  const collapsed = new Set(); // collapsed type groups
  /* ROUND313 (roadmap P2-03): the search query and the multi-selection live on
     the module so a refresh does not lose them (every action calls refresh). */
  ObjectTree._query = '';
  ObjectTree._multi = new Set();   // drawing ids

  /** Custom names live on the drawing (`d.name`), like TV. */
  ObjectTree.rename = function (pane, d, name) {
    if (!d) return false;
    const n = String(name || '').trim();
    if (!n) { delete d.name; } else { d.name = n.slice(0, 80); }
    App.drawings.save();
    ObjectTree.refresh();
    return true;
  };

  ObjectTree.init = function () {
    const trash = document.getElementById('obj-trash');
    if (trash) {
      trash.innerHTML = icon('trash');
      trash.title = 'Remove all objects';
      trash.addEventListener('click', () => {
        const pane = App.activePane || App.panes[0];
        if (!pane) return;
        if (App.undo) App.undo.removeAll(pane);
        else App.drawings.removeAll(pane.symbol);
        App.selection = null;
        UI.onSelectionChanged();
      });
    }
    /* ROUND313: the search field. It filters by NAME or TYPE, which is exactly
       how a user thinks about "where is that trend line". */
    const inp = document.getElementById('obj-search');
    if (inp) {
      inp.addEventListener('input', () => { ObjectTree._query = inp.value; ObjectTree.refresh(); });
      inp.addEventListener('keydown', (e) => e.stopPropagation());
    }
    /* ROUND313: the bulk bar. It appears only when something is selected, so the
       panel does not carry permanently disabled buttons. */
    const bulk = document.getElementById('obj-bulk');
    if (bulk) {
      for (const b of bulk.querySelectorAll('.obj-bulk-act')) {
        const act = b.dataset.act;
        b.innerHTML = icon(act === 'delete' ? 'trash' : act === 'clear' ? 'x'
          : act === 'hide' ? 'eyeoff' : 'lock');
        b.addEventListener('click', () => ObjectTree.bulk(act));
      }
    }
    /* F2 renames the focused object, like TV (and like every file manager). */
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'F2') return;
      if (U.isTyping && U.isTyping(e.target)) return;
      const sel = App.selection;
      if (!sel || !sel.d) return;
      const onObjects = !document.getElementById('tab-objects').classList.contains('hidden');
      if (!onObjects) return;
      e.preventDefault();
      ObjectTree.promptRename(sel.pane, sel.d);
    });
    App.drawings.onChanged.push(() => ObjectTree.refresh());
    ObjectTree.refresh();
  };

  /** F2 / context menu entry: ask for a name and store it on the drawing. */
  ObjectTree.promptRename = function (pane, d) {
    if (!d) return;
    const def = TOOLS[d.type] || { name: d.type };
    const current = d.name || (def.name + ' #' + d.id);
    const ask = U.promptDialog ? U.promptDialog('Object name', current) : Promise.resolve(null);
    Promise.resolve(ask).then((name) => {
      if (name == null) return;
      ObjectTree.rename(pane, d, name);
      if (UI && UI.toast) UI.toast(name.trim() ? 'Renamed to ' + String(name).trim() : 'Custom name cleared', 'ok');
    });
  };

  /**
   * Apply one action to every selected object.
   *
   * ROUND313: this is the reason multi-select exists. Each branch must act on the
   * SET and then clear it, otherwise a refresh leaves eight rows looking selected
   * while the objects are gone.
   */
  ObjectTree.bulk = function (act) {
    const pane = App.activePane || App.panes[0];
    if (!pane) return 0;
    const ids = [...ObjectTree._multi];
    if (!ids.length) return 0;
    const all = App.drawings.list(pane.symbol);
    const targets = all.filter((d) => ids.includes(d.id));
    if (!targets.length) { ObjectTree._multi.clear(); ObjectTree.refresh(); return 0; }
    let n = 0;
    if (act === 'clear') {
      ObjectTree._multi.clear();
      ObjectTree.refresh();
      return 0;
    }
    if (act === 'hide') {
      const hide = targets.some((d) => !d.hidden);
      for (const d of targets) { d.hidden = hide; n++; }
      App.drawings.save();
      if (hide && App.selection && targets.includes(App.selection.d)) {
        App.selection = null; UI.onSelectionChanged();
      }
    } else if (act === 'lock') {
      const lock = targets.some((d) => !d.locked);
      for (const d of targets) { d.locked = lock; n++; }
      App.drawings.save();
    } else if (act === 'delete') {
      for (const d of targets) {
        if (App.undo) App.undo.remove(pane, d);
        else App.drawings.remove(d.symbol, d.id);
        n++;
      }
      App.selection = null;
      UI.onSelectionChanged();
    }
    ObjectTree._multi.clear();
    ObjectTree.refresh();
    if (UI && UI.toast) {
      const verb = act === 'delete' ? 'Deleted' : act === 'hide' ? 'Toggled visibility of' : 'Toggled lock of';
      UI.toast(`${verb} ${n} object${n === 1 ? '' : 's'}`, 'ok');
    }
    return n;
  };

  /* open = switch right panel to the objects tab */
  ObjectTree.open = function () {
    if (RightPanel) RightPanel.showTab('objects');
  };

  ObjectTree.refresh = function () {
    const list = document.getElementById('obj-list');
    if (!list) return;
    const pane = App.activePane || App.panes[0];
    U.clear(list);
    /* ROUND313: keep the bulk bar in step with the selection. */
    const bulkEl = document.getElementById('obj-bulk');
    const bulkCount = document.getElementById('obj-bulk-count');
    if (bulkEl) {
      const n = ObjectTree._multi.size;
      bulkEl.classList.toggle('hidden', n === 0);
      if (bulkCount) bulkCount.textContent = n + ' selected';
    }
    if (!pane) return;
    const items0 = App.drawings.list(pane.symbol);
    if (!items0.length) {
      EmptyState.render(list, COPY.objects);
      return;
    }
    /* ROUND313: fuzzy-ish search over the custom name AND the type name, then
       group what survives. Cleaning up stale ids keeps a deleted object from
       staying "selected". */
    const q = String(ObjectTree._query || '').trim().toLowerCase();
    const byId = new Map(items0.map((d) => [d.id, d]));
    for (const id of [...ObjectTree._multi]) if (!byId.has(id)) ObjectTree._multi.delete(id);
    const items = q
      ? items0.filter((d) => {
        const def0 = TOOLS[d.type] || {};
        const hay = (String(d.name || '') + ' ' + String(def0.name || d.type) + ' #' + d.id).toLowerCase();
        return hay.includes(q);
      })
      : items0;
    if (!items.length) {
      /* ROUND313: "no search results" is a different situation from "no objects".
         Telling a user to draw something when they have 40 objects and a typo in
         the search box is a lie. */
      EmptyState.render(list, { icon: 'search', title: `No object matches "${q}"`, hint: 'Clear the search to see everything.' });
      return;
    }
    // group by type, keep insertion order of first appearance
    const groups = [];
    const byType = {};
    for (const d of items) {
      if (!byType[d.type]) { byType[d.type] = []; groups.push(d.type); }
      byType[d.type].push(d);
    }
    for (const type of groups) {
      const arr = byType[type];
      const def = TOOLS[type] || { name: type, icon: 'x' };
      const isCollapsed = collapsed.has(type);
      const gh = U.el('div', 'obj-group' + (isCollapsed ? ' closed' : ''), list);
      gh.innerHTML = `<span class="obj-chev">${icon('chevR')}</span>
        <span class="obj-gic">${icon(def.icon || 'x')}</span>
        <span class="obj-gname">${def.name}</span>
        <span class="obj-gcount">${arr.length}</span>`;
      gh.addEventListener('click', () => {
        if (collapsed.has(type)) collapsed.delete(type); else collapsed.add(type);
        ObjectTree.refresh();
      });
      if (isCollapsed) continue;
      /* ROUND313: a group header can act on ALL its members — hide/show, lock,
         delete. Doing it one row at a time is the reason nobody cleans up. */
      if (!q) {
        const gact = U.el('span', 'obj-gacts', gh);
        const ga = (ic, title, fn) => {
          const b = U.el('button', 'obj-act ' + 'obj-gact', gact);
          b.innerHTML = icon(ic);
          b.title = title;
          b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
          return b;
        };
        const allHidden = arr.every((d) => d.hidden);
        ga(allHidden ? 'eyeoff' : 'eye', allHidden ? 'Show all in group' : 'Hide all in group', () => {
          for (const d of arr) d.hidden = !allHidden;
          App.drawings.save();
          if (allHidden === false && App.selection && arr.includes(App.selection.d)) {
            App.selection = null; UI.onSelectionChanged();
          }
          ObjectTree.refresh();
        });
        /* lock + delete for the whole group, same pattern */
        ga(arr.every((d) => d.locked) ? 'unlock' : 'lock',
          arr.every((d) => d.locked) ? 'Unlock all in group' : 'Lock all in group', () => {
            const lock = !arr.every((d) => d.locked);
            for (const d of arr) d.locked = lock;
            App.drawings.save();
            ObjectTree.refresh();
          });
        ga('trash', 'Delete all in group', () => {
          for (const d of arr) {
            if (App.undo) App.undo.remove(pane, d);
            else App.drawings.remove(d.symbol, d.id);
          }
          App.selection = null;
          UI.onSelectionChanged();
          ObjectTree.refresh();
        });
      }
      for (const d of arr) {
        const sel = !!(App.selection && App.selection.d === d);
        const multi = ObjectTree._multi.has(d.id);
        const row = U.el('div', 'obj-row' + (sel ? ' sel' : '') + (multi ? ' multi' : '') + (d.hidden ? ' hid' : ''), list);
        row.innerHTML = `<span class="obj-ic">${icon(def.icon || 'x')}</span>
          <span class="obj-name">${U.esc(d.name || (def.name + ' #' + d.id))}</span>`;
        row.title = d.name ? (def.name + ' #' + d.id) : (def.name + ' #' + d.id + ' — double-click to rename, F2');
        /* ROUND313 (roadmap P2-03): Ctrl/Shift extend the selection; the primary
           selection still drives the chart highlight, the set drives the bulk
           actions. Shift selects the whole range between the last click and this
           row, which is what a user means by "these ones". */
        row.addEventListener('click', (e) => {
          if (e.target.closest('.obj-act')) return;
          const p = App.panes.find((pn) => pn.symbol === d.symbol) || pane;
          Manager.setActive(p);
          if (e.ctrlKey || e.metaKey) {
            if (ObjectTree._multi.has(d.id)) ObjectTree._multi.delete(d.id);
            else ObjectTree._multi.add(d.id);
          } else if (e.shiftKey && ObjectTree._lastId != null && ObjectTree._lastId !== d.id) {
            const flat = arr.map((x) => x.id);
            const a = flat.indexOf(ObjectTree._lastId);
            const b = flat.indexOf(d.id);
            if (a >= 0 && b >= 0) {
              for (const id of flat.slice(Math.min(a, b), Math.max(a, b) + 1)) ObjectTree._multi.add(id);
            }
          } else {
            ObjectTree._multi.clear();
            ObjectTree._multi.add(d.id);
          }
          ObjectTree._lastId = d.id;
          App.selection = { pane: p, d };
          UI.onSelectionChanged();
          ObjectTree.refresh();
        });
        row.addEventListener('dblclick', (e) => {
          if (e.target.closest('.obj-act')) return;
          const p = App.panes.find((pn) => pn.symbol === d.symbol) || pane;
          Manager.setActive(p);
          App.selection = { pane: p, d };
          UI.onSelectionChanged();
          if (DrawSettings) DrawSettings.open(p, d);
        });
        const mkAct = (ic, title, cls, fn) => {
          const b = U.el('button', 'obj-act ' + (cls || ''), row);
          b.innerHTML = icon(ic);
          b.title = title;
          b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
          return b;
        };
        mkAct('locate', 'Show on chart', '', () => {
          const p = App.panes.find((pn) => pn.symbol === d.symbol) || pane;
          Manager.setActive(p);
          App.selection = { pane: p, d };
          UI.onSelectionChanged();
          /* TV "Locate": scroll the chart to the object's position — the
             visible range is centred on the object's time span (round 18) */
          try {
            const ts = p.chart.timeScale();
            const arr = (p.engine && p.engine._timeArr) ? p.engine._timeArr() : p.barTimes;
            let l0 = Infinity, l1 = -Infinity;
            for (const pt of d.points) {
              const l = U.timeToLogical(arr, pt.t);
              if (l < l0) l0 = l;
              if (l > l1) l1 = l;
            }
            if (isFinite(l0) && arr.length) {
              const lr = ts.getVisibleLogicalRange();
              const span = lr ? Math.max(20, lr.to - lr.from) : 120;
              const pad = Math.max(4, span * 0.15);
              ts.setVisibleLogicalRange({ from: l0 - pad, to: l1 + pad });
            }
          } catch (e) {}
        });
        mkAct(d.hidden ? 'eyeoff' : 'eye', d.hidden ? 'Show' : 'Hide', d.hidden ? 'dim' : '', () => {
          d.hidden = !d.hidden;
          App.drawings.save();
          /* A hidden drawing cannot be hit-tested anymore; don't leave its
             selection toolbar floating over an invisible object. */
          if (d.hidden && App.selection && App.selection.d === d) {
            App.selection = null;
            UI.onSelectionChanged();
          }
          ObjectTree.refresh();
        });
        mkAct(d.locked ? 'lock' : 'unlock', d.locked ? 'Unlock' : 'Lock', d.locked ? 'dim' : '', () => {
          d.locked = !d.locked;
          App.drawings.save();
          ObjectTree.refresh();
        });
        mkAct('trash', 'Delete', 'danger', () => {
          if (App.undo) App.undo.remove(pane, d);
          else App.drawings.remove(d.symbol, d.id);
          if (App.selection && App.selection.d === d) { App.selection = null; UI.onSelectionChanged(); }
        });
      }
    }
  };

export { ObjectTree };
