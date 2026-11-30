/**
 * ROUND323 — history CSV export (roadmap P4-06)
 *
 * The interesting part is NOT the CSV quoting; it is that a DEAL is not a TRADE.
 * MT5 books two deals per closed position, so the naive export (one row per deal)
 * hands the user two half-rows per trade — an entry with no profit and an exit
 * with the profit — which they then fix by hand in Excel. Every case below is a
 * real shape in the deal stream:
 *
 *   - a still-open position (an IN with no OUT) must NOT appear;
 *   - a partial close (one IN, several OUT) is ONE trade with summed volume;
 *   - a balance row is not a trade;
 *   - a ticket must not become 5.00001E+05 in Excel;
 *   - the file needs a BOM or Persian comments become mojibake on Windows.
 */
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear(),
};

const { HistoryCsv } = await import('../../src/renderer/js/trade/history-csv.js');

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass += 1; return; }
  fail += 1;
  console.log('  FAIL: ' + name + (extra === undefined ? '' : ' — ' + JSON.stringify(extra)));
}

/* a BUY position: IN deal (type 0) then OUT deal (type 1) */
const buyIn = (t, pos, extra) => Object.assign({
  ticket: t, position_id: pos, time: 1700000000, type: 0, entry: 0,
  symbol: 'EURUSD', volume: 0.5, price: 1.1000, profit: 0, swap: 0,
  commission: -2.5, fee: 0, magic: 42, comment: 'in',
}, extra);
const buyOut = (t, pos, extra) => Object.assign({
  ticket: t, position_id: pos, time: 1700003600, type: 1, entry: 1,
  symbol: 'EURUSD', volume: 0.5, price: 1.1100, profit: 500, swap: -1.2,
  commission: 0, fee: 0, magic: 42, reason: 0, comment: 'out',
}, extra);

/* ---------- A. one closed trade pairs into ONE row ---------- */
{
  const rows = HistoryCsv.pairs([buyIn(1, 100), buyOut(2, 100)]);
  ok(rows.length === 1, 'two deals make one closed trade', rows.length);
  const r = rows[0];
  ok(r.ticket === 100, 'the ticket is the POSITION id', r.ticket);
  ok(r.side === 'buy', 'the side comes from the IN deal', r.side);
  ok(r.volume === '0.50', 'the volume is the closed volume', r.volume);
  ok(r.openPrice === '1.1' && r.closePrice === '1.11', 'both prices are carried', [r.openPrice, r.closePrice]);
  ok(r.profit === '500.00', 'the profit is the OUT deal profit', r.profit);
  ok(r.swap === '-1.20', 'swap is carried', r.swap);
  /* commission lives on the IN deal in MT5 — it must be summed across BOTH legs */
  ok(r.commission === '-2.50', 'commission is summed across the legs', r.commission);
  ok(r.openTime === '2023-11-14T22:13:20Z' && r.closeTime === '2023-11-14T23:13:20Z',
    'both times are ISO', [r.openTime, r.closeTime]);
  ok(r.magic === '42', 'magic is carried', r.magic);
}

/* ---------- B. a still-open position is NOT exported ---------- */
{
  const rows = HistoryCsv.pairs([buyIn(1, 100), buyIn(3, 101)]);
  ok(rows.length === 0, 'an IN with no OUT is skipped (a blank exit price is a lie)', rows.length);
  /* and a lone OUT (a restored/partial window) is not a trade either */
  ok(HistoryCsv.pairs([buyOut(2, 100)]).length === 0, 'an OUT with no IN is skipped');
}

/* ---------- C. partial close: one IN, several OUT => ONE trade ---------- */
{
  const rows = HistoryCsv.pairs([
    buyIn(1, 100),
    buyOut(2, 100, { volume: 0.2, profit: 100, time: 1700001000, price: 1.1020 }),
    buyOut(3, 100, { volume: 0.3, profit: 300, time: 1700003600, price: 1.1100 }),
  ]);
  ok(rows.length === 1, 'a partial close is ONE trade, not two', rows.length);
  const r = rows[0];
  ok(r.volume === '0.50', 'the volume is the SUM of the closes', r.volume);
  ok(r.profit === '400.00', 'so is the profit', r.profit);
  ok(r.closePrice === '1.11', 'the close price is the LAST exit', r.closePrice);
  ok(r.closeTime === '2023-11-14T23:13:20Z', 'and the close TIME is the last exit', r.closeTime);
}

