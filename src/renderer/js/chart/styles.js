/**
 * Chart styles: Columns, HLC Area, Volume Candles (ROUND337 / roadmap P8-01)
 *
 * The engine already renders bars, candles, hollow, heikin, line, step, area,
 * baseline, high-low and renko. These three are the ones TradingView has that this
 * app did not, and each needs a DIFFERENT kind of work:
 *
 *   COLUMNS          a native `addHistogramSeries` — the value is the CLOSE, but a
 *                    histogram's baseline is a number, so the column is drawn FROM
 *                    `base` (zero by default). Plotting close against zero on a
 *                    1.0800 chart draws a column 1.08 tall and 0.0002 of it above
 *                    zero is invisible. So `columns()` returns the DELTA and the
 *                    series carries `base` separately.
 *
 *   HLC AREA         no native equivalent. The bar is a filled band between high and
 *                    low with the close as the line; this module produces the two
 *                    series it takes (high line and low line) and the caller wires
 *                    the fill. The interesting decision is the COLOUR: a bar whose
 *                    close is above the PREVIOUS close is up, not "close > open" —
 *                    for an HLC style there is no meaningful open, and borrowing the
 *                    candle rule would colour a gap-up inside bar red.
 *
 *   VOLUME CANDLES   body width by volume. There is no width in the series API, so
 *                    the body is drawn by making the OPEN/CLOSE CLIP inside the
 *                    high/low: a low-volume bar collapses toward its close, a high
 *                    one fills its range. The transform is pure and monotonic, so a
 *                    bigger volume is ALWAYS a fatter body.
 *
 * All three are pure transforms: `(bars) => rows`. No DOM, no chart handle, so the
 * gate can assert the geometry without a browser.
 *
 * @module chart/styles
 */

/** The three ids this module adds. The caller registers them in `App.STYLES`. */
const STYLE_IDS = ['columns', 'hlc', 'vcandles'];

/** Volume-relative body: the fraction of the high-low range the body fills. */
function bodyFraction(volume, maxVol) {
  const v = Number(volume);
  const m = Number(maxVol);
  if (!isFinite(v) || v < 0) return 0;
  if (!isFinite(m) || m <= 0) return 0;
  const f = v / m;
  return f < 0 ? 0 : (f > 1 ? 1 : f);
}

/** The largest volume in a window, for the relative-body scale. */
function maxVolume(bars) {
  let m = 0;
  for (const b of bars || []) {
    const v = Number(b && b.volume);
    if (isFinite(v) && v > m) m = v;
  }
  return m;
}

/**
 * COLUMNS: one row per bar, `{ time, value }` where value is `close - base`.
 *
 * The caller sets the histogram's `base` to the SAME number it passed here, so the
 * column grows from that line to the close. Passing the raw close would work only if
 * the base were zero, which for a price chart is off-screen.
 */
function columns(bars, base) {
  const b0 = Number(base);
  const origin = isFinite(b0) ? b0 : 0;
  const out = [];
  for (const b of bars || []) {
    if (!b || !isFinite(Number(b.time)) || !isFinite(Number(b.close))) continue;
    out.push({ time: Number(b.time), value: Number(b.close) - origin });
  }
  return out;
}

/** The default column base: the low of the window, so every column is positive and
 *  the chart looks like a column chart rather than a line with spikes under zero. */
function columnBase(bars) {
  let lo = Infinity;
  for (const b of bars || []) {
    const l = Number(b && b.low);
    if (isFinite(l) && l < lo) lo = l;
  }
  return isFinite(lo) ? lo : 0;
}

/**
 * HLC AREA: two series rows — the high and the low — plus a direction per bar.
 *
 * `direction` is `close vs the PREVIOUS close` (see the module note). The first bar
 * has no previous close, so it falls back to close vs open, which is the only
 * information available and does not mislead.
 *
 * Returns `{ high: [...], low: [...], colors: [...] }` with one colour per row so
 * the fill can alternate without a second pass over the bars.
 */
