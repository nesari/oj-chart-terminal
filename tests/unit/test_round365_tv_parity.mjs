/**
 * ROUND365 — TradingView formula parity for the built-in catalog.
 *
 * The whole-app audit compared every built-in against TradingView's published
 * definitions. Five formulas had been written from memory and disagreed with
 * TradingView:
 *
 *   - Mass Index used ta.sma(ratio, 25) (~1) instead of math.sum (25-bar SUM,
 *     the 27 "bulge" line); TradingView's help page gives the summation.
 *   - Klinger Oscillator divided dm by (high + low) instead of the cumulative
 *     cm measure and used a 0/±1 trend instead of ±1.
 *   - Chandelier Exit took HIGHEST/LOWEST of close instead of high/low.
 *   - Ehlers Fisher multiplied the recursive term by an extra 0.66
 *     (0.67 * 0.66 instead of 0.67).
 *   - Squeeze Momentum centred on a plain SMA of high/low instead of TV's
 *     avg(avg(highest(high), lowest(low)), sma(close)) and used ta.kc instead
 *     of the Squeeze Momentum Indicator's SMA(tr) Keltner bands.
 *   - Correlation compared close with close[1] (autocorrelation ≈ 1) instead
 *     of the selected second instrument via request.security.
 *
 * Plus one engine function: ta.kc's basis is an EMA (Keltner/Raschke), not an
 * SMA.
 *
 * Every reference below is computed independently in JS from the raw bars, so
 * a regression to the old formulas turns the suite red.
 *
 * Run: node tests/unit/test_round365_tv_parity.mjs
 */
import { compile } from '../../src/core/pine/compile.js';
import { BUILTIN_BY_TYPE, BUILTIN_INDICATORS } from '../../src/core/pine/builtins-catalog.js';

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ok  ' + label); }
  else { fail++; console.log('  FAIL ' + label + (extra !== undefined ? ' - ' + JSON.stringify(extra) : '')); }
};
const near = (a, b, tol) => a != null && b != null && Math.abs(a - b) <= (tol == null ? 1e-9 : tol);
const relNear = (a, b, rel) => a != null && b != null && Math.abs(a - b) <= Math.max(1e-9, Math.abs(b) * (rel || 1e-6));

/* ---------------------------------------------------------------- feed --- */
function makeBars(n, opts) {
  const o = opts || {};
  const bars = [];
  let px = o.base == null ? 100 : o.base;
  const amp = o.amp == null ? 1 : o.amp;
  const p1 = o.p1 || 55, p2 = o.p2 || 7, phase = o.phase || 0;
  for (let i = 0; i < n; i++) {
    const prev = px;
    px = (o.base == null ? 100 : o.base) + Math.sin(i / p1 + phase) * 2 * amp + Math.sin(i / p2 + phase) * 0.15 * (o.volatile ? 3 : 1);
    const open = i ? prev : px;
    const range = 0.2 + (o.volatile ? (i % 9) * 0.08 : 0);
    bars.push({
      time: 1790600400 + i * 60,
      open,
      high: Math.max(open, px) + range,
      low: Math.min(open, px) - range,
      close: px,
      volume: 100 + (i % 13) * (o.volatile ? 7 : 1),
    });
  }
  return bars;
}
const BARS = makeBars(5000);
const PARTNER = makeBars(5000, { base: 2000, amp: 0.6, volatile: true, p1: 4.3, p2: 1.7, phase: 1.1 });
const N = BARS.length;
const I = N - 2;              /* the last closed bar the indicators report */

