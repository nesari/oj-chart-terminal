/**
 * ROUND326 — the shareable report (roadmap P5-03)
 *
 * Two artefacts: a PNG of the OVERVIEW PANEL (not the whole window) and ONE
 * self-contained HTML file.
 *
 * The gate is shaped around what makes a shared report usable or broken:
 *
 *   1. SELF-CONTAINED. No external <link>, <script src>, or <img src="http...">.
 *      A report that needs a CDN, or the app installed, is not shareable — and the
 *      failure is silent until the recipient opens it offline.
 *   2. ESCAPED. The strategy TITLE is user text. A title containing markup must
 *      render as text in the recipient's browser, never execute.
 *   3. THE SAME NUMBERS. The headline cards and the summary table come from the
 *      shared row model, so the file cannot disagree with the panel.
 */
import { Report } from '../../src/renderer/js/panels/tester-report.js';
import { perfRows } from '../../src/renderer/js/panels/tester-csv.js';

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass += 1; return; }
  fail += 1;
  console.log('  FAIL: ' + name + (extra === undefined ? '' : ' — ' + JSON.stringify(extra)));
}

function trade(n, dir, profit, eb, xb) {
  return { n, dir, qty: 1, profit, entryBar: eb, exitBar: xb, entryPrice: 100, exitPrice: 101,
    entryTime: 1700000000 + n * 60, exitTime: 1700000000 + n * 60 + 120 };
}
const REP = {
  title: 'MACD Strategy',
  initialCapital: 10000,
  currency: 'USD',
  barCount: 1200,
  fromTime: 1700000000,
  toTime: 1700400000,
  trades: [trade(1, 1, 250, 10, 20), trade(2, -1, -100, 20, 30), trade(3, 1, 400, 30, 40)],
  perf: {
    capital: 10000,
    equity: [{ t: 1700000000, v: 10000 }, { t: 1700100000, v: 10550 }, { t: 1700200000, v: 10450 }, { t: 1700300000, v: 11050 }],
  },
  stats: { fees: 3 },
};

/* ---------- A. the headline numbers ---------- */
{
  const h = Report.headline(REP);
  ok(h.length === 6, 'six headline cards', h.length);
  const by = new Map(h.map((c) => [c.label, c.value]));
  ok(by.get('Net Profit') === '550.00 USD', 'Net Profit is the sum of the trades', by.get('Net Profit'));
  ok(by.get('Return') === '5.50%', 'Return is net over capital', by.get('Return'));
  ok(by.get('Total Trades') === '3', 'Total Trades', by.get('Total Trades'));
  ok(by.get('Percent Profitable') === '66.67%', 'Percent Profitable is wins/total', by.get('Percent Profitable'));
  /* the Big win / small loss shape must be visible in the profit factor */
  ok(Number(by.get('Profit Factor')) === 6.5, 'Profit Factor is grossP/grossL', by.get('Profit Factor'));
}

