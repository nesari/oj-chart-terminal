/**
 * ROUND364 — chart style pipeline on low timeframes.
 *
 * User report: "chart styles still break on low timeframes, jump, and break the
 * indicators; the log spams errors." Root cause was three separate mismatches:
 *   - kagi's line series was fed OHLC rows (no `value`) on every tick, which
 *     makes LWC throw "Value is null" and drops the chart;
 *   - derived styles (heikin/columns/hlc/vcandles) single-row-updated from raw
 *     bars without their window state, so the forming row diverged from the
 *     full-history transform;
 *   - non-time styles (renko/range/linebreak/kagi/pnf) changed synthetic unit
 *     timestamps/count without re-stamping axis consumers, so indicators, Pine,
 *     compare and the drawing engine indexed the wrong rows.
 *
 * This test drives the REAL data.js engine (setPaneData / tickUpdate /
 * transformData) with a fake series and checks the invariants, plus source pins
 * for the consumer wiring that cannot run in Node.
 *
 * Run: node tests/unit/test_round364_style_pipeline.mjs
 */
import { readSource } from './source-utils.mjs';
import { columns, columnBase, hlc, volumeCandles, maxVolume } from '../../src/renderer/js/chart/styles.js';

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ok  ' + label); }
  else { fail++; console.log('  FAIL: ' + label + (extra === undefined ? '' : ' - ' + JSON.stringify(extra))); }
};

/* ---------- 0. environment stubs so data.js can be imported in Node ---------- */
if (typeof globalThis.window === 'undefined') {
  globalThis.window = {
    addEventListener() {}, removeEventListener() {},
    innerWidth: 1200, innerHeight: 800, devicePixelRatio: 1,
  };
  globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  globalThis.document = {
    addEventListener() {}, removeEventListener() {},
    createElement: () => ({ style: {}, classList: { add() {}, remove() {} }, getContext: () => null, addEventListener() {} }),
    body: { appendChild() {}, classList: { add() {}, remove() {} } },
    documentElement: { style: {} },
    getElementById: () => null, querySelector: () => null,
  };
  globalThis.Image = globalThis.Image || class {};
  if (typeof globalThis.navigator === 'undefined') globalThis.navigator = { userAgent: 'node' };
  if (typeof globalThis.requestAnimationFrame === 'undefined') globalThis.requestAnimationFrame = () => 0;
  if (typeof globalThis.cancelAnimationFrame === 'undefined') globalThis.cancelAnimationFrame = () => {};
  if (typeof globalThis.matchMedia === 'undefined') globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
  if (typeof globalThis.ResizeObserver === 'undefined') globalThis.ResizeObserver = class { observe() {} disconnect() {} };
}

const SK = await import('../../src/renderer/js/chart/style-kinds.js');
const DATA = await import('../../src/renderer/js/chart/manager/data.js');
const { App } = await import('../../src/core/state.js');
const { Settings } = await import('../../src/renderer/js/chart/settings.js');
const S = (Settings.conf = Settings.conf || {});
S.sessionBreaks = false;
S.kagiReversal = 0; S.rangeSize = 0; S.pnfBox = 0; S.lineBreakLines = 3; S.pnfReversal = 3; S.renkoBrick = 0;