function runPine(src, opts) {
  const o = opts || {};
  const c = compile(src);
  if (!c.ok) return { compileError: c.errors.map((e) => e.message).join(' | ') };
  const rt = c.createInstance({ tfSec: 60, symbol: o.symbol || 'EURUSD', mintick: 0.01, serverOffSec: 0 });
  if (o.symBars) rt.env.symBars = o.symBars;
  rt.runAll(o.bars || BARS);
  const byTitle = new Map();
  for (const k of rt.out.plotsOrder) {
    const p = rt.out.plots.get(k);
    if (p.display !== 'none') byTitle.set(p.title || k, p);
  }
  return {
    rt,
    errors: (rt.out.errors || []).map((e) => e.message),
    vals: (t) => ((byTitle.get(t) || {}).values || []),
    at: (t, i) => {
      const v = ((byTitle.get(t) || {}).values || []);
      const x = v[i == null ? I : i];
      return x == null ? null : x;
    },
  };
}
const runBuiltin = (type, opts) => runPine(BUILTIN_BY_TYPE.get(type).source, opts);

/* ------------------------------------------------------- reference math --- */
const finite = (v) => v != null && isFinite(v);

function emaRef(src, len) {
  const out = new Array(src.length).fill(null);
  const k = 2 / (len + 1);
  let seedSum = 0, seedCnt = 0, prev = null;
  for (let i = 0; i < src.length; i++) {
    if (!finite(src[i])) continue;
    if (prev == null) {
      seedSum += src[i]; seedCnt++;
      if (seedCnt === len) { prev = seedSum / len; out[i] = prev; }
    } else {
      prev = src[i] * k + prev * (1 - k);
      out[i] = prev;
    }
  }
  return out;
}
function rmaRef(src, len) {
  const out = new Array(src.length).fill(null);
  const k = 1 / len;
  let seedSum = 0, seedCnt = 0, prev = null;
  for (let i = 0; i < src.length; i++) {
    if (!finite(src[i])) continue;
    if (prev == null) {
      seedSum += src[i]; seedCnt++;
      if (seedCnt === len) { prev = seedSum / len; out[i] = prev; }
    } else {
      prev = src[i] * k + prev * (1 - k);
      out[i] = prev;
    }
  }
  return out;
}
function smaRef(src, len) {
  const out = new Array(src.length).fill(null);
  let sum = 0, good = 0;
  for (let i = 0; i < src.length; i++) {
    const v = src[i];
    if (finite(v)) { sum += v; good++; } else good = -1e9;
    if (i >= len) {
      const old = src[i - len];
      if (finite(old)) { sum -= old; good--; }
    }
    if (i >= len - 1 && good === len) out[i] = sum / len;
  }
  return out;
}
function stdevRef(src, len) {
  const out = new Array(src.length).fill(null);
  for (let i = len - 1; i < src.length; i++) {
    const win = src.slice(i - len + 1, i + 1);
    if (win.some((v) => !finite(v))) continue;
    const m = win.reduce((a, b) => a + b, 0) / len;
    out[i] = Math.sqrt(win.reduce((a, b) => a + (b - m) * (b - m), 0) / len);
  }
  return out;
}
function linregRef(src, len) {
  const out = new Array(src.length).fill(null);
  for (let i = len - 1; i < src.length; i++) {
    const win = src.slice(i - len + 1, i + 1);
    if (win.some((v) => !finite(v))) continue;
    let sx = 0, sy = 0, sxy = 0, sxx = 0;
    for (let x = 0; x < len; x++) { sx += x; sy += win[x]; sxy += x * win[x]; sxx += x * x; }
    const slope = (len * sxy - sx * sy) / (len * sxx - sx * sx);
    const intercept = (sy - slope * sx) / len;
    out[i] = intercept + slope * (len - 1);
  }
  return out;
}
function trRef(bars) {
  const out = new Array(bars.length).fill(null);
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (i === 0) { out[i] = b.high - b.low; continue; }
    const pc = bars[i - 1].close;
    out[i] = Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
  }
  return out;
}
function rocRef(src, i) { return (src[i] - src[i - 1]) / src[i - 1]; }
function highestRef(bars, field, i, len) {
  let m = -Infinity;
  for (let k = i - len + 1; k <= i; k++) { if (k < 0) return null; m = Math.max(m, bars[k][field]); }
  return m;
}
function lowestRef(bars, field, i, len) {
  let m = Infinity;
  for (let k = i - len + 1; k <= i; k++) { if (k < 0) return null; m = Math.min(m, bars[k][field]); }
  return m;
}
function pearsonRef(xs, ys) {
  const n = xs.length;
  if (n !== ys.length || n < 2) return null;
  let sx = 0, sy = 0;
  for (let i = 0; i < n; i++) { sx += xs[i]; sy += ys[i]; }
  const mx = sx / n, my = sy / n;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    const a = xs[i] - mx, b = ys[i] - my;
    num += a * b; dx += a * a; dy += b * b;
  }
  if (dx === 0 || dy === 0) return null;
  return num / Math.sqrt(dx * dy);
}

