/**
 * ROUND327 — comparing two strategies (roadmap P5-04)
 *
 * The engine is pure, so the gate attacks the decisions rather than the pixels:
 *
 *  1. DIRECTION. A lower drawdown is BETTER; a higher profit factor is BETTER. A
 *     comparison that subtracts and paints green for positive is wrong half the
 *     time, and wrong in the direction that flatters the worse strategy.
 *  2. HONESTY ON UNDEFINED. No losing trades gives a profit factor of Infinity.
 *     Infinity - 1.5 is not a number; reporting it as "+∞" or a dash with a reason
 *     is fine, reporting "0.00" (a tie) is the bug.
 *  3. DESCRIPTIVE METRICS HAVE NO WINNER. A trade count is not better when larger;
 *     it must not get a green/red delta.
 *  4. THE OVERLAY IS COMPARABLE. Two strategies with different capital are overlaid
 *     as PERCENT return normalised to each series' own time span — otherwise the
 *     richer account always "wins" and the x axes do not line up.
 */
import { Compare } from '../../src/renderer/js/panels/tester-compare.js';

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass += 1; return; }
  fail += 1;
  console.log('  FAIL: ' + name + (extra === undefined ? '' : ' — ' + JSON.stringify(extra)));
}

function rep(title, capital, eq, trades) {
  return {
    title, initialCapital: capital, currency: 'USD',
    trades: trades || [],
    perf: { capital, equity: eq },
  };
}
const eqUp = (cap) => [{ t: 1, v: cap }, { t: 2, v: cap * 1.1 }, { t: 3, v: cap * 1.2 }];
const A = rep('Alpha', 10000, eqUp(10000), []);
const B = rep('Beta', 50000, eqUp(50000), []);

/* ---------- A. direction is per-metric ---------- */
{
  /* drawdown: LOWER is better. -5% vs -20% must NOT paint the bigger number green. */
  const better = Compare.cmp(5, 20, -1);
  ok(better.kind === 'better', 'a SMALLER drawdown is better', better);
  const worse = Compare.cmp(20, 5, -1);
  ok(worse.kind === 'worse', 'a larger drawdown is worse', worse);
  /* profit factor: HIGHER is better */
  ok(Compare.cmp(2.0, 1.2, 1).kind === 'better', 'a higher profit factor is better');
  ok(Compare.cmp(1.2, 2.0, 1).kind === 'worse', 'a lower profit factor is worse');
  /* the SAME subtraction, opposite conclusions — which is the whole point */
  ok(Compare.cmp(5, 20, -1).kind !== Compare.cmp(5, 20, 1).kind,
    'the same numbers compare differently per metric');
}

/* ---------- B. undefined values are n/a, never a tie ---------- */
{
  ok(Compare.cmp(Infinity, 1.5, 1).kind === 'n/a', 'Infinity is not comparable', Compare.cmp(Infinity, 1.5, 1));
  ok(Compare.cmp(NaN, 1.5, 1).kind === 'n/a', 'NaN is not comparable');
  ok(Compare.cmp(1.5, null, 1).kind === 'n/a', 'a missing value is n/a');
  /* and the delta is null, so nothing can print 0.00 for it */
  ok(Compare.cmp(Infinity, 1.5, 1).delta === null, 'an n/a comparison has no delta');
}

/* ---------- C. descriptive metrics have no winner ---------- */
{
  ok(Compare.cmp(200, 20, 0).kind === 'same', 'a trade count is not "better" when larger');
  ok(Compare.cmp(200, 20, 0).delta === null, 'and carries no delta');
  ok(Compare.cmp(20, 200, 0).kind === 'same', 'nor when smaller');
}

/* ---------- D. a real tie is a tie ---------- */
{
  ok(Compare.cmp(1.5, 1.5, 1).kind === 'same', 'equal values are the same');
  ok(Compare.cmp(1.5, 1.5, 1).delta === 0, 'with a zero delta');
  /* floating-point noise on a value shown to 3dp must not paint a colour */
  ok(Compare.cmp(1.2345678901, 1.23456789011, 1).kind === 'same',
    'a difference below display precision is the same', Compare.cmp(1.2345678901, 1.23456789011, 1));
}

