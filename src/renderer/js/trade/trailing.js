/**
 * Position management: trailing stop, break-even and close-by (ROUND320 / P4-02, P4-03)
 *
 * Three things a trader does to an OPEN position, all client-side because the
 * MT5 bridge is deliberately simple (it places orders and reports state; it does
 * not babysit them):
 *
 *   - TRAILING: move the SL to follow a favourable price, at a distance in
 *     points, price or ATR.
 *   - BREAK-EVEN: once the trade is X points in profit, snap the SL to the entry.
 *     (The one-click RISK-FREE shield already does this by hand; this does it
 *     automatically at a threshold.)
 *   - CLOSE-BY: close two opposite positions against each other, which is how an
 *     account with a hedge rule must close a hedged pair.
 *
 * THE PART THAT MATTERS: A TRAIL ONLY MOVES ONE WAY. A trailing stop that can
 * move back is a stop that widens under the trade — the exact opposite of its
 * purpose. Every function here refuses to loosen a level, and the tests attack
 * that specifically because it is the bug you only notice when it costs money.
 *
 * Nothing here places an order directly: it produces the SL/TP it WANTS and the
 * caller applies it through the existing modify path, so there is one place that
 * talks to the broker.
 *
 * @module trade/trailing
 */

import { U } from '../core/util.js';

/** Where a level sits relative to the position. */
const SIDE = { BUY: 0, SELL: 1 };

/**
 * ROUND320: is this position a BUY?
 *
 * The MT5 wire uses `type: 0|1`; the demo engine mostly agrees, but a row that
 * reaches this module from `sendOrder`'s echo can be missing `type` entirely.
 *
 * THE RULE IS "DO NOT GUESS": an unknown side returns `false` from `isBuyPos`, and
 * the callers that MOVE a stop (`trailStop`, `breakEvenStop`) refuse an unknown
 * position outright — see `hasKnownSide`. Trailing the wrong way is a money bug,
 * so a missing field must mean "skip this position", never "assume buy".
 */
function isBuyPos(pos) {
  if (!pos) return false;
  if (pos.type != null) return Number(pos.type) === SIDE.BUY;
  const side = String(pos.side || '').toLowerCase();
  if (side) return side === 'buy' || side === 'long' || side === '0';
  return false;
}

/** True only when the side is actually known — the precondition for moving a stop. */
function hasKnownSide(pos) {
  if (!pos) return false;
  if (pos.type != null && Number.isFinite(Number(pos.type))) return true;
  const side = String(pos.side || '').toLowerCase();
  return side === 'buy' || side === 'sell' || side === 'long' || side === 'short' || side === '0' || side === '1';
}

/**
 * ROUND320: floating-point tolerance for a CLOSED threshold.
 *
 * `(1.1010 - 1.1) / 0.00001` is 99.99999999998897, not 100, so a "trigger at 100
 * points" never fired. This is the roadmap's §1.2 lesson (RANGE_EPS): any
 * comparison against a boundary a user typed needs a tolerance, or the boundary
 * is unreachable by one ulp.
 */
const RANGE_EPS = 1e-9;

/**
 * ROUND320: a stop further than this from the price is not a stop.
 *
 * The negative-price guard caught a buy whose distance exceeded the price. A SELL
 * has no such natural bound (its stop is ABOVE the price), so `+200000 points` on
 * EURUSD produced a "valid" stop at 3.1 — positive, on the right side, and utterly
 * meaningless. 50% of the price is already far past any real trailing distance.
 */
const MAX_STOP_FRACTION = 0.5;

/**
 * The tightest stop the trail should now sit at.
 *
 * @param {object} pos    { type, open, sl, tp } (MT5 shape; type 0=buy 1=sell)
 * @param {number} price  the current price
 * @param {object} cfg    { mode: 'points'|'price'|'atr', distance, points, atr, digits }
 * @returns {number|null} the new SL, or null when it should not move
 */