/* =================================================== 1. MASS INDEX ====== */
console.log('\n[1] Mass Index is the 25-bar SUM of the EMA ratio');
{
  const span = BARS.map((b) => b.high - b.low);
  const e1 = emaRef(span, 9);
  const e2 = emaRef(e1, 9);
  const ratio = e1.map((v, i) => (v == null || e2[i] == null || e2[i] === 0 ? null : v / e2[i]));
  const mi = runBuiltin('massindex');
  const got = mi.at('Mass Index');
  let want = null;
  for (let k = I - 24; k <= I; k++) {
    if (ratio[k] == null) { want = null; break; }
    want = (want || 0) + ratio[k];
  }
  ok(got != null, 'Mass Index has a value', got);
  ok(near(got, want, 1e-6), 'Mass Index equals the 25-bar sum of EMA9(range)/EMA9(EMA9(range))', { got, want });
  ok(got > 15 && got < 40, 'Mass Index is on the sum scale (~25, so the 27 bulge line is reachable)', got);
  /* the same check on a volatile feed where the index can actually bulge */
  const vbars = makeBars(5000, { volatile: true });
  const vspan = vbars.map((b) => b.high - b.low);
  const ve1 = emaRef(vspan, 9), ve2 = emaRef(ve1, 9);
  const vratio = ve1.map((v, i) => (v == null || ve2[i] == null || ve2[i] === 0 ? null : v / ve2[i]));
  const vmi = runPine(BUILTIN_BY_TYPE.get('massindex').source, { bars: vbars });
  const vi = vbars.length - 2;
  let vwant = 0;
  for (let k = vi - 24; k <= vi; k++) vwant += vratio[k];
  ok(near(vmi.at('Mass Index', vi), vwant, 1e-6), 'Mass Index tracks the sum on a volatile feed too',
    { got: vmi.at('Mass Index', vi), want: vwant });
}

/* =================================================== 2. KLINGER ========= */
console.log('\n[2] Klinger Oscillator uses dm/cm volume force and plots its signal');
{
  const trend = BARS.map((b, i) => {
    if (i === 0) return -1;
    const h = (BARS[i].high + BARS[i].low + BARS[i].close) / 3;
    const p = (BARS[i - 1].high + BARS[i - 1].low + BARS[i - 1].close) / 3;
    return h > p ? 1 : -1;
  });
  const dm = BARS.map((b) => b.high - b.low);
  const cm = new Array(N).fill(0);
  for (let i = 0; i < N; i++) {
    const same = i === 0 ? true : trend[i] === trend[i - 1];
    cm[i] = same ? (i ? cm[i - 1] : 0) + dm[i] : dm[i - 1] + dm[i];
  }
  const vf = BARS.map((b, i) => {
    if (!(cm[i] > 0)) return null;
    return b.volume * Math.abs(2 * (dm[i] / cm[i] - 1)) * trend[i] * 100;
  });
  const e34 = emaRef(vf, 34), e55 = emaRef(vf, 55);
  const ko = e34.map((v, i) => (v == null || e55[i] == null ? null : v - e55[i]));
  const sig = emaRef(ko, 13);
  const r = runBuiltin('klinger');
  const got = r.at('Klinger');
  ok(got != null, 'Klinger has a value', got);
  ok(relNear(got, ko[I], 2e-6), 'Klinger equals EMA34(VF) - EMA55(VF) with the documented cm/trend VF',
    { got, want: ko[I] });
  const gotSig = r.at('Signal');
  ok(gotSig != null, 'Klinger plots a signal line', gotSig);
  ok(relNear(gotSig, sig[I], 2e-6), 'signal equals EMA13(Klinger)', { got: gotSig, want: sig[I] });
  /* sign must follow trend: the old abs()/high+low formula cannot be right */
  let signsOk = true;
  for (let i = I - 60; i <= I; i++) {
    if (ko[i] != null && Math.abs(ko[i]) > 1 && Math.sign(got) !== Math.sign(ko[I])) { signsOk = false; break; }
  }
  ok(signsOk, 'the oscillator keeps the reference sign');
  const refs = ko.slice(I - 300, I + 1).filter(finite);
  let diff = 0;
  for (let i = I - 300; i <= I; i++) {
    if (ko[i] == null) continue;
    const g = r.at('Klinger', i);
    if (g == null || Math.abs(g - ko[i]) > Math.max(1e-6, Math.abs(ko[i]) * 2e-5)) diff++;
  }
  ok(diff === 0, 'Klinger matches on the last 300 bars', diff);
}

