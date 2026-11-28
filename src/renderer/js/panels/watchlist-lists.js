/**
 * Named watchlists (ROUND310 / roadmap P1-01)
 *
 * The app had ONE list, persisted as a bare array under `mt5_watchlist`. That is
 * fine until a user trades FX and crypto: they want "Forex" and "Crypto" apart,
 * which is exactly why TradingView has a list switcher at the top of the panel.
 *
 * The model:
 *   - a list is `{ id, name, symbols: [] }`
 *   - one list is active at a time (`activeId`), and `App.watchlist` mirrors its
 *     symbols so every existing reader keeps working WITHOUT knowing this module
 *     exists. That is the whole migration strategy: nothing outside had to change.
 *
 * Migration (one-time, flag-guarded):
 *   `mt5_watchlist = ['EURUSD', …]`  ->  `mt5_wl_lists = { lists: [{id:'default',
 *   name:'My symbols', symbols:[…]}], activeId:'default', migrated:true }`
 *   The old key is left in place, untouched, so a downgrade still finds its data.
 *
 * Refusals that matter (and are tested):
 *   - no duplicate list names (the switcher would show two identical rows)
 *   - no empty names
 *   - the LAST list cannot be deleted (a panel with no list has nothing to render
 *     and no obvious way back)
 *   - deleting the ACTIVE list moves the active pointer to a surviving one
 *
 * @module panels/watchlist-lists
 */

import { U } from '../core/util.js';
import { App } from '../../../core/state.js';

const STORE = 'mt5_wl_lists';
const LEGACY = 'mt5_watchlist';
const DEFAULT_ID = 'default';
const MAX_LISTS = 20;
const MAX_NAME = 40;

const WatchlistLists = {
  _state: null,

  /** Load (and migrate once). Safe to call repeatedly. */
  load() {
    const raw = U.lsGet(STORE, null);
    if (raw && Array.isArray(raw.lists) && raw.lists.length) {
      this._state = {
        lists: raw.lists
          .filter((l) => l && l.id && Array.isArray(l.symbols))
          .map((l) => ({ id: String(l.id), name: String(l.name || 'List'), symbols: l.symbols.slice() })),
        activeId: String(raw.activeId || raw.lists[0].id),
      };
      if (!this._state.lists.some((l) => l.id === this._state.activeId)) {
        this._state.activeId = this._state.lists[0].id;
      }
      this._syncApp();
      return this._state;
    }
    /* first run, or the very first upgrade from the single list */
    const legacy = U.lsGet(LEGACY, null);
    const symbols = Array.isArray(legacy)
      ? legacy.slice()
      : ['EURUSD', 'GBPUSD', 'USDJPY', 'XAUUSD', 'BTCUSD'];
    this._state = {
      lists: [{ id: DEFAULT_ID, name: 'My symbols', symbols }],
      activeId: DEFAULT_ID,
    };
    this._save();
    this._syncApp();
    return this._state;
  },

  lists() {
    if (!this._state) this.load();
    return this._state.lists.map((l) => ({ id: l.id, name: l.name, symbols: l.symbols.slice() }));
  },

  active() {
    if (!this._state) this.load();
    return this._state.lists.find((l) => l.id === this._state.activeId) || this._state.lists[0];
  },

  activeId() {
    if (!this._state) this.load();
    return this._state.activeId;
  },

  /** Create a list. Returns the new list, or null when the name is refused. */
  create(name, symbols) {
    if (!this._state) this.load();
    const n = String(name || '').trim();
    const check = this._nameProblem(n, null);
    if (check) return null;
    if (this._state.lists.length >= MAX_LISTS) return null;
    const id = 'wl-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1000).toString(36);
    const list = { id, name: n, symbols: Array.isArray(symbols) ? symbols.slice() : [] };
    this._state.lists.push(list);
    this._save();
    return { id: list.id, name: list.name, symbols: list.symbols.slice() };
  },

  rename(id, name) {
    if (!this._state) this.load();
    const list = this._state.lists.find((l) => l.id === String(id));
    if (!list) return false;
    const n = String(name || '').trim();
    if (!n) return false;
    if (n === list.name) return true;
    if (this._nameProblem(n, list.id)) return false;
    list.name = n;
    this._save();
    return true;
  },

  /** Delete a list. The last one cannot go (see the module doc). */
  remove(id) {
    if (!this._state) this.load();
    if (this._state.lists.length <= 1) return false;
    const idx = this._state.lists.findIndex((l) => l.id === String(id));
    if (idx < 0) return false;
    this._state.lists.splice(idx, 1);
    if (this._state.activeId === String(id)) {
      this._state.activeId = this._state.lists[Math.min(idx, this._state.lists.length - 1)].id;
      this._syncApp();
    }
    this._save();
    return true;
  },

  /** Switch the active list and mirror it onto `App.watchlist`. */
  setActive(id) {
    if (!this._state) this.load();
    if (!this._state.lists.some((l) => l.id === String(id))) return false;
    this._state.activeId = String(id);
    this._save();
    this._syncApp();
    return true;
  },

  /* ---------- symbol operations on the ACTIVE list ---------- */

  addSymbol(sym) {
    const s = String(sym || '').toUpperCase();
    if (!s) return false;
    const list = this.active();
    if (list.symbols.includes(s)) return false;
    list.symbols.push(s);
    this._syncApp();
    this._save();
    return true;
  },

  removeSymbol(sym) {
    const list = this.active();
    const s = String(sym || '').toUpperCase();
    const i = list.symbols.indexOf(s);
    if (i < 0) return false;
    list.symbols.splice(i, 1);
    this._syncApp();
    this._save();
    return true;
  },

  /** Reorder inside the active list (drag-and-drop, P1-04). */
  move(sym, toIndex) {
    const list = this.active();
    const s = String(sym || '').toUpperCase();
    const from = list.symbols.indexOf(s);
    if (from < 0) return false;
    const to = Math.max(0, Math.min(list.symbols.length - 1, Number(toIndex)));
    if (from === to) return false;
    list.symbols.splice(from, 1);
    list.symbols.splice(to, 0, s);
    this._syncApp();
    this._save();
    return true;
  },

  /* ---------- internals ---------- */

  _nameProblem(name, exceptId) {
    if (!name) return 'empty';
    if (name.length > MAX_NAME) return 'too-long';
    const clash = this._state.lists.some(
      (l) => l.id !== exceptId && l.name.toLowerCase() === name.toLowerCase());
    return clash ? 'duplicate' : null;
  },

  /** THE migration hinge: every existing reader uses `App.watchlist`, so the
   *  active list is mirrored there on every mutation. */
  _syncApp() {
    try {
      App.watchlist = this.active().symbols.slice();
    } catch (e) {}
  },

  _save() {
    try {
      U.lsSet(STORE, {
        lists: this._state.lists.map((l) => ({ id: l.id, name: l.name, symbols: l.symbols.slice() })),
        activeId: this._state.activeId,
        migrated: true,
      });
      /* keep the legacy key in step, so a downgrade is not a data loss */
      U.lsSet(LEGACY, this.active().symbols.slice());
    } catch (e) {}
  },

  /** Test seam: forget the in-memory state (a reload keeps storage). */
  _reset() { this._state = null; },
};

export { WatchlistLists, STORE as WL_STORE, DEFAULT_ID, MAX_LISTS };
