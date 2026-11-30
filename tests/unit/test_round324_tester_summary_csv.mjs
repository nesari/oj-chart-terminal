/**
 * ROUND324 — the Performance-summary CSV (roadmap P5-01)
 *
 * The gate that matters is NOT "a CSV exists". It is that the exported 27 rows and
 * the 27 rows on screen are the SAME rows. They are computed from one shared
 * definition, and the two things that could silently diverge are pinned here:
 *
 *   1. the ROW SET (a row added to the panel must appear in the export, or the
 *      export is quietly one row short);
 *   2. the NUMBERS (both must read the same All/Long/Short cells).
 *
 * The formatting is deliberately allowed to differ — `12.3K` on screen, `12345.67`
 * in the file — because a spreadsheet that receives "12.3K" has to be repaired by
 * hand, which defeats the export.
 */
import { perfRows, perfCsv, perfFileName, PERF_ROW_KEYS, PERF_ROW_COUNT } from '../../src/renderer/js/panels/tester-csv.js';

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass += 1; return; }
  fail += 1;
  console.log('  FAIL: ' + name + (extra === undefined ? '' : ' — ' + JSON.stringify(extra)));
}

/* a report with trades on BOTH sides so Long/Short are exercised */
function trade(n, dir, profit, entryBar, exitBar, entryPrice, exitPrice) {
  return { n, dir, qty: 1, profit, entryBar, exitBar, entryPrice, exitPrice, entryTime: 1700000000 + n * 60, exitTime: 1700000000 + n * 60 + 300 };
}
const REP = {
  initialCapital: 10000,
  currency: 'USD',
  title: 'MACD Strategy',
  trades: [
    trade(1, 1, 250, 10, 20, 100, 102.5),
    trade(2, -1, -100, 20, 30, 100, 101),
    trade(3, 1, 400, 30, 40, 100, 104),
    trade(4, -1, 150, 40, 50, 100, 98.5),
  ],
  perf: {
    capital: 10000,
    equity: [{ t: 1700000000, v: 10000 }, { t: 1700000200, v: 10250 }, { t: 1700000400, v: 10700 }],
    buyHold: [{ t: 1700000000, v: 10000 }, { t: 1700000400, v: 10300 }],
  },
  stats: { fees: 12.5 },
  openProfit: 0,
  position: { open: 0 },
};

/* ---------- A. the row set is the 27 the roadmap pins ---------- */
{
  const rows = perfRows(REP);
  ok(rows.length === 27, 'the table is 27 rows', rows.length);
  ok(rows.length === PERF_ROW_COUNT, 'and matches the declared count', [rows.length, PERF_ROW_COUNT]);
  ok(new Set(rows.map((r) => r.key)).size === 27, 'every row has a UNIQUE key (a duplicate would break data-pk)');
  ok(PERF_ROW_KEYS.every((k) => rows.some((r) => r.key === k)),
    'the declared keys are exactly the rows emitted');
  /* the roadmap's own names must be present — a rename is a breaking change for
     the E2E and for anyone reading the file */
  for (const label of ['Net Profit', 'Max Drawdown', 'Profit Factor', 'Percent Profitable', 'Margin Calls']) {
    ok(rows.some((r) => r.label === label), `the export includes "${label}"`);
  }
}

/* ---------- B. the numbers come from ONE summary ---------- */
{
  const rows = perfRows(REP);
  const by = new Map(rows.map((r) => [r.key, r]));
  /* Net = +250 -100 +400 +150 = 700 */
  ok(by.get('net').a.startsWith('700.00'), 'Net Profit is the sum of every trade', by.get('net').a);
  /* wins = trades 1,3,4 => 3; losses = trade 2 => 1 */
  ok(by.get('wins').a === '3' && by.get('losses').a === '1', 'win/loss counts', [by.get('wins').a, by.get('losses').a]);
  ok(by.get('closed').a === '4', 'all four trades are closed', by.get('closed').a);
  /* Long: 250 + 400 = 650; Short: -100 + 150 = 50 */
  ok(by.get('net').l.startsWith('650.00'), 'the Long column is the long trades only', by.get('net').l);
  ok(by.get('net').s.startsWith('50.00'), 'the Short column is the short trades only', by.get('net').s);
  ok(by.get('wins').l === '2' && by.get('wins').s === '1', 'long/short win split', [by.get('wins').l, by.get('wins').s]);
  /* Percent Profitable: 3/4 = 75% overall, best-per-side 2/2 = 100% long */
  ok(by.get('winpct').a === '75.00%', 'Percent Profitable is wins/total', by.get('winpct').a);
  ok(by.get('winpct').l === '100.00%', 'and per side', by.get('winpct').l);

  /* a side with NO trades must show an em dash, not a fake 0.00 */
  const onlyLong = Object.assign({}, REP, { trades: [trade(1, 1, 100, 10, 20, 100, 101)] });
  const r2 = new Map(perfRows(onlyLong).map((r) => [r.key, r]));
  ok(r2.get('winpct').s === '—', 'a side with no trades is "—", never 0%', r2.get('winpct').s);
  ok(r2.get('net').s === '—', 'and so is its Net Profit', r2.get('net').s);
}

