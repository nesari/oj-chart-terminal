/**
 * OCO (one-cancels-the-other) and bracket orders (ROUND321 / roadmap P4-04)
 *
 * Two pending orders on the same symbol, one of which must die when the other
 * fills. Classic use: a breakout bracket — a BUY STOP above the range and a SELL
 * STOP below it. Whichever the market reaches first becomes a position; the other
 * one is then a live order in the opposite direction, at a price the market has
 * just left behind. Leaving it resting is how a breakout trade turns into an
 * accidental straddle.
 *
 * THE ENGINE IS PURE AND LIVES HERE. It does not place or cancel anything itself:
 * `evaluate()` answers "which tickets should I cancel now", the caller cancels
 * them through the ONE order path that already exists (`TradeRoute.cancel`). That
 * keeps a single place talking to the broker, exactly like `trailing.js`.
 *
 * WHY THIS IS NOT MT5's BUILT-IN OCO: the bridge (and every retail MT5 account)
 * has no `ORDER_STATE_OCO` — the field exists in the protocol, but crossing groups
 * are set by the terminal's own UI, not by a request the EA can send. So the
 * linkage lives here, in the app, and is persisted per ticket.
 *
 * 🔴 THE RULE THAT MATTERS: A LINK IS NOT A PROMISE THE MARKET KEEPS. If the app
 * is closed between "one leg filled" and "the other leg is cancelled", the link
 * must still be acted on at the next boot, which is why this is persisted and
 * re-evaluated from the ORDER LIST, not from an event. An event-driven OCO that
 * silently does nothing when no event arrives is the classic way this feature
 * loses money.
 *
 * @module trade/oco
 */

import { U } from '../core/util.js';
import { OT } from './state.js';

/** storage key: { groups: [{ id, symbol, legs: [ticket, ticket], note }] } */
const OCO_KEY = 'mt5_oco_groups';

/** True when this order type rests in the book and therefore can be in a group. */
function isPending(type) {
  const t = Number(type);
  return t >= OT.BUY_LIMIT && t <= OT.SELL_STOP_LIMIT;
}

/** The side an order opens. Everything is derived from this one function so a
 *  new order type cannot be classified two different ways. */
function sideOf(type) {
  const t = Number(type);
  if (t === OT.BUY || t === OT.BUY_LIMIT || t === OT.BUY_STOP || t === OT.BUY_STOP_LIMIT) return 'buy';
  if (t === OT.SELL || t === OT.SELL_LIMIT || t === OT.SELL_STOP || t === OT.SELL_STOP_LIMIT) return 'sell';
  return null;
}