/* =================================================== 3. CHANDELIER ====== */
console.log('\n[3] Chandelier Exit uses HIGH/LOW extremes, not close');
{
  const atr = rmaRef(trRef(BARS), 22);
  const hi = highestRef(BARS, 'high', I, 22);
  const lo = lowestRef(BARS, 'low', I, 22);
  const wantLong = hi - 3 * atr[I], wantShort = lo + 3 * atr[I];
  const r = runBuiltin('chandelier');
  const ls = r.at('Long Stop'), ss = r.at('Short Stop');
  ok(ls != null && ss != null, 'both stops exist', [ls, ss]);
  ok(near(ls, wantLong, 1e-6), 'Long Stop = HIGHEST(high, 22) - 3*ATR', { got: ls, want: wantLong });
  ok(near(ss, wantShort, 1e-6), 'Short Stop = LOWEST(low, 22) + 3*ATR', { got: ss, want: wantShort });
  const closeOnlyLong = highestRef(BARS.map((b) => ({ v: b.close })), 'v', I, 22) - 3 * atr[I];
  ok(Math.abs(ls - closeOnlyLong) > 1e-6, 'the old close-based stop is visibly different', { ls, closeOnlyLong });
  ok(/atrLength\s*=\s*input\.int/.test(BUILTIN_BY_TYPE.get('chandelier').source),
    'Chandelier exposes a separate ATR length input like TradingView');
}

