/**
 * The Performance-summary table as DATA (ROUND324 / roadmap P5-01)
 *
 * WHY THE ROW DEFINITIONS LIVE HERE AND NOT IN THE PANEL
 *
 * The panel builds twenty-seven rows of All/Long/Short numbers. A second copy of
 * those rows for the CSV export would drift within one round — someone adds a row
 * to the panel and the export stays one row short, or a row's meaning changes and
 * only one copy learns about it. So the ROWS are defined once, here, as data:
 *
 *   perfRows(rep, fmt) -> [{ key, label, a, ac, l, lc, s, sc }, ...]
 *
 * `fmt` is injected because the two consumers want different strings from the same
 * numbers, and BOTH answers are correct:
 *
 *   - the panel shows `12.3K` (a K suffix keeps a 300px column readable);
 *   - the CSV must show `12345.67`, because a spreadsheet that receives "12.3K"
 *     has to be repaired by hand — which is the whole reason someone exports it.
 *
 * That is the one legitimate reason to format twice. Deciding WHICH number goes in
 * which cell is not — that happens once, below.
 *
 * @module panels/tester-csv
 */

import { perfSummary } from '../../../core/pine/stdlib/strategy.js';

/** The row count the roadmap pins ("the same 27 rows"). Derived, not counted. */
const PERF_ROW_KEYS = [
  'net', 'grossp', 'grossl', 'runup', 'drawdown', 'bh', 'sharpe', 'sortino', 'pf',
  'maxc', 'openpl', 'fees', 'closed', 'opent', 'wins', 'losses', 'winpct', 'avg',
  'avgw', 'avgl', 'ratio', 'largestw', 'largestl', 'bars', 'barsw', 'barsl', 'margin',
];
const PERF_ROW_COUNT = PERF_ROW_KEYS.length;

/** Full-precision formatters: what a spreadsheet needs. */
const PLAIN = {
  pctS: (v) => (isFinite(v) ? ((v >= 0 ? '+' : '') + (Math.round(v * 100) / 100).toFixed(2) + '%') : ''),
  M: (x) => (typeof x === 'number' && isFinite(x) ? x.toFixed(2) : '—'),
  MC: (x) => (!isFinite(x) ? '' : (x >= 0 ? 'tst-pos' : 'tst-neg')),
  MP: (x, p) => (!isFinite(x) ? '—'
    : (x.toFixed(2) + ' ' + PLAIN.pctS(isFinite(p) ? p : 0))),
  PF: (x) => (x === Infinity ? '∞' : (isFinite(x) ? String(Math.round(x * 1000) / 1000) : '—')),
  N3: (x) => (isFinite(x) ? String(Math.round(x * 1000) / 1000) : '—'),
  PC: (side, x) => ((side.n === 0 || !isFinite(x)) ? '—' : ((Math.round(x * 100) / 100).toFixed(2) + '%')),
  BR: (side, x) => ((side.n === 0 || !isFinite(x)) ? '—' : (String(Math.round(x * 100) / 100))),
  Q: (x) => (typeof x === 'number' && isFinite(x) ? String(x) : '—'),
};

/**
 * Recompute the summary a report implies. Kept here so the panel and the CSV use
 * the SAME inputs (a panel that passed `openTrades` and an export that forgot it
 * would disagree on two rows).
 */
function summaryOf(rep) {
  const r = rep || {};
  return perfSummary(r.trades || [], {
    capital: r.initialCapital || 0,
    equity: ((r.perf && r.perf.equity) || []).map((p) => p.v),
    buyHold: (r.perf && r.perf.buyHold) || [],
    fees: r.ranged ? undefined : ((r.stats || {}).fees),
    openPL: r.openProfit,
    openTrades: (r.position && r.position.open) || 0,
    maxLong: r.ranged ? undefined : r.maxLong,
    maxShort: r.ranged ? undefined : r.maxShort,
    marginCalls: r.marginCalls,
  });
}