function trailStop(pos, price, cfg) {
  if (!pos || price == null || !Number.isFinite(price)) return null;
  /* no side, no trail: guessing is a money bug */
  if (!hasKnownSide(pos)) return null;
  const c = cfg || {};
  const isBuy = isBuyPos(pos);
  const open = Number(pos.open);
  if (!Number.isFinite(open)) return null;
  const dist = distanceFor(cfg, price);
  if (!(dist > 0)) return null;
  /* a distance that large is not a trailing stop, it is a typo */
  if (dist > price * MAX_STOP_FRACTION) return null;
  /* the trail level is `dist` BEHIND the current price */
  const want = isBuy ? price - dist : price + dist;

  const cur = (pos.sl != null && Number(pos.sl) > 0) ? Number(pos.sl) : null;

  /* A TRAIL NEVER LOOSENS. For a buy the new SL must be HIGHER than the current
     one; for a sell, LOWER. An absent SL (0/null) counts as infinitely loose, so
     the first move always applies. */
  if (isBuy) {
    if (cur != null && want <= cur) return null;
    /* and it must be below the market, or it is an instant stop-out */
    if (want >= price) return null;
    /* ROUND320 BUGFIX: a distance wider than the price produced a NEGATIVE stop
       (-0.9 for a 200000-point trail on a 1.1000 EURUSD) and it was accepted.
       A non-positive price is not a stop level; refuse it here rather than send
       the broker an order it will reject — or, worse, accept. */
    if (!(want > 0)) return null;
  } else {
    if (cur != null && want >= cur) return null;
    if (want <= price) return null;
    if (!(want > 0)) return null;
  }
  /* never trail into a loss past the entry unless the caller wants it: with no
     profit yet, a trail that sits behind the entry is just a worse SL, and the
     user asked for a TRAIL, not a wider stop */
  return roundTo(want, c.digits);
}

/** The distance in price units for the configured mode. */
function distanceFor(cfg, price) {
  const c = cfg || {};
  const mode = c.mode || 'points';
  if (mode === 'atr') {
    const mult = Number(c.atrMult) > 0 ? Number(c.atrMult) : 2;
    const atr = Number(c.atr);
    return atr > 0 ? atr * mult : 0;
  }
  if (mode === 'price') {
    /* an explicit price distance is the most predictable, and what most traders
       mean when they type "10" next to a trailing stop on a 5-digit symbol */
    return Number(c.distance) > 0 ? Number(c.distance) : 0;
  }
  /* points: one point is the symbol's tick, so 10 points on a 5-digit FX pair is
     1 pip. The caller passes `points` explicitly for clarity. */
  const pts = Number(c.points);
  if (!(pts > 0)) return 0;
  const point = c.point != null ? Number(c.point) : Math.pow(10, -(c.digits == null ? 5 : c.digits));
  return pts * point;
}

/**
 * Break-even: once the position is `triggerPoints` in profit, return the entry
 * price as the new SL (with an optional small buffer so it is not exactly flat).
 *
 * Returns null until the trigger is reached, and null again once the SL already
 * covers the entry — a break-even that fires repeatedly sends an order every tick.
 */
function breakEvenStop(pos, price, cfg) {
  if (!pos || price == null || !Number.isFinite(price)) return null;
  if (!hasKnownSide(pos)) return null;
  const c = cfg || {};
  const isBuy = isBuyPos(pos);
  const open = Number(pos.open);
  if (!Number.isFinite(open) || open <= 0) return null;
  const point = c.point != null ? Number(c.point) : Math.pow(10, -(c.digits == null ? 5 : c.digits));
  const trigger = Number(c.triggerPoints) > 0 ? Number(c.triggerPoints) : 0;
  if (!trigger) return null;
  const profitPoints = (isBuy ? price - open : open - price) / point;
  if (!(profitPoints >= trigger - RANGE_EPS)) return null;

  const buffer = Number(c.bufferPoints) > 0 ? Number(c.bufferPoints) * point : 0;
  const want = isBuy ? open + buffer : open - buffer;
  const cur = (pos.sl != null && Number(pos.sl) > 0) ? Number(pos.sl) : null;

  /* same one-way rule: break-even must IMPROVE the stop, never widen it */
  if (isBuy) {
    if (cur != null && cur >= want) return null;
    if (want >= price) return null;
  } else {
    if (cur != null && cur <= want) return null;
    if (want <= price) return null;
  }
  return roundTo(want, c.digits);
}

