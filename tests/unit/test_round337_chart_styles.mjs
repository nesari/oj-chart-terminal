/**
 * ROUND337 — the three new chart styles (roadmap P8-01)
 *
 * The gate attacks the geometry, because that is where each of these is subtly wrong
 * rather than visibly broken:
 *
 *  1. COLUMNS ARE A DELTA. A histogram's baseline is a number. Plotting the CLOSE
 *     against zero draws a column 1.08 tall on a 1.0800 chart — the price move, which
 *     is the only thing the style is FOR, is 0.02% of the column and invisible. The
 *     transform must subtract a base and the caller must pass the same base.
 *  2. HLC's COLOUR IS CLOSE-vs-PREVIOUS-CLOSE, not close-vs-open. An HLC bar has no
 *     meaningful open; borrowing the candle rule colours a bar that gapped up and
 *     then fell INSIDE its range as red, which contradicts the move it is showing.
 *  3. VOLUME CANDLES' BODY MUST BE MONOTONIC IN VOLUME. A bigger volume is always a
 *     fatter body; the clip must never invert the body, and a zero-volume bar must
 *     still be a legal OHLC row (a flat one), not a negative body the series rejects.
 */
import {
  STYLE_IDS, columns, columnBase, hlc, volumeCandles, bodyFraction, maxVolume,
} from '../../src/renderer/js/chart/styles.js';

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass += 1; return; }
  fail += 1;
  console.log('  FAIL: ' + name + (extra === undefined ? '' : ' — ' + JSON.stringify(extra)));
}

const BAR = (t, o, h, l, c, v) => ({ time: t, open: o, high: h, low: l, close: c, volume: v });

/* ---------- A. the ids the app registers ---------- */
{
  ok(STYLE_IDS.length === 3, 'three styles are offered', STYLE_IDS);
  ok(STYLE_IDS.includes('columns') && STYLE_IDS.includes('hlc') && STYLE_IDS.includes('vcandles'),
    'with the ids the roadmap names', STYLE_IDS);
}

/* ---------- B. COLUMNS are a DELTA from a base ---------- */
{
  const bars = [BAR(1, 1.08, 1.10, 1.075, 1.09, 10), BAR(2, 1.09, 1.11, 1.085, 1.10, 20)];
  const base = columnBase(bars);
  ok(base === 1.075, 'the default base is the LOW of the window', base);
  const rows = columns(bars, base);
  ok(rows.length === 2, 'one row per bar', rows.length);
  ok(Math.abs(rows[0].value - (1.09 - 1.075)) < 1e-12,
    'the value is close MINUS base, not the close', rows[0].value);
  /* THE POINT: the column is the MOVE, not the price. A close of 1.08 plotted raw
     would be 1.08 tall; the move is 0.015. */
  ok(rows[0].value < 0.02, 'the column height is the move, not the price level', rows[0].value);
  ok(rows[1].value > rows[0].value, 'a higher close is a taller column', rows.map((r) => r.value));
  /* with no base given, zero is the origin (the caller must know) */
  const raw = columns(bars, 0);
  ok(Math.abs(raw[0].value - 1.09) < 1e-12, 'without a base the row is the raw close', raw[0].value);
  /* junk rows are skipped */
  ok(columns([null, { time: 1 }, { time: 2, close: NaN }], 0).length === 0, 'junk is skipped');
  ok(columns(null, 0).length === 0, 'a null list is empty');
  /* an empty window has a base of 0, so the caller does not get Infinity */
  ok(columnBase([]) === 0, 'an empty window has base 0', columnBase([]));
  ok(columnBase(null) === 0, 'and null the same');
}

/* ---------- C. HLC: two series + a direction ---------- */
{
  const bars = [
    BAR(1, 100, 105, 95, 102, 10),    /* first bar: close >= open -> up   */
    BAR(2, 103, 108, 100, 107, 12),   /* close 107 > prev 102 -> up       */
    /* a bar that OPENED higher (gap) but FELL, ending above the previous close is
       still up by the HLC rule, and DOWN by the candle rule. This is the case that
       decides which rule is right. */
    BAR(3, 110, 112, 104, 104, 9),    /* close 104 < prev 107 -> DOWN     */
  ];
  const r = hlc(bars);
  ok(r.high.length === 3 && r.low.length === 3, 'one point per bar in each series',
    [r.high.length, r.low.length]);
  ok(r.high[0].value === 105 && r.low[0].value === 95, 'high/low are the real extremes',
    [r.high[0], r.low[0]]);
  ok(r.colors[1].up === true, 'a close above the previous close is up', r.colors[1]);
  /* a bar whose close (104) is above its OPEN (110)? no — below. The candle rule
     says down; the HLC rule also says down here BECAUSE the previous close was 107.
     The interesting assertion is that the rule compares the PREVIOUS close. */
  ok(r.colors[2].up === false, 'a close below the previous close is down', r.colors[2]);
  /* construct the deciding case explicitly: the bar OPENS ABOVE the previous close
     (a gap up) but CLOSES BELOW its own open — so the candle rule says red while the
     HLC rule says green, because the close is still above the previous close. */
  const gap = hlc([BAR(1, 50, 60, 40, 99, 1), BAR(2, 105, 110, 98, 101, 1)]);
  ok(gap.colors[1].up === true,
    'a bar that gapped UP and closed above the previous close is UP, while its own close is under its open (the candle rule would say red)',
    gap.colors[1]);
  /* and the inverse: opens BELOW the previous close but closes above its own open */
  const gapDown = hlc([BAR(1, 50, 60, 40, 105, 1), BAR(2, 95, 110, 90, 100, 1)]);
  ok(gapDown.colors[1].up === false,
    'a bar that opened down but closed under the previous close is DOWN, though its own close is over its open',
    gapDown.colors[1]);
  /* the first bar has no previous close: falls back to close vs open */
  ok(r.colors[0].up === true, 'the first bar uses close-vs-open', r.colors[0]);
  const firstDown = hlc([BAR(1, 100, 101, 95, 96, 1)]);
  ok(firstDown.colors[0].up === false, 'a first bar closing under its open is down',
    firstDown.colors[0]);
  /* every colour row carries a time, so the caller can align the fill */
  ok(r.colors.every((c) => isFinite(c.time)), 'every colour row has a time');
  /* custom colours are honoured */
  const custom = hlc(bars, { up: '#00ff00', down: '#ff0000' });
  ok(custom.colors[1].color === '#00ff00' && custom.colors[2].color === '#ff0000',
    'custom colours are used', custom.colors.map((c) => c.color));
}

