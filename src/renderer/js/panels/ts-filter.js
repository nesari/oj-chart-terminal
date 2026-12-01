/**
 * Time & Sales: filtering, classification, aggregation (ROUND332 / roadmap P7-01)
 *
 * The panel is a firehose: a liquid symbol pushes tens of ticks a second, and a raw
 * list is unreadable the moment it is full. The three things that make it READABLE
 * are pure decisions, so they live here and are tested without a DOM:
 *
 *   CLASSIFY  was this tick a buy or a sell?
 *   FILTER    which ticks pass the user's minimum volume?
 *   AGGREGATE the summary numbers (count, buy%, volume) for the header
 *
 * HOW A TICK IS CLASSIFIED, and why not just one rule:
 *   1. price at/above the ASK   -> BUY  (someone crossed the spread to buy)
 *   2. price at/below the BID   -> SELL (someone crossed to sell)
 *   3. otherwise the price is INSIDE the spread. The demo feed (and a quiet market)
 *      prints mid-price ticks constantly, so rule 1 and 2 would label almost
 *      everything "neutral" and the colour would mean nothing.
 *      Fall back to the TICK RULE: above the previous price = buy, below = sell.
 *      That is the classic Lee-Ready fallback and it is what makes the column
 *      readable on a feed that never crosses.
 *
 * The classification is deliberately NOT "compare with the bar close" — that mixes
 * two time scales and paints a whole second the same colour.
 *
 * @module panels/ts-filter
 */

const SIDE = { BUY: 'buy', SELL: 'sell', MID: 'mid' };

/**
 * Classify one tick. `prev` is the previous PRINTED price (null on the first tick).
 * Returns 'buy' | 'sell' | 'mid'.
 */
function classify(tick, prev) {
  if (!tick) return SIDE.MID;
  const px = Number(tick.price);
  const bid = Number(tick.bid);
  const ask = Number(tick.ask);
  if (!isFinite(px)) return SIDE.MID;
  /* 1/2: the price crossed (or sits at) a side of the book */
  if (isFinite(ask) && ask > 0 && px >= ask) return SIDE.BUY;
  if (isFinite(bid) && bid > 0 && px <= bid) return SIDE.SELL;
  /* 3: inside the spread — the tick rule decides, and an unchanged price is mid.
     ROUND332 BUGFIX: `Number(null)` is 0, so a FIRST tick (prev == null) became
     "price > 0" and every opening mid print was labelled a buy. The nullish check
     must come before the numeric conversion — the same trap R327 hit. */
  if (prev == null || prev === '') return SIDE.MID;
  const p = Number(prev);
  if (!isFinite(p)) return SIDE.MID;
  if (px > p) return SIDE.BUY;
  if (px < p) return SIDE.SELL;
  return SIDE.MID;
}

/**
 * The ticks that pass the filter.
 *
 * `minVol` is inclusive (`>=`): a user who types 50 expects to SEE the 50s, and an
 * exclusive bound that silently hides the boundary value is the kind of off-by-one
 * that makes a filter look "almost right".
 */
function filter(ticks, opts) {
  const o = opts || {};
  const minVol = Number(o.minVol);
  const lo = isFinite(minVol) && minVol > 0 ? minVol : 0;
  const list = ticks || [];
  if (lo <= 0) return list.slice();
  return list.filter((t) => {
    const v = Number(t && t.volume);
    /* a tick with NO volume is not evidence of a small trade — an absent field is
       not a zero. Dropping it under a volume filter is the honest choice: the user
       asked for "at least N", and "unknown" does not satisfy that. */
    return isFinite(v) && v >= lo;
  });
}

/** The largest volume in a set, for the highlight threshold and the header. */
function maxVolume(ticks) {
  let m = 0;
  for (const t of ticks || []) {
    const v = Number(t && t.volume);
    if (isFinite(v) && v > m) m = v;
  }
  return m;
}

/**
 * The "large trade" threshold: a tick is highlighted when its volume is at least
 * `pct` of the LARGEST volume in the visible window.
 *
 * Relative, not absolute: "big" depends on the symbol. 50 lots is enormous on
 * EURUSD and nothing on a futures contract, and a fixed number would highlight
 * everything or nothing depending on what the user is watching.
 *
 * The floor stops a quiet window from highlighting trivial trades: when the largest
 * tick is tiny, `pct` of it is tinier still, and every row would glow.
 */
function largeThreshold(ticks, pct, floor) {
  const f = Number(floor);
  const min = isFinite(f) && f > 0 ? f : 1;
  const m = maxVolume(ticks);
  if (!(m > 0)) return Infinity;
  const p = Number(pct);
  const share = isFinite(p) && p > 0 && p <= 1 ? p : 0.5;
  return Math.max(min, m * share);
}

/**
 * Header numbers for the VISIBLE window.
 *
 * `buyPct` is share of VOLUME (not of tick count): one 100-lot buy and ninety
 * 1-lot sells is a buying market by volume and a selling one by count, and volume is
 * what moved the price. Returns `{ n, buy, sell, mid, vol, buyVol, sellVol, buyPct }`.
 */
function summary(ticks, prevOf) {
  const list = ticks || [];
  let buy = 0, sell = 0, mid = 0, vol = 0, buyVol = 0, sellVol = 0;
  list.forEach((t, i) => {
    const side = classify(t, prevOf ? prevOf(i) : (i > 0 ? list[i - 1].price : null));
    const v = Number(t && t.volume);
    const vv = isFinite(v) ? v : 0;
    if (side === SIDE.BUY) { buy++; buyVol += vv; }
    else if (side === SIDE.SELL) { sell++; sellVol += vv; }
    else mid++;
    vol += vv;
  });
  const sided = buyVol + sellVol;
  return {
    n: list.length, buy, sell, mid, vol, buyVol, sellVol,
    buyPct: sided > 0 ? Math.round((buyVol / sided) * 1000) / 10 : null,
  };
}

/**
 * CSV for the visible rows. Columns match the panel, in the panel's order, and the
 * volume is a plain integer so a spreadsheet can sum it.
 */
function toCsv(rows, opts) {
  const o = opts || {};
  const digits = Number.isFinite(Number(o.digits)) ? Number(o.digits) : 5;
  const cell = (v) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const out = ['Time,Bid,Ask,Last,Volume,Side'];
  for (const r of rows || []) {
    const px = (v) => (v == null || !isFinite(Number(v)) || Number(v) === 0)
      ? '' : Number(v).toFixed(digits);
    out.push([cell(r.label), cell(px(r.bid)), cell(px(r.ask)), cell(px(r.price)),
      cell(r.volume == null ? '' : Math.round(Number(r.volume))), cell(r.side || '')].join(','));
  }
  const body = out.join('\r\n');
  /* BOM: the time column and any non-ASCII stays readable in Excel on Windows */
  return (o.bom === false ? '' : '\uFEFF') + body + '\r\n';
}

/** `timesales-<SYMBOL>-<yyyyMMdd-HHmm>.csv` */
function fileName(symbol, atMs) {
  const sym = String(symbol || 'ticks').replace(/[^a-zA-Z0-9]+/g, '') || 'ticks';
  const d = new Date(atMs == null ? Date.now() : atMs);
  const p = (n) => String(n).padStart(2, '0');
  return 'timesales-' + sym + '-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) +
    '-' + p(d.getHours()) + p(d.getMinutes()) + '.csv';
}

export {
  classify, filter, maxVolume, largeThreshold, summary, toCsv, fileName, SIDE,
};
