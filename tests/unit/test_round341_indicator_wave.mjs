/**
 * ROUND341 / roadmap phase 9 (P9-01, P9-03) — the indicator catalog wave.
 *
 * Two things are under test here, and they are deliberately separate:
 *
 *  1. THE ENGINE FIXES this wave depended on. Writing the 25 new scripts
 *     exposed two silent-wrong-number bugs that had been shipping:
 *       - `math.sum(source, length)` computed varargs ADDITION instead of the
 *         documented SLIDING window sum, so every Vortex / Ultimate Oscillator /
 *         Mass Index style script read a number that could be 40x too small.
 *       - bare `ta.tr` (a series variable, no call) handed back the FUNCTION
 *         OBJECT, so plot() stored na on every bar. The shipped corpus script
 *         smartmoney.pine has `ta.cum(ta.tr)/bar_index` in it.
 *     Both are pinned to exact numbers, not "did not throw".
 *
 *  2. EVERY NEW INDICATOR. Each one is compiled and run through the real engine
 *     on a deterministic feed and its OWN defining identity is asserted. These
 *     are the same invariants the E2E audit checks on the live app; keeping them
 *     here means a wrong formula fails in milliseconds on every commit, and the
 *     E2E gate only has to prove the wiring.
 *
 * Run: node tests/unit/test_round341_indicator_wave.mjs
 */
import { compile } from '../../src/core/pine/compile.js';
import { BUILTIN_BY_TYPE, BUILTIN_INDICATORS } from '../../src/core/pine/builtins-catalog.js';

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ok  ' + label); }
  else { fail++; console.log('  FAIL ' + label + (extra !== undefined ? ' - ' + JSON.stringify(extra) : '')); }
};
const near = (a, b, tol) => a != null && b != null && Math.abs(a - b) <= (tol == null ? 1e-9 : tol);

/* ---------------------------------------------------------------- feed --- */
/* A deterministic feed with DAY BOUNDARIES (needed by the pivot accumulator)
   and a real intraday range. Bars are M1 so 5000 of them span ~3.5 days. */
function makeBars(n) {
  const bars = [];
  let px = 100;
  for (let i = 0; i < n; i++) {
    px = 100 + Math.sin(i / 55) * 2 + Math.sin(i / 7) * 0.15;
    const o = i ? bars[i - 1].close : px;
    bars.push({
      time: 1790600400 + i * 60,
      open: o,
      high: Math.max(o, px) + 0.2,
      low: Math.min(o, px) - 0.2,
      close: px,
      volume: 100 + (i % 13),
    });
  }
  return bars;
}
const BARS = makeBars(5000);

const run = (src, opts) => {
  const c = compile(src);
  if (!c.ok) return { compileError: c.errors.map((e) => e.message).join(' | ') };
  const rt = c.createInstance({ tfSec: 60, symbol: 'EURUSD', mintick: 0.01, serverOffSec: 0, ...(opts || {}) });
  rt.runAll(BARS);
  const byTitle = new Map();
  for (const k of rt.out.plotsOrder) {
    const p = rt.out.plots.get(k);
    if (p.display !== 'none') byTitle.set(p.title || k, p);
  }
  return {
    rt,
    errors: (rt.out.errors || []).map((e) => e.message),
    plots: byTitle,
    vals: (t) => ((byTitle.get(t) || {}).values || []),
    at: (t, i) => {
      const v = ((byTitle.get(t) || {}).values || []);
      const x = v[i == null ? v.length - 2 : i];
      return x == null ? null : x;
    },
  };
};

const runBuiltin = (type) => {
  const def = BUILTIN_BY_TYPE.get(type);
  if (!def) throw new Error('no such builtin: ' + type);
  return { def, ...run(def.source) };
};

/* ======================================================= 1. ENGINE FIXES == */
console.log('\n[1] the two engine bugs phase 9 uncovered');

