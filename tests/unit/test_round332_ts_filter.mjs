/**
 * ROUND332 — Time & Sales filtering/classification (roadmap P7-01)
 *
 * Three decisions decide whether the panel is readable or noise:
 *
 *  1. BUY/SELL ON A FEED THAT NEVER CROSSES. The demo feed prints mid-price ticks,
 *     so "price >= ask = buy, price <= bid = sell" labels almost everything neutral
 *     and the colour means nothing. The tick rule is the fallback, and it is what
 *     makes the column readable.
 *  2. THE VOLUME FILTER'S BOUNDARY. A user who types 50 expects to see the 50s; and
 *     a tick with NO volume is not a small trade — an absent field is not a zero.
 *  3. "LARGE TRADE" IS RELATIVE. 50 lots is enormous on EURUSD and nothing on a
 *     future; a fixed threshold highlights everything or nothing.
 */
import {
  classify, filter, maxVolume, largeThreshold, summary, toCsv, fileName, SIDE,
} from '../../src/renderer/js/panels/ts-filter.js';

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass += 1; return; }
  fail += 1;
  console.log('  FAIL: ' + name + (extra === undefined ? '' : ' — ' + JSON.stringify(extra)));
}

/* a tick with a book: bid 1.1000 / ask 1.1002 */
const T = (px, vol, extra) => Object.assign({ price: px, bid: 1.1000, ask: 1.1002, volume: vol }, extra || {});

/* ---------- A. classification ---------- */
{
  /* at/above the ASK is a buy (the buyer crossed the spread) */
  ok(classify(T(1.1002, 5), null) === SIDE.BUY, 'a print AT the ask is a buy',
    classify(T(1.1002, 5), null));
  ok(classify(T(1.1003, 5), null) === SIDE.BUY, 'above the ask is a buy');
  /* at/below the BID is a sell */
  ok(classify(T(1.1000, 5), null) === SIDE.SELL, 'a print AT the bid is a sell');
  ok(classify(T(1.0998, 5), null) === SIDE.SELL, 'below the bid is a sell');

  /* THE CASE THAT MATTERS: a mid-price print, which is most of the demo feed */
  ok(classify(T(1.1001, 5), 1.1000) === SIDE.BUY,
    'a mid print ABOVE the previous price is a buy (tick rule)', classify(T(1.1001, 5), 1.1000));
  ok(classify(T(1.1001, 5), 1.1002) === SIDE.SELL,
    'a mid print BELOW the previous price is a sell', classify(T(1.1001, 5), 1.1002));
  ok(classify(T(1.1001, 5), 1.1001) === SIDE.MID,
    'an UNCHANGED mid price is mid, not a guess', classify(T(1.1001, 5), 1.1001));
  ok(classify(T(1.1001, 5), null) === SIDE.MID,
    'a mid print with no history is mid');

  /* junk never throws and never invents a side */
  ok(classify(null, 1) === SIDE.MID, 'a null tick is mid');
  ok(classify({ price: NaN }, 1) === SIDE.MID, 'a NaN price is mid');
  /* a tick with NO BOOK and no history cannot be sided */
  ok(classify({ price: 1.1 }, null) === SIDE.MID, 'no book and no prev is mid');
  /* a zero bid/ask (unknown book) must not classify everything as a sell */
  ok(classify({ price: 1.1, bid: 0, ask: 0 }, 1.09) === SIDE.BUY,
    'a zero book falls through to the tick rule', classify({ price: 1.1, bid: 0, ask: 0 }, 1.09));
}

/* ---------- B. the volume filter ---------- */
{
  const ticks = [
    { price: 1.1, volume: 1 }, { price: 1.1, volume: 50 },
    { price: 1.1, volume: 100 }, { price: 1.1, volume: 0 },
    { price: 1.1 },                        /* no volume at all */
  ];
  ok(filter(ticks, { minVol: 0 }).length === 5, 'no filter keeps everything',
    filter(ticks, { minVol: 0 }).length);
  const f50 = filter(ticks, { minVol: 50 });
  ok(f50.length === 2, 'min 50 keeps the 50 and the 100', f50.map((t) => t.volume));
  /* INCLUSIVE: the boundary value is visible */
  ok(f50.some((t) => t.volume === 50), 'the boundary volume IS included', f50.map((t) => t.volume));
  /* an absent volume is not a zero: it cannot satisfy "at least N" */
  ok(!f50.some((t) => t.volume == null), 'a tick with no volume is dropped under a filter');
  /* a nonsense minVol falls back to "no filter" rather than hiding everything */
  ok(filter(ticks, { minVol: -5 }).length === 5, 'a negative min is treated as no filter');
  ok(filter(ticks, { minVol: NaN }).length === 5, 'a NaN min is treated as no filter');
  ok(filter(null, { minVol: 5 }).length === 0, 'a null list is empty');
}