/* ---------- D. sell side, and close-by (two INs, one OUT) ---------- */
{
  const sellIn = buyIn(1, 200, { type: 1, price: 1.2000, symbol: 'GBPUSD' });
  const sellOut = buyOut(2, 200, { type: 0, price: 1.1900, profit: 50, symbol: 'GBPUSD' });
  const rows = HistoryCsv.pairs([sellIn, sellOut]);
  ok(rows.length === 1 && rows[0].side === 'sell', 'a sell position reports side "sell"', rows[0]);
  ok(rows[0].symbol === 'GBPUSD', 'and its own symbol', rows[0].symbol);

  /* close-by: two INs of opposite sides, one OUT. The matching IN is the trade. */
  const inBuy = buyIn(1, 300, { type: 0, price: 1.1000 });
  const inSell = buyIn(2, 300, { type: 1, price: 1.1050 });
  const out = buyOut(3, 300, { type: 1, price: 1.1000, profit: 0 });
  const cb = HistoryCsv.pairs([inBuy, inSell, out]);
  ok(cb.length === 1, 'a close-by position is ONE row', cb.length);
  ok(cb[0].side === 'buy', 'attributed to the side that matches the OUT', cb[0].side);
  ok(cb[0].openPrice === '1.1', 'with THAT leg\'s open price', cb[0].openPrice);
}

/* ---------- E. balance rows and junk ---------- */
{
  const bal = { ticket: 9, position_id: 0, time: 1700000000, type: 2, entry: 0, profit: 1000, symbol: '' };
  ok(HistoryCsv.pairs([bal]).length === 0, 'a balance row is not a trade');
  ok(HistoryCsv.pairs([bal, buyIn(1, 100), buyOut(2, 100)]).length === 1,
    'and it does not disturb the real pairs');
  ok(HistoryCsv.pairs(null).length === 0, 'a null list is empty');
  ok(HistoryCsv.pairs([null, undefined]).length === 0, 'junk rows are skipped');
}

/* ---------- F. the symbol filter ---------- */
{
  const deals = [
    buyIn(1, 100, { symbol: 'EURUSD' }), buyOut(2, 100, { symbol: 'EURUSD' }),
    buyIn(3, 101, { symbol: 'XAUUSD' }), buyOut(4, 101, { symbol: 'XAUUSD' }),
  ];
  ok(HistoryCsv.pairs(deals).length === 2, 'no filter exports every symbol', 2);
  const one = HistoryCsv.pairs(deals, 'XAUUSD');
  ok(one.length === 1 && one[0].symbol === 'XAUUSD', 'the symbol filter keeps only that symbol', one.length);
  ok(HistoryCsv.pairs(deals, 'NOPE').length === 0, 'and nothing for a symbol with no trades');
}

/* ---------- G. ordering: newest close first ---------- */
{
  const rows = HistoryCsv.pairs([
    buyIn(1, 100), buyOut(2, 100, { time: 1700000100 }),
    buyIn(3, 101), buyOut(4, 101, { time: 1700000900 }),
  ]);
  ok(rows[0].ticket === 101, 'the newest close comes first', rows.map((r) => r.ticket));
}

/* ---------- H. the CSV text ---------- */
{
  const rows = HistoryCsv.pairs([buyIn(1, 100), buyOut(2, 100)]);
  const csv = HistoryCsv.toCsv(rows);
  ok(csv.charCodeAt(0) === 0xFEFF, 'the file starts with a UTF-8 BOM (Excel on Windows)', csv.charCodeAt(0));
  const noBom = HistoryCsv.toCsv(rows, { bom: false });
  const lines = noBom.split('\r\n');
  ok(lines[0].startsWith('Ticket,Symbol,Type,Volume'), 'the header names the MT5 fields', lines[0]);
  ok(lines.length === 3, 'header + one row + a trailing newline', lines.length);
  ok(lines[1].startsWith('100,EURUSD,buy'), 'the row carries ticket, symbol and side', lines[1]);
  ok(noBom.includes('\r\n'), 'CRLF line endings (what Excel expects on Windows)');
  /* every roadmap-named field is present in the header */
  for (const k of ['Ticket', 'Open Price', 'Close Price', 'Swap', 'Commission', 'Comment']) {
    ok(lines[0].includes(k), `the header includes "${k}"`);
  }
  /* and every column of the model reaches the file */
  const cols = HistoryCsv.COLUMNS.length;
  ok(lines[1].split(',').length >= cols - 2,
    'the row has a cell for the columns (comments may add quoting)', [lines[1].split(',').length, cols]);
}

