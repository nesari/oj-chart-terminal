/**
 * test_round319_ladder.mjs — the DOM / Ladder (roadmap P4-01).
 *
 * An order ladder is mostly arithmetic and one honesty requirement:
 *
 *   A. LEVELS ARE ON THE TICK GRID. A float epsilon between the drawn price and
 *      the order price means the limit order lands one tick off, which a trader
 *      notices immediately and nobody can debug.
 *   B. THE STEP SCALES with the price: twelve levels on EURUSD must span ~12 pips,
 *      on XAUUSD ~a few dollars. One fixed step makes one of them a flat line.
 *   C. WEIGHT DECAYS. A level that traded a minute ago should not still look heavy
 *      — stale depth is worse than no depth.
 *   D. THE MAP CANNOT LEAK. A fast market on a fine-grained symbol would grow it
 *      without bound; pruning is a correctness requirement, not tidiness.
 *   E. THE PANEL SAYS IT IS SIMULATED. This feed has no Level-2 book; showing
 *      invented liquidity without saying so is the one unacceptable outcome.
 *   F. A REAL BOOK REPLACES THE SIMULATION the moment one exists.
 *
 * Run: node tests/unit/test_round319_ladder.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/* a DOM stub: build() touches a handful of methods */
const makeClassList = () => {
  const s = new Set();
  return {
    add: (...c) => c.forEach((x) => s.add(x)),
    remove: (...c) => c.forEach((x) => s.delete(x)),
    toggle: (c, on) => (on === undefined ? (s.has(c) ? s.delete(c) : s.add(c)) : (on ? s.add(c) : s.delete(c))),
    contains: (c) => s.has(c),
  };
};
const stubEl = (tag = 'div') => {
  const el = {
    tagName: String(tag).toUpperCase(), children: [], parent: null, classList: makeClassList(),
    style: {}, dataset: {}, _attrs: {}, _events: {},
    appendChild(c) { this.children.push(c); c.parent = this; return c; },
    remove() { if (this.parent) this.parent.children = this.parent.children.filter((x) => x !== this); this._removed = true; },
    addEventListener(t, fn) { (this._events[t] = this._events[t] || []).push(fn); },
    removeEventListener() {},
    setAttribute(k, v) { this._attrs[k] = v; },
    querySelector(sel) { return find(this, sel); },
    querySelectorAll(sel) { const o = []; walk(this, (n) => { if (n !== this && matches(n, sel)) o.push(n); }); return o; },
    getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; },
    set innerHTML(v) { this._html = v; }, get innerHTML() { return this._html || ''; },
    set textContent(v) { this._txt = String(v); }, get textContent() { return this._txt || ''; },
    set className(v) {
      this._cls = String(v || '');
      this.classList = makeClassList();
      for (const c of this._cls.split(/\s+/).filter(Boolean)) this.classList.add(c);
    },
    get className() { return this._cls || ''; },
    set value(v) { this._val = v; }, get value() { return this._val === undefined ? '' : this._val; },
    set title(v) { this._attrs.title = v; }, get title() { return this._attrs.title || ''; },
  };
  return el;
};
const walk = (n, fn) => { fn(n); for (const c of n.children || []) walk(c, fn); };
const matches = (n, sel) => {
  for (const p of sel.split(',').map((s) => s.trim())) {
    if (p.startsWith('.')) {
      const cls = p.slice(1).split('.').filter(Boolean);
      if (cls.every((c) => n.classList && n.classList.contains(c))) return true;
    } else if (p.startsWith('#')) {
      if (n._attrs.id === p.slice(1)) return true;
    } else if (n.tagName === p.toUpperCase()) return true;
  }
  return false;
};
const find = (root, sel) => {
  if (sel.includes(' ')) {
    /* the module queries `.lad-body` style descendants only; a plain last-part
       match is enough for the stub */
    const last = sel.trim().split(/\s+/).pop();
    return find(root, last);
  }
  let hit = null;
  walk(root, (n) => { if (!hit && n !== root && matches(n, sel)) hit = n; });
  return hit;
};

globalThis.document = {
  getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
  createElement: (t) => stubEl(t), addEventListener() {}, removeEventListener() {}, body: stubEl('body'),
};
globalThis.window = { addEventListener() {} };
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k), clear: () => store.clear(),
};

const L = await import('../../src/renderer/js/trade/ladder.js');

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ok ' + label); }
  else { fail++; console.log('  FAIL: ' + label + (extra === undefined ? '' : ' — ' + extra)); }
};
const reset = () => { L.Ladder._levels = new Map(); L.Ladder._mid = null; L.Ladder._lastBid = null; L.Ladder._lastAsk = null; L.Ladder.clearBook(); };