const Oco = {
  /**
   * The persisted groups. Read fresh every time: a second window (or a restored
   * session) may have edited them, and a cached copy would then cancel a leg the
   * other window deliberately released.
   */
  load() {
    let raw = null;
    try { raw = U.lsGet(OCO_KEY, null); } catch (e) { raw = null; }
    let obj = raw;
    if (typeof raw === 'string') { try { obj = JSON.parse(raw); } catch (e) { obj = null; } }
    const groups = (obj && Array.isArray(obj.groups)) ? obj.groups : [];
    return {
      groups: groups
        .filter((g) => g && Array.isArray(g.legs) && g.legs.length === 2)
        .map((g) => ({
          id: String(g.id || ''),
          symbol: String(g.symbol || ''),
          legs: [Number(g.legs[0]), Number(g.legs[1])].filter((t) => Number.isFinite(t) && t > 0),
          note: String(g.note || ''),
        }))
        .filter((g) => g.legs.length === 2),
    };
  },

  save(state) {
    const groups = (state && Array.isArray(state.groups)) ? state.groups : [];
    try { U.lsSet(OCO_KEY, JSON.stringify({ groups })); } catch (e) {}
    return groups;
  },

  /** A stable id derived from the two tickets, so re-linking the same pair never
   *  creates a second group. No `Date.now()+random`: the ticket pair IS the
   *  identity, and a duplicated group would cancel a leg twice. */
  idFor(a, b) {
    const [x, y] = [Number(a), Number(b)].sort((p, q) => p - q);
    return 'oco-' + x + '-' + y;
  },

  /**
   * Link two orders. Refuses anything that could not work, rather than storing a
   * group that will never fire:
   *   - both must be pending (a market order has no "other leg" to cancel);
   *   - they must be on the SAME symbol (a EURUSD fill says nothing about XAUUSD);
   *   - they must be OPPOSITE sides (two buys would both fill, not cancel);
   *   - neither may already belong to a group (one order, one link — otherwise
   *     cancelling A would be attributed to two different partners).
   * Returns { ok, group } or { ok:false, error }.
   */
  link(orders, a, b, state) {
    const st = state || this.load();
    const oa = (orders || []).find((o) => Number(o.ticket) === Number(a));
    const ob = (orders || []).find((o) => Number(o.ticket) === Number(b));
    if (!oa || !ob) return { ok: false, error: 'Both orders must still be pending' };
    if (Number(a) === Number(b)) return { ok: false, error: 'An order cannot pair with itself' };
    if (!isPending(oa.type) || !isPending(ob.type)) return { ok: false, error: 'Only pending orders can be linked' };
    if (oa.symbol !== ob.symbol) {
      return { ok: false, error: 'Both orders must be on the same symbol' };
    }
    const sa = sideOf(oa.type), sb = sideOf(ob.type);
    if (!sa || !sb) return { ok: false, error: 'Unknown order type' };
    if (sa === sb) return { ok: false, error: 'The orders must take opposite sides' };
    const taken = st.groups.some((g) => g.legs.includes(Number(a)) || g.legs.includes(Number(b)));
    if (taken) return { ok: false, error: 'One of these orders is already linked' };
    const group = {
      id: this.idFor(a, b), symbol: oa.symbol,
      legs: [Number(a), Number(b)], note: '',
    };
    st.groups.push(group);
    this.save(st);
    return { ok: true, group };
  },

  /** Remove a link by ticket (either leg) or by group id. */
  unlink(state, key) {
    const st = state || this.load();
    const k = typeof key === 'number' ? Number(key) : String(key);
    const before = st.groups.length;
    st.groups = st.groups.filter((g) => g.id !== k && !g.legs.includes(Number(k)));
    this.save(st);
    return { ok: st.groups.length !== before, groups: st.groups };
  },

  /** The group a ticket belongs to, or null. */
  groupOf(state, ticket) {
    const st = state || this.load();
    const t = Number(ticket);
    return st.groups.find((g) => g.legs.includes(t)) || null;
  },

  /**
   * WHY `candidates` LIVES HERE AND NOT IN THE VIEW.
   *
   * The rules for "which order may be the other leg" are the SAME rules `link()`
   * enforces. Two copies of them would drift, and the drift would look like a
   * picker offering a row that is then refused. One function, one answer.
   *
   * `why` is returned instead of filtering the row out: a user who opens this
   * picker and cannot find their order concludes the app is broken. Every
   * neighbour is listed, with the reason it cannot be picked.
   */
  candidates(orders, ticket, state) {
    const st = state || this.load();
    const all = orders || [];
    const self = all.find((o) => Number(o.ticket) === Number(ticket));
    if (!self) return [];
    const linked = new Set();
    for (const g of st.groups) for (const t of g.legs) linked.add(Number(t));
    const out = [];
    for (const o of all) {
      if (Number(o.ticket) === Number(ticket)) continue;
      let why = '';
      /* an EXISTING LINK is checked first: it is the harder constraint, and telling
         the user "same direction" about an order that is already paired hides the
         one reason they can actually act on (release it) */
      if (linked.has(Number(o.ticket))) why = 'already linked';
      else if (!isPending(o.type)) why = 'not a pending order';
      else if (o.symbol !== self.symbol) why = 'different symbol';
      else if (sideOf(o.type) === sideOf(self.type)) why = 'same direction';
      out.push({ order: o, why });
    }
    /* eligible first, then by price: the natural bracketing partner is the one on
       the other side of the market, not simply the newest ticket */
    out.sort((a, b) => (a.why ? 1 : 0) - (b.why ? 1 : 0) ||
      Number(a.order.price) - Number(b.order.price));
    return out;
  },

  /** The OCO partner's ticket for `ticket`, or 0. */
  partnerOf(state, ticket) {
    const g = this.groupOf(state, ticket);
    if (!g) return 0;
    return g.legs[0] === Number(ticket) ? g.legs[1] : g.legs[0];
  },

  /**
   * THE DECISION. Given the live order list, return which tickets must be
   * cancelled and why.
   *
   * The state machine, driven purely from the ORDER LIST so a missed event cannot
   * skip it:
   *
   *   both legs resting        -> nothing to do
   *   one leg gone, one resting -> the resting one dies (the fill happened while
   *                               we were not looking: a restart, a closed window,
   *                               or a tick between two passes)
   *   both gone                 -> the group is spent; drop it (a group with no
   *                               legs would otherwise be re-evaluated forever)
   *
   * It deliberately does NOT look at positions: a limb can vanish because it was
   * filled OR because the user cancelled it manually, and in BOTH cases the
   * partner should go. "My other order was filled so kill this" and "I cancelled
   * one by hand so kill this" are the same instruction to a bracket.
   *
   * Returns { cancel: [ticket...], drop: [groupId...], keep: [groupId...] }.
   */
  evaluate(orders, state) {
    const st = state || this.load();
    const live = new Set((orders || []).map((o) => Number(o.ticket)));
    const out = { cancel: [], drop: [], keep: [] };
    /* a ticket may only be cancelled once, even if a corrupted state has it in
       two groups — cancelling twice is a second rejected order and a log line */
    const seen = new Set();
    for (const g of st.groups) {
      const present = g.legs.filter((t) => live.has(t));
      if (present.length === g.legs.length) { out.keep.push(g.id); continue; }
      if (present.length === 0) { out.drop.push(g.id); continue; }
      for (const t of present) {
        if (seen.has(t)) continue;
        seen.add(t);
        out.cancel.push(t);
      }
    }
    return out;
  },

  /** Apply `evaluate()`: cancel through the caller's path, then persist the state
   *  the new order list implies. Returns what it did, for the caller's log/toast.
   *
   *  `cancel(ticket)` is injected so this module never imports the broker route. */
  run(orders, cancel, state) {
    const st = state || this.load();
    const plan = this.evaluate(orders, st);
    const done = { cancelled: [], failed: [], dropped: [] };
    for (const t of plan.cancel) {
      try {
        const r = cancel(t);
        if (r && typeof r.then === 'function') {
          /* an async cancel: the group must NOT be dropped until it resolves,
             or a failed cancel would silently unlink a still-live order. The
             next pass sees the order again and retries. */
          r.then(() => {}).catch(() => {});
          done.cancelled.push(t);
        } else {
          done.cancelled.push(t);
        }
      } catch (e) {
        done.failed.push({ ticket: t, error: String((e && e.message) || e) });
      }
    }
    for (const id of plan.drop) {
      st.groups = st.groups.filter((g) => g.id !== id);
      done.dropped.push(id);
    }
    this.save(st);
    return done;
  },
};

export { Oco, OCO_KEY, isPending, sideOf };
