/**
 * OCO UI (ROUND321 / roadmap P4-04)
 *
 * The engine in `oco.js` decides; this is what a user touches:
 *
 *   1. LINK: right-click a pending order → "Link OCO with another order…" opens a
 *      list of the OTHER pending orders on the same symbol, with the reason the
 *      ineligible ones are greyed out. A picker that silently excludes rows is a
 *      user asking "why isn't my order here?" — so every excluded row stays
 *      visible with its reason.
 *
 *   2. SHOW: a linked order is marked in the dock's Orders grid (an `OCO` chip on
 *      the row), so the link is visible without opening a dialog.
 *
 *   3. RELEASE: unlink from the same place, and the chip disappears.
 *
 * The dialog is a plain in-app panel (not `window.confirm`) for the reason
 * documented in ticket.js: native modals froze the renderer and made the price the
 * user was judging stale.
 *
 * @module trade/oco-view
 */

import { U } from '../core/util.js';
import { UI } from '../drawing/ui.js';
import { icon } from '../ui/icons.js';
import { OT_NAME } from './state.js';
import { TradeRoute } from './route.js';
import { Oco } from './oco.js';

const OcoView = {
  /** The trade-dock instance, injected at boot so the grid can be repainted. */
  _dock: null,

  wire(dock) { this._dock = dock || null; },

  /** Every pending order, from the ACTIVE account. */
  orders() {
    try { return TradeRoute.orders() || []; } catch (e) { return []; }
  },

  /** The candidates for linking `ticket` — the rules live in `Oco.candidates`. */
  candidates(ticket) {
    return Oco.candidates(this.orders(), ticket);
  },

  /** Open the picker for `ticket`. */
  openLink(ticket) {
    this._close();
    const self = this.orders().find((o) => Number(o.ticket) === Number(ticket));
    if (!self) { UI.toast('That order is no longer pending', ''); return null; }

    const back = U.el('div', 'oco-backdrop', document.body);
    const dlg = U.el('div', 'oco-dlg', back);
    const head = U.el('div', 'oco-head', dlg);
    head.innerHTML = `<span class="oco-ico">${icon('exchange')}</span>` +
      `<span>Link OCO — #${self.ticket}</span>`;
    const close = U.el('button', 'oco-x', head);
    close.type = 'button';
    close.textContent = '×';
    close.title = 'Close (Esc)';
    close.addEventListener('click', () => this._close());

    const body = U.el('div', 'oco-body', dlg);
    const sub = U.el('div', 'oco-sub', body);
    sub.textContent = `${OT_NAME[self.type] || 'order'} ${self.volume} ${self.symbol} · ` +
      'the chosen order is cancelled the moment this one fills.';

    const rows = this.candidates(self.ticket);
    if (!rows.length) {
      const none = U.el('div', 'oco-none', body);
      none.textContent = 'There is no other pending order on this symbol. ' +
        'Place a second one (the opposite side) and link it.';
    }
    for (const r of rows) {
      const row = U.el('button', 'oco-row' + (r.why ? ' off' : ''), body);
      row.type = 'button';
      row.disabled = !!r.why;
      const t = U.el('span', 'oco-row-t', row);
      t.textContent = `${OT_NAME[r.order.type] || 'order'} ${r.order.volume} · #${r.order.ticket}`;
      const p = U.el('span', 'oco-row-p', row);
      p.textContent = Number(r.order.price).toFixed(5);
      if (r.why) {
        const w = U.el('span', 'oco-row-w', row);
        w.textContent = r.why;
      }
      if (r.why) continue;
      row.addEventListener('click', () => {
        const res = Oco.link(this.orders(), self.ticket, r.order.ticket);
        if (!res.ok) { UI.toast('Cannot link: ' + res.error, ''); return; }
        UI.toast(`OCO linked — #${self.ticket} ↔ #${r.order.ticket}`, 'ok');
        this._close();
        this.refresh();
      });
    }

    /* Esc closes; a click outside closes. `:not(.hidden)` is not needed here —
       the element is REMOVED, never hidden, so it cannot be mistaken for open. */
    const onKey = (ev) => { if (ev.key === 'Escape') { ev.stopPropagation(); this._close(); } };
    back._ocoOff = () => document.removeEventListener('keydown', onKey, true);
    document.addEventListener('keydown', onKey, true);
    back.addEventListener('mousedown', (ev) => { if (ev.target === back) this._close(); });
    this._el = back;
    return back;
  },

  _close() {
    const el = this._el;
    if (!el) return;
    if (el._ocoOff) el._ocoOff();
    try { el.remove(); } catch (e) {}
    this._el = null;
  },

  isOpen() { return !!this._el; },

  /** Drop the link that contains `ticket`. */
  release(ticket) {
    const g = Oco.groupOf(null, ticket);
    if (!g) { UI.toast('That order has no OCO link', ''); return false; }
    Oco.unlink(null, ticket);
    UI.toast(`OCO released — #${g.legs[0]} and #${g.legs[1]} are independent again`, 'ok');
    this.refresh();
    return true;
  },

  /**
   * THE ACTUATOR. Called from the order-state change path (the dock's 600ms tick
   * and every TradeRoute.onChange) so a bracket resolves whether the fill arrived
   * through a live event or was already true at boot.
   *
   * It is safe to call as often as you like: with nothing to cancel it is one
   * localStorage read and a Set build.
   */
  sweep() {
    let orders = [];
    try { orders = this.orders(); } catch (e) { return null; }
    let res = null;
    try {
      res = Oco.run(orders, (ticket) => TradeRoute.cancel(ticket));
    } catch (e) { return null; }
    if (res && (res.cancelled.length || res.failed.length)) {
      for (const t of res.cancelled) {
        UI.toast(`OCO: #${t} cancelled — its partner is gone`, 'ok');
      }
      for (const f of res.failed) {
        UI.toast(`OCO: could not cancel #${f.ticket} (${f.error}) — will retry`, '');
      }
      this.refresh();
    }
    return res;
  },

  /** Repaint the Orders grid's OCO chips. The dock owns its own re-render. */
  refresh() {
    try {
      if (this._dock && this._dock._tab === 'orders') this._dock._renderOrders();
    } catch (e) {}
  },

  /** The OCO partner's ticket for `ticket`, or 0 — used by the grid chip. */
  partnerOf(ticket) {
    return Oco.partnerOf(null, ticket);
  },
};

export { OcoView };
