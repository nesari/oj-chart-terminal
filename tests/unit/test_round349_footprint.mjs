/**
 * ROUND349 / roadmap P12c-02 — the volume footprint.
 *
 * The subject here is not "does it produce rows". It is the honesty rule the
 * roadmap demands: a footprint built from TICKS and one built from a MODEL must be
 * distinguishable, every time, on the result itself. So the assertions are:
 *
 *   - a tick footprint records bid and ask on the correct SIDE (a print at the ask
 *     is a buy, at the bid a sell), because the asymmetry is the whole feature;
 *   - a model footprint is DETERMINISTIC (same bar, same rows) and labelled;
 *   - the sum of the rows equals the bar's volume (a footprint that invents or
 *     loses volume is worse than no footprint);
 *   - the grid never produces a row outside the bar, never a zero-height span.
 *
 * Run: node tests/unit/test_round349_footprint.mjs
 */
import { readFileSync } from 'node:fs';
import {
  grid, rowOf, fromTicks, modelled, build, summary, DEFAULT_ROWS, MAX_ROWS,
} from '../../src/renderer/js/chart/footprint.js';

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ok  ' + label); }
  else { fail++; console.log('  FAIL ' + label + (extra !== undefined ? ' - ' + JSON.stringify(extra) : '')); }
};
const near = (a, b, t) => Math.abs(a - b) <= (t == null ? 1e-9 : t);

const BAR = { open: 100, high: 101, low: 99, close: 100.5, volume: 1000 };

console.log('[1] the price grid');
{
  const g = grid(BAR, 20);
  ok(!!g, 'a grid is built', !!g);
  ok(g.rows === 20, 'it honours the row count', g.rows);
  ok(near(g.lo, 99) && near(g.hi, 101), 'it spans the bar', [g.lo, g.hi]);
  ok(near(g.step, 0.1), 'the step is span/rows', g.step);
  ok(grid(BAR, 1).rows === 2, 'a row count of 1 is raised to the 2-row floor', grid(BAR, 1).rows);
  ok(grid(BAR, 9999).rows === MAX_ROWS, 'a huge row count is capped', grid(BAR, 9999).rows);
  ok(grid({ ...BAR, high: 99, low: 99 }, 10) !== null, 'a zero-range bar still gets a usable grid');
  ok(grid({ high: NaN, low: 1 }, 10) === null, 'a NaN bar yields no grid');
  ok(grid(null, 10) === null, 'a missing bar yields no grid');

  ok(rowOf(99, g) === 0, 'the low price is the first row', rowOf(99, g));
  ok(rowOf(101, g) === 19, 'the high price is the LAST row (not out of range)', rowOf(101, g));
  ok(rowOf(95, g) === 0 && rowOf(105, g) === 19, 'out-of-range prices are clamped', [rowOf(95, g), rowOf(105, g)]);
}

console.log('\n[2] a tick footprint knows which side traded');
{
  /* three prints: one at the ask (a buy), one at the bid (a sell), one mid */
  const ticks = [
    { price: 100.95, volume: 10, bid: 100.9, ask: 100.95 },   // lifted the offer -> ASK
    { price: 99.05, volume: 10, bid: 99.05, ask: 99.1 },      // hit the bid     -> BID
    { price: 100.45, volume: 10, bid: 100.4, ask: 100.5 },    // inside the spread -> split
  ];
  const fp = fromTicks(ticks, BAR, 20);
  ok(!!fp, 'the tick footprint is built', !!fp);
  ok(fp.source === 'tick', 'it is labelled as TICK data', fp.source);
  ok(near(fp.total, 30), 'the total is the sum of the tick sizes', fp.total);

  const hi = fp.rows[fp.rows.length - 1];
  ok(near(hi.ask, 10) && near(hi.bid, 0), 'a print at the ASK is all ask volume', hi);
  const lo = fp.rows[0];
  ok(near(lo.bid, 10) && near(lo.ask, 0), 'a print at the BID is all bid volume', lo);
  /* the spread print is split 50/50 */
  const mid = fp.rows[rowOf(100.45, fp.grid)];
  ok(near(mid.bid, 5) && near(mid.ask, 5), 'a print inside the spread is split evenly', mid);

  /* THESE three prints are deliberately symmetric (10 buy, 10 sell, 10 split), so
     the delta is ZERO. Asserting "positive" was wrong — the honest check is that
     a BUYER-HEAVY set gives a positive delta and this balanced set gives zero. */
  ok(near(fp.delta, 0), 'a symmetric set of prints gives a zero delta', fp.delta);
  const buys = [{ price: 100.95, volume: 30, bid: 100.9, ask: 100.95 }];
  const fpBuy = fromTicks(buys, BAR, 20);
  ok(fpBuy.delta > 0, 'a buyer-heavy set gives a POSITIVE delta', fpBuy.delta);
  const sells = [{ price: 99.05, volume: 30, bid: 99.05, ask: 99.1 }];
  const fpSell = fromTicks(sells, BAR, 20);
  ok(fpSell.delta < 0, 'a seller-heavy set gives a NEGATIVE delta', fpSell.delta);

  /* zero-size ticks carry no information and must not create rows */
  const zero = fromTicks([{ price: 100, volume: 0, bid: 99.9, ask: 100.1 }], BAR, 20);
  ok(zero === null, 'ticks with no size produce no footprint', zero);
  ok(fromTicks([], BAR, 20) === null, 'an empty tick list produces nothing');
  ok(fromTicks(null, BAR, 20) === null, 'a missing tick list produces nothing');

  /* every row's total must be the bid + ask */
  ok(fp.rows.every((r) => near(r.total, r.bid + r.ask)), 'each row totals its bid + ask');
  /* and the POC is the heaviest row */
  const maxTotal = Math.max(...fp.rows.map((r) => r.total));
  ok(near(fp.rows[fp.poc].total, maxTotal), 'the POC is the heaviest row', [fp.poc, maxTotal]);
}

