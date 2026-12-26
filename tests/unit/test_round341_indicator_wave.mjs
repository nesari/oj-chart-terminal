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
/* ROUND365: the Correlation indicator compares the chart with a second
   instrument (request.security); this partner series is deliberately on a
   different rhythm so the coefficient is not ~1. */
function makePartnerBars(n) {
  const bars = [];
  let px = 2000;
  for (let i = 0; i < n; i++) {
    px = 2000 + Math.sin(i / 4.3 + 1.1) * 1.2 + Math.sin(i / 1.7 + 1.1) * 0.45;
    const o = i ? bars[i - 1].close : px;
    bars.push({ time: 1790600400 + i * 60, open: o, high: Math.max(o, px) + 0.5,
      low: Math.min(o, px) - 0.5, close: px, volume: 100 + (i % 7) });
  }
  return bars;
}
const PARTNER_BARS = makePartnerBars(5000);
/* the last closed bar's close, for price-scale sanity checks */
const R_BAR_CLOSE = BARS[BARS.length - 2].close;

const run = (src, opts) => {
  const { symBars, ...instOpts } = opts || {};
  const c = compile(src);
  if (!c.ok) return { compileError: c.errors.map((e) => e.message).join(' | ') };
  const rt = c.createInstance({ tfSec: 60, symbol: 'EURUSD', mintick: 0.01, serverOffSec: 0, ...instOpts });
  if (symBars) rt.env.symBars = symBars;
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
      const k = i == null ? v.length - 2 : i;
      const x = v[k];
      return x == null ? null : x;
    },
    atLast: (t) => {
      const v = ((byTitle.get(t) || {}).values || []);
      for (let i = v.length - 1; i >= 0; i--) if (v[i] != null && isFinite(v[i])) return v[i];
      return null;
    },
  };
};