/* =================================================== 4. FISHER =========== */
console.log('\n[4] Ehlers Fisher Transform uses 0.67 recursion, not 0.67*0.66');
{
  const hlc = BARS.map((b) => (b.high + b.low) / 2);
  const fishRef = new Array(N).fill(null);
  let v = null, fish = null;
  for (let i = 0; i < N; i++) {
    const hh = highestRef(BARS.map((b) => ({ v: (b.high + b.low) / 2 })), 'v', i, 9);
    const ll = lowestRef(BARS.map((b) => ({ v: (b.high + b.low) / 2 })), 'v', i, 9);
    if (hh == null || ll == null) { v = null; fish = null; continue; }
    const pv = v == null ? 0 : v;
    v = hh === ll ? 0.66 * pv : 0.66 * ((hlc[i] - ll) / (hh - ll) - 0.5) + 0.67 * pv;
    const vc = Math.max(-0.999, Math.min(0.999, v));
    fish = 0.5 * Math.log((1 + vc) / (1 - vc)) + 0.5 * (fish == null ? 0 : fish);
    fishRef[i] = fish;
  }
  const r = runBuiltin('ehlersfisher');
  const got = r.at('Fisher');
  ok(got != null, 'Fisher has a value', got);
  ok(relNear(got, fishRef[I], 1e-5), 'Fisher matches the Ehlers recurrence with 0.67*prev', { got, want: fishRef[I] });
  /* the old 0.67*0.66 recurrence must be far away on the same feed */
  let vOld = null, fOld = null;
  for (let i = 0; i < N; i++) {
    const hh = highestRef(BARS.map((b) => ({ v: (b.high + b.low) / 2 })), 'v', i, 9);
    const ll = lowestRef(BARS.map((b) => ({ v: (b.high + b.low) / 2 })), 'v', i, 9);
    if (hh == null || ll == null) { vOld = null; fOld = null; continue; }
    const pv = vOld == null ? 0 : vOld;
    vOld = hh === ll ? 0.66 * pv : 0.66 * ((hlc[i] - ll) / (hh - ll) - 0.5) + 0.67 * 0.66 * pv;
    const vc = Math.max(-0.999, Math.min(0.999, vOld));
    fOld = 0.5 * Math.log((1 + vc) / (1 - vc)) + 0.5 * (fOld == null ? 0 : fOld);
  }
  ok(Math.abs(fishRef[I] - fOld) > 0.05, 'the extra 0.66 factor changes the value visibly', { good: fishRef[I], old: fOld });
  const trig = r.at('Trigger');
  ok(near(trig, fishRef[I - 1], 1e-6), 'Trigger is Fisher[1]', { trig, want: fishRef[I - 1] });
}

/* =================================================== 5. SQUEEZE ========== */
console.log('\n[5] Squeeze Momentum uses highest/lowest midpoint and SMA(tr) Keltner bands');
{
  const closes = BARS.map((b) => b.close);
  const highs = BARS.map((b) => b.high);
  const lows = BARS.map((b) => b.low);
  const sma20 = smaRef(closes, 20);
  const dev = stdevRef(closes, 20).map((v) => (v == null ? null : 2.0 * v));
  const bbU = sma20.map((v, i) => (v == null || dev[i] == null ? null : v + dev[i]));
  const bbL = sma20.map((v, i) => (v == null || dev[i] == null ? null : v - dev[i]));
  const tr = trRef(BARS);
  const rangema = smaRef(tr, 20);
  const kcU = sma20.map((v, i) => (v == null || rangema[i] == null ? null : v + 1.5 * rangema[i]));
  const kcL = sma20.map((v, i) => (v == null || rangema[i] == null ? null : v - 1.5 * rangema[i]));
  const sqOn = BARS.map((b, i) => (bbU[i] == null || kcU[i] == null || bbL[i] == null || kcL[i] == null
    ? null : (bbU[i] < kcU[i] && bbL[i] > kcL[i])));
  const midSrc = closes.map((c, i) => {
    if (sma20[i] == null) return null;
    const hh = highestRef(BARS, 'high', i, 20);
    const ll = lowestRef(BARS, 'low', i, 20);
    if (hh == null || ll == null) return null;
    const midHL = (hh + ll) / 2;
    const mid = (midHL + sma20[i]) / 2;
    return c - mid;
  });
  const momRef = linregRef(midSrc, 20);
  const r = runBuiltin('squeeze');
  const mom = r.at('Momentum');
  ok(mom != null, 'Momentum has a value', mom);
  ok(relNear(mom, momRef[I], 2e-5), 'Momentum = linreg(close - avg(avg(highest(high),lowest(low)),sma(close)))',
    { got: mom, want: momRef[I] });
  let momDiff = 0;
  for (let i = I - 100; i <= I; i++) {
    const g = r.at('Momentum', i);
    if (momRef[i] == null) continue;
    if (g == null || Math.abs(g - momRef[i]) > Math.max(1e-7, Math.abs(momRef[i]) * 5e-5)) momDiff++;
  }
  ok(momDiff === 0, 'Momentum matches on the last 100 bars', momDiff);
  /* marker: 0 exactly where the squeeze is ON (BB inside KC) and NA elsewhere */
  const mark = r.vals('Squeeze');
  let markBad = 0, onCount = 0;
  for (let i = I - 100; i <= I; i++) {
    const expectOn = sqOn[i] === true;
    if (expectOn) onCount++;
    if (expectOn ? mark[i] !== 0 : mark[i] != null) markBad++;
  }
  ok(markBad === 0, 'squeeze marker matches BB-inside-SMA(tr)-KC on the last 100 bars', { markBad, onCount });
}