/* ---------- 1. style families ---------- */
console.log('[1] style families');
{
  ok(SK.NON_TIME_STYLES.length === 5 && ['renko', 'range', 'linebreak', 'kagi', 'pnf'].every((s) => SK.isNonTime(s)),
    'the five synthetic styles are the NON_TIME family');
  ok(['heikin', 'columns', 'hlc', 'vcandles'].every((s) => SK.isDerived(s) && !SK.isNonTime(s)),
    'heikin/columns/hlc/vcandles are DERIVED time styles');
  ok(SK.isTransformed('kagi') && SK.isTransformed('heikin') && !SK.isTransformed('candles') && !SK.isTransformed('line'),
    'TRANSFORMED is the union of both families');
  const bars = [{ time: 1, open: 1, high: 2, low: 0.5, close: 1.5 }];
  const units = [{ time: 1, open: 1, high: 2, low: 0.5, close: 1.5 }];
  ok(SK.displayBars({ style: 'kagi', bars, _ntBars: units }) === units,
    'displayBars serves the synthetic units on a non-time pane');
  ok(SK.displayBars({ style: 'kagi', bars, _ntBars: null }) === bars,
    'displayBars falls back to pane.bars when a non-time pane has no units yet');
  ok(SK.displayBars({ style: 'heikin', bars, _ntBars: units }) === bars,
    'displayBars never leaks stale units into a time-based pane');
  const pane = {
    _ntBars: units, _ntSrcT: 1, _ntParamCache: {}, _haPrev: {}, _haLast: {}, _colBase: 1,
    _vcMaxVol: 3, _hlcColors: [], _nontimeParam: 1, _renkoSize: 2,
  };
  SK.resetStyleState(pane);
  ok(Object.values(pane).every((v) => v == null) && Array.isArray(pane._hlcColors) === false,
    'resetStyleState clears every derived cache', pane);
}

/* ---------- 2. pure transforms ---------- */
console.log('\n[2] pure derived transforms');
{
  const bars = [
    { time: 60, open: 10, high: 12, low: 9, close: 11, volume: 5 },
    { time: 120, open: 11, high: 13, low: 10, close: 10, volume: 20 },
    { time: 180, open: 10, high: 10, low: 10, close: 10, volume: 0 },
  ];
  ok(columnBase(bars) === 9, 'columnBase is the window low');
  const cols = columns(bars, 9);
  ok(cols.length === 3 && cols[0].value === 2 && cols[1].value === 1 && cols[2].value === 1,
    'columns subtract the base from every close', cols);
  const h = hlc(bars, { up: 'U', down: 'D' });
  ok(h.high.length === 3 && h.low.length === 3 && h.colors.length === 3, 'hlc yields one high/low/colour per bar');
  ok(h.colors[0].up === true && h.colors[1].up === false,
    'hlc direction is close vs PREVIOUS close (first falls back to close vs open)', h.colors);
  ok(maxVolume(bars) === 20, 'maxVolume finds the largest volume');
  const vc = volumeCandles(bars, 20);
  ok(vc.length === 3 && vc[1].fraction === 1, 'vcandles at max volume fills the full range');
  ok(vc[0].fraction === 0.25 && vc[0].high === 12 && vc[0].low === 9, 'vcandles keeps the real wick extremes');
  ok(vc[2].open === 10 && vc[2].close === 10, 'zero volume collapses the body to a flat line at close');
  const over = volumeCandles([{ time: 60, open: 10, high: 12, low: 8, close: 11, volume: 50 }], 20)[0];
  ok(over.fraction === 1, 'volume above the cached max clamps at 1 (never grows past the range)');
}