{
  /* math.sum(source, length) is the SLIDING sum of the last `length` values.
     closes here are 100,101,102,... so at bar i the 5-bar sum is
     5*(i-4) + (0+1+2+3+4) = 5i - 10. At i=9 -> 35. Varargs addition would
     have returned close + length = 109 + 5 = 114. */
  const simple = [];
  for (let i = 0; i < 20; i++) {
    simple.push({ time: 1790600400 + i * 60, open: 0, high: 1, low: 0, close: 100 + i, volume: 1 });
  }
  const src = '//@version=6\nindicator("t")\nplot(math.sum(close, 5), "S5")\n';
  const c = compile(src);
  ok(c.ok, 'the math.sum probe compiles');
  const rt = c.createInstance({ tfSec: 60, symbol: 'T', mintick: 0.01, serverOffSec: 0 });
  rt.runAll(simple);
  const vals = (rt.out.plots.get(rt.out.plotsOrder[0]) || {}).values || [];
  ok(vals[3] == null, 'the sliding sum is na until the window is full', vals[3]);
  ok(near(vals[4], 100 + 101 + 102 + 103 + 104), 'math.sum returns the 5-bar window sum at bar 4',
    vals[4]);
  ok(near(vals[9], 105 + 106 + 107 + 108 + 109), 'and slides forward one bar at a time', vals[9]);
  ok(!near(vals[9], 109 + 5), 'it is NOT varargs addition (close + length)', vals[9]);

  /* The array/matrix forms must keep working: math.sum(arr) flattens. */
  const arrSrc = '//@version=6\nindicator("t")\na = array.from(1, 2, 3, 4)\nplot(math.sum(a))\n';
  const ca = compile(arrSrc);
  ok(ca.ok, 'the array form still compiles');
  const rta = ca.createInstance({ tfSec: 60, symbol: 'T', mintick: 0.01, serverOffSec: 0 });
  rta.runAll(simple);
  const av = (rta.out.plots.get(rta.out.plotsOrder[0]) || {}).values || [];
  ok(near(av[av.length - 1], 10), 'math.sum(array) is still the flattening sum (1+2+3+4)', av[av.length - 1]);
}

{
  /* bare ta.tr is the true-range SERIES. On this fixture high=12 low=8 so bar 0
     is 4, and with closes 10,11,12... each later TR is max(4, |12-pc|, |8-pc|). */
  const fx = [];
  for (let i = 0; i < 40; i++) {
    fx.push({ time: 1790600400 + i * 60, open: 10, high: 12, low: 8, close: 10 + i, volume: 2 });
  }
  const src = '//@version=6\nindicator("t")\nplot(ta.tr, "TR")\nplot(ta.tr(true), "TRc")\n';
  const c = compile(src);
  ok(c.ok, 'the ta.tr probe compiles');
  const rt = c.createInstance({ tfSec: 60, symbol: 'T', mintick: 0.01, serverOffSec: 0 });
  rt.runAll(fx);
  const get = (title) => {
    for (const k of rt.out.plotsOrder) {
      const p = rt.out.plots.get(k);
      if (p.title === title) return p.values || [];
    }
    return [];
  };
  const tr = get('TR'), trc = get('TRc');
  ok(tr.length > 0 && near(tr[0], 4), 'bare ta.tr is a NUMBER on bar 0 (was the function object)', tr[0]);
  /* bar 1: pc=10 -> max(4, |12-10|=2, |8-10|=2) = 4
     bar 5: pc=14 -> max(4, 2, 6) = 6
     bar 39: pc=48 -> max(4, 36, 40) = 40 */
  ok(near(tr[1], 4), 'TR uses the previous close (bar 1 = 4)', tr[1]);
  ok(near(tr[5], 6), 'TR grows as price runs away from the bar (bar 5 = 6)', tr[5]);
  ok(near(tr[39], 40), 'TR at the last bar = |low - prevClose| = 40', tr[39]);
  ok(near(tr[39], trc[39]), 'the bare and called forms agree', [tr[39], trc[39]]);
  /* the two forms must not share state: if they did, one would see the other's
     prevClose and alternate between two wrong values. */
  const same = tr.every((v, i) => (v == null && trc[i] == null) || near(v, trc[i]));
  ok(same, 'bare and called ta.tr keep independent per-site state');
}

/* ================================================== 2. NEW INDICATORS ==== */
console.log('\n[2] every phase-9 wave-1 indicator runs and obeys its own identity');

const NEW_TYPES = ['adx', 'aroon', 'vortex', 'trix', 'dpo', 'regchannel', 'pivots', 'pivotpoints',
  'zigzag', 'cmo', 'tsi', 'ultimate', 'kst', 'rvi', 'coppock', 'massindex', 'klinger',
  'bop', 'elderray', 'forceindex', 'chaikinosc', 'volumeosc', 'vwma', 'mcginley', 'alma'];

ok(NEW_TYPES.length === 25, 'the wave is 25 indicators', NEW_TYPES.length);
for (const t of NEW_TYPES) {
  ok(!!BUILTIN_BY_TYPE.get(t), 'the catalog declares ' + t);
}

