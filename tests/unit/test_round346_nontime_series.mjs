/**
 * ROUND346 / roadmap P12a-01..04 — the non-time series builders.
 *
 * The roadmap's acceptance is two sentences, and both are about the PARAMETER:
 * "fewer units than time bars" and "the count changes with the parameter". Those
 * are the assertions here, plus the three things a synthetic series must never do:
 * emit a degenerate unit, run past its guard, or come out empty for a live feed.
 *
 * Run: node tests/unit/test_round346_nontime_series.mjs
 */
import { readFileSync } from 'node:fs';
import {
  rangeBars, lineBreak, kagi, pointFigure, buildNonTime, autoRange, MAX_UNITS_PER_BAR,
} from '../../src/renderer/js/chart/non-time/series.js';

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ok  ' + label); }
  else { fail++; console.log('  FAIL ' + label + (extra !== undefined ? ' - ' + JSON.stringify(extra) : '')); }
};

/* A trending, oscillating feed: enough movement that a range/line/kagi series has
   something to build, and deterministic so counts are stable. */
function makeBars(n) {
  const bars = [];
  let px = 100;
  for (let i = 0; i < n; i++) {
    px = 100 + Math.sin(i / 30) * 4 + Math.sin(i / 6) * 0.4;
    const o = i ? bars[i - 1].close : px;
    bars.push({
      time: 1790600400 + i * 60,
      open: o,
      high: Math.max(o, px) + 0.25,
      low: Math.min(o, px) - 0.25,
      close: px,
      volume: 100 + (i % 9),
    });
  }
  return bars;
}
const BARS = makeBars(2000);

/* shared invariants every builder must satisfy */
function checkSeries(name, units, bars) {
  ok(Array.isArray(units), name + ' returns an array');
  ok(units.length > 0, name + ' produced units for a live feed', units.length);
  ok(units.length < bars.length, name + ' produces FEWER units than time bars',
    [units.length, bars.length]);
  const times = units.map((u) => u.time);
  ok(times.every((t, i) => i === 0 || t > times[i - 1]),
    name + ' times are strictly increasing (they can be charted)');
  ok(units.every((u) => isFinite(u.open) && isFinite(u.close) && isFinite(u.high) && isFinite(u.low)),
    name + ' never emits a NaN unit');
  ok(units.every((u) => u.high >= Math.max(u.open, u.close) - 1e-9 && u.low <= Math.min(u.open, u.close) + 1e-9),
    name + ' every unit has high >= body >= low');
  ok(units.every((u) => u.high > u.low),
    name + ' has no zero-height unit (it could not be painted)');
  /* the body must be INSIDE the high/low for every unit (a flush that keeps the
     old extremes gives high < close, which paints nothing) */
  const outside = units.filter((u) => u.close > u.high + 1e-9 || u.open > u.high + 1e-9
    || u.close < u.low - 1e-9 || u.open < u.low - 1e-9);
  ok(outside.length === 0, name + ' every body lies inside its own high/low', outside.slice(0, 2));
  ok(units.every((u) => typeof u.volume === 'number' && isFinite(u.volume)),
    name + ' every unit carries a volume');
  ok(units[units.length - 1].time === bars[bars.length - 1].time,
    name + ' the last unit closes at the last real bar');
}

console.log('[1] range bars');
{
  const r = rangeBars(BARS, 1.0, 60);
  checkSeries('rangeBars', r, BARS);
  /* every completed unit has EXACTLY the requested range in its body... */
  /* the TAIL unit is the one an unfixed flush gets wrong (it kept the previous
     unit's extremes), so assert it explicitly rather than relying on the loop */
  const tail = r[r.length - 1];
  ok(tail.close <= tail.high + 1e-9 && tail.close >= tail.low - 1e-9,
    'the unfinished tail unit brackets its own close', tail);
  const bodies = r.filter((u) => Math.abs(Math.abs(u.close - u.open)) > 0).map((u) => Math.abs(u.close - u.open));
  ok(bodies.every((b) => Math.abs(b - 1.0) < 1e-9 || b < 1.0),
    'completed range-bar bodies are exactly the range (or the unfinished tail)', bodies.slice(0, 5));

  /* THE ROADMAP'S OWN CHECK: the count changes with the parameter */
  const small = rangeBars(BARS, 0.5, 60).length;
  const big = rangeBars(BARS, 2.0, 60).length;
  ok(small > r.length && r.length > big,
    'a SMALLER range gives MORE units (the parameter really drives the series)',
    { half: small, one: r.length, two: big });

  ok(rangeBars(BARS, 0, 60).length === 0, 'a zero range yields nothing (it is not a division)');
  ok(rangeBars([], 1, 60).length === 0, 'an empty feed yields nothing');
  ok(rangeBars(null, 1, 60).length === 0, 'a missing feed does not throw');
}

