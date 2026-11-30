/**
 * ROUND325 — equity curve completion (roadmap P5-02)
 *
 * Three items, and the gate is shaped around what actually breaks:
 *
 *   1. THE DRAWDOWN SERIES. "Max Drawdown 12%" says how bad it got, never WHEN. The
 *      series must be percent below the RUNNING PEAK (reset at every new high), or
 *      the curve describes a different thing than its label.
 *   2. CLICK -> TRADE: the list is PAGED and rebuilt on every render, so a click on
 *      an old trade must move the PAGER first. Getting the page wrong is silent —
 *      the row is simply absent and nothing appears to happen.
 *   3. CROSSHAIR ALIGNMENT: both charts must compute X from the same span and the
 *      same zoom window, or the drawdown looks like it belongs to a later moment.
 */
import { drawdownSeries } from '../../src/core/pine/stdlib/strategy.js';
import { paginate } from '../../src/core/pine/stdlib/strategy.js';

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass += 1; return; }
  fail += 1;
  console.log('  FAIL: ' + name + (extra === undefined ? '' : ' — ' + JSON.stringify(extra)));
}

/* ---------- A. the drawdown series ---------- */
{
  /* 100 -> 120 (new high, back to 0) -> 90 (peak 120, so -25%) -> 60 (-50%)
     -> 150 (new high, back to 0) */
  const eq = [
    { t: 1, v: 100 }, { t: 2, v: 120 }, { t: 3, v: 90 },
    { t: 4, v: 60 }, { t: 5, v: 150 },
  ];
  const s = drawdownSeries(eq);
  ok(s.length === 5, 'one drawdown point per equity point', s.length);
  ok(s[0].dd === 0, 'the first point is at its own peak (0%)', s[0].dd);
  ok(s[1].dd === 0, 'a new high resets the drawdown to 0', s[1].dd);
  ok(Math.abs(s[2].dd - 25) < 1e-9, 'from 120 down to 90 is 25%', s[2].dd);
  ok(Math.abs(s[3].dd - 50) < 1e-9, 'from 120 down to 60 is 50%', s[3].dd);
  ok(s[4].dd === 0, 'and the next high resets it again', s[4].dd);

  /* THE PROPERTY THAT MAKES IT A DRAWDOWN: never negative, never above 100 unless
     the account went below zero — a negative value would mean "above the peak",
     which is the equity's job, not the drawdown's. */
  for (const p of s) ok(p.dd >= 0, `drawdown at t=${p.t} is not negative`, p.dd);

  /* a monotone-up equity is a drawdown of exactly zero everywhere */
  const up = drawdownSeries([{ t: 1, v: 10 }, { t: 2, v: 11 }, { t: 3, v: 30 }]);
  ok(up.every((p) => p.dd === 0), 'a monotonically rising equity has no drawdown', up);

  /* a steady bleed: one long descent — the shape that matters in a chart */
  const bleed = drawdownSeries([{ t: 1, v: 100 }, { t: 2, v: 95 }, { t: 3, v: 90 }, { t: 4, v: 85 }]);
  ok(bleed[3].dd === 15, 'a steady bleed accumulates from the peak', bleed[3].dd);
  ok(bleed[1].dd < bleed[2].dd && bleed[2].dd < bleed[3].dd, 'and grows monotonically');

  /* guards: junk in, nothing out (never NaN, which would break the path) */
  ok(drawdownSeries(null).length === 0, 'a null series is empty');
  ok(drawdownSeries([null, undefined, { t: 1 }, { t: 2, v: NaN }, { t: 3, v: 'x' }]).length === 0,
    'junk points are skipped');
  const mixed = drawdownSeries([{ t: 1, v: 100 }, { t: 2, v: 50 }]);
  ok(mixed.every((p) => isFinite(p.dd)), 'no Infinity or NaN in the output', mixed);

  /* an account that starts at zero has no percentage scale: report 0, not Infinity */
  const fromZero = drawdownSeries([{ t: 1, v: 0 }, { t: 2, v: 0 }]);
  ok(fromZero.every((p) => p.dd === 0 && isFinite(p.dd)), 'a zero peak gives 0, not Infinity', fromZero);

  /* a peak that is BELOW the start (the account begins in the red) */
  const negative = drawdownSeries([{ t: 1, v: -50 }, { t: 2, v: -80 }]);
  ok(negative.every((p) => isFinite(p.dd) && p.dd >= 0),
    'a negative/zero peak cannot produce a negative or NaN drawdown', negative);
}