/* ---------- C. large-trade threshold is RELATIVE ---------- */
{
  const quiet = [{ volume: 1 }, { volume: 2 }, { volume: 3 }];
  const busy = [{ volume: 10 }, { volume: 400 }, { volume: 50 }];
  /* 50% of the largest */
  ok(largeThreshold(busy, 0.5, 1) === 200, 'half of a 400-lot max is 200',
    largeThreshold(busy, 0.5, 1));
  ok(largeThreshold(quiet, 0.5, 10) === 10,
    'the FLOOR wins in a quiet window (no trivial highlights)', largeThreshold(quiet, 0.5, 10));
  /* an empty list never highlights */
  ok(largeThreshold([], 0.5, 1) === Infinity, 'nothing to highlight in an empty list');
  ok(largeThreshold(null, 0.5, 1) === Infinity, 'and null is the same');
  /* the max helper */
  ok(maxVolume(busy) === 400, 'maxVolume finds the largest', maxVolume(busy));
  ok(maxVolume([]) === 0, 'maxVolume of nothing is 0');
  ok(maxVolume([{ volume: NaN }, { volume: 7 }]) === 7, 'NaN volumes are skipped');
  /* a nonsense share falls back to 50% rather than to 0 (which highlights all) */
  ok(largeThreshold(busy, 0, 1) === 200, 'a zero share falls back to 50%');
  ok(largeThreshold(busy, 5, 1) === 200, 'a share above 1 falls back to 50%');
}

/* ---------- D. the summary ---------- */
{
  /* mixed: 2 buys at the ask, 1 sell at the bid, 1 mid print. The mid one has NO
     book fields — a price AT the bid is always a sell (rule 2 beats the tick rule),
     so a tick carrying a book cannot also be "unchanged mid"; an earlier fixture
     tried that and was wrong about the rules, not about the code. */
  const list = [
    { price: 1.1002, bid: 1.1000, ask: 1.1002, volume: 10 },   /* buy  */
    { price: 1.1002, bid: 1.1000, ask: 1.1002, volume: 30 },   /* buy  */
    { price: 1.1000, bid: 1.1000, ask: 1.1002, volume: 20 },   /* sell */
    { price: 1.1000, volume: 5 },                              /* no book, unchanged -> mid */
  ];
  const s = summary(list);
  ok(s.n === 4, 'counts every tick', s.n);
  ok(s.buy === 2 && s.sell === 1 && s.mid === 1, 'splits by side', s);
  ok(s.vol === 65, 'sums the volume', s.vol);
  /* buy% is share of VOLUME, not of count: 40 of 60 sided lots */
  ok(s.buyPct === 66.7, 'buy% is volume-weighted', s.buyPct);
  /* an all-mid window has no buy share rather than a misleading 0 or 50 */
  const mids = summary([{ price: 1.1001, bid: 1.1000, ask: 1.1002, volume: 1 }]);
  ok(mids.buyPct === null, 'a window with no sided volume reports null, not 0', mids.buyPct);
  ok(summary([]).n === 0 && summary(null).n === 0, 'an empty summary is empty');
}

/* ---------- E. CSV ---------- */
{
  const rows = [
    { label: '10:00:01', bid: 1.1, ask: 1.1002, price: 1.1001, volume: 42.7, side: 'buy' },
    { label: '10:00:02', bid: 0, ask: 0, price: 1.1, volume: null, side: 'mid' },
  ];
  const csv = toCsv(rows, { digits: 5 });
  ok(csv.charCodeAt(0) === 0xFEFF, 'the CSV has a BOM', csv.charCodeAt(0));
  const lines = csv.replace(/^\uFEFF/, '').split('\r\n');
  ok(lines[0] === 'Time,Bid,Ask,Last,Volume,Side', 'the header matches the panel', lines[0]);
  ok(lines[1] === '10:00:01,1.10000,1.10020,1.10010,43,buy',
    'a row carries every column, volume rounded to an integer', lines[1]);
  /* a missing value is an EMPTY cell, not "0.00000" pretending a price existed */
  ok(lines[2] === '10:00:02,,,1.10000,,mid', 'a zero/absent price is empty, not 0.00000', lines[2]);
  ok(toCsv(rows, { bom: false }).charCodeAt(0) !== 0xFEFF, 'bom:false omits the BOM');
  ok(toCsv([]).replace(/^\uFEFF/, '').startsWith('Time,'), 'an empty list still has the header');
}

/* ---------- F. the file name ---------- */
{
  const at = new Date(2026, 10, 2, 14, 30).getTime();
  ok(fileName('EURUSD', at) === 'timesales-EURUSD-20261102-1430.csv',
    'the name carries the symbol and the clock', fileName('EURUSD', at));
  ok(!/[\\/:*?"<>|]/.test(fileName('XAU/USD', at)), 'a slash cannot make an invalid name');
  ok(fileName('', at).startsWith('timesales-ticks-'), 'no symbol falls back to "ticks"');
}

console.log(`\nROUND332 ts-filter: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