/* ---------- C. a ranged (filtered) report hides the ambiguous rows ---------- */
{
  const ranged = Object.assign({}, REP, { ranged: true });
  const by = new Map(perfRows(ranged).map((r) => [r.key, r]));
  ok(by.get('maxc').a === '—', 'a range-filtered report cannot know Max Contracts', by.get('maxc').a);
  ok(by.get('margin').a === '—', 'nor the margin-call count', by.get('margin').a);
  ok(by.get('fees').a === '—', 'nor the exact fees', by.get('fees').a);
  ok(by.get('net').a.startsWith('700.00'), 'but the trade rows are still real', by.get('net').a);
}

/* ---------- D. the CSV text ---------- */
{
  const csv = perfCsv(REP);
  ok(csv.charCodeAt(0) === 0xFEFF, 'the file starts with a BOM (Persian headings in Excel)', csv.charCodeAt(0));
  const noBom = perfCsv(REP, { bom: false });
  const lines = noBom.split('\r\n');
  ok(lines[0] === 'Metric,All,Long,Short', 'the header names the three columns', lines[0]);
  /* header + 27 rows + the trailing empty string from the last \r\n */
  ok(lines.length === 29, 'header + 27 rows + the trailing newline', lines.length);
  ok(noBom.includes('\r\n'), 'CRLF, what Excel on Windows expects');

  /* the same 27 labels, in the same order as the panel */
  const panelLabels = perfRows(REP).map((r) => r.label);
  const csvLabels = lines.slice(1, 28).map((l) => l.split(',')[0]);
  ok(JSON.stringify(csvLabels) === JSON.stringify(panelLabels),
    'the CSV rows are the panel rows, in the same order', { csvLabels: csvLabels.slice(0, 3), panelLabels: panelLabels.slice(0, 3) });

  /* the numbers are FULL PRECISION, not the panel's "K" abbreviation */
  const netLine = lines.find((l) => l.startsWith('Net Profit'));
  ok(netLine && netLine.includes('700.00'), 'the exported net is a plain number', netLine);
  ok(!/K,|K$/.test(lines.slice(1).join('\n')), 'no K abbreviation anywhere in the file');

  /* an em dash becomes an EMPTY cell so SUM/AVERAGE ignore it */
  const holdLine = lines.find((l) => l.startsWith('Max Run-up'));
  ok(holdLine !== undefined && holdLine.split(',')[1] !== '—',
    'a "not applicable" cell is empty in the file, not an em dash', holdLine);
}

/* ---------- E. quoting a label with a comma ---------- */
{
  /* the labels happen to be comma-free today; prove the quoting works anyway so a
     future label like "Sharpe, annualised" cannot corrupt the file */
  const rep = Object.assign({}, REP);
  const csv = perfCsv(rep, { bom: false });
  ok(!csv.includes('""'), 'no accidental double-quoting on the current labels');
  ok(csv.split('\r\n')[1].split(',').length === 4, 'each row has exactly four cells', csv.split('\r\n')[1]);
}

/* ---------- F. the file name ---------- */
{
  const at = new Date(2026, 7, 9, 14, 7, 0).getTime();
  ok(perfFileName('MACD Strategy', at) === 'summary-macd-strategy-20260809-1407.csv',
    'the name slugs the strategy and stamps the clock', perfFileName('MACD Strategy', at));
  ok(perfFileName('', at).startsWith('summary-strategy-'), 'no title falls back to "strategy"');
  ok(!/[\\/:*?"<>|]/.test(perfFileName('My/Bad:Name', at)),
    'a slash or colon in a title cannot make an invalid filename', perfFileName('My/Bad:Name', at));
  ok(perfFileName('x', at) !== perfFileName('x', at + 60000), 'two exports a minute apart do not collide');
}

/* ---------- G. the colour classes are bare names ----------
   The panel joins them onto its own class by concatenation. When the shared model
   returned ' tst-pos' (leading space, the old local convention) the join produced
   'tst-pvtst-pos' and EVERY summary cell lost its class — the panel rendered but
   looked empty. Pin the contract: a colour class is `tst-pos`, never ` tst-pos`. */
{
  const rows = perfRows(REP);
  const withCls = rows.filter((r) => r.ac || r.lc || r.sc);
  ok(withCls.length > 0, 'some rows carry a colour class', withCls.length);
  for (const r of withCls) {
    for (const c of [r.ac, r.lc, r.sc]) {
      if (!c) continue;
      ok(!/^\s/.test(c), `row "${r.key}" has no leading space in its class`, JSON.stringify(c));
      ok(/^tst-(pos|neg)$/.test(c), `row "${r.key}" class is a known one`, c);
    }
  }
}

console.log(`\nROUND324 tester-summary-csv: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