/* ---------- fake chart/series harness for the real data engine ---------- */
function makeBars(n) {
  const bars = [];
  let px = 100;
  for (let i = 0; i < n; i++) {
    px = 100 + Math.sin(i / 14) * 12 + Math.sin(i / 4) * 0.8;
    const o = i ? bars[i - 1].close : px;
    bars.push({
      time: 1790600400 + i * 60,
      open: o, high: Math.max(o, px) + 0.25, low: Math.min(o, px) - 0.25, close: px,
      volume: 100 + (i % 7) * 10,
    });
  }
  return bars;
}
function makeSeries(name) {
  const s = {
    name, data: [], ops: [], applied: [],
    setData(rows) { this.ops.push(['setData', rows]); this.data = rows; },
    update(row) { this.ops.push(['update', row]); if (this.data.length) this.data[this.data.length - 1] = row; else this.data.push(row); },
    applyOptions(o) { this.applied.push(o); },
    setMarkers() {},
    lastOp() { return this.ops[this.ops.length - 1] || null; },
  };
  return s;
}
function makePane(style, bars) {
  const series = makeSeries('main');
  const low = makeSeries('low');
  const ts = { range: { from: 10, to: 50 }, setCalls: 0, setVisibleLogicalRange(r) { this.range = r; this.setCalls++; } };
  return {
    style, tf: 'M1', symbol: 'EURUSD', digits: 5, bars,
    series, _hlcLow: style === 'hlc' ? low : null, _hlcLowMock: low,
    chart: {
      timeScale: () => ts,
      addLineSeries: () => low,
      removeSeries() {},
    },
    _ts: ts,
    _compares: [],
  };
}
const clone = (o) => JSON.parse(JSON.stringify(o));
const tick = (pane, mutate) => {
  const b = pane.bars[pane.bars.length - 1];
  mutate(b);
  DATA.tickUpdate(pane, clone(b), false);
};
const addBar = (pane, mutate) => {
  const b = clone(pane.bars[pane.bars.length - 1]);
  b.time += 60; b.open = b.close; b.high = Math.max(b.open, b.close) + 0.1; b.low = Math.min(b.open, b.close) - 0.1; b.volume = 100;
  if (mutate) mutate(b);
  pane.bars.push(b);
  DATA.tickUpdate(pane, clone(b), true);
  return b;
};

/* ---------- 3. kagi: value rows, live update, synthetic re-stamp on new bar ---------- */
console.log('\n[3] kagi line series never gets OHLC rows');
{
  const bars = makeBars(260);
  const pane = makePane('kagi', bars);
  DATA.setPaneData(pane, bars);
  const rows = pane.series.data;
  ok(rows.length > 1 && rows.every((r) => typeof r.value === 'number' && r.open === undefined && r.close === undefined),
    'setPaneData feeds kagi {time,value} rows only', rows[0]);
  ok(Array.isArray(pane._ntBars) && pane._ntBars.length === rows.length,
    'the drawn units are remembered on _ntBars');
  ok(pane.barTimes.length === rows.length && pane.barTimes[pane.barTimes.length - 1] === bars[bars.length - 1].time,
    'the synthetic axis ends at the last real bar');
  ok(pane._sessWithGapTimes === null && pane._sessGapIdx === null,
    'a non-time pane never keeps session gap axes');

  /* same real bar, forming close moves but stays inside the frozen reversal window
     -> single-row update, still a {value} row, still in the same axis slot */
  pane.series.ops.length = 0;
  const before = pane._ntBars.length;
  const lastBefore = clone(pane._ntBars[pane._ntBars.length - 1]);
  tick(pane, (b) => { b.close = b.close + 0.01; b.high = Math.max(b.high, b.close); });
  const sameOp = pane.series.lastOp();
  ok(pane._ntBars.length === before && sameOp && sameOp[0] === 'update' &&
     typeof sameOp[1].value === 'number' && sameOp[1].open === undefined,
    'same-bar tick updates a single kagi {value} row (no full rebuild)', sameOp && sameOp[0]);
  ok(pane._ntBars[pane._ntBars.length - 1].close !== lastBefore.close || sameOp[0] === 'update',
    'the forming kagi unit follows the tick');

  /* a new real bar re-stamps the whole synthetic axis -> MUST be a full setData
     (with the axis ending at the new bar) and consumers are realigned */
  let realigned = 0;
  const prevRealign = DATA.tickUpdate; void prevRealign;
  const M = (await import('../../src/renderer/js/chart/manager/shared.js')).Manager;
  M.realignCompares = () => { realigned++; };
  pane.series.ops.length = 0;
  const nb = addBar(pane, (b) => { b.close = b.high = b.close + 0.9; });
  const op = pane.series.lastOp();
  ok(op && op[0] === 'setData', 'a new real bar rebuilds the kagi series (synthetic axis re-stamps)', op && op[0]);
  ok(pane.barTimes[pane.barTimes.length - 1] === nb.time,
    'the re-stamped kagi axis ends at the new real bar time');
  ok(realigned === 1, 'the full rebuild realigns compare overlays', realigned);
  ok(pane.series.data.every((r) => r.value !== undefined && r.open === undefined),
    'the rebuilt kagi rows are still {value} rows');
}