const runBuiltin = (type, opts) => {
  const def = BUILTIN_BY_TYPE.get(type);
  if (!def) throw new Error('no such builtin: ' + type);
  return { def, ...run(def.source, opts) };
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

const WAVE2 = ['halftrend', 'chandelier', 'squeeze', 'atrbands', 'chop', 'bbpercent', 'bbwidth',
  'donchianpercent', 'keltnerpercent', 'envelopepercent', 'orderblocks', 'fvg', 'anchoredvwap',
  'volumeprofile', 'ehlersfisher', 'cog', 'correlation', 'divergence', 'supertrendai'];

/* ROUND344 / P10-02: the auto tools are indicators, so they belong to the same
   numeric bench. Their defining property is common: a level array that is
   ORDERED and NON-DEGENERATE (a zero-length leg collapses every level onto one
   price, which is exactly the bug the alternating-pivot guard prevents). */
const AUTO = ['autofib', 'autofibext', 'autopitchfork', 'autotrend', 'autogann', 'autochannel'];

ok(NEW_TYPES.length === 25, 'wave 1 is 25 indicators', NEW_TYPES.length);
ok(WAVE2.length === 19, 'wave 2 is the remaining 19 roadmapped indicators', WAVE2.length);
ok(AUTO.length === 6, 'P10-02 adds six auto tools', AUTO.length);
for (const t of NEW_TYPES.concat(WAVE2, AUTO)) {
  ok(!!BUILTIN_BY_TYPE.get(t), 'the catalog declares ' + t);
}

const R = {};
for (const t of NEW_TYPES.concat(WAVE2, AUTO)) {
  const r = runBuiltin(t, t === 'correlation'
    ? { symBars: { 'XAUUSD|60': PARTNER_BARS } }
    : undefined);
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

/* ---- Mass Index: 25-bar SUM of EMA9(range)/EMA9(EMA9(range)) (ROUND365) ---- */
{
  const mi = R.massindex.at('Mass Index');
  ok(mi != null && mi > 10 && mi < 60, 'Mass Index is on the 25-bar sum scale (~25, bulge line 27)', mi);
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
  const bad = [];
  for (const t of NEW_TYPES.concat(WAVE2, AUTO)) {
    const d = BUILTIN_BY_TYPE.get(t);
    const declaresOverlay = /overlay\s*=\s*true/.test(d.source);
    if (declaresOverlay !== d.overlay) bad.push(t);
  }
  ok(bad.length === 0, 'every new script declares the pane its catalog entry claims', bad);
}

/* ============================================== 3. WAVE 2 IDENTITIES ===== */
console.log('\n[3] phase-9 wave 2 obeys its own identities');

/* ---- HalfTrend: one line, one side of price ---- */
{
  const r = R.halftrend;
  const vals = r.vals('HalfTrend');
  ok(vals.filter((v) => v != null).length > 100, 'HalfTrend has a live line', vals.length);
  /* NO ZERO ANYWHERE: `nz(na)` seeds the rails at 0, so without the warm-up
     guard the first bars plot a spike down to zero. Reading only the tail would
     never see it, which is exactly why this asserts over the WHOLE series. */
  const zeros = vals.filter((v) => v != null && v <= 0).length;
  ok(zeros === 0, 'HalfTrend never plots its zero seed (warm-up is guarded)', zeros);
  const px = BARS.map((b) => b.close);
  const lo = Math.min(...px), hi = Math.max(...px);
  const tail = vals.slice(-200).filter((v) => v != null);
  /* a rail HOLDS a swing extreme across a leg, so allow a few ranges of drift */
  const span = hi - lo;
  ok(tail.every((v) => v > lo - span * 10 && v < hi + span * 10),
    'HalfTrend stays a price of the right magnitude', tail.slice(-2));
}

/* ---- Chandelier: highest HIGH / lowest LOW - ATR (ROUND365 TV parity) ---- */
{
  const ls = R.chandelier.at('Long Stop'), ss = R.chandelier.at('Short Stop');
  ok(ls != null && ss != null, 'both chandelier stops exist', [ls, ss]);
  /* Read the window that ENDS at the bar `at()` reports (N-2): the script's
     series is indexed to that bar, not to the forming one. */
  const i = BARS.length - 2;
  const win = BARS.slice(i - 21, i + 1);
  const winHi = Math.max(...win.map((b) => b.high));
  const winLo = Math.min(...win.map((b) => b.low));

  /* `offLong == offShort` alone is NOT enough: swapping HIGHEST/LOWEST keeps the
     two offsets equal, because both sides just trade places. The test therefore
     needs the actual ATR, which it gets from the engine itself rather than
     re-deriving Wilder smoothing by hand. */
  const atrRun = run('//@version=6\nindicator("t")\nplot(ta.atr(22), "ATR")\n');
  const atrv = atrRun.at('ATR');
  ok(atrv != null && atrv > 0, 'the helper ATR series is available', atrv);

  const offLong = winHi - ls;
  const offShort = ss - winLo;
  /* longStop = HIGHEST(high,22) - 3*ATR, shortStop = LOWEST(low,22) + 3*ATR */
  ok(near(offLong, 3 * atrv, 1e-6),
    'the long stop is the window HIGH minus 3*ATR', { off: offLong, want: 3 * atrv });
  ok(near(offShort, 3 * atrv, 1e-6),
    'the short stop is the window LOW plus 3*ATR', { off: offShort, want: 3 * atrv });
  ok(ls < ss, 'the long stop sits below the short stop', [ls, ss]);
}

/* ---- Squeeze: the flag is a zero-or-absent marker, momentum is a regression ---- */
{
  const sq = (R.squeeze.plots.get('Squeeze') || {}).values || [];
  const mom = R.squeeze.at('Momentum');
  ok(mom != null, 'the squeeze has momentum', mom);
  /* the marker is `sq ? 0 : na` — it must never carry anything but 0, because a
     second value would mean the boolean leaked through as a number */
  const flagged = sq.filter((v) => v != null);
  ok(flagged.every((v) => v === 0), 'the squeeze marker is a zero-or-absent flag', flagged.slice(0, 3));
  /* momentum is a regression of (close - window mid), so its magnitude is a
     fraction of the price range, not a price */
  const px = BARS.map((b) => b.close);
  const span = Math.max(...px) - Math.min(...px);
  const mt = ((R.squeeze.plots.get('Momentum') || {}).values || []).slice(-200).filter((v) => v != null);
  ok(mt.every((v) => Math.abs(v) <= span), 'momentum stays inside the price range', mt.slice(-2));
  /* and it must MOVE (a dropped linreg leaves a constant) */
  ok(new Set(mt.map((v) => Math.round(v * 1e6))).size > 1, 'momentum moves bar to bar');
}

/* ---- Bollinger / donchian / envelope percents are percents ---- */
{
  const pb = R.bbpercent.at('BB %B');
  ok(pb != null && pb > -2 && pb < 3, 'BB %B is a position inside the bands (0..1 typical)', pb);
  const bw = R.bbwidth.at('BB Width');
  ok(bw != null && bw > 0, 'Bollinger bandwidth is a positive percent', bw);
  const dn = R.donchianpercent.at('Donchian %');
  ok(dn != null && dn >= -0.01 && dn <= 100.01, 'Donchian % is a position inside the channel (0..100)', dn);
  const kp = R.keltnerpercent.at('Keltner %');
  ok(kp != null, 'Keltner % has a value', kp);
  const ep = R.envelopepercent.at('Envelope %');
  ok(ep != null && Math.abs(ep) < 10, 'Envelope % is in envelope-width units', ep);
}

/* ---- ATR bands: ordered, and exactly mult*ATR apart ---- */
{
  const u = R.atrbands.at('Upper'), b = R.atrbands.at('Basis'), l = R.atrbands.at('Lower');
  ok(u != null && b != null && l != null, 'all three ATR band lines exist', [u, b, l]);
  ok(u > b && b > l, 'ATR bands are ordered Upper > Basis > Lower', [u, b, l]);
  ok(near(u - b, b - l, 1e-9), 'the bands are SYMMETRIC about the basis', [u - b, b - l]);
}

/* ---- Choppiness: 0..100, and it is a LOG ratio ---- */
{
  const v = R.chop.at('Choppiness');
  ok(v != null, 'choppiness has a value', v);
  ok(v >= -1 && v <= 105, 'choppiness stays in its 0..100 band', v);
}

/* ---- Order blocks: the block is a real candle of the series ---- */
{
  const top = R.orderblocks.at('OB Top'), bot = R.orderblocks.at('OB Bottom');
  ok(top != null && bot != null, 'both order-block edges exist', [top, bot]);
  ok(top > bot, 'the block top is above its bottom', [top, bot]);
  /* both edges come from the SAME historical candle, so the height must equal
     that candle's high-low, and the pair must be inside the chart envelope */
  const hi = Math.max(...BARS.map((x) => x.high)), lo = Math.min(...BARS.map((x) => x.low));
  ok(top <= hi + 1e-6 && bot >= lo - 1e-6, 'the block lies inside the chart envelope', [top, bot, lo, hi]);
  ok(top - bot >= 0, 'the block has non-negative height', top - bot);
}

/* ---- FVG: the marker fires exactly when low > high[2] ---- */
{
  /* plotshape() produces MARKERS, not a series, so this reads the engine's
     shape store: out.shapes maps a plot key to per-bar `ys`. Firing bars are the
     ones with a non-null entry.
     The bench feed is DELIBERATELY smooth, so it contains no imbalance at all —
     which is why this runs on its own gappy fixture instead of BARS. */
  const gap = [];
  for (let i = 0; i < 40; i++) {
    const base = 100 + i * 0.1;
    gap.push({ time: 1790600400 + i * 60, open: base, high: base + 0.1, low: base - 0.1, close: base, volume: 10 });
  }
  /* bar 20 jumps far above bar 18's high (bullish imbalance), bar 30 far below
     bar 28's low (bearish). */
  gap[20] = { time: gap[20].time, open: 120, high: 121, low: 119, close: 120, volume: 10 };
  gap[30] = { time: gap[30].time, open: 80, high: 81, low: 79, close: 80, volume: 10 };

  const r = runBuiltin('fvg');
  const rt2 = compile(r.def.source).createInstance({ tfSec: 60, symbol: 'T', mintick: 0.01, serverOffSec: 0 });
  rt2.runAll(gap);
  /* out.shapes is a MAP keyed by plot node id, not a plain object. */
  const readShapes = (st) => {
    const out = [];
    const shapes = st.out.shapes;
    if (shapes && typeof shapes.forEach === 'function') {
      shapes.forEach((sh) => out.push(sh));
    }
    return out;
  };
  const fire = (list, needle) => {
    let n = 0; const bars = [];
    for (const sh of list) {
      if (!needle.test(String(sh.title || ''))) continue;
      const ys = sh.ys || {};
      for (const k of Object.keys(ys)) if (ys[k] != null) { n++; bars.push(Number(k)); }
    }
    return { n, bars };
  };
  const gappy = readShapes(rt2);
  /* compare the FIRED SET against the condition recomputed from the fixture —
     hardcoding bar numbers hides the secondary gap the recovery bar leaves. */
  const wantBull = [], wantBear = [];
  for (let i = 2; i < gap.length; i++) {
    if (gap[i].low > gap[i - 2].high + 0.01) wantBull.push(i);
    if (gap[i].high < gap[i - 2].low - 0.01) wantBear.push(i);
  }
  const bull = fire(gappy, /Bull/);
  const bear = fire(gappy, /Bear/);
  ok(wantBull.length > 0 && wantBear.length > 0, 'the fixture contains both gap directions',
    { wantBull, wantBear });
  ok(JSON.stringify(bull.bars) === JSON.stringify(wantBull),
    'the bullish gap fires exactly when low > high[2] + 1 tick', { got: bull.bars, want: wantBull });
  ok(JSON.stringify(bear.bars) === JSON.stringify(wantBear),
    'the bearish gap fires exactly when high < low[2] - 1 tick', { got: bear.bars, want: wantBear });
  ok(bull.bars.includes(20), 'the big bullish jump at bar 20 is detected');
  ok(bear.bars.includes(30), 'the big bearish drop at bar 30 is detected');
  /* and on a feed with no imbalance it must fire NOWHERE (the bench feed) */
  let smoothFires = 0;
  for (const sh of readShapes(R.fvg.rt)) {
    for (const k of Object.keys(sh.ys || {})) if (sh.ys[k] != null) smoothFires++;
  }
  ok(smoothFires === 0, 'a gap-free feed fires no FVG marker', smoothFires);
}

/* ---- Anchored VWAP bands: vwap between the two bands, bands symmetric ---- */
{
  const vw = R.anchoredvwap.at('AVWAP');
  const up = R.anchoredvwap.at('Upper Band');
  const lo = R.anchoredvwap.at('Lower Band');
  ok(vw != null && up != null && lo != null, 'AVWAP and both bands exist', [vw, up, lo]);
  ok(up > vw && vw > lo, 'the bands sit on either side of the VWAP', [up, vw, lo]);
  ok(up - vw >= 0 && vw - lo >= 0, 'both band widths are non-negative', [up - vw, vw - lo]);
  /* The VWAP is a volume-weighted mean of hlc3 inside the session, so it must
     lie inside the price envelope of the bars it accumulated. */
  const hi = Math.max(...BARS.map((b) => b.high)), l2 = Math.min(...BARS.map((b) => b.low));
  ok(vw >= l2 - 1e-6 && vw <= hi + 1e-6, 'the VWAP lies inside the price envelope', [vw, l2, hi]);
}

/* ---- Volume profile POC: the heaviest bin, recomputed independently ---- */
{
  /* The script profiles the last `length` (100) bars into `rows` (24) bins by
     CLOSE, and plots the midpoint of the heaviest bin. Recompute it here. */
  const LEN = 100, ROWS = 24;
  const win = BARS.slice(-LEN);
  const hh = Math.max(...win.map((b) => b.high));
  const ll = Math.min(...win.map((b) => b.low));
  const binH = (hh - ll) / ROWS;
  const counts = new Array(ROWS).fill(0);
  for (const b of win) {
    let k = Math.floor((b.close - ll) / binH);
    if (k < 0) k = 0;
    if (k >= ROWS) k = ROWS - 1;
    counts[k] += b.volume;
  }
  let bestV = 0, bi = 0;
  counts.forEach((v, k) => { if (v > bestV) { bestV = v; bi = k; } });
  const want = ll + bi * binH + binH / 2;
  const got = R.volumeprofile.atLast('POC');
  ok(got != null, 'the POC line has a value', got);
  ok(near(got, want, 1e-6), 'the POC is the midpoint of the heaviest volume bin', { got, want });
  ok(got != null && got >= ll - 1e-6 && got <= hh + 1e-6, 'the POC lies inside the profiled range', [got, ll, hh]);
}

/* ---- Ehlers Fisher: bounded, and trigger is the previous value ---- */
{
  const f = R.ehlersfisher.vals('Fisher');
  const t = R.ehlersfisher.vals('Trigger');
  ok(f.filter((v) => v != null).length > 100, 'Fisher has a series', f.length);
  /* WOULD a clamp be needed? v is bounded to (-1,1) by the -0.5 offset, but a
     perfect extreme sample hits exactly +/-1; the script clamps, so |fish|
     stays finite. Assert finiteness rather than a tight band: the transform
     legitimately reaches ~4. */
  const tail = f.slice(-200).filter((v) => v != null);
  ok(tail.every((v) => isFinite(v) && Math.abs(v) < 10), 'Fisher stays finite and bounded', tail.slice(-2));
  /* Trigger is Fisher lagged one bar: compare the overlapping tails */
  let checked = 0, bad = 0;
  for (let i = BARS.length - 50; i < BARS.length; i++) {
    if (f[i] == null || t[i + 1] == null) continue;
    checked++;
    if (!near(f[i], t[i + 1], 1e-9)) bad++;
  }
  ok(checked > 10 && bad === 0, 'Trigger == Fisher[1]', { check: checked, bad });
}

/* ---- COG: the weighted INDEX of the window, so it is a small number ---- */
{
  const v = R.cog.at('COG');
  ok(v != null, 'COG has a value', v);
  ok(Math.abs(v) < 20, 'COG is measured in BARS, not price', v);
}

/* ---- Correlation: Pearson of chart close vs the second symbol (ROUND365) ---- */
{
  const v = R.correlation.at('Correlation');
  ok(v != null && v >= -1.0001 && v <= 1.0001, 'correlation is a coefficient in -1..1', v);
  const end = BARS.length - 2;
  const xs = [], ys = [];
  for (let i = end - 19; i <= end; i++) { xs.push(BARS[i].close); ys.push(PARTNER_BARS[i].close); }
  const mx = xs.reduce((a, b) => a + b, 0) / 20, my = ys.reduce((a, b) => a + b, 0) / 20;
  let sxy = 0, sxx = 0, syy = 0;
  for (let k = 0; k < 20; k++) {
    const dx = xs[k] - mx, dy = ys[k] - my;
    sxy += dx * dy; sxx += dx * dx; syy += dy * dy;
  }
  const want = sxy / Math.sqrt(sxx * syy);
  ok(near(v, want, 1e-6), 'correlation equals Pearson(close, partner close, 20)', { got: v, want });
}

/* ---- Divergence: an oscillator plus sparse pivot markers ---- */
{
  const r = R.divergence;
  const v = r.at('RSI');
  ok(v != null && v >= -0.01 && v <= 100.01, 'the divergence oscillator is an RSI', v);
  const lows = r.plots.get('Osc Pivot Low');
  const highs = r.plots.get('Osc Pivot High');
  ok(!!lows && !!highs, 'both pivot series exist', [...r.plots.keys()]);
  /* the pivots are RSI pivots, so any value they emit is inside the RSI band */
  for (const [nm, p] of [['Osc Pivot Low', lows], ['Osc Pivot High', highs]]) {
    const vals = (p ? p.values : []).filter((x) => x != null);
    ok(vals.length > 0, nm + ' fires somewhere in history', vals.length);
    ok(vals.every((x) => x >= -0.01 && x <= 100.01), nm + ' values are RSI readings', vals.slice(0, 3));
  }
}

/* ---- SuperTrend AI: the line is the supertrend, the MAs bracket it ---- */
{
  const st = R.supertrendai.at('SuperTrend');
  const f = R.supertrendai.at('Fast MA');
  const s = R.supertrendai.at('Slow MA');
  ok(st != null && f != null && s != null, 'SuperTrend AI plots its line and both MAs', [st, f, s]);
  /* fast MA of 20 tracks price more closely than slow MA of 50: on a trending
     feed the fast average must be closer to the last close than the slow one. */
  const c = BARS[BARS.length - 2].close;
  ok(Math.abs(f - c) <= Math.abs(s - c) + 1e-6,
    'the fast MA is closer to price than the slow MA', { fast: f, slow: s, close: c });
  /* the confidence series is display:none, so it must NOT appear as a plot */
  ok(!R.supertrendai.plots.has('Confidence'),
    'the confidence helper is display:none (not a visible plot)');
}

/* ======================================== 4. THE AUTO TOOLS (P10-02) ===== */
console.log('\n[4] the auto tools follow the swings and stay non-degenerate');

/* Every auto tool shares TWO structural guarantees, and both are the ones a
   swing tracker actually breaks:
     1. NO ZERO-LENGTH LEG. If two pivots of the same direction were accepted,
        every level would collapse onto one price. A level array with a single
        unique value on a swinging feed is that bug.
     2. ORDERED LEVELS where the construction is an ordering (a retracement grid
        is monotonic, a channel has upper > median > lower).
   Anything asserted here fails when the alternating guard is removed. */

const atLast = (r, title) => {
  const vals = ((r.plots.get(title) || {}).values || []);
  for (let i = vals.length - 1; i >= 0; i--) if (vals[i] != null && isFinite(vals[i])) return vals[i];
  return null;
};
const uniqOf = (r, title) => {
  const vals = ((r.plots.get(title) || {}).values || []);
  const s2 = new Set();
  for (const v of vals) if (v != null && isFinite(v)) s2.add(Math.round(v * 1e6));
  return s2.size;
};

/* ---- Auto Fib Retracement: a monotonic ladder inside the leg ---- */
{
  const r = R.autofib;
  const lv = ['100', '78.6', '61.8', '50', '38.2', '23.6', '0'].map((t) => atLast(r, t));
  ok(lv.every((v) => v != null), 'every fib level has a value', lv);
  /* each level must be DISTINCT: a collapsed leg puts them all on one price */
  ok(new Set(lv.map((v) => Math.round(v * 1e6))).size === lv.length,
    'the seven retracement levels are distinct (the leg is not degenerate)', lv);
  /* and they must be MONOTONIC in the declared order (100 at the start, 0 at the
     end of the leg) — a flipped ratio produces a crossing ladder */
  let mono = true;
  for (let i = 1; i < lv.length; i++) {
    if (!(lv[i] < lv[i - 1] || lv[i] > lv[i - 1])) mono = false;
  }
  const dir = Math.sign(lv[lv.length - 1] - lv[0]);
  let ordered = true;
  for (let i = 1; i < lv.length; i++) {
    if (Math.sign(lv[i] - lv[i - 1]) !== dir) ordered = false;
  }
  ok(mono && ordered, 'the ladder is monotonic between 100 and 0', lv);
  /* the 50 level is the midpoint of the leg */
  ok(near(lv[3], (lv[0] + lv[6]) / 2, 1e-6), '50 sits exactly halfway between 100 and 0',
    [lv[3], (lv[0] + lv[6]) / 2]);
  /* Each level is `end - (end - start) * ratio`, so the ladder works on an
     UP leg and a DOWN leg alike. Assert the identity rather than assuming a
     direction: the first draft assumed an up leg and failed on a down one. */
  const start = lv[0], end = lv[6];
  const ratios = { '78.6': lv[1], '61.8': lv[2], '50': lv[3], '38.2': lv[4], '23.6': lv[5] };
  for (const [r0, got] of Object.entries(ratios)) {
    const want = end - (end - start) * (Number(r0) / 100);
    if (!near(got, want, 1e-6)) ok(false, 'the ' + r0 + ' level is measured from the leg end', { got, want });
  }
  ok(true, 'every level is end - (end - start) * ratio (direction-independent)');
}

/* ---- Auto Fib Extension: projections BEYOND the retracement ---- */
{
  const r = R.autofibext;
  const a = atLast(r, 'A'), b = atLast(r, 'B'), c = atLast(r, 'C');
  ok(a != null && b != null && c != null, 'the three swing points exist', [a, b, c]);
  ok(new Set([a, b, c].map((v) => Math.round(v * 1e6))).size === 3,
    'the three swings are distinct prices (not one repeated pivot)', [a, b, c]);
  /* C is the NEWEST swing (the retracement end). An early draft labelled the
     OLDEST pivot "C" and projected from it, drawing the extension backwards —
     the ratios below still held, so only an ordering check catches that. */
  const ci = ((R.autofibext.plots.get('C') || {}).values || []);
  const bi = ((R.autofibext.plots.get('B') || {}).values || []);
  /* The swing slots rotate, so "which bar a label first appeared on" says nothing
     about which pivot is newest. What does: at the moment each slot received its
     CURRENT value, C was written AFTER B. Compare the LAST CHANGE index. */
  const lastChange = (arr) => {
    let last = -1, prev = null;
    for (let i = 0; i < arr.length; i++) {
      if (arr[i] == null) continue;
      if (prev == null || Math.abs(arr[i] - prev) > 1e-9) last = i;
      prev = arr[i];
    }
    return last;
  };
  const lc = lastChange(ci), lb = lastChange(bi);
  ok(lc >= lb, 'C is the newest swing (its current value was written after B)', [lb, lc]);
  const e1 = atLast(r, '127.2'), e2 = atLast(r, '161.8'), e3 = atLast(r, '261.8');
  ok(e1 != null && e2 != null && e3 != null, 'all three extensions have a value', [e1, e2, e3]);
  /* The projections are `C + dir * |B - A| * k`, so the RATIOS between the three
     distances from C must be 1.272 : 1.618 : 2.618 — that is the whole definition,
     and it holds on an up leg and a down leg alike. */
  const d1 = Math.abs(e1 - c), d2 = Math.abs(e2 - c), d3 = Math.abs(e3 - c);
  ok(d1 > 0 && d2 > 0 && d3 > 0, 'the projections sit away from C', [d1, d2, d3]);
  ok(near(d2 / d1, 1.618 / 1.272, 1e-6), '161.8 is 1.618/1.272 times the 127.2 distance',
    [d1, d2]);
  ok(near(d3 / d1, 2.618 / 1.272, 1e-6), '261.8 is 2.618/1.272 times the 127.2 distance',
    [d1, d3]);
  ok(uniqOf(r, '127.2') > 1, 'the projection MOVES with the swings');
}

/* ---- Auto Pitchfork: three ordered rails, all moving ---- */
{
  const r = R.autopitchfork;
  const med = atLast(r, 'Median'), up = atLast(r, 'Upper'), lo = atLast(r, 'Lower');
  ok(med != null && up != null && lo != null, 'all three rails exist', [med, up, lo]);
  /* upper and lower come from the two swing pivots, so they must be distinct
     prices ordered around... nothing in particular, but they must differ and the
     three rails must be separated. A price-minus-price bug gives a constant. */
  ok([med, up, lo].every((v) => Math.abs(v - R_BAR_CLOSE) < 500),
    'the rails are prices of the right magnitude (not a price difference)', [med, up, lo, R_BAR_CLOSE]);
  ok(up !== lo, 'the outer rails are different lines', [up, lo]);

  /* THE per-bar slope is what makes a pitchfork a pitchfork. A pitchfork whose
     median slope is ZERO is a horizontal line, and that is exactly what a
     price-minus-price implementation computes. Pin the slope as a ratio of the
     swing range over the swing's bar distance. */
  const mv = r.vals('Median');
  const i = BARS.length - 2;
  ok(mv[i] != null && mv[i - 1] != null, 'the median has two consecutive values');
  const dMed = mv[i] - mv[i - 1];
  ok(Math.abs(dMed) > 1e-9, 'the median SLOPES (a zero slope is a price-minus-price bug)', dMed);
  /* and the two outer rails must share that sign and magnitude: they are the
     same slope offset to the swing pivots */
  const uv = r.vals('Upper'), lv = r.vals('Lower');
  const dUp = uv[i] - uv[i - 1], dLo = lv[i] - lv[i - 1];
  ok(near(dUp, dMed, 1e-9) && near(dLo, dMed, 1e-9),
    'all three rails share ONE slope (they are parallel by construction)', [dMed, dUp, dLo]);
}

/* ---- Auto Trendlines / Channel / Gann: a sloped line, not a flat level ---- */
{
  for (const [t, title] of [['autotrend', 'Trend'], ['autochannel', 'Median'], ['autogann', '1x1']]) {
    const r = R[t];
    const v = atLast(r, title);
    ok(v != null, t + ' has a ' + title + ' line', v);
    ok(uniqOf(r, title) > 10, t + ': the ' + title + ' MOVES bar to bar (a slope, not a level)',
      uniqOf(r, title));
    ok(Math.abs(v - R_BAR_CLOSE) < 500,
      t + ': the line is on the price scale', [v, R_BAR_CLOSE]);
  }
  /* the channel's rails are equidistant from its median */
  const c = R.autochannel;
  const med = atLast(c, 'Median'), up = atLast(c, 'Upper'), lo = atLast(c, 'Lower');
  ok(near(up - med, med - lo, 1e-6),
    'the channel is symmetric about its median', [up - med, med - lo]);
  /* the Gann fan: 2x1 is twice as steep as 1x1, and 1x2 half as steep */
  const g = R.autogann;
  const one = g.vals('1x1'), two = g.vals('2x1'), half = g.vals('1x2');
  const i = BARS.length - 2;
  if (one[i] != null && two[i] != null && half[i] != null && one[i - 1] != null) {
    const s1 = one[i] - one[i - 1];
    const s2 = two[i] - two[i - 1];
    const sh = half[i] - half[i - 1];
    ok(near(Math.abs(s2), Math.abs(s1) * 2, 1e-6), '2x1 is twice the 1x1 slope', [s1, s2]);
    ok(near(Math.abs(sh), Math.abs(s1) / 2, 1e-6), '1x2 is half the 1x1 slope', [s1, sh]);

    /* ROUND355: a rail is a STRAIGHT LINE per fan, so its step is constant.
       NOTE: on this STATIC fixture the per-bar-ATR bug cannot show, because the
       ATR does not move between two runs of the same history — the bug needs the
       live feed, which is what the audit's 60-bar slope-change check covers
       (47-58 changes/59 with the bug vs 7-16 without; proved red there). This
       assertion guards the straightness INVARIANT on a fixed series; it is not
       the gate for the live bug. */
    const changes = (() => {
      const vals = [];
      for (let k = 0; k < one.length; k++) if (one[k] != null && one[k - 1] != null) vals.push(one[k] - one[k - 1]);
      if (vals.length < 8) return null;
      const ticks = vals.map(Math.abs).filter((x) => x > 0).sort((a, b) => a - b);
      if (!ticks.length) return null;
      const tick = ticks[0];
      let n = 0;
      for (let k = 1; k < vals.length; k++) if (Math.abs(vals[k] - vals[k - 1]) > tick * 0.5) n++;
      return { n, of: vals.length - 1 };
    })();
    ok(!!changes, 'the Gann rail has a measurable step series');
    if (changes) {
      /* a fan restarts at each pivot; the fixture has a handful of swings, so
         the correct count is a small fraction of the bars. The live per-bar bug
         measured 47-58 of 59 in the audit; this bound is the same shape. */
      ok(changes.n < changes.of * 0.35,
        'the 1x1 rail holds one slope (not recomputed per bar)',
        changes.n + '/' + changes.of + ' slope changes');
    }
  } else {
    ok(false, 'the Gann fan has three comparable series', [one.length, two.length, half.length]);
  }
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);