/* ---------- I. quoting, and the Excel number trap ---------- */
{
  const row = HistoryCsv.pairs([
    buyIn(1, 100),
    buyOut(2, 100, { comment: 'closed, owner said "later"', symbol: 'EURUSD' }),
  ])[0];
  const csv = HistoryCsv.toCsv([row], { bom: false });
  ok(csv.includes('"closed, owner said ""later"""'),
    'a comment with a comma and a quote is RFC4180-quoted', csv.split('\r\n')[1]);

  /* a big ticket must never be exported as 5.00001E+05 */
  const big = HistoryCsv.pairs([buyIn(1, 500001), buyOut(2, 500001)])[0];
  const line = HistoryCsv.toCsv([big], { bom: false }).split('\r\n')[1];
  ok(line.startsWith('500001,'), 'a 6-digit ticket stays a plain integer', line.slice(0, 20));
  ok(!/E\+/.test(HistoryCsv.toCsv([big], { bom: false })), 'no scientific notation anywhere');

  /* Persian text survives the round trip (the BOM is what makes Excel show it) */
  const fa = HistoryCsv.pairs([buyIn(1, 1), buyOut(2, 1, { comment: 'بسته شد' })])[0];
  ok(fa.comment === 'بسته شد', 'non-ASCII comments are preserved in the model', fa.comment);
  ok(HistoryCsv.toCsv([fa]).includes('بسته شد'), 'and in the text');
}

/* ---------- J. the file name ---------- */
{
  const at = new Date(2026, 6, 4, 9, 5, 0).getTime();
  ok(HistoryCsv.fileName('EURUSD', at) === 'history-EURUSD-20260704-0905.csv',
    'the name carries the symbol and the export clock', HistoryCsv.fileName('EURUSD', at));
  ok(HistoryCsv.fileName('EURUSD', at) !== HistoryCsv.fileName('EURUSD', at + 60000),
    'two exports a minute apart do not collide');
  ok(HistoryCsv.fileName('', at).startsWith('history-all-'), 'no symbol says "all"');
  ok(!/[\\/:*?"<>|]/.test(HistoryCsv.fileName('XAU/USD', at)),
    'a slash in a symbol cannot make an invalid filename', HistoryCsv.fileName('XAU/USD', at));
}

/* ---------- K. build() and download() wiring ---------- */
{
  const b = HistoryCsv.build([buyIn(1, 100), buyOut(2, 100)], 'EURUSD', new Date(2026, 0, 2, 3, 4).getTime());
  ok(b.rows.length === 1 && b.text.startsWith('\uFEFF'), 'build returns the rows and the BOM-prefixed text', b.rows.length);
  ok(b.name === 'history-EURUSD-20260102-0304.csv', 'and the file name', b.name);

  /* download(): assert the anchor lifecycle without a browser */
  const made = [];
  const fakeDoc = {
    body: { appendChild: () => {} },
    createElement: () => {
      const a = { style: {}, set href(v) { this._h = v; }, get href() { return this._h; },
        download: '', clicked: 0, removed: 0,
        click() { this.clicked++; }, remove() { this.removed++; } };
      made.push(a);
      return a;
    },
  };
  const realBlob = globalThis.Blob, realUrl = globalThis.URL;
  let blobParts = null;
  globalThis.Blob = class { constructor(parts, opts) { blobParts = { parts, opts }; } };
  globalThis.URL = { createObjectURL: () => 'blob:fake', revokeObjectURL: () => {} };
  const name = HistoryCsv.download('a,b\n1,2\n', 'x.csv', fakeDoc);
  globalThis.Blob = realBlob; globalThis.URL = realUrl;
  ok(name === 'x.csv', 'download returns the name it saved', name);
  ok(made.length === 1 && made[0].clicked === 1, 'it clicks the anchor once', made.length);
  ok(made[0].download === 'x.csv', 'with the right filename', made[0].download);
  ok(blobParts && /text\/csv/.test(blobParts.opts.type), 'the blob is typed text/csv', blobParts && blobParts.opts);
  ok(/charset=utf-8/.test(blobParts.opts.type), 'and declares utf-8 (the BOM alone is not enough)');
}

console.log(`\nROUND323 history-csv: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