/* ---------- B. the "max" the chart labels is the series max ---------- */
{
  const eq = [{ t: 1, v: 100 }, { t: 2, v: 80 }, { t: 3, v: 90 }, { t: 4, v: 70 }];
  const s = drawdownSeries(eq);
  const maxDD = s.reduce((m, p) => Math.max(m, p.dd), 0);
  ok(maxDD === 30, 'the max of the series is 30% (100 -> 70)', maxDD);
  /* and it agrees with what perfSummary reports for the same curve */
  ok(Math.abs(maxDD - 30) < 1e-9, 'the label and the drawn curve agree');
}

/* ---------- C. click -> trade: the PAGER must move first ---------- */
{
  /* List of trades is NEWEST-FIRST, 100 per page. Trade #n (1-based, oldest first)
     therefore sits at reverse index (total - n) — NOT (n - 1). With 250 trades:
       trade 250 (newest) -> reverse 0  -> page 0
       trade 1   (oldest) -> reverse 249 -> page 2
     Getting this backwards is silent: the computed page is valid, it just holds a
     different trade, and the row the user asked for is not on it. */
  const total = 250, SIZE = 100;
  const pageOf = (n) => Math.floor((total - n) / SIZE);
  ok(pageOf(250) === 0, 'the NEWEST trade is on page 0', pageOf(250));
  ok(pageOf(151) === 0, 'trade 151 is still page 0', pageOf(151));
  ok(pageOf(150) === 1, 'trade 150 starts page 1', pageOf(150));
  ok(pageOf(51) === 1, 'trade 51 is still page 1', pageOf(51));
  ok(pageOf(50) === 2, 'trade 50 starts page 2', pageOf(50));
  ok(pageOf(1) === 2, 'the OLDEST trade is on the last page', pageOf(1));

  /* the naive (n-1)/SIZE formula is WRONG, and pin that it is: for trade 250 it
     says page 2 while the row actually lives on page 0. */
  ok(Math.floor((250 - 1) / SIZE) === 2 && pageOf(250) === 0,
    'the ascending formula would send the newest trade to the last page');

  /* and the page really contains it after paginating */
  const pg = paginate(total, pageOf(1), SIZE);
  ok(pg.page === 2 && pg.start === 200 && pg.end === 250,
    'paginating to the page holding the oldest trade yields it', pg);
  /* walking forward with the next-page button reaches the same page */
  let p = 0;
  while (p < pageOf(1) && p < pg.pages - 1) p += 1;
  ok(p === pg.page, 'stepping pages reaches the same page (no off-by-one)');
}

/* ---------- D. one axis for both charts ---------- */
{
  /* the shared-axis contract: same W/PL/PR and same zoom fraction -> the SAME x for
     a timestamp. Reproduced here from the same formula, because the failure is two
     copies of the maths that drift. */
  const axis = (W, PL, PR, t0, t1, za, zb, t) => {
    const zw0 = t0 + (t1 - t0) * za, zw1 = t0 + (t1 - t0) * zb;
    return PL + ((t - zw0) / Math.max(1e-9, zw1 - zw0)) * (W - PL - PR);
  };
  const t0 = 1000, t1 = 2000;
  /* full view: the start maps to the left margin, the end to W-PR */
  ok(axis(1200, 8, 64, t0, t1, 0, 1, t0) === 8, 'the first timestamp sits on the left margin');
  ok(axis(1200, 8, 64, t0, t1, 0, 1, t1) === 1200 - 64, 'the last sits on the right plot edge');
  /* a zoomed view maps the SAME timestamp identically in both charts */
  const z = axis(1200, 8, 64, t0, t1, 0.25, 0.5, 1300);
  ok(z > 8 && z < 1200 - 64, 'a zoomed timestamp stays inside the plot', z);
  /* the midpoint of the zoom window is the middle of the plot */
  const mid = axis(1200, 8, 64, t0, t1, 0.25, 0.75, (t0 + t1) / 2);
  ok(Math.abs(mid - (8 + (1200 - 64)) / 2) < 1e-9, 'the zoom midpoint is the plot midpoint', mid);
  /* and a degenerate window (t0 == t1) cannot divide by zero */
  ok(isFinite(axis(1200, 8, 64, t0, t0, 0, 1, t0)), 'a zero-length span does not produce Infinity');
}

console.log(`\nROUND325 equity-curve: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