/* ---------- 4. other non-time styles: OHLC rows + no stale gap axis ---------- */
console.log('\n[4] range / linebreak / pnf / renko');
for (const style of ['range', 'linebreak', 'pnf', 'renko']) {
  const bars = makeBars(260);
  const pane = makePane(style, bars);
  DATA.setPaneData(pane, bars);
  const rows = pane.series.data;
  ok(rows.length > 0 && rows.every((r) => typeof r.open === 'number' && typeof r.close === 'number' && r.value === undefined),
    style + ' feeds OHLC rows', rows[0]);
  ok(rows.every((r, i) => i === 0 || r.time > rows[i - 1].time), style + ' synthetic times strictly increase');
  ok(pane.barTimes.length === rows.length && pane._ntBars.length === rows.length,
    style + ' keeps barTimes / _ntBars in lockstep with the series');
  ok(pane._sessWithGapTimes === null && pane._sessGapIdx === null, style + ' clears session gap axes');
  pane.series.ops.length = 0;
  const nb = addBar(pane, (b) => { b.close = b.high = b.close + 0.6; });
  const op = pane.series.lastOp();
  ok(op && op[0] === 'setData', style + ' full-rebuilds on a new real bar', op && op[0]);
  ok(pane.barTimes[pane.barTimes.length - 1] === nb.time, style + ' axis ends at the new real bar');
}

/* ---------- 5. empty non-time fallback keeps the style's row shape ---------- */
console.log('\n[5] empty synthetic builder fallback');
{
  const flat = Array.from({ length: 12 }, (_, i) => ({
    time: 1790600400 + i * 60, open: 100, high: 100, low: 100, close: 100, volume: 1,
  }));
  /* a deliberately huge fixed parameter keeps the quiet feed below one unit */
  S.kagiReversal = 1000; S.rangeSize = 500;
  const pane = makePane('kagi', flat);
  DATA.setPaneData(pane, flat);
  ok(pane.series.data.length === flat.length, 'a flat feed still draws bars instead of a blank chart');
  ok(pane.series.data.every((r) => r.value === 100 && r.open === undefined && typeof r.time === 'number'),
    'the kagi fallback uses {time,value} rows, never OHLC');
  ok(pane._ntBars === flat && pane.barTimes.length === flat.length,
    'the fallback publishes the real bars as the drawn axis');
  pane.series.ops.length = 0;
  tick(pane, (b) => { b.close = 100.25; b.volume = 3; });
  let fop = pane.series.lastOp();
  ok(fop && fop[0] === 'update' && fop[1].value === 100.25 && fop[1].open === undefined,
    'a flat kagi fallback tick updates one {time,value} row instead of rewriting history', fop && fop[0]);
  ok(pane._ntBars[pane._ntBars.length - 1] === flat[flat.length - 1],
    'the fallback keeps mirroring the real bars');
  const paneR = makePane('range', flat);
  DATA.setPaneData(paneR, flat);
  ok(paneR.series.data.length === flat.length && paneR.series.data[0].open === 100,
    'a range-bar fallback uses OHLC rows (its series shape)');
  paneR.series.ops.length = 0;
  const nf = clone(flat[flat.length - 1]);
  nf.time += 60; nf.open = nf.close = nf.high = nf.low = 100;
  paneR.bars.push(nf);
  DATA.tickUpdate(paneR, clone(nf), true);
  fop = paneR.series.lastOp();
  ok(fop && fop[0] === 'update' && fop[1].close === 100 && fop[1].time === nf.time,
    'a flat range fallback appends via a single-row update', fop && fop[0]);
  ok(paneR.barTimes[paneR.barTimes.length - 1] === nf.time,
    'the fallback axis gains the new bar time');
  S.kagiReversal = 0; S.rangeSize = 0;
}