console.log('\n[3] the MODEL is deterministic and LABELLED');
{
  const a = modelled(BAR, 20);
  const b = modelled(BAR, 20);
  ok(!!a, 'a modeled footprint is built', !!a);
  ok(a.source === 'model', 'it is labelled MODEL, not tick', a.source);
  ok(!!a.why && /no ticks/i.test(a.why), 'and it says why', a.why);
  /* deterministic: identical rows, because a footprint that repaints differently
     on every frame is unreadable */
  ok(JSON.stringify(a.rows) === JSON.stringify(b.rows), 'the model is DETERMINISTIC');
  /* the volume must be conserved: a footprint that invents volume is a lie */
  const sum = a.rows.reduce((n, r) => n + r.total, 0);
  ok(near(sum, BAR.volume, 1e-9), 'the rows sum to the bar volume', [sum, BAR.volume]);
  ok(a.rows.every((r) => r.total >= 0 && r.bid >= 0 && r.ask >= 0), 'no negative weight');
  /* the volume must be PEAKED at the close, not spread flat: a triangular model
     and a flat split both conserve the total, so conservation alone cannot tell
     them apart — this is the assertion that can. */
  const peak = a.rows.reduce((bi, r, i, arr) => (r.total > arr[bi].total ? i : bi), 0);
  const closeRow = a.poc;
  ok(Math.abs(peak - closeRow) <= 2, 'the heaviest row is the CLOSE row (a peaked model)', [peak, closeRow]);
  const edge = a.rows[0].total, mid = a.rows[closeRow].total;
  ok(mid > edge * 2, 'the close row carries far more than an EDGE row', [mid, edge]);
  /* a close near the high tilts the bar to the ask side */
  const bull = modelled({ ...BAR, close: 100.95 }, 20);
  ok(bull.delta > 0, 'a close near the high gives a positive delta', bull.delta);
  const bear = modelled({ ...BAR, close: 99.05 }, 20);
  ok(bear.delta < 0, 'a close near the low gives a negative delta', bear.delta);
  /* the tilt is bounded: never more than 95% one side */
  ok(bull.rows.every((r) => r.ask >= r.total * 0.05 - 1e-9), 'the tilt never goes to 100%', bull.delta);
}

console.log('\n[4] build() prefers ticks and always labels the result');
{
  const ticks = [{ price: 100.5, volume: 5, bid: 100.4, ask: 100.5 }];
  const t = build(BAR, ticks, 20);
  ok(t.source === 'tick', 'with ticks it uses them', t.source);
  const m = build(BAR, [], 20);
  ok(m.source === 'model', 'without ticks it models', m.source);
  const stab = summary(m);
  ok(stab.modelled === true, 'the summary reports the model honestly', stab);
  const sTick = summary(t);
  ok(sTick.modelled === false, 'and reports real data as real', sTick);
  /* the imbalance is a percentage of the total, bounded */
  ok(sTick.imbalance >= -100 && sTick.imbalance <= 100, 'the imbalance is a bounded percent', sTick.imbalance);
  ok(summary(null).source === null, 'summarising nothing is safe');
}

console.log('\n[5] a volume-less bar has no footprint to draw');
{
  const noVol = modelled({ ...BAR, volume: 0 }, 20);
  ok(noVol.total === 0, 'a bar with no volume produces an empty total', noVol.total);
  ok(noVol.rows.every((r) => r.total === 0), 'and every row is empty');
  /* it must still be a valid OBJECT (the painter decides not to draw), not null */
  ok(noVol.source === 'model', 'it is still labelled', noVol.source);
}

console.log('\n[6] the module is pure and the defaults are sane');
{
  const src = readFileSync(new URL('../../src/renderer/js/chart/footprint.js', import.meta.url), 'utf8');
  ok(!/\bdocument\./.test(src) && !/\bwindow\./.test(src), 'no DOM in the aggregator');
  ok(DEFAULT_ROWS >= 8 && DEFAULT_ROWS <= MAX_ROWS, 'the default row count is inside the range', DEFAULT_ROWS);
  ok(/source: 'tick'/.test(src) && /source: 'model'/.test(src),
    'both sources are spelled in the code (they are part of the contract)');
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