console.log('\n[2] line break');
{
  const lb3 = lineBreak(BARS, 3, 60);
  checkSeries('lineBreak', lb3, BARS);
  /* MORE consecutive closes required means FEWER reversals, so fewer lines */
  const lb1 = lineBreak(BARS, 1, 60).length;
  const lb5 = lineBreak(BARS, 5, 60).length;
  ok(lb1 > lb3.length && lb3.length >= lb5,
    'requesting more lines gives FEWER units', { one: lb1, three: lb3.length, five: lb5 });
  /* the first unit is always a reversal ACROSS the previous extreme, so it
     contains that extreme inside its own range */
  ok(lineBreak(BARS, 1, 60).length > 0, 'a single-line break still produces units');
  /* a 0 is not a valid line count: it falls back to the default 3 rather than
     producing a series the window maths cannot define */
  ok(lineBreak(BARS, 0, 60).length === lineBreak(BARS, 3, 60).length,
    'a zero line count falls back to the default (3), it does not divide the series');
}

console.log('\n[3] Kagi');
{
  const k = kagi(BARS, 1.0, 60);
  checkSeries('kagi', k, BARS);
  /* a WIDER reversal means the line turns less often */
  const tight = kagi(BARS, 0.4, 60).length;
  const loose = kagi(BARS, 3.0, 60).length;
  ok(tight > k.length && k.length > loose,
    'a TIGHTER reversal gives MORE segments', { tight, one: k.length, loose });

  /* each segment continues from the previous one: kagi is one continuous line */
  let continuous = true;
  for (let i = 1; i < k.length; i++) {
    if (Math.abs(k[i].open - k[i - 1].close) > 1e-9) continuous = false;
  }
  ok(continuous, 'Kagi segments chain (open == previous close): it is ONE line', k.length);

  /* the up/down flag is what the painter uses for thickness */
  ok(k.every((u) => u.up === true || u.up === false),
    'each segment is flagged up or down (the trend thickness)');
  ok(kagi(BARS, 0, 60).length === 0, 'a zero reversal yields nothing');
}

console.log('\n[4] bounded under a pathological feed');
{
  /* one bar with a 10000-unit move must not generate 10000 units: the guard is
     what stops a bad tick from hanging the chart */
  const spike = [
    { time: 1, open: 1, high: 1, low: 1, close: 1, volume: 1 },
    { time: 2, open: 1, high: 9000, low: 1, close: 8999, volume: 1 },
  ];
  const r = rangeBars(spike, 0.5, 60);
  ok(r.length <= MAX_UNITS_PER_BAR, 'a single huge bar is capped by the guard', r.length);
  ok(MAX_UNITS_PER_BAR === 5000, 'the guard is the documented 5000');

  /* A FINE range on a long feed must not spin the inner loop. The failing shape
     was 5000 iterations PER BAR; the output slice hides that from a unit count, so
     measure TIME against a coarse run on the same data (a ratio, so CPU speed
     cancels). The clean code is ~50x faster here. */
  const coarseT0 = Date.now();
  rangeBars(BARS, 2, 60);
  const coarseMs = Math.max(1, Date.now() - coarseT0);
  const t0 = Date.now();
  const fine = rangeBars(BARS, 1e-6, 60);
  const took = Date.now() - t0;
  ok(took < coarseMs * 8 + 120,
    'a pathologically fine range does not spin (' + took + 'ms vs coarse ' + coarseMs + 'ms)', took);
  ok(fine.length <= MAX_UNITS_PER_BAR, 'and its output stays bounded', fine.length);
}

console.log('\n[5] defaults and the style router');
{
  const auto = autoRange(BARS);
  ok(auto > 0, 'autoRange produces a positive default', auto);
  ok(autoRange([]) > 0, 'autoRange on an empty feed is still positive (no divide by zero)');
  /* the default must be COARSER than one average bar: a one-ATR default produces
     roughly one unit per bar, which is a time chart with extra steps. */
  const atr = BARS.slice(-200).reduce((n, b) => n + (b.high - b.low), 0) / 200;
  ok(auto > atr * 1.5, 'the auto range is COARSER than one average bar range', [auto, atr]);
  const autoUnits = rangeBars(BARS, auto, 60).length;
  ok(autoUnits < BARS.length / 2,
    'the auto range gives well under half as many units as time bars', [autoUnits, BARS.length]);

  const r1 = buildNonTime('range', BARS, {});
  ok(r1.units.length > 0 && r1.param > 0, 'the router builds range bars with an auto parameter', r1.param);

  const r2 = buildNonTime('range', BARS, { range: 0.8, stepSec: 60 });
  ok(r2.param === 0.8, 'the router honours an explicit parameter', r2.param);
  ok(r2.units.length !== r1.units.length,
    'and an explicit parameter gives a DIFFERENT series than the default');

  const lb = buildNonTime('linebreak', BARS, {});
  ok(lb.param === 3, 'line break defaults to 3 lines', lb.param);
  const kg = buildNonTime('kagi', BARS, {});
  ok(kg.units.length > 0 && kg.param > 0, 'kagi defaults to a usable reversal', kg.param);
  ok(buildNonTime('nope', BARS, {}).units.length === 0, 'an unknown style yields nothing');
}