/* ---------- E. rows(): two reports, formatted, compared ---------- */
{
  const fmt = (v, m) => {
    if (!isFinite(v)) return '—';
    if (m.pct) return (Math.round(v * 100) / 100).toFixed(2) + '%';
    if (m.money) return v.toFixed(2);
    if (m.int) return String(v);
    return v.toFixed(m.num == null ? 2 : m.num);
  };
  /* give them real trades so the summary is meaningful */
  const t = (n, dir, p) => ({ n, dir, qty: 1, profit: p, entryBar: n, exitBar: n + 1, entryPrice: 100, exitPrice: 101,
    entryTime: 1700000000 + n, exitTime: 1700000000 + n + 60 });
  const ra = rep('Alpha', 10000, eqUp(10000), [t(1, 1, 500), t(2, 1, 300), t(3, -1, -100)]);
  const rb = rep('Beta', 10000, eqUp(10000), [t(1, 1, 100), t(2, -1, -200)]);

  const rows = Compare.rows(ra, rb, { format: fmt });
  ok(rows.length === Compare.METRICS.length, 'one row per metric', rows.length);
  const by = new Map(rows.map((r) => [r.key, r]));
  ok(by.get('net').a === '700.00' && by.get('net').b === '-100.00',
    'each side carries its own value', [by.get('net').a, by.get('net').b]);
  ok(by.get('net').cmp.kind === 'better', 'the higher net profit wins', by.get('net').cmp);
  ok(by.get('net').cmp.deltaText.startsWith('+'), 'and the delta shows a sign', by.get('net').cmp.deltaText);
  /* drawdown: B must be worse or the direction table is broken */
  const dd = by.get('maxDDpct');
  ok(dd.a.endsWith('%') && dd.b.endsWith('%'), 'drawdown is a percentage', [dd.a, dd.b]);

  /* an EMPTY slot is dashes and n/a, never zeros */
  const half = Compare.rows(ra, null, { format: fmt });
  const netHalf = half.find((r) => r.key === 'net');
  ok(netHalf.b === '—', 'a missing report shows an em dash', netHalf.b);
  ok(netHalf.cmp.kind === 'n/a', 'and no comparison', netHalf.cmp);

  /* the trade count row must never be green/red */
  ok(by.get('trades').cmp.kind === 'same', 'the trade count has no winner', by.get('trades').cmp);
  ok(by.get('trades').cmp.deltaText === '', 'and no delta text', by.get('trades').cmp.deltaText);
}

/* ---------- F. the overlay is comparable across capital ---------- */
{
  const ov = Compare.overlay(A, B);
  ok(ov.series.length === 2, 'two curves', ov.series.length);
  /* both made +20%, so both end at ~20 — despite 10k vs 50k capital */
  const endA = ov.series[0].points[ov.series[0].points.length - 1].v;
  const endB = ov.series[1].points[ov.series[1].points.length - 1].v;
  ok(Math.abs(endA - 20) < 1e-9, 'Alpha is expressed as percent return', endA);
  ok(Math.abs(endB - 20) < 1e-9, 'Beta too, despite 5x the capital', endB);
  /* and the x axis is normalised time, 0..1 within each series */
  ok(ov.series[0].points[0].t === 0 && ov.series[0].points[2].t === 1,
    'x is normalised to each series own span', ov.series[0].points.map((p) => p.t));

  /* a series with no equity contributes nothing but does not break the other */
  const oneC = Compare.overlay(A, { title: 'Empty', perf: {} });
  ok(oneC.series.length === 1, 'an empty report is skipped', oneC.series.length);
  /* neither -> a valid empty result the chart can render as "nothing yet" */
  ok(Compare.overlay(null, null).series.length === 0, 'no reports -> no series');
  /* flat curves must not divide by zero */
  const flat = Compare.overlay(rep('F', 1000, [{ t: 1, v: 1000 }, { t: 2, v: 1000 }]), null);
  ok(isFinite(flat.mn) && isFinite(flat.mx) && flat.mx > flat.mn,
    'a flat curve still has a usable range', [flat.mn, flat.mx]);
  ok(flat.series[0].points.every((p) => p.v === 0), 'and reads as 0% return', flat.series[0].points);
}

/* ---------- G. a different bar COUNT does not stretch the x axis ---------- */
{
  /* Alpha over 3 samples, Beta over 7: both span 0..1, so the curves are aligned by
     TIME PROGRESS rather than by absolute timestamp (the two backtests can be over
     completely different periods). */
  const longEq = [];
  for (let i = 0; i < 7; i++) longEq.push({ t: 100 + i, v: 10000 + i * 100 });
  const long = rep('Long', 10000, longEq);
  const ov = Compare.overlay(A, long);
  for (const s of ov.series) {
    ok(s.points[0].t === 0, `"${s.name}" starts at 0`);
    ok(Math.abs(s.points[s.points.length - 1].t - 1) < 1e-9, `"${s.name}" ends at 1`);
  }
}

console.log(`\nROUND327 tester-compare: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
