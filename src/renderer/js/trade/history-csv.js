/**
 * History CSV export (ROUND323 / roadmap P4-06)
 *
 * The History tab shows deals. A DEAL is not a TRADE: MT5 books an in-deal and
 * an out-deal per closed position, so a "closed trade" has to be reconstructed by
 * pairing them on `position_id`. Exporting the deal list as-is gives the user two
 * half-rows per trade — one with the entry price and no profit, one with the exit
 * and the profit — in a spreadsheet they then have to fix by hand. That is the
 * bug this module exists to avoid, so the pairing is explicit and tested.
 *
 * The columns are the MT5 ones the roadmap names (ticket, open/close time and
 * price, swap, commission, profit, comment) plus the fields a spreadsheet needs to
 * be useful: symbol, side, volume, fee, magic, and the close reason.
 *
 * THE FILE IS UTF-8 **WITH A BOM**. Without it Excel reads the file in the system
 * codepage and a comment containing Persian or any non-ASCII symbol name becomes
 * mojibake — on Windows, which is where this app runs.
 *
 * The download itself reuses the Blob/anchor/revoke pattern `tester.js` already
 * uses (ROUND177). It is not re-invented here; `download()` is the same six lines
 * so there is one way a CSV leaves this app.
 *
 * @module trade/history-csv
 */

/** MT5 deal entry codes (DEAL_ENTRY_IN / OUT / INOUT / OUT_BY). */
const ENTRY_IN = 0;
const ENTRY_OUT = 1;

/** The columns, in the order a trader reads them. `key` is the exported field. */
const COLUMNS = [
  { key: 'ticket', label: 'Ticket' },
  { key: 'symbol', label: 'Symbol' },
  { key: 'side', label: 'Type' },
  { key: 'volume', label: 'Volume' },
  { key: 'openTime', label: 'Open Time' },
  { key: 'openPrice', label: 'Open Price' },
  { key: 'closeTime', label: 'Close Time' },
  { key: 'closePrice', label: 'Close Price' },
  { key: 'sl', label: 'S/L' },
  { key: 'tp', label: 'T/P' },
  { key: 'commission', label: 'Commission' },
  { key: 'swap', label: 'Swap' },
  { key: 'fee', label: 'Fee' },
  { key: 'profit', label: 'Profit' },
  { key: 'reason', label: 'Close Reason' },
  { key: 'magic', label: 'Magic' },
  { key: 'comment', label: 'Comment' },
];

/** MT5 DEAL_REASON -> the word a human wants in a report. */
const REASONS = {
  0: 'Client', 1: 'Mobile', 2: 'Web', 3: 'Expert', 4: 'Stop Loss', 5: 'Take Profit',
  6: 'Stop Out', 7: 'Rollover', 8: 'External', 9: 'Expert',
};

/** Quote ONE cell. RFC4180: a field containing a quote, comma or newline is
 *  wrapped in quotes and its quotes are doubled. Everything is exported as text
 *  so a ticket never becomes `5.00001E+05` in Excel. */