/* =================================================== 6. ta.kc ============ */
console.log('\n[6] ta.kc basis is an EMA (Keltner / Raschke)');
{
  const closes = BARS.map((b) => b.close);
  const basis = emaRef(closes, 20);
  const atr = rmaRef(trRef(BARS), 20);
  const r = runPine('//@version=6\nindicator("t")\n[b, u, l] = ta.kc(close, 20, 2)\nplot(b, "b")\nplot(u, "u")\nplot(l, "l")\nplot(ta.kcw(close, 20, 2), "w")\n');
  ok(near(r.at('b'), basis[I], 1e-7), 'ta.kc middle = ta.ema(close, 20)', { got: r.at('b'), want: basis[I] });
  ok(near(r.at('u'), basis[I] + 2 * atr[I], 1e-7), 'ta.kc upper = EMA + mult*ATR', { got: r.at('u') });
  ok(near(r.at('l'), basis[I] - 2 * atr[I], 1e-7), 'ta.kc lower = EMA - mult*ATR', { got: r.at('l') });
  ok(near(r.at('w'), 4 * atr[I], 1e-7), 'ta.kcw = upper - lower = 2*mult*ATR', { got: r.at('w') });
}

/* =================================================== 7. CORRELATION ===== */
console.log('\n[7] Correlation compares the chart with a second instrument');
{
  const src = BUILTIN_BY_TYPE.get('correlation').source;
  ok(/request\.security\s*\(/.test(src), 'Correlation fetches a second symbol with request.security');
  ok(/input\.symbol\s*\(/.test(src), 'Correlation has a Symbol input like TradingView');
  const symBars = {};
  const symKey = (src.match(/input\.symbol\s*\(\s*["']([A-Za-z0-9_:.^\/-]+)["']/) || [])[1];
  ok(!!symKey, 'the default symbol is a literal (static prefetch can find it)', symKey);
  if (symKey) symBars[symKey + '|60'] = PARTNER;
  const r = runPine(src, { symBars });
  const got = r.at('Correlation');
  const xs = [], ys = [];
  for (let i = I - 19; i <= I; i++) { xs.push(BARS[i].close); ys.push(PARTNER[i].close); }
  const want = pearsonRef(xs, ys);
  ok(got != null, 'Correlation has a value when the partner feed is present', got);
  ok(relNear(got, want, 1e-6), 'Correlation equals Pearson(close, partner close, 20)', { got, want });
  /* the old script correlated close with close[1]; that is ~1 on this feed */
  const lagX = [], lagY = [];
  for (let i = I - 19; i <= I; i++) { lagX.push(BARS[i].close); lagY.push(BARS[i - 1].close); }
  const auto = pearsonRef(lagX, lagY);
  ok(Math.abs(got - auto) > 0.05, 'Correlation is not the autocorrelation of close vs close[1]', { got, auto });
  const missing = runPine(src, { symBars: {} });
  ok(missing.errors.length === 0 && missing.at('Correlation') == null,
    'a missing partner symbol degrades to na without a runtime error', missing.errors.slice(0, 2));
}

/* =================================================== 8. NO REGRESSION === */
console.log('\n[8] catalog still compiles whole');
{
  let bad = [];
  for (const d of BUILTIN_INDICATORS) {
    const c = compile(d.source);
    if (!c.ok) bad.push(d.type + ': ' + (c.errors[0] && c.errors[0].message));
  }
  ok(bad.length === 0, 'all ' + BUILTIN_INDICATORS.length + ' built-ins compile', bad.slice(0, 3));
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