function hlc(bars, colors) {
  const up = (colors && colors.up) || '#089981';
  const down = (colors && colors.down) || '#f23645';
  const high = [];
  const low = [];
  const cols = [];
  let prevClose = null;
  for (const b of bars || []) {
    if (!b || !isFinite(Number(b.time))) continue;
    const h = Number(b.high), l = Number(b.low), c = Number(b.close);
    if (!isFinite(h) || !isFinite(l) || !isFinite(c)) continue;
    high.push({ time: Number(b.time), value: h });
    low.push({ time: Number(b.time), value: l });
    const isUp = prevClose == null ? (c >= Number(b.open)) : (c > prevClose);
    cols.push({ time: Number(b.time), color: isUp ? up : down, up: isUp });
    prevClose = c;
  }
  return { high, low, colors: cols };
}

/**
 * VOLUME CANDLES: an OHLC row whose body is clipped to a fraction of its own range,
 * so the body's height encodes volume.
 *
 * The rule, in order:
 *   up bar   : body from (high - range*f) to high
 *   down bar : body from low to (low + range*f)
 * and the WICKS are recomputed so they still reach the real high/low. The body never
 * inverts (a zero-volume bar is a flat line at one end, not a negative body), which
 * is what keeps the series API happy and the picture honest.
 *
 * `maxVol` is supplied by the caller (the whole visible window) so the scale does not
 * change as the user pans — a body that re-scales on every scroll reads as noise.
 */
function volumeCandles(bars, maxVol, colors) {
  const up = (colors && colors.up) || '#089981';
  const down = (colors && colors.down) || '#f23645';
  const m = Number(maxVol) > 0 ? Number(maxVol) : maxVolume(bars);
  const out = [];
  for (const b of bars || []) {
    if (!b || !isFinite(Number(b.time))) continue;
    const o = Number(b.open), h = Number(b.high), l = Number(b.low), c = Number(b.close);
    if (!isFinite(o) || !isFinite(h) || !isFinite(l) || !isFinite(c)) continue;
    const range = Math.max(0, h - l);
    const f = bodyFraction(b.volume, m);
    const bodyH = range * f;
    const isUp = c >= o;
    /* ROUND337: the row's open/close are the BODY EDGES, and they must read in the
       same direction as the bar does. An up bar's body top is the high, a down bar's
       body bottom is the low, and the OTHER edge sits one body-height inside — so
       open < close for an up bar and open > close for a down bar. The first version
       offset both edges from the CLOSE, which put a down bar's body above its close
       (open 90, close 97) and inverted what the pair means. */
    const top = isUp ? h : Math.min(h, Math.max(l, c + bodyH / 2));
    const bot = isUp ? Math.min(h, Math.max(l, c - bodyH / 2)) : l;
    /* ROUND337: for an UP bar the body must be `bodyH` tall, ANCHORED at the high —
       `[h - bodyH, h]`. Anchoring only the bottom at `c - bodyH/2` made the body
       `h - c + bodyH/2`, which is not the volume fraction at all (2.5 instead of 1.0
       on a 20-point range). The down branch already did the mirror of this. */
    const top2 = isUp ? h : l;
    const bot2 = isUp ? h - bodyH : l + bodyH;
    /* ROUND337: at zero volume the body has NO HEIGHT, and both edges must be the
       SAME price, sitting at the close. */
    const hiEdge = bodyH <= 0 ? c : Math.min(h, Math.max(l, Math.max(top2, bot2)));
    const loEdge = bodyH <= 0 ? c : Math.min(h, Math.max(l, Math.min(top2, bot2)));
    out.push({
      time: Number(b.time),
      /* the series draws open/close as the body and high/low as the wicks */
      open: isUp ? loEdge : hiEdge,
      close: isUp ? hiEdge : loEdge,
      high: h,
      low: l,
      color: isUp ? up : down,
      borderColor: isUp ? up : down,
      wickColor: isUp ? up : down,
      /* the ORIGINAL values, so a legend can print what the market did rather than
         what the drawing does */
      realOpen: o, realClose: c,
      fraction: Math.round(f * 1000) / 1000,
    });
  }
  return out;
}

export {
  STYLE_IDS, columns, columnBase, hlc, volumeCandles, bodyFraction, maxVolume,
};