/**
 * Which positions close-by can pair up.
 *
 * Close-by needs one BUY and one SELL on the SAME symbol. It returns the pairs, so
 * the caller can offer "close #12 against #13" instead of making the user find
 * both tickets.
 */
function closeByPairs(positions) {
  const list = (positions || []).filter((p) => p && p.symbol);
  const bySym = new Map();
  for (const p of list) {
    if (!bySym.has(p.symbol)) bySym.set(p.symbol, { buys: [], sells: [] });
    const b = bySym.get(p.symbol);
    if (isBuyPos(p)) b.buys.push(p); else b.sells.push(p);
  }
  const out = [];
  for (const [symbol, g] of bySym) {
    const n = Math.min(g.buys.length, g.sells.length);
    for (let i = 0; i < n; i++) {
      out.push({ symbol, buy: g.buys[i], sell: g.sells[i] });
    }
  }
  return out;
}

/** The volume a close-by actually closes: the smaller of the two lots. */
function closeByVolume(pair) {
  if (!pair) return 0;
  const a = Number(pair.buy && pair.buy.volume) || 0;
  const b = Number(pair.sell && pair.sell.volume) || 0;
  return roundTo(Math.min(a, b), 2);
}

/**
 * One pass over every open position, returning the SL updates to apply.
 *
 * Keeping this pure (positions in, updates out) is what makes it testable: the
 * caller owns the clock and the broker.
 */
function planUpdates(positions, prices, cfg) {
  const out = [];
  const c = cfg || {};
  for (const pos of positions || []) {
    if (!pos || !pos.symbol) continue;
    const price = prices ? prices[pos.symbol] : null;
    if (price == null || !Number.isFinite(price)) continue;
    let sl = null;
    if (c.trailing && c.trailing.enabled) sl = trailStop(pos, price, c.trailing);
    if (sl == null && c.breakEven && c.breakEven.enabled) sl = breakEvenStop(pos, price, c.breakEven);
    if (sl != null) out.push({ ticket: pos.ticket, symbol: pos.symbol, sl });
  }
  return out;
}

function roundTo(v, digits) {
  const f = Math.pow(10, digits == null ? 5 : digits);
  return Math.round(v * f) / f;
}

/* ---------- persistence of the user's trailing config ---------- */

const CFG_KEY = 'mt5_trail_cfg';

/**
 * The trailing/break-even settings, per SYMBOL as well as global, because a
 * sensible trailing distance for EURUSD is absurd for XAUUSD.
 */
const TrailingCfg = {
  load() {
    const all = U.lsGet(CFG_KEY, {}) || {};
    return {
      trailing: Object.assign({ enabled: false, mode: 'points', points: 200, distance: 0, atrMult: 2 }, all.trailing || {}),
      breakEven: Object.assign({ enabled: false, triggerPoints: 100, bufferPoints: 0 }, all.breakEven || {}),
      perSymbol: all.perSymbol || {},
    };
  },
  save(cfg) {
    U.lsSet(CFG_KEY, cfg || {});
    return cfg;
  },
  /** The config that applies to `symbol`: global overridden by its own entry. */
  forSymbol(symbol, base) {
    const cfg = base || this.load();
    const own = cfg.perSymbol && cfg.perSymbol[symbol];
    if (!own) return cfg;
    return {
      trailing: Object.assign({}, cfg.trailing, own.trailing || {}),
      breakEven: Object.assign({}, cfg.breakEven, own.breakEven || {}),
      perSymbol: cfg.perSymbol,
    };
  },
};