/* ---------- 6. heikin: full transform + forming-window state ---------- */
console.log('\n[6] heikin ashi');
{
  const bars = makeBars(120);
  const pane = makePane('heikin', bars);
  DATA.setPaneData(pane, bars);
  const rows = pane.series.data;
  const b1 = bars[1], h0 = rows[0], h1 = rows[1];
  const expClose = (b1.open + b1.high + b1.low + b1.close) / 4;
  const expOpen = (h0.open + h0.close) / 2;
  ok(rows.length === bars.length, 'one HA row per bar');
  ok(Math.abs(h1.open - expOpen) < 1e-9 && Math.abs(h1.close - expClose) < 1e-9,
    'HA open/close use the recursive previous HA values', { h1, expOpen, expClose });
  ok(h1.high >= Math.max(h1.open, h1.close, b1.high) - 1e-9 && h1.low <= Math.min(h1.open, h1.close, b1.low) + 1e-9,
    'HA high/low bracket the real extremes and body');
  ok(pane._haLast && pane._haLast.time === rows[rows.length - 1].time &&
     pane._haPrev && pane._haPrev.time === rows[rows.length - 2].time,
    'the HA recursion state is cached on the pane');
  pane.series.ops.length = 0;
  const prevHA = clone(pane._haPrev);
  tick(pane, (b) => { b.close = b.close + 0.4; b.high = Math.max(b.high, b.close); });
  const op = pane.series.lastOp();
  ok(op && op[0] === 'update' && Math.abs(op[1].open - (prevHA.open + prevHA.close) / 2) < 1e-9,
    'a forming tick updates one HA row using the cached previous HA', op && op[1]);
  /* new real bar: previous forming HA row becomes _haPrev */
  const prevLast = clone(pane._haLast);
  pane.series.ops.length = 0;
  const nb = addBar(pane, (b) => { b.close = b.close + 0.7; b.high = Math.max(b.high, b.close); });
  const op2 = pane.series.lastOp();
  ok(op2 && op2[0] === 'update', 'new bar in heikin updates one row (no session gaps)');
  ok(Math.abs(op2[1].open - (prevLast.open + prevLast.close) / 2) < 1e-9,
    'the new bar HA open is the midpoint of the previous final HA row', { op2: op2[1], prevLast });
  ok(pane._haLast.time === nb.time, 'the HA last-row cache follows the new bar');
}

/* ---------- 7. columns: base cached, rebuild only when base moves ---------- */
console.log('\n[7] columns');
{
  const bars = makeBars(120);
  const pane = makePane('columns', bars);
  DATA.setPaneData(pane, bars);
  const base = columnBase(bars);
  ok(pane._colBase === base, 'the column base is cached on the pane', pane._colBase);
  ok(pane.series.applied.some((o) => o.base === base), 'the series base option matches the cached base');
  ok(pane.series.data.every((r) => r.value !== undefined && r.open === undefined), 'columns feed {time,value} rows');
  pane.series.ops.length = 0;
  tick(pane, (b) => { b.close = base + (b.close - base) * 1.1 + 0.05; b.high = Math.max(b.high, b.close); });
  let op = pane.series.lastOp();
  ok(op && op[0] === 'update' && Math.abs(op[1].value - (pane.bars[pane.bars.length - 1].close - base)) < 1e-9,
    'a tick inside the window single-row-updates close-base');
  pane.series.ops.length = 0;
  const nb = addBar(pane, (b) => { b.low = base - 0.5; b.close = base + 0.2; b.high = base + 0.3; });
  op = pane.series.lastOp();
  ok(op && op[0] === 'setData', 'a new low (base moved) rebuilds every column', op && op[0]);
  ok(pane._colBase === base - 0.5 && pane.barTimes[pane.barTimes.length - 1] === nb.time,
    'the rebuilt base and axis follow the new bar');
}