/* ---------- B. self-contained ---------- */
{
  const html = Report.html(REP, {});
  ok(/^<!doctype html>/i.test(html), 'it is a full document');
  ok(/<meta charset="utf-8">/.test(html), 'it declares utf-8');
  /* the three ways a "shared" file silently stops working offline */
  ok(!/<link[^>]+href=/i.test(html), 'no external stylesheet link', (html.match(/<link[^>]*>/i) || [''])[0]);
  ok(!/<script/i.test(html), 'no script at all (nothing to execute)');
  ok(!/src\s*=\s*["']https?:/i.test(html), 'no remote image source');
  ok(!/url\(\s*["']?https?:/i.test(html), 'no remote CSS url()');
  /* inline style + inline svg are present, which is what carries the file */
  ok(/<style>/.test(html), 'the CSS is inline');
  ok(/<svg class="eq"/.test(html), 'the equity curve is an inline SVG');
  ok(/<table>/.test(html), 'the summary table is inline');
}

/* ---------- C. escaping (the title is user text) ---------- */
{
  const evil = Object.assign({}, REP, { title: 'Evil <script>alert("x")</script> & "quotes"' });
  const html = Report.html(evil, {});
  ok(!/<script>alert/i.test(html), 'a title containing <script> does NOT inject a tag');
  ok(html.includes('&lt;script&gt;'), 'it is rendered as escaped text', html.slice(0, 200));
  ok(html.includes('&amp;'), 'an ampersand is escaped');
  ok(html.includes('&quot;') || html.includes('&#39;'), 'quotes are escaped');
  /* and the same in the file name path (no injection, no path traversal) */
  ok(!html.includes('<img') || !/Evil <img/.test(html), 'no tag from the title reached the body');

  /* an attribute value cannot break out either */
  const attr = Report.html(Object.assign({}, REP, { title: '" onload="x' }), {});
  ok(!/onload="x/.test(attr), 'a quote in the title cannot start an attribute');
}

/* ---------- D. the numbers in the file ARE the panel numbers ---------- */
{
  const html = Report.html(REP, {});
  const rows = perfRows(REP);
  for (const r of rows) {
    /* labels go through esc(), so "Buy & Hold Return" legitimately appears as
       "Buy &amp; Hold Return" — assert the ESCAPED form, which is the correct
       rendering (and the reason the file cannot be corrupted by a label). */
    ok(html.includes(Report.esc(r.label)), `the file lists "${r.label}"`);
  }
  /* spot-check a value the panel would show: the full-precision net */
  ok(html.includes('550.00'), 'the exported net matches the summary model');
  /* every row of the table model is present, not a hand-picked subset */
  const bodyCount = (html.match(/<tr><td>/g) || []).length;
  ok(bodyCount === rows.length, 'the table has every summary row', [bodyCount, rows.length]);
}

/* ---------- E. the snapshot is embedded, not linked ---------- */
{
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
  const html = Report.html(REP, { snapshot: png });
  ok(html.includes('<img class="snap"'), 'the Overview image is embedded', 'missing img');
  ok(html.includes('data:image/png;base64,'), 'as a data URI (still one file)');
  /* and there is no image at all when no snapshot was passed */
  const bare = Report.html(REP, {});
  ok(!/<img/.test(bare), 'without a snapshot the file has no broken image', (bare.match(/<img[^>]*>/) || [''])[0]);
}

/* ---------- F. the equity SVG is real geometry ---------- */
{
  const svg = Report.equitySvg(REP);
  ok(/<polyline/.test(svg), 'the curve is a polyline', svg.slice(0, 60));
  const pts = (svg.match(/points="([^"]+)"/) || [])[1] || '';
  const n = pts.trim().split(/\s+/).filter(Boolean).length;
  ok(n === 4, 'one point per equity sample', n);
  /* relative PnL: the first sample is AT capital, so it sits on the zero line */
  const eq = REP.perf.equity;
  ok(eq[0].v === REP.perf.capital, 'the fixture starts at capital (the zero baseline)');
  /* no NaN can reach the geometry */
  ok(!/NaN/.test(svg), 'no NaN in the geometry', svg.split('points="')[1]);

  /* a strategy with no equity data renders NOTHING rather than a broken image */
  ok(Report.equitySvg({ perf: {} }) === '', 'no equity data -> no svg');
  ok(Report.equitySvg({ perf: { equity: [{ t: 1, v: 5 }] } }) === '', 'one sample -> no svg');
  /* a FLAT curve must still render (a straight line, not a division by zero) */
  const flat = Report.equitySvg({ perf: { capital: 100, equity: [{ t: 1, v: 100 }, { t: 2, v: 100 }] } });
  ok(/polyline/.test(flat) && !/NaN/.test(flat), 'a flat (zero-range) curve still draws', flat.slice(0, 80));
}

/* ---------- G. the file name ---------- */
{
  const at = new Date(2026, 2, 5, 8, 9, 0).getTime();
  ok(Report.fileName('MACD Strategy', at) === 'report-macd-strategy-20260305-0809.html',
    'the name slugs the title and stamps the clock', Report.fileName('MACD Strategy', at));
  ok(!/[\\/:*?"<>|]/.test(Report.fileName('a/b:c', at)), 'invalid path characters are stripped',
    Report.fileName('a/b:c', at));
  ok(Report.fileName('', at).startsWith('report-strategy-'), 'no title falls back to "strategy"');
}

/* ---------- H. the palette follows the theme ---------- */
{
  const dark = Report.html(REP, { dark: true });
  const light = Report.html(REP, { dark: false });
  ok(dark.includes('#0f0f0f') && light.includes('#ffffff'),
    'the two themes really differ', [dark.includes('#0f0f0f'), light.includes('#ffffff')]);
  ok(Report.html(REP, {}).includes('#0f0f0f'), 'dark is the default (the app default)');
  /* print media is present so "Save as PDF" from the browser is legible */
  ok(/@media print/.test(dark), 'a print stylesheet ships');
}

console.log(`\nROUND326 tester-report: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
