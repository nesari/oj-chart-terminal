/**
 * DOM / Ladder (ROUND319 / roadmap P4-01)
 *
 * An order ladder: price levels with the resting size at each, one click to place
 * a limit order at that level.
 *
 * THE HONEST PART: this app has no Level-2 book. The MT5 bridge exposes the best
 * bid/ask and trades, not the depth of the book (a retail MT5 account never gets
 * it). So the size at each level is DERIVED from the tick stream and the panel
 * says so, in the panel:
 *
 *   - every trade at price P adds its volume to P's level, decayed over time, so
 *     a level that traded a lot recently looks heavy;
 *   - the bid/ask spread is drawn as the centre;
 *   - a permanent label reads "simulated depth from ticks" — a real book and a
 *     simulated one must never look the same, or a user will size an order on
 *     invented liquidity.
 *
 * If the provider ever exposes `depth`, `setBook()` takes over and the label
 * disappears: the module prefers real data the moment it exists.
 *
 * @module trade/ladder
 */

import { U } from '../core/util.js';
import { icon } from '../ui/icons.js';

/** Levels above and below the mid. */
const LEVELS_EACH_SIDE = 12;
/** A level's weight halves every this many ms of no trades. */
const DECAY_MS = 45_000;

const Ladder = {
  /** price -> { vol, at } , decayed lazily on read */
  _levels: new Map(),
  _mid: null,
  _lastBid: null,
  _lastAsk: null,
  /** real book from the provider, when one exists: Map<price, size> */
  _book: null,
  _real: false,
  _pane: null,
  _el: null,
  _open: false,
  /** ticks per second, for the "is this live?" readout */
  _tps: 0,
  _tpsStamp: 0,

  /** The tick feed: accumulate volume at the traded price. */
  onTick(price, volume) {
    if (price == null || !Number.isFinite(price)) return;
    const p = roundToTick(price, this._pane ? this._pane.digits : 5);
    const rec = this._levels.get(p) || { vol: 0, at: 0 };
    rec.vol += Number(volume) > 0 ? Number(volume) : 1;
    rec.at = Date.now();
    this._levels.set(p, rec);
    this._mid = price;
    this._tps++;
  },

  onQuote(bid, ask) {
    if (bid != null && Number.isFinite(bid)) this._lastBid = bid;
    if (ask != null && Number.isFinite(ask)) this._lastAsk = ask;
    if (bid != null && ask != null) this._mid = (bid + ask) / 2;
    this._tps++;
  },

  /**
   * A real book arrived. Called by whatever gains the capability later; the
   * simulated levels stop being used at once, so nobody sizes an order against
   * invented liquidity when real depth is available.
   */
  setBook(book) {
    if (!book || typeof book.entries !== 'function') return false;
    this._book = new Map();
    for (const [p, size] of book.entries()) {
      const n = Number(p);
      if (Number.isFinite(n) && Number(size) >= 0) this._book.set(n, Number(size));
    }
    this._real = this._book.size > 0;
    return this._real;
  },

  clearBook() { this._book = null; this._real = false; },

  /** Current weight of a level, after time decay. */
  levelWeight(price) {
    if (this._real) return this._book.get(price) || 0;
    const rec = this._levels.get(price);
    if (!rec) return 0;
    const age = Date.now() - (rec.at || 0);
    /* exponential-ish decay: halve every DECAY_MS. A level that traded a minute
       ago should not still look heavy. */
    return rec.vol * Math.pow(0.5, age / DECAY_MS);
  },

  /** Drop levels that have decayed to noise, so the map cannot grow forever. */
  prune() {
    const cut = Date.now() - DECAY_MS * 6;
    for (const [p, rec] of this._levels) {
      if ((rec.at || 0) < cut) this._levels.delete(p);
    }
    /* a hard cap as a backstop: a fast market on a many-decimal symbol must not
       turn this map into a leak */
    if (this._levels.size > 4000) {
      const keep = [...this._levels.entries()].sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(0, 2000);
      this._levels = new Map(keep);
    }
  },

  /**
   * Seed the mid from the chart when no tick has arrived yet.
   *
   * ROUND354: opening the ladder used to show "Waiting for ticks…" until the
   * NEXT tick of that symbol — seconds on a quiet symbol, and a whole test run on
   * a loaded machine. The pane already knows the last traded price (the chart is
   * drawing it), so an empty ladder is a panel that pretends not to know
   * something the window next to it is showing. The first real tick overwrites
   * the seed, exactly like `Tabs.q` does for the quote strip.
   *
   * Returns true when it found a usable price.
   */
  seedFromPane(pane) {
    if (this._mid != null) return true;
    const p = pane || this._pane;
    const bars = p && Array.isArray(p.bars) ? p.bars : null;
    if (!bars || !bars.length) return false;
    const last = bars[bars.length - 1];
    const px = last && Number(last.close);
    if (!Number.isFinite(px) || px <= 0) return false;
    const d = p.digits != null ? p.digits : 5;
    this._mid = roundToTick(px, d);
    return true;
  },

  /**
   * The rows to draw: `[{ price, weight, side }]`, heaviest at the edges is NOT
   * the goal — a ladder is ordered by PRICE, always, because that is how a trader
   * reads it.
   */
  rows() {
    if (this._mid == null) this.seedFromPane();
    const mid = this._mid;
    if (mid == null) return [];
    const pane = this._pane;
    const digits = pane ? pane.digits : 5;
    const step = tickStep(digits, mid);
    const out = [];
    const spread = (this._lastBid != null && this._lastAsk != null)
      ? Math.max(0, this._lastAsk - this._lastBid) : 0;
    for (let i = LEVELS_EACH_SIDE; i >= -LEVELS_EACH_SIDE; i--) {
      const price = roundToTick(mid + i * step, digits);
      const weight = this.levelWeight(price);
      /* "side" is about the LEVEL, not the trade: below the mid is bid-side
         liquidity, above is ask-side. A trade AT the mid is neither. */
      const side = price < mid - spread / 2 ? 'bid' : price > mid + spread / 2 ? 'ask' : 'mid';
      out.push({ price, weight, side, isLast: Math.abs(price - (this._lastBid || mid)) < step / 2 });
    }
    return out;
  },

  /** Heaviest weight on screen, so the bars can be scaled to something. */
  maxWeight() {
    let max = 0;
    for (const r of this.rows()) if (r.weight > max) max = r.weight;
    return max;
  },

  /* ---------- the panel ---------- */

  build(host, pane) {
    if (!host) return null;
    this._pane = pane;
    U.clear(host);
    /* Built with `U.el`, not innerHTML: the tests need to reach the parts without
       an HTML parser, and a real element is better than a string either way. */
    const wrap = U.el('div', 'lad-wrap', host);
    const top = U.el('div', 'lad-top', wrap);
    const sym = U.el('span', 'lad-sym', top);
    const mid = U.el('span', 'lad-mid', top);
    const badge = U.el('span', 'lad-badge hidden', top);
    const head = U.el('div', 'lad-head', wrap);
    U.el('span', '', head).textContent = 'Price';
    U.el('span', '', head).textContent = 'Size';
    const body = U.el('div', 'lad-body', wrap);
    const note = U.el('div', 'lad-note', wrap);
    note.textContent = 'Simulated depth from ticks — this feed has no Level 2 book.';
    this._el = { wrap, sym, mid, badge, body, note };
    this._open = true;
    this.render();
    return wrap;
  },

  close() {
    this._open = false;
    if (this._el && this._el.wrap) this._el.wrap.remove();
    this._el = null;
  },

  isOpen() { return !!this._open; },

  render() {
    const el = this._el;
    if (!el || !this._open) return;
    const pane = this._pane;
    if (!pane) return;
    this.prune();
    el.sym.textContent = pane.symbol;
    /* the honest label: only present when the depth is simulated */
    el.note.classList.toggle('hidden', this._real);
    el.badge.classList.toggle('hidden', !this._real);
    el.badge.textContent = this._real ? 'live book' : '';
    const rows = this.rows();
    if (!rows.length) {
      el.mid.textContent = '—';
      U.clear(el.body);
      const e = U.el('div', 'lad-empty', el.body);
      e.textContent = 'Waiting for ticks…';
      return;
    }
    const digits = pane.digits != null ? pane.digits : 5;
    const mid = this._mid;
    el.mid.textContent = mid != null ? mid.toFixed(digits) : '—';
    const max = this.maxWeight() || 1;
    U.clear(el.body);
    for (const r of rows) {
      const row = U.el('div', 'lad-row lad-' + r.side + (r.isLast ? ' lad-last' : ''), el.body);
      row.dataset.price = String(r.price);
      const pr = U.el('span', 'lad-p', row);
      pr.textContent = r.price.toFixed(digits);
      const bar = U.el('span', 'lad-bar', row);
      /* CSSOM, never a style="" attribute (round-81 CSP) */
      bar.style.width = Math.max(0, Math.round((r.weight / max) * 100)) + '%';
      const sz = U.el('span', 'lad-sz', row);
      sz.textContent = r.weight > 0 ? fmtSize(r.weight) : '';
      /* one click = a limit order at that price; that is the whole point of a
         ladder, and asking the user to open a ticket dial removes it */
      row.addEventListener('click', () => {
        if (typeof window === 'undefined') return;
        const A = window.__app;
        if (!A || !A.Toolbar || !A.Toolbar.openOrderTicket) return;
        const above = r.price > mid;
        A.Toolbar.openOrderTicket(pane, r.price, { side: above ? 'sell' : 'buy', type: 'limit' });
      });
      row.title = `${r.price.toFixed(digits)} — click for a limit order`;
    }
  },

  /** Called by the tick stream. Kept cheap: `render` is throttled by the caller. */
  tick(price, volume, bid, ask) {
    if (bid != null || ask != null) this.onQuote(bid, ask);
    this.onTick(price, volume);
    /* ROUND319: repaint at most 4x/second. A ladder that repaints per tick on a
       fast symbol spends more time in layout than in the feed, and the user cannot
       read 40 updates a second anyway. */
    if (!this._raf) {
      const run = () => {
        this._raf = false;
        try { this.render(); } catch (e) {}
      };
      this._raf = true;
      if (typeof requestAnimationFrame === 'function') {
        let last = 0;
        const step = (ts) => {
          if (ts - last < 250) { requestAnimationFrame(step); return; }
          last = ts;
          run();
        };
        requestAnimationFrame(step);
      } else {
        setTimeout(run, 250);
      }
    }
  },
};

/** Round to the symbol's tick grid so levels never drift by a float epsilon. */
function roundToTick(v, digits) {
  const f = Math.pow(10, digits == null ? 5 : digits);
  return Math.round(v * f) / f;
}

/** One grid step for the ladder: the instrument's own point, scaled up for large
 *  prices so twelve levels do not span a single pixel. */
function tickStep(digits, mid) {
  const d = digits == null ? 5 : digits;
  const point = Math.pow(10, -d);
  const abs = Math.abs(mid || 1);
  /* ~0.01% of the price per level, snapped to the tick grid and never below one
     point — a 1.08432 EURUSD ladder should step ~0.0001, a 2350 XAUUSD ~0.24 */
  const ideal = Math.max(point, abs * 0.0001);
  return Math.max(point, roundToTick(ideal, d));
}

function fmtSize(v) {
  if (v >= 1000) return (v / 1000).toFixed(v >= 10000 ? 0 : 1) + 'k';
  if (v >= 100) return v.toFixed(0);
  return v.toFixed(v >= 10 ? 0 : 1);
}

export { Ladder, roundToTick, tickStep, LEVELS_EACH_SIDE, DECAY_MS };