/**
 * The rows. Each entry is `{ key, label, a, ac, l, lc, s, sc }` — the label, the
 * three cell strings and the colour classes of the three cells.
 *
 * `key` is the stable id the panel writes to `data-pk`, so a test (or a human
 * debugging) can find "the drawdown row" without matching an English label.
 */
function perfRows(rep, fmt) {
  const F = fmt || PLAIN;
  const r = rep || {};
  const has = (side) => side.n > 0;
  const sh = summaryOf(r).shared || {};
  const S = summaryOf(r);
  const openN = (r.position && r.position.open) || 0;
  const ranged = !!r.ranged;
  return [
    ['net', 'Net Profit', F.MP(S.all.net, S.all.netPct), F.MC(S.all.net), has(S.long) ? F.MP(S.long.net, S.long.netPct) : '—', F.MC(S.long.net), has(S.short) ? F.MP(S.short.net, S.short.netPct) : '—', F.MC(S.short.net)],
    ['grossp', 'Gross Profit', F.M(S.all.grossP), '', F.M(S.long.grossP), '', F.M(S.short.grossP), ''],
    ['grossl', 'Gross Loss', F.M(S.all.grossL), '', F.M(S.long.grossL), '', F.M(S.short.grossL), ''],
    ['runup', 'Max Run-up', F.MP(sh.maxRU, sh.maxRUPct), F.MC(sh.maxRU), '—', '', '—', ''],
    ['drawdown', 'Max Drawdown', F.MP(sh.maxDD, sh.maxDDPct), (isFinite(sh.maxDD) && sh.maxDD > 0 ? 'tst-neg' : ''), '—', '', '—', ''],
    ['bh', 'Buy & Hold Return', F.MP(sh.bhNet, sh.bhPct), F.MC(sh.bhNet), '—', '', '—', ''],
    ['sharpe', 'Sharpe Ratio', F.N3(S.all.sharpe), '', F.N3(S.long.sharpe), '', F.N3(S.short.sharpe), ''],
    ['sortino', 'Sortino Ratio', F.N3(S.all.sortino), '', F.N3(S.long.sortino), '', F.N3(S.short.sortino), ''],
    ['pf', 'Profit Factor', F.PF(S.all.profitFactor), '', has(S.long) ? F.PF(S.long.profitFactor) : '—', '', has(S.short) ? F.PF(S.short.profitFactor) : '—', ''],
    ['maxc', 'Max Contracts Held', (ranged ? '—' : F.Q(Math.max(sh.maxLong || 0, sh.maxShort || 0))), '', (ranged ? '—' : F.Q(sh.maxLong)), '', (ranged ? '—' : F.Q(sh.maxShort)), ''],
    ['openpl', 'Open PL', F.M(r.openProfit), F.MC(r.openProfit), '—', '', '—', ''],
    ['fees', 'Commission Paid', (sh.fees == null ? '—' : F.M(sh.fees)), '', '—', '', '—', ''],
    ['closed', 'Total Closed Trades', String(S.all.n), '', String(S.long.n), '', String(S.short.n), ''],
    ['opent', 'Total Open Trades', String(openN), '', '—', '', '—', ''],
    ['wins', 'Number Winning Trades', String(S.all.wins), '', String(S.long.wins), '', String(S.short.wins), ''],
    ['losses', 'Number Losing Trades', String(S.all.losses), '', String(S.long.losses), '', String(S.short.losses), ''],
    ['winpct', 'Percent Profitable', F.PC(S.all, S.all.winPct), '', F.PC(S.long, S.long.winPct), '', F.PC(S.short, S.short.winPct), ''],
    ['avg', 'Avg Trade', has(S.all) ? F.MP(S.all.avg, S.all.avgPct) : '—', F.MC(S.all.avg), has(S.long) ? F.MP(S.long.avg, S.long.avgPct) : '—', F.MC(S.long.avg), has(S.short) ? F.MP(S.short.avg, S.short.avgPct) : '—', F.MC(S.short.avg)],
    ['avgw', 'Avg Winning Trade', has(S.all) ? F.M(S.all.avgW) : '—', '', has(S.long) ? F.M(S.long.avgW) : '—', '', has(S.short) ? F.M(S.short.avgW) : '—', ''],
    ['avgl', 'Avg Losing Trade', has(S.all) ? F.M(S.all.avgL) : '—', '', has(S.long) ? F.M(S.long.avgL) : '—', '', has(S.short) ? F.M(S.short.avgL) : '—', ''],
    ['ratio', 'Ratio Avg Win / Avg Loss', has(S.all) ? F.PF(S.all.ratio) : '—', '', has(S.long) ? F.PF(S.long.ratio) : '—', '', has(S.short) ? F.PF(S.short.ratio) : '—', ''],
    ['largestw', 'Largest Winning Trade', has(S.all) ? F.MP(S.all.largestW, S.all.largestWPct) : '—', F.MC(S.all.largestW), has(S.long) ? F.MP(S.long.largestW, S.long.largestWPct) : '—', F.MC(S.long.largestW), has(S.short) ? F.MP(S.short.largestW, S.short.largestWPct) : '—', F.MC(S.short.largestW)],
    ['largestl', 'Largest Losing Trade', has(S.all) ? F.MP(S.all.largestL, S.all.largestLPct) : '—', F.MC(S.all.largestL), has(S.long) ? F.MP(S.long.largestL, S.long.largestLPct) : '—', F.MC(S.long.largestL), has(S.short) ? F.MP(S.short.largestL, S.short.largestLPct) : '—', F.MC(S.short.largestL)],
    ['bars', 'Avg # Bars in Trades', F.BR(S.all, S.all.avgBars), '', F.BR(S.long, S.long.avgBars), '', F.BR(S.short, S.short.avgBars), ''],
    ['barsw', 'Avg # Bars in Winning Trades', F.BR(S.all, S.all.avgWBars), '', F.BR(S.long, S.long.avgWBars), '', F.BR(S.short, S.short.avgWBars), ''],
    ['barsl', 'Avg # Bars in Losing Trades', F.BR(S.all, S.all.avgLBars), '', F.BR(S.long, S.long.avgLBars), '', F.BR(S.short, S.short.avgLBars), ''],
    ['margin', 'Margin Calls', (ranged ? '—' : String(sh.marginCalls != null ? sh.marginCalls : 0)), '', '—', '', '—', ''],
  ].map((row) => ({
    key: row[0], label: row[1], a: row[2], ac: row[3], l: row[4], lc: row[5], s: row[6], sc: row[7],
  }));
}