/* ---------- A. the tick grid ---------- */
{
  ok(L.roundToTick(1.084323456, 5) === 1.08432, 'a price is rounded to 5 digits', L.roundToTick(1.084323456, 5));
  ok(L.roundToTick(2350.1234, 2) === 2350.12, 'and to 2 where the symbol has 2', L.roundToTick(2350.1234, 2));

  reset();
  L.Ladder._pane = { digits: 5, symbol: 'EURUSD' };
  L.Ladder.tick(1.084311, 3, 1.08430, 1.08432);
  const rows = L.Ladder.rows();
  ok(rows.length === L.LEVELS_EACH_SIDE * 2 + 1, 'the ladder draws both sides of the mid', rows.length);
  const offGrid = rows.filter((r) => Math.abs(Math.round(r.price * 1e5) / 1e5 - r.price) > 1e-9);
  ok(offGrid.length === 0, 'every level sits exactly on the tick grid', offGrid.slice(0, 3));
  /* and the levels are ordered by price, HIGHEST FIRST — a ladder is read like a
     price axis: the top is the most expensive level, the bottom the cheapest. */
  const descending = rows.every((r, i) => i === 0 || r.price < rows[i - 1].price);
  ok(descending, 'the rows descend by price (top = highest, like a price axis)',
    `${rows[0].price} -> ${rows[rows.length - 1].price}`);
}

/* ---------- B. the step scales with the price ---------- */
{
  const eur = L.tickStep(5, 1.08432);
  const xau = L.tickStep(2, 2350.5);
  ok(eur >= 1e-5 && eur <= 1e-3, 'EURUSD steps a small fraction of a cent', eur);
  ok(xau > 0.01, 'XAUUSD steps much more in absolute terms', xau);
  /* twelve levels must be visible on screen for BOTH, not a flat line */
  const eurSpan = eur * L.LEVELS_EACH_SIDE * 2;
  ok(eurSpan / 1.08432 > 0.0005 && eurSpan / 1.08432 < 0.02,
    'twelve EURUSD levels span a plausible fraction of the price', eurSpan / 1.08432);
  /* never below the symbol's own point */
  ok(L.tickStep(5, 0.00001) >= 1e-5, 'the step never goes below one point');
}

/* ---------- C. decay ---------- */
{
  reset();
  L.Ladder._pane = { digits: 5, symbol: 'EURUSD' };
  L.Ladder.tick(1.08432, 100, null, null);
  const hot = L.Ladder.levelWeight(1.08432);
  ok(hot > 50, 'a fresh level carries its volume', hot);
  /* age it by rewriting the timestamp instead of waiting */
  const rec = L.Ladder._levels.get(1.08432);
  rec.at = Date.now() - L.DECAY_MS;   /* one half-life */
  const half = L.Ladder.levelWeight(1.08432);
  ok(half > 20 && half < 60, 'after one half-life it is about half', `${hot} -> ${half}`);
  rec.at = Date.now() - L.DECAY_MS * 8;
  const cold = L.Ladder.levelWeight(1.08432);
  ok(cold < 1, 'and effectively gone after several', cold);
}

/* ---------- D. the map cannot leak ---------- */
{
  reset();
  L.Ladder._pane = { digits: 5, symbol: 'EURUSD' };
  for (let i = 0; i < 5000; i++) L.Ladder.tick(1 + i / 100000, 1, null, null);
  ok(L.Ladder._levels.size > 4000, 'the levels accumulate', L.Ladder._levels.size);
  L.Ladder.prune();
  ok(L.Ladder._levels.size <= 2000, 'prune caps the map', L.Ladder._levels.size);

  /* and it drops levels that have not traded for a long time */
  reset();
  L.Ladder._levels.set(1.0, { vol: 5, at: Date.now() - L.DECAY_MS * 20 });
  L.Ladder._levels.set(1.1, { vol: 5, at: Date.now() });
  L.Ladder.prune();
  ok(!L.Ladder._levels.has(1.0), 'a long-dead level is dropped');
  ok(L.Ladder._levels.has(1.1), 'a live one is kept');
}