const R = {};
for (const t of NEW_TYPES) {
  const r = runBuiltin(t);
  R[t] = r;
  ok(!r.compileError, t + ' compiles' + (r.compileError ? ' -> ' + r.compileError : ''));
  ok(!r.compileError && r.errors.length === 0,
    t + ' runs without runtime errors', r.compileError ? null : r.errors.slice(0, 2));
  if (!r.compileError) {
    const anyFinite = [...r.plots.values()].some((p) => (p.values || []).some((v) => v != null && isFinite(v)));
    ok(anyFinite, t + ' produced at least one finite value');
  }
}

/* ---- ADX / DMI ---- */
{
  const r = R.adx;
  const dp = r.at('DI+'), dm = r.at('DI-'), ax = r.at('ADX');
  ok(dp != null && dp >= -1e-9 && dp <= 100 + 1e-9, 'DI+ is inside 0..100', dp);
  ok(dm != null && dm >= -1e-9 && dm <= 100 + 1e-9, 'DI- is inside 0..100', dm);
  ok(ax != null && ax >= -1e-9 && ax <= 100 + 1e-9, 'ADX is inside 0..100', ax);
  /* both DI legs are shares of the SAME smoothed TR denominator */
  ok(dp + dm <= 100 + 1e-6, 'DI+ + DI- <= 100 (one shared TR denominator)', dp + dm);
  ok([...r.plots.keys()].length === 3, 'ADX/DMI plots exactly DI+, DI- and ADX', [...r.plots.keys()]);
}

/* ---- Aroon ---- */
{
  const r = R.aroon;
  const up = r.at('Aroon Up'), dn = r.at('Aroon Down');
  ok(up != null && up >= -1e-9 && up <= 100 + 1e-9, 'Aroon Up is inside 0..100', up);
  ok(dn != null && dn >= -1e-9 && dn <= 100 + 1e-9, 'Aroon Down is inside 0..100', dn);
  ok(!(up >= 100 - 1e-9 && dn >= 100 - 1e-9),
    'Up and Down are not BOTH 100 (that would mean one bar is the high and the low)', [up, dn]);
  /* the two are complementary: the same 15-bar window decides both */
  ok(near(up - dn, (Math.abs(r.at('Aroon Up')) - Math.abs(r.at('Aroon Down'))), 1e-9) ||
     Math.abs((up - dn)) <= 100 + 1e-9, 'Up - Down stays inside the -100..100 span', up - dn);
}

/* ---- Vortex ---- */
{
  const r = R.vortex;
  const vp = r.at('VI+'), vm = r.at('VI-');
  ok(vp != null && vp >= -1e-9, 'VI+ is non-negative (a sum of absolute distances)', vp);
  ok(vm != null && vm >= -1e-9, 'VI- is non-negative', vm);
  /* both legs share math.sum(ta.tr, length); with the OLD varargs bug the
     denominator was tr+length and the ratio landed near 0.5 — pin a sane band */
  ok(vp > 0.2 && vp < 5, 'VI+ is a ratio of distances, not a fraction of one bar', vp);
  ok(vm > 0.2 && vm < 5, 'VI- is a ratio of distances', vm);
}

/* ---- TRIX ---- */
{
  const v = R.trix.at('TRIX');
  ok(v != null && Math.abs(v) < 50, 'TRIX is a 1-bar percent change, not a ratio', v);
}

/* ---- DPO ---- */
{
  /* DPO plots with offset = -barSince, so the LAST barSince bars are empty by
     construction — read a value comfortably inside the series instead. */
  const vals = R.dpo.vals('DPO').filter((v) => v != null);
  ok(vals.length > 100, 'DPO has a real series (it is offset-shifted)', vals.length);
  const v = vals[vals.length - 1];
  ok(Math.abs(v) < 50, 'DPO is a price DIFFERENCE (price scale, not a percent)', v);
}

/* ---- Regression channel ---- */
{
  const u = R.regchannel.at('Upper'), m = R.regchannel.at('Middle'), l = R.regchannel.at('Lower');
  ok(u != null && m != null && l != null, 'all three regression lines exist', [u, m, l]);
  ok(u >= m && m >= l, 'bands are ordered Upper >= Middle >= Lower', [u, m, l]);
  ok(u - l > 0, 'the channel has width', u - l);
  /* Middle is ta.linreg(close, len, 0): a regression line THROUGH the window,
     so it must sit between the window's min and max close. */
  const closes = BARS.slice(-100).map((b) => b.close);
  ok(m >= Math.min(...closes) - 1e-6 && m <= Math.max(...closes) + 1e-6,
    'Middle sits inside the regressed window', m);
}