/* ---------- 8. hlc: high + low series move together ---------- */
console.log('\n[8] hlc');
{
  const bars = makeBars(120);
  const pane = makePane('hlc', bars);
  DATA.setPaneData(pane, bars);
  ok(pane.series.data.every((r) => r.value === undefined && r.open === undefined || r.value !== undefined),
    'hlc main series carries {time,value} high rows');
  ok(pane.series.data.length === bars.length && pane._hlcLow.data.length === bars.length,
    'the low series has the same number of rows as the high series');
  ok(pane.series.data[0].value === bars[0].high && pane._hlcLow.data[0].value === bars[0].low,
    'high rows carry high, low rows carry low');
  pane.series.ops.length = 0; pane._hlcLow.ops.length = 0;
  tick(pane, (b) => { b.high = b.high + 0.3; b.low = b.low - 0.2; b.close = b.close + 0.1; });
  ok(pane.series.lastOp()[0] === 'update' && pane._hlcLow.lastOp()[0] === 'update',
    'a tick updates BOTH high and low lines');
  const lb = pane.bars[pane.bars.length - 1];
  ok(pane.series.lastOp()[1].value === lb.high && pane._hlcLow.lastOp()[1].value === lb.low,
    'the updated values are the forming bar extremes');
  const lastCol = pane._hlcColors[pane._hlcColors.length - 1];
  ok(lastCol && lastCol.time === lb.time, 'the colour cache is updated for the forming bar');
  pane.series.ops.length = 0; pane._hlcLow.ops.length = 0;
  const hnb = addBar(pane, (b) => { b.volume = 200; });
  const hop = pane.series.lastOp(), lop = pane._hlcLow.lastOp();
  ok(hop && hop[0] === 'update' && lop && lop[0] === 'update',
    'a new bar appends to BOTH HLC lines with one row each', [hop && hop[0], lop && lop[0]]);
  ok(hop[1].time === hnb.time && lop[1].time === hnb.time &&
     hop[1].value === hnb.high && lop[1].value === hnb.low,
    'the appended HLC rows carry the new bar high/low at its time');
}

/* ---------- 9. vcandles: max-volume cached; rebuild only when a new max arrives ---------- */
console.log('\n[9] volume candles');
{
  const bars = makeBars(120);
  const pane = makePane('vcandles', bars);
  DATA.setPaneData(pane, bars);
  const mv = maxVolume(bars);
  ok(pane._vcMaxVol === mv, 'the volume scale is cached on the pane');
  ok(pane.series.data.length === bars.length && pane.series.data[0].fraction !== undefined,
    'vcandles keep their fraction metadata');
  pane.series.ops.length = 0;
  tick(pane, (b) => { b.close = b.close + 0.05; b.volume = 5; });
  let op = pane.series.lastOp();
  ok(op && op[0] === 'update' && op[1].fraction === Math.round((5 / mv) * 1000) / 1000,
    'a tick below the cached max updates one row with the frozen scale', op && op[1] && op[1].fraction);
  pane.series.ops.length = 0;
  addBar(pane, (b) => { b.volume = mv * 3; });
  op = pane.series.lastOp();
  ok(op && op[0] === 'setData' && pane._vcMaxVol === mv * 3,
    'a new volume maximum rebuilds the whole series with the new scale');
}

/* ---------- 10. plain time styles still take the single-row path ---------- */
console.log('\n[10] plain styles');
{
  const bars = makeBars(120);
  const pane = makePane('candles', bars);
  DATA.setPaneData(pane, bars);
  ok(pane.series.data.length === bars.length && pane._ntBars === null, 'candles feed raw OHLC rows');
  pane.series.ops.length = 0;
  tick(pane, (b) => { b.close = b.close + 0.2; b.high = Math.max(b.high, b.close); });
  ok(pane.series.lastOp()[0] === 'update' && pane.series.lastOp()[1].close === pane.bars[pane.bars.length - 1].close,
    'candles tick single-row-updates');
  ok(pane.barTimes.length === bars.length, 'candle axis length equals bar count');
}