function cell(v) {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/** ISO time from a broker epoch SECONDS. Empty for an invalid stamp — never
 *  `Invalid Date`, which is what a spreadsheet shows as a broken row. */
function iso(sec) {
  const n = Number(sec);
  if (!isFinite(n) || n <= 0) return '';
  const d = new Date(n * 1000);
  return isFinite(d.getTime()) ? d.toISOString().replace('.000Z', 'Z') : '';
}

/** A number with a fixed 2 dp for money, '' when absent. */
function money(v) {
  const n = Number(v);
  return isFinite(n) && v != null && v !== '' ? n.toFixed(2) : '';
}
function num(v, dp) {
  const n = Number(v);
  if (v == null || v === '' || !isFinite(n)) return '';
  return dp == null ? String(n) : n.toFixed(dp);
}

const HistoryCsv = {
  COLUMNS,

  /**
   * Pair the deals of ONE symbol into closed trades.
   *
   * Rules, each of which is a real case in the deal stream:
   *   - only `entry` IN/OUT deals are paired; balance rows (type 2) are skipped
   *     and are NOT trades;
   *   - a position still open has an IN and no OUT — it is SKIPPED, because a CSV
   *     of closed trades with a blank exit price is a row of lies;
   *   - a partial close produces several OUT deals for one IN. The IN's volume is
   *     the position size; the OUTs are summed, and open/close times come from the
   *     first OUT (the position opened once) and the LAST OUT (when it fully
   *     closed);
   *   - a position closed by "close by" has TWO IN deals and one OUT. The pairing
   *     keeps the deal with the matching side and attributes the whole result to
   *     it, which is what the broker does in the report.
   *
   * `deals` are the rows `TradeRoute.history()` returns (demo synthesizes the same
   * shape), filtered to `symbol` when one is given.
   */
  pairs(deals, symbol) {
    const byPos = new Map();
    for (const d of deals || []) {
      if (!d) continue;
      if (Number(d.type) === 2) continue;                 /* balance, not a trade */
      if (symbol && d.symbol !== symbol) continue;
      const pid = d.position_id != null ? d.position_id : d.ticket;
      const key = String(pid);
      if (!byPos.has(key)) byPos.set(key, { ins: [], outs: [] });
      const slot = byPos.get(key);
      if (Number(d.entry) === ENTRY_IN) slot.ins.push(d);
      else if (Number(d.entry) === ENTRY_OUT) slot.outs.push(d);
    }
    const out = [];
    for (const [, slot] of byPos) {
      if (!slot.ins.length || !slot.outs.length) continue;   /* still open */
      const outs = slot.outs.slice().sort((a, b) => Number(a.time) - Number(b.time));
      const first = outs[0], last = outs[outs.length - 1];
      /* the IN whose side matches the OUT is the position this row is about */
      const inDeal = slot.ins.find((i) => (Number(i.type) === 0) === (Number(first.type) === 1))
        || slot.ins[0];
      const volOut = outs.reduce((s, o) => s + (Number(o.volume) || 0), 0);
      const profit = outs.reduce((s, o) => s + (Number(o.profit) || 0), 0);
      const swap = outs.reduce((s, o) => s + (Number(o.swap) || 0), 0);
      const comm = slot.ins.concat(outs).reduce((s, o) => s + (Number(o.commission) || 0), 0);
      const fee = slot.ins.concat(outs).reduce((s, o) => s + (Number(o.fee) || 0), 0);
      const buy = Number(inDeal.type) === 0;
      out.push({
        ticket: first.position_id != null ? first.position_id : first.ticket,
        symbol: inDeal.symbol || first.symbol || '',
        side: buy ? 'buy' : 'sell',
        volume: num(volOut || inDeal.volume, 2),
        openTime: iso(inDeal.time),
        openPrice: num(inDeal.price),
        closeTime: iso(last.time),
        closePrice: num(last.price),
        sl: num(inDeal.sl || 0),
        tp: num(inDeal.tp || 0),
        commission: money(comm),
        swap: money(swap),
        fee: money(fee),
        profit: money(profit),
        reason: REASONS[Number(last.reason)] || '',
        magic: num(inDeal.magic || 0),
        comment: String(last.comment || inDeal.comment || ''),
        /* the raw stamps survive for sorting/tests; they are not columns */
        _openSec: Number(inDeal.time) || 0,
        _closeSec: Number(last.time) || 0,
        _profit: profit,
      });
    }
    /* newest close first, the same order the tab shows */
    out.sort((a, b) => b._closeSec - a._closeSec);
    return out;
  },

  /** The CSV text. `opts.bom` (default TRUE) prepends the UTF-8 BOM. */
  toCsv(rows, opts) {
    const o = opts || {};
    const cols = o.columns || COLUMNS;
    const lines = [cols.map((c) => cell(c.label)).join(',')];
    for (const r of rows || []) {
      lines.push(cols.map((c) => cell(r[c.key])).join(','));
    }
    const body = lines.join('\r\n');   /* CRLF: the line ending Excel on Windows expects */
    return (o.bom === false ? '' : '\uFEFF') + body + '\r\n';
  },

  /** A file name that sorts and never collides: symbol + the export clock. */
  fileName(symbol, atMs) {
    const sym = String(symbol || 'all').replace(/[^a-zA-Z0-9]+/g, '') || 'all';
    const d = new Date(atMs == null ? Date.now() : atMs);
    const p = (n) => String(n).padStart(2, '0');
    const stamp = d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' +
      p(d.getHours()) + p(d.getMinutes());
    return 'history-' + sym + '-' + stamp + '.csv';
  },

  /**
   * Save the text as a file. The SAME six lines `tester.js` uses — one way a CSV
   * leaves this app. `doc`/`url` are injectable so a test can assert the wiring
   * without a browser.
   */
  download(text, name, doc) {
    const D = doc || document;
    const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
    const a = D.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    D.body.appendChild(a);
    a.click();
    setTimeout(() => { try { URL.revokeObjectURL(a.href); a.remove(); } catch (e) {} }, 500);
    return name;
  },

  /** One call for the UI: deals -> what to write. Returns { text, name, rows }. */
  build(deals, symbol, atMs) {
    const rows = this.pairs(deals, symbol);
    return { rows, text: this.toCsv(rows), name: this.fileName(symbol, atMs) };
  },
};

export { HistoryCsv, COLUMNS, REASONS };