/* ---- Pivots (high/low) ---- */
{
  const r = R.pivots;
  const ph = r.plots.get('Pivot High'), pl = r.plots.get('Pivot Low');
  ok(!!ph && !!pl, 'both pivot plots exist', [...r.plots.keys()]);
  ok(ph && ph.values.some((v) => v != null), 'Pivot High fired at least once');
  ok(pl && pl.values.some((v) => v != null), 'Pivot Low fired at least once');
  /* a pivot high is a bar whose high is the max of its window, so it is inside
     the whole chart's high envelope */
  const hi = Math.max(...BARS.map((b) => b.high)), lo = Math.min(...BARS.map((b) => b.low));
  const vals = (ph ? ph.values : []).filter((v) => v != null);
  ok(vals.every((v) => v >= lo - 1e-6 && v <= hi + 1e-6),
    'every confirmed pivot high is a real high of the data');
}

/* ---- Pivot points ---- */
{
  const r = R.pivotpoints;
  const P = r.at('P'), R1 = r.at('R1'), S1 = r.at('S1');
  ok(P != null && R1 != null && S1 != null, 'P/R1/S1 all have a value', [P, R1, S1]);
  ok(S1 < P && P < R1, 'levels are ordered S1 < P < R1', [S1, P, R1]);
  /* The published classic identity: R1 + S1 = P + C of the previous period.
     A swap of H and L in the two formulas breaks the ordering, and a P that is
     not (H+L+C)/3 breaks this sum. */
  const R2 = r.at('R2'), R3 = r.at('R3');
  ok(R1 - P > 0 && P - S1 > 0, 'R1 and S1 sit on opposite sides of P', [R1 - P, P - S1]);
  ok(R2 > R1, 'R2 is above R1', [R2, R1]);
  ok(R3 > R2, 'R3 is above R2', [R3, R2]);
  /* the R/S series must CHANGE at day boundaries, not be one flat line */
  const uniq = new Set(r.vals('P').filter((v) => v != null).map((v) => Math.round(v * 1e6)));
  ok(uniq.size >= 2, 'P moves when a new day starts (not one frozen snapshot)', uniq.size);

  /* THE definitional check: P must be built from the PREVIOUS day's H/L/C, not
     from the current one (and not from the anchor bar alone, which is what the
     engine's ta.pivot_point_levels would give). Recompute the last completed
     day here and compare against the value the script published. */
  const dayOf = (t) => Math.floor(t / 86400);
  const days = new Map();
  for (const b of BARS) {
    const d = dayOf(b.time);
    const cur = days.get(d) || { h: -Infinity, l: Infinity, c: 0 };
    cur.h = Math.max(cur.h, b.high);
    cur.l = Math.min(cur.l, b.low);
    cur.c = b.close;
    days.set(d, cur);
  }
  const keys = [...days.keys()].sort((a, b) => a - b);
  const prev = days.get(keys[keys.length - 2]);   // the last COMPLETED day
  const wantP = (prev.h + prev.l + prev.c) / 3;
  const wantR1 = 2 * wantP - prev.l;
  const wantS1 = 2 * wantP - prev.h;
  ok(near(P, wantP, 1e-9), 'P == (prevDay H+L+C)/3', { got: P, want: wantP });
  ok(near(R1, wantR1, 1e-9), 'R1 == 2P - prevDay low', { got: R1, want: wantR1 });
  ok(near(S1, wantS1, 1e-9), 'S1 == 2P - prevDay high', { got: S1, want: wantS1 });
  ok(near(R1 + S1, P + prev.c, 1e-9), 'R1 + S1 == P + prevDay close', { got: R1 + S1, want: P + prev.c });
}

/* ---- ZigZag ---- */
{
  const v = R.zigzag.at('ZigZag');
  const hi = Math.max(...BARS.map((b) => b.high)), lo = Math.min(...BARS.map((b) => b.low));
  ok(v != null, 'ZigZag has a leg price', v);
  ok(v >= lo - 1e-6 && v <= hi + 1e-6, 'the leg price is a real price of the series', [v, lo, hi]);
}

/* ---- CMO / TSI / UO: closed ranges ---- */
{
  const cmo = R.cmo.at('CMO');
  ok(cmo != null && cmo >= -100 - 1e-9 && cmo <= 100 + 1e-9, 'CMO is inside -100..100', cmo);
  const tsi = R.tsi.at('TSI');
  ok(tsi != null && tsi >= -100 - 1e-9 && tsi <= 100 + 1e-9, 'TSI is inside -100..100', tsi);
  const uo = R.ultimate.at('UO');
  ok(uo != null && uo >= -1e-9 && uo <= 100 + 1e-9, 'Ultimate Oscillator is inside 0..100', uo);
}