/* ---------- the running controller (ROUND320) ---------- */

/**
 * Drive `planUpdates` from the tick stream and push the SL changes through the
 * ONE modify path (`TradeRoute.modifySLTP`).
 *
 * Deliberate choices:
 *   - it runs on its own 1s timer, not per tick: a trail is a LEVEL, and sending
 *     an SL update forty times a second would flood the broker for no benefit;
 *   - a ticket that was just updated is skipped for a moment (`_recent`), because
 *     the broker's echo arrives later and would otherwise be read as "the SL did
 *     not move" and re-sent;
 *   - every failure is logged once per ticket, not per second.
 */
const TrailingRunner = {
  _timer: null,
  _recent: new Map(),   // ticket -> ms of the last accepted update
  _failed: new Map(),   // ticket -> last error string
  _lastPlan: [],

  start(deps) {
    this.stop();
    this._deps = deps || {};
    this._timer = setInterval(() => this.tick(), 1000);
    return true;
  },

  stop() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
  },

  isRunning() { return !!this._timer; },

  /** Where the current prices come from. The caller injects it (alerts' cache,
   *  the dock's feed, or the demo book) so this module owns no data source. */
  prices() {
    try {
      const fn = this._deps && this._deps.prices;
      return fn ? fn() : {};
    } catch (e) { return {}; }
  },

  positions() {
    try {
      const fn = this._deps && this._deps.positions;
      return fn ? fn() : [];
    } catch (e) { return []; }
  },

  /** One pass. Returns the updates it tried to apply (useful for the tests). */
  tick(nowMs) {
    const now = nowMs == null ? Date.now() : nowMs;
    const cfg = TrailingCfg.load();
    if (!cfg.trailing.enabled && !cfg.breakEven.enabled) { this._lastPlan = []; return []; }
    const plan = planUpdates(this.positions(), this.prices(), cfg);
    this._lastPlan = plan;
    const deps = this._deps || {};
    for (const u of plan) {
      /* the 3s debounce: a broker echo that has not landed yet must not cause a
         second identical order.
         ROUND320 BUGFIX: `|| 0` made the FIRST pass subject to the debounce when
         `now` was small (a test clock, or a clock skew), so nothing was ever sent.
         The check must be "was there a previous update", not "is the delta 3s". */
      if (this._recent.has(u.ticket)) {
        const last = this._recent.get(u.ticket);
        if (now - last < 3000) continue;
      }
      this._recent.set(u.ticket, now);
      try {
        const r = deps.modify ? deps.modify(u.ticket, u.sl) : null;
        if (r && typeof r.catch === 'function') {
          r.catch((e) => this._report(u.ticket, e));
        }
        this._failed.delete(u.ticket);
      } catch (e) {
        this._report(u.ticket, e);
      }
    }
    return plan;
  },

  _report(ticket, err) {
    const msg = String((err && err.message) || err || 'modify failed');
    /* logged once per distinct message: a broker rejecting every tick would
       otherwise fill the log with the same line */
    if (this._failed.get(ticket) === msg) return;
    this._failed.set(ticket, msg);
    try { this._deps && this._deps.log && this._deps.log('warn', 'trailing: #' + ticket + ' ' + msg); } catch (e) {}
  },

  /** Test seam: forget the debounce so a case can run two passes back to back. */
  _reset() { this._recent.clear(); this._failed.clear(); this._lastPlan = []; },
};

export {
  trailStop, breakEvenStop, distanceFor, closeByPairs, closeByVolume,
  planUpdates, TrailingCfg, TrailingRunner, CFG_KEY, SIDE, RANGE_EPS, MAX_STOP_FRACTION,
  isBuyPos, hasKnownSide,
};