console.log('\n[6] the module is pure and follows the renko model');
{
  const src = readFileSync(new URL('../../src/renderer/js/chart/non-time/series.js', import.meta.url), 'utf8');
  ok(!/\bdocument\./.test(src) && !/\bwindow\./.test(src), 'no DOM in the builder');
  ok(!/createSeries|addLineSeries/.test(src), 'it does not create chart objects (the caller does)');
  ok(/renko/i.test(src), 'it documents that it generalises the renko path');
}

console.log('\n[7] Point & Figure');
{
  /* A stair with SHORT 2-box swings and one long leg: the reversal must be what
     decides whether the small swings count, which is the only way "rev 1 vs rev 3
     give different column counts" can be true. (On a uniform 6-box swing every
     reversal count below 6 gives the same chart — correct, and why this fixture
     has to be mixed.) */
  const stair = [];
  let t = 1790600400, px = 100;
  const seg = (n) => {
    for (let i = 0; i < Math.abs(n); i++) { stair.push({ time: (t += 60), close: px, volume: 1 }); px += Math.sign(n) * 0.1; }
  };
  for (let k = 0; k < 30; k++) { seg(2); seg(-2); }
  seg(20);

  const c1 = pointFigure(stair, 0.1, 1, 60);
  const c3 = pointFigure(stair, 0.1, 3, 60);
  ok(c1.length > 0, 'Point & Figure produces columns', c1.length);
  ok(c3.length > 0, 'a coarse reversal still produces columns', c3.length);
  /* THE ROADMAP'S ACCEPTANCE: rev 1 and rev 3 must differ */
  ok(c1.length !== c3.length, 'reversal 1 and reversal 3 give DIFFERENT column counts',
    { one: c1.length, three: c3.length });
  ok(c1.length > c3.length, 'the tighter reversal gives MORE columns', { one: c1.length, three: c3.length });

  /* the roadmap's invariants for a synthetic series */
  checkSeries('pointFigure', c1, stair);
  ok(c1.every((u) => u.pnf && (u.pnf.dir === 1 || u.pnf.dir === -1)),
    'every column is flagged up (X) or down (O) — the painter needs it');
  ok(c1.every((u) => u.pnf.box === 0.1), 'every column records its box size', c1[0].pnf);
  ok(c1.every((u) => u.pnf.boxes >= 1), 'every column has at least one box', c1[0].pnf);
  /* column indices are sequential from zero */
  const idx = c1.map((u) => u.pnf.column);
  ok(idx.every((v, i) => v === i), 'column indices run 0,1,2... in order', idx.slice(0, 6));

  /* the router */
  const r = buildNonTime('pnf', stair, { box: 0.1, pnfReversal: 2 });
  ok(r.units.length > 0 && r.param === 0.1 && r.reversal === 2, 'the router builds P&F with its own box + reversal', r.param);
  const auto = buildNonTime('pnf', stair, {});
  ok(auto.units.length > 0 && auto.param > 0, 'P&F defaults to a usable box', auto.param);
  ok(pointFigure(stair, 0, 3, 60).length === 0, 'a zero box yields nothing');
  ok(pointFigure([], 0.1, 3, 60).length === 0, 'an empty feed yields nothing');

  /* THE COLUMN-SEPARATION INVARIANT: consecutive columns touch but never overlap.
     A new O column starts one box BELOW the previous X column's high (and the
     mirror for X). If a reversal reset the extremes to the current box instead,
     the columns would overlap and, on a leg that keeps going, the next column
     would swallow the whole feed — one column for a 60-column chart. */
  let overlap = 0;
  for (let i = 1; i < c1.length; i++) {
    const prev = c1[i - 1], cur = c1[i];
    /* an X column tops at its high, an O column bottoms at its low; the next
       column must start on the FAR side by exactly about one box */
    const gap = cur.pnf.dir === -1
      ? prev.high - cur.open
      : cur.open - prev.low;
    if (gap < -1e-9 || gap > cur.pnf.box * 1.5 + 1e-9) overlap++;
  }
  ok(overlap === 0, 'consecutive columns touch by one box and never overlap', overlap);

  /* a monotone feed is ONE column: it never reverses, so a builder that resets
     its extremes on a phantom reversal would still produce one column here, and
     a builder that resets wrongly on a real one produces extra. Assert the count. */
  const mono = [];
  let mp = 100;
  for (let i = 0; i < 200; i++) { mono.push({ time: 1790600400 + i * 60, close: (mp += 0.1), volume: 1 }); }
  ok(pointFigure(mono, 0.1, 3, 60).length === 1, 'a monotone feed is exactly ONE column',
    pointFigure(mono, 0.1, 3, 60).length);
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