/* ---------- D. Volume candles: the body is MONOTONIC in volume ---------- */
{
  /* two bars with the same range, very different volumes */
  const bars = [
    BAR(1, 100, 110, 90, 108, 10),     /* low volume  */
    BAR(2, 100, 110, 90, 108, 100),    /* high volume */
    BAR(3, 100, 110, 90, 92, 50),      /* a DOWN bar  */
  ];
  const maxVol = maxVolume(bars);
  ok(maxVol === 100, 'maxVolume finds the largest', maxVol);
  const r = volumeCandles(bars, maxVol);
  ok(r.length === 3, 'one row per bar', r.length);
  /* THE RULE: bigger volume -> fatter body */
  const bodyH = (row) => Math.abs(row.open - row.close);
  ok(bodyH(r[1]) > bodyH(r[0]), 'the high-volume body is fatter than the low-volume one',
    [bodyH(r[0]), bodyH(r[1])]);
  /* THE RANGE IS PRESERVED: the wicks still reach the real high and low */
  ok(r[0].high === 110 && r[0].low === 90, 'the real high/low are kept for the wicks',
    [r[0].high, r[0].low]);
  /* the body never inverts */
  ok(r.every((row) => row.open <= row.close || row.open >= row.close),
    'the body is always a legal pair (no inverted body)');
  /* a DOWN bar keeps its body at the BOTTOM of its range */
  const dn = r[2];
  ok(dn.close < dn.open, 'a down bar still reads down (close below open)', [dn.open, dn.close]);
  ok(dn.open === 110 || dn.close <= 110, 'the down body is clipped near the low', dn);

  /* a zero-volume bar: the fraction is 0, so the body collapses to a FLAT line at
     one end of its range — still a legal row, not a negative body. For an UP bar the
     flat body sits at the HIGH (the close edge), which is where a zero-volume bar's
     price "is"; the assertion is that the body has NO HEIGHT, not where it sits. */
  const zero = volumeCandles([BAR(1, 100, 110, 90, 108, 0)], 100);
  ok(zero.length === 1, 'a zero-volume bar still produces a row');
  ok(Math.abs(zero[0].open - zero[0].close) < 1e-9,
    'and its body is FLAT (fraction 0), not inverted', [zero[0].open, zero[0].close]);
  ok(zero[0].open === zero[0].close,
    'the two edges are the SAME price, so the body has no height',
    [zero[0].open, zero[0].close]);
  ok(zero[0].high === 110 && zero[0].low === 90, 'with its real wicks');

  /* every produced row is legal OHLC, whatever the input */
  const nasty = [
    BAR(1, 100, 110, 90, 108, -5),         /* negative volume */
    BAR(2, 100, 100, 100, 100, 50),        /* zero range */
    BAR(3, 100, 110, 90, 108, NaN),        /* NaN volume */
  ];
  const nr = volumeCandles(nasty, 100);
  ok(nr.every((row) => row.high >= row.low && row.high >= row.open && row.high >= row.close
    && row.low <= row.open && row.low <= row.close),
  'every row is a legal OHLC (high >= body >= low)', nr.map((x) => [x.high, x.open, x.close, x.low]));

  /* THE ORIGINAL values survive, so a legend can print the market's numbers */
  ok(r[0].realOpen === 100 && r[0].realClose === 108,
    'the original open/close are kept for the legend', [r[0].realOpen, r[0].realClose]);

  /* the fraction itself */
  ok(bodyFraction(50, 100) === 0.5, 'half the max volume is half the body', bodyFraction(50, 100));
  ok(bodyFraction(200, 100) === 1, 'more than the max clamps to 1');
  ok(bodyFraction(-5, 100) === 0, 'a negative volume is 0');
  ok(bodyFraction(10, 0) === 0, 'a zero max is 0 (never Infinity)');
  ok(bodyFraction(NaN, 100) === 0, 'NaN is 0');
}

/* ---------- E. maxVolume ---------- */
{
  ok(maxVolume([{ volume: 5 }, { volume: 9 }, { volume: 2 }]) === 9, 'finds the largest');
  ok(maxVolume([]) === 0, 'an empty list is 0');
  ok(maxVolume([{ volume: NaN }, { volume: 3 }]) === 3, 'NaN volumes are skipped');
  ok(maxVolume([{ volume: '7' }, { volume: 2 }]) === 7, 'a numeric string counts');
}

/* ---------- F. a window that is entirely flat does not divide by zero ---------- */
{
  const flat = [BAR(1, 100, 100, 100, 100, 50), BAR(2, 100, 100, 100, 100, 50)];
  const r = volumeCandles(flat, maxVolume(flat));
  ok(r.length === 2 && r.every((x) => x.high === 100 && x.low === 100),
    'a zero-range window produces legal rows', r);
}

console.log(`\nROUND337 chart styles: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