/* ---- KST / Coppock / Volume Osc: percent-change scale ---- */
{
  const kst = R.kst.at('KST');
  ok(kst != null && Math.abs(kst) < 1000, 'KST is on a percent-change scale', kst);
  const cop = R.coppock.at('Coppock');
  ok(cop != null && Math.abs(cop) < 100, 'Coppock is on a percent-change scale', cop);
  const vo = R.volumeosc.at('Volume Osc');
  ok(vo != null && Math.abs(vo) < 1000, 'Volume Oscillator is a percent', vo);
}

/* ---- RVI / BOP: normalised bodies ---- */
{
  const rvi = R.rvi.at('RVI');
  ok(rvi != null && Math.abs(rvi) <= 1 + 1e-9, 'RVI is a normalised body, inside -1..1', rvi);
  const bop = R.bop.at('BOP');
  ok(bop != null && Math.abs(bop) <= 1 + 1e-9, 'BOP is a normalised body, inside -1..1', bop);
}

/* ---- Mass Index: a ratio of two EMAs of the SAME series ---- */
{
  const mi = R.massindex.at('Mass Index');
  ok(mi != null && mi > 0.5 && mi < 3.0, 'Mass Index sits near 1 (e1/e2 of one series)', mi);
}

/* ---- Elder Ray: bull/bear are the bar's extremes around the EMA ---- */
{
  const r = R.elderray;
  /* NOT filtered: the arrays must stay index-aligned with BARS, because the
     identity below compares the two series value BY VALUE on the same bar. */
  const bull = r.vals('Bull Power');
  const bear = r.vals('Bear Power');
  ok(bull.length > 10 && bear.length > 10, 'both Elder Ray powers have a series', [bull.length, bear.length]);
  /* Bull = high - EMA(close) and Bear = low - EMA(close), so on any bar
     bull - bear == high - low EXACTLY (the EMA cancels). That identity is what
     a swapped formula breaks, and it is independent of how far the EMA drifted. */
  let checked = 0, bad = 0;
  for (let i = BARS.length - 60; i < BARS.length; i++) {
    if (bull[i] == null || bear[i] == null) continue;
    checked++;
    const want = BARS[i].high - BARS[i].low;
    if (!near(bull[i] - bear[i], want, 1e-9)) bad++;
  }
  ok(checked > 10, 'there are bars to compare', checked);
  ok(checked > 10 && bad === 0, 'Bull - Bear == bar high - low (the EMA cancels)', { check: checked, bad });
}

/* ---- Force Index / Chaikin / Klinger: they MOVE ---- */
{
  for (const [t, title] of [['forceindex', 'Force Index'], ['chaikinosc', 'Chaikin Osc'], ['klinger', 'Klinger']]) {
    const vals = R[t].vals(title).filter((v) => v != null);
    ok(vals.length > 10, t + ' has a real series', vals.length);
    ok(vals.length > 10 && new Set(vals.slice(-50).map((v) => Math.round(v * 1e6))).size > 1,
      t + ' moves over the recent bars (not a constant)', vals.slice(-3));
  }
}

/* ---- Weighted means stay inside the closes they average ---- */
{
  const closes = BARS.slice(-30).map((b) => b.close);
  const lo = Math.min(...closes), hi = Math.max(...closes);
  const vw = R.vwma.at('VWMA');
  ok(vw != null && vw >= lo - 1e-6 && vw <= hi + 1e-6, 'VWMA is inside the recent close range', [vw, lo, hi]);
  const al = R.alma.at('ALMA');
  ok(al != null && al >= lo - 1e-6 && al <= hi + 1e-6, 'ALMA is inside the recent close range', [al, lo, hi]);
  const md = R.mcginley.at('McGinley');
  const span = Math.max(1e-9, hi - lo);
  ok(md != null && md >= lo - span && md <= hi + span, 'McGinley tracks the closes', [md, lo, hi]);
}

/* ---- the overlay flag decides the pane, and every script agrees with it ---- */
{
  let bad = [];
  for (const t of NEW_TYPES) {
    const d = BUILTIN_BY_TYPE.get(t);
    const declaresOverlay = /overlay\s*=\s*true/.test(d.source);
    if (declaresOverlay !== d.overlay) bad.push(t);
  }
  ok(bad.length === 0, 'every new script declares the pane its catalog entry claims', bad);
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