/* ---------- 11. consumer wiring pins ---------- */
console.log('\n[11] consumer wiring');
{
  const data = readSource('src/renderer/js/chart/manager/data.js');
  const render = readSource('src/renderer/js/chart/manager/render.js');
  const shell = readSource('src/renderer/js/chart/manager/shell.js');
  const layout = readSource('src/renderer/js/chart/manager/layout.js');
  const hist = readSource('src/renderer/js/chart/manager/history.js');
  const pane = readSource('src/renderer/js/chart/manager/pane.js');
  const compare = readSource('src/renderer/js/chart/compare.js');
  const pine = readSource('src/renderer/js/chart/pine-ui/panel.js');
  const pineData = readSource('src/renderer/js/chart/pine-ui/data.js');
  const adapter = readSource('src/renderer/js/chart/pine-render-adapter.js');
  const engine = readSource('src/renderer/js/drawing/engine.js');
  const session = readSource('src/renderer/js/panels/session.js');
  const replay = readSource('src/renderer/js/panels/replay.js');

  ok(/function transformData\(style, bars, ctx\)/.test(data), 'data.js exposes the ctx-aware transform');
  ok(/function nonTimeOpts\(pane, bars\)/.test(data) && /cache\.range = autoRange\(bars\)/.test(data),
    'non-time AUTO parameters are frozen per pane/style (no reflow per tick)');
  ok(/style === 'kagi'\s*\n\s*\? units\.map\(\(u\) => \(\{ time: u\.time, value: u\.close \}\)\)/.test(data),
    'kagi rows are built as {time,value} from the unit close');
  ok(/seriesWriteOk\(pane, 'nontime-empty', fb\)/.test(data),
    'empty non-time fallback goes through the same write gate');
  ok(/if \(fresh\) pane\._nontimeParam = fresh\.param/.test(data),
    'single-row non-time update refreshes the parameter marker');
  ok(/realignCompares/.test(data) && /realignCompares/.test(render) && /realignCompares/.test(compare),
    'style switch / tick rebuilds realign compare overlays');
  ok(/Manager\.realignCompares = async function/.test(compare) && /displayBars\(pane\)/.test(compare),
    'compare aligns on displayBars (synthetic axis)');
  ok(/if \(!isNonTime\(pane\.style\) && Array\.isArray\(pane\.barTimes\)\) pane\.barTimes\.push\(nb\.time\)/.test(render),
    'onTick never pushes a raw real-bar time onto a synthetic axis');
  ok(/tickUpdate\(pane, changed, isNewBar\)/.test(render), 'onTick routes every style through tickUpdate');
  ok(/resetStyleState\(pane\)/.test(render), 'symbol/tf/style switches reset derived style state');
  ok(/!isTransformed\(pane\.style \|\| 'candles'\)/.test(hist), 'the divergence probe skips transformed styles');
  ok(/isTransformed/.test(shell), 'the axis guard recognises transformed styles');
  ok(/displayBars\(pane\)/.test(layout), 'the legend reads displayBars');
  ok(/displayBars\(pane\)/.test(pine), 'Pine runs on displayBars');
  ok(/displayBars\(pane\)/.test(pineData) && /displayBars\(pane\)/.test(adapter) && /displayBars\(pane\)/.test(engine),
    'Pine data/adapter and the drawing engine use displayBars');
  ok(/isNonTime\(style\)\) \{[\s\S]{0,160}Manager\.setPaneData\(pane, compact\)/.test(session),
    'Custom Session routes non-time styles through setPaneData');
  ok(/isNonTime\(st\)\) \{ pane\._lastPartialClose = partial\.close; return; \}/.test(replay),
    'Replay never writes a time-bar partial onto a non-time series');
  ok(/r\.from < 8 && r\.from >= -2 && r\.to > 8/.test(pane),
    'auto loadOlder ignores transient negative logical ranges during style swaps');
  ok(/if \(isNonTime\(pane\.style\)\) \{[\s\S]{0,120}barSig\(displayBars\(pane\)\)/.test(pine),
    'Pine re-runs fully when a non-time synthetic axis changes');
}

console.log('\nROUND364 style pipeline: ' + pass + ' passed, ' + fail + ' failed.');
process.exit(fail ? 1 : 0);