/** Quote one CSV cell (RFC4180). */
function cell(v) {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/**
 * The CSV text for the summary table.
 *
 * `opts.bom` (default true) prepends the UTF-8 BOM — without it Excel on Windows
 * reads the file in the system codepage and any non-ASCII value (a Persian
 * instrument name, a comment) becomes mojibake.
 *
 * An em dash (`—`) means "not applicable" in the panel. In a CSV it is written as
 * an EMPTY cell instead, so a spreadsheet's AVERAGE/SUM over the column ignores it
 * rather than choking on a typographic character.
 */
function perfCsv(rep, opts) {
  const o = opts || {};
  const rows = perfRows(rep, PLAIN);
  const out = ['Metric,All,Long,Short'];
  for (const r of rows) {
    const cellOf = (v) => (v === '—' ? '' : v);
    out.push([cell(r.label), cell(cellOf(r.a)), cell(cellOf(r.l)), cell(cellOf(r.s))].join(','));
  }
  const body = out.join('\r\n');
  return (o.bom === false ? '' : '\uFEFF') + body + '\r\n';
}

/** `summary-<strategy>-<yyyyMMdd-HHmm>.csv` */
function perfFileName(title, atMs) {
  const slug = String(title || 'strategy').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'strategy';
  const d = new Date(atMs == null ? Date.now() : atMs);
  const p = (n) => String(n).padStart(2, '0');
  return 'summary-' + slug + '-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) +
    '-' + p(d.getHours()) + p(d.getMinutes()) + '.csv';
}

export { perfRows, perfCsv, perfFileName, summaryOf, PERF_ROW_KEYS, PERF_ROW_COUNT, PLAIN };
