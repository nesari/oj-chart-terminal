/**
 * test_round360_watchlist_spark.mjs — watchlist sparkline + the removed Ext
 * column (roadmap P1-03).
 *
 * The sparkline is a geometry problem with two ways to be wrong that a
 * screenshot cannot catch: the Y axis can be inverted (a rising series drawn
 * as falling) and a flat series can divide by zero. Both are pinned here on
 * the pure module the panel paints from.
 *
 * The Extended Hours removal is pinned as a NEGATIVE contract: the column must
 * not come back without a feed. A future provider that streams pre/post
 * sessions will have to delete these checks deliberately — which is the point.
 *
 * Run: node tests/unit/test_round360_watchlist_spark.mjs
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const src = (p) => readFileSync(join(here, '..', '..', 'src', 'renderer', 'js', 'panels', p), 'utf8');
const css = () => readFileSync(join(here, '..', '..', 'src', 'renderer', 'css', 'panels.css'), 'utf8');

const { sparkCloses, sparkColor, sparkGeometry, SPARK_BARS, SPARK_W, SPARK_H, SPARK_UP, SPARK_DOWN } =
  await import('../../src/renderer/js/panels/watchlist-spark.js');

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ok ' + label); }
  else { fail++; console.log('  FAIL: ' + label + (extra === undefined ? '' : ' — ' + extra)); }
};

/* ---------- A. the series the column asks for ---------- */
{
  ok(SPARK_BARS === 30, 'the spark covers 30 sessions', SPARK_BARS);
  const oneTo40 = Array.from({ length: 40 }, (_, i) => i + 1);
  const tail = sparkCloses(oneTo40);
  ok(tail.length === 30, 'a longer history is trimmed to the LAST 30', tail.length);
  ok(tail[0] === 11 && tail[29] === 40, 'the trim keeps the most recent values', `${tail[0]}..${tail[29]}`);
  ok(sparkCloses([1, null, 2, NaN, 3, undefined, 4]).length === 4,
    'nulls/NaN are dropped instead of becoming a zero-price point');
  ok(sparkCloses(null).length === 0 && sparkCloses('x').length === 0,
    'a missing series is empty, not a throw');
  ok(sparkCloses([1, 2, 3], 0).length === 3, 'n=0 means "all of them"');
}

/* ---------- B. direction colour ---------- */
{
  ok(sparkColor([1, 2, 3]) === SPARK_UP, 'rising closes are green');
  ok(sparkColor([3, 2, 1]) === SPARK_DOWN, 'falling closes are red');
  ok(sparkColor([2, 2, 2]) === SPARK_UP, 'a flat series reads as unchanged (up colour, not red)');
  ok(sparkColor([5]) === SPARK_UP, 'a single value cannot be a down move');
  ok(SPARK_UP !== SPARK_DOWN, 'the two colours differ');
}

/* ---------- C. geometry ---------- */
{
  ok(sparkGeometry([]) === null && sparkGeometry([42]) === null,
    'fewer than two closes -> null (the cell shows a dash)');

  const g = sparkGeometry([10, 20, 30]);
  ok(g && g.pts.length === 3, 'one point per session');
  ok(g.pts[0].x === 0.5 && Math.abs(g.pts[2].x - (SPARK_W - 0.5)) < 1e-9,
    'points sit on the first and last PIXEL CENTRES (no clipped endpoint)', g.pts.map((p) => p.x));
  const dx1 = g.pts[1].x - g.pts[0].x, dx2 = g.pts[2].x - g.pts[1].x;
  ok(Math.abs(dx1 - dx2) < 1e-9, 'x spacing is even', [dx1, dx2]);

  /* the ONE thing a screenshot cannot prove at unit level: y is inverted */
  ok(g.pts[0].y > g.pts[2].y,
    'the highest close is drawn at the TOP (y is inverted)', g.pts.map((p) => p.y));
  ok(Math.abs(g.pts[2].y - 1) < 1e-9, 'the max sits on the 1px top padding', g.pts[2].y);
  ok(Math.abs(g.pts[0].y - (SPARK_H - 1)) < 1e-9, 'the min sits on the bottom padding', g.pts[0].y);
  ok(g.pts.every((p) => p.y >= 0 && p.y <= SPARK_H), 'no point leaves the canvas');

  const down = sparkGeometry([30, 20, 10]);
  ok(down.pts[0].y < down.pts[2].y, 'a falling series is drawn falling (not mirrored)');

  const flat = sparkGeometry([7, 7, 7, 7]);
  ok(flat && flat.pts.every((p) => Math.abs(p.y - SPARK_H / 2) < 1e-9),
    'a flat series is ONE horizontal line through the middle (no divide-by-zero)',
    flat && flat.pts.map((p) => p.y));
  ok(flat.color === SPARK_UP, 'and it uses the neutral/up colour');

  const withGaps = sparkGeometry([1, null, 2, NaN, 3]);
  ok(withGaps && withGaps.pts.length === 3, 'gaps do not create a point at zero', withGaps && withGaps.pts.length);
}

/* ---------- D. the panel really uses it ---------- */
{
  const wl = src('watchlist.js');
  ok(/from '\.\/watchlist-spark\.js'/.test(wl), 'the panel imports the spark module');
  ok(/colRow\('spark', 'Spark'\)/.test(wl), 'the Customize-columns menu offers Spark');
  ok(/if \(V\.spark\) c\.push\('spark'\)/.test(wl), 'the column list includes spark only when enabled');
  ok(/if \(V\.vol\) c\.push\('vol'\);\s*\n\s*if \(V\.spark\) c\.push\('spark'\)/.test(wl),
    'spark sits directly after Volume (TV column order)');
  ok(/spark: false/.test(wl), 'the column is OFF by default (opt-in, like Volume)');
  ok(/App\.feed\.bars\(sym, 'D1', 31\)/.test(wl),
    'one D1 request per symbol fetches the 30 closes + prev close + day volume');
  ok(/\.slice\(-30\)/.test(wl) && /closes/.test(wl), 'the ref keeps the 30 closes for the paint');
  ok(/drawSpark\(row\.querySelector\('\.wl-c-spark'\), sym\)/.test(wl),
    'each table row paints its own spark cell');
  ok(/SPARK_W \* dpr/.test(wl) && /ctx\.scale\(dpr, dpr\)/.test(wl),
    'the canvas is DPR-scaled (crisp on the 2x panels this app targets)');
  ok(/if \(!g\) \{ cell\.textContent = '\\u2014'; return; \}/.test(wl),
    'no data leaves a dash, never a fabricated line');
}

/* ---------- E. Extended Hours is GONE, with the feed reason recorded ---------- */
{
  const wl = src('watchlist.js');
  ok(!/'ext'/.test(wl), "no 'ext' column survives in the panel");
  ok(!/Extended Hours'\)/.test(wl) && !/colRow\('ext'/.test(wl),
    'the menu no longer offers Extended Hours');
  ok(!/wl-c-ext/.test(wl) && !/wl-c-ext/.test(css()),
    'no Ext cell or CSS rule remains (no dead column)');
  ok(/Extended Hours was REMOVED/.test(wl) && /MT5 streams the broker's quote sessions only/.test(wl),
    'the removal is documented in the module: neither feed can fill it');
  ok(/\.wl-spark \{ display: block; width: 60px; height: 16px; \}/.test(css()),
    'the spark canvas has a fixed 60x16 box');
}

console.log(`\nROUND360 watchlist spark: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