/* ---------- E. the panel says it is simulated ---------- */
{
  const src = fs.readFileSync(path.join(ROOT, 'src/renderer/js/trade/ladder.js'), 'utf8');
  ok(/Simulated depth from ticks/.test(src), 'the panel states that the depth is simulated');
  ok(/no Level 2 book/.test(src), 'and says why');
  ok(/lad-note/.test(src), 'the note is a real element, not a comment');
  ok(/classList\.toggle\('hidden', this\._real\)/.test(src),
    'the note is hidden only when REAL depth exists');

  reset();
  L.Ladder._pane = { digits: 5, symbol: 'EURUSD' };
  L.Ladder.tick(1.08432, 10, null, null);
  const wrap = L.Ladder.build(stubEl('div'), L.Ladder._pane);
  const note = wrap.querySelector('.lad-note');
  ok(!!note, 'build() renders the note');
  ok(!note.classList.contains('hidden'), 'and it is visible for a simulated book');
}

/* ---------- F. a real book wins ---------- */
{
  reset();
  L.Ladder._pane = { digits: 5, symbol: 'EURUSD' };
  L.Ladder.tick(1.08432, 10, null, null);
  const took = L.Ladder.setBook(new Map([[1.0843, 500], [1.0844, 200]]));
  ok(took === true, 'setBook accepts a real book');
  ok(L.Ladder._real === true, 'and marks the depth as real');
  ok(L.Ladder.levelWeight(1.0843) === 500, 'the real size replaces the simulated one',
    L.Ladder.levelWeight(1.0843));
  ok(L.Ladder.levelWeight(1.08432) === 0, 'a simulated level is no longer reported', L.Ladder.levelWeight(1.08432));
  L.Ladder.clearBook();
  ok(L.Ladder._real === false, 'clearBook falls back to the simulation');

  /* a garbage argument does not flip the flag */
  ok(L.Ladder.setBook(null) === false, 'setBook(null) is refused');
  ok(L.Ladder._real === false, 'and leaves the state alone');
}

/* ---------- the click opens a limit order at that price ---------- */
{
  const src = fs.readFileSync(path.join(ROOT, 'src/renderer/js/trade/ladder.js'), 'utf8');
  ok(/openOrderTicket\(pane, r\.price, \{ side: .*type: 'limit'/.test(src),
    'a level click opens a LIMIT order at that price');
  ok(/const above = r\.price > mid;/.test(src),
    'the side is decided by whether the level is above the mid');
}

/* ---------- G. it does not wait for a tick to show anything ----------
 * ROUND354: the panel opened on "Waiting for ticks…" until the NEXT tick of the
 * symbol arrived. The chart beside it already knows the last price, so that is a
 * panel pretending not to know something it knows. Under load the next tick can
 * take seconds, which is exactly what made the E2E flaky. */
{
  reset();
  const pane = { digits: 5, symbol: 'EURUSD', bars: [{ open: 1.0843, close: 1.08431 }] };
  L.Ladder._pane = pane;
  ok(L.Ladder._mid == null, 'the ladder starts with no mid');
  const seeded = L.Ladder.seedFromPane(pane);
  ok(seeded === true, 'seedFromPane finds the last bar close');
  ok(L.Ladder._mid === 1.08431, 'and uses it as the mid', L.Ladder._mid);
  ok(L.Ladder.rows().length === L.LEVELS_EACH_SIDE * 2 + 1,
    'so the rows exist before any tick arrives', L.Ladder.rows().length);

  /* rows() seeds on its own — build() calls it, so an open ladder is never empty */
  reset();
  L.Ladder._pane = { digits: 2, symbol: 'XAUUSD', bars: [{ close: 2350.55 }] };
  ok(L.Ladder.rows().length > 0, 'rows() seeds itself from the pane when needed');
  ok(L.Ladder._mid === 2350.55, 'on the symbol grid', L.Ladder._mid);

  /* no usable price -> still empty, and it does not invent one */
  reset();
  L.Ladder._pane = { digits: 5, symbol: 'EURUSD', bars: [] };
  ok(L.Ladder.seedFromPane(L.Ladder._pane) === false, 'an empty pane seeds nothing');
  ok(L.Ladder._mid == null, 'and the mid stays null (no invented price)');
  ok(L.Ladder.rows().length === 0, 'so the panel still says it is waiting');

  reset();
  L.Ladder._pane = { digits: 5, symbol: 'EURUSD', bars: [{ close: 0 }] };
  ok(L.Ladder.seedFromPane(L.Ladder._pane) === false, 'a zero close is refused too');
  ok(L.Ladder._mid == null, 'and nothing is seeded from it');

  /* a real tick still wins over the seed */
  reset();
  L.Ladder._pane = { digits: 5, symbol: 'EURUSD', bars: [{ close: 1.08431 }] };
  L.Ladder.rows();
  L.Ladder.onTick(1.09012, 5);
  ok(L.Ladder._mid === 1.09012, 'the first live tick replaces the seed', L.Ladder._mid);
}

console.log(`\nROUND319 ladder: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
