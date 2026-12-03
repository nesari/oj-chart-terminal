/**
 * test_roadmap_consistency.mjs — the roadmap may not lie.
 *
 * `docs/ROADMAP-PANELS.md` is the execution plan every new chat picks a phase
 * from, so a wrong number in it is not a typo, it is a wrong instruction: it
 * sends the next agent to "add the 8th right-panel tab" when there are 9, or to
 * "build the equity curve" when ROUND176 already did. This suite pins every
 * count the document states against the code that defines it.
 *
 * Rule that made this necessary (docs §1.1): the code is the reference, the
 * document follows. When code and document disagree, this suite fails and the
 * document is corrected in the same commit.
 *
 * What is pinned:
 *   A. right-panel tab count            (ROADMAP §2, P0-05)
 *   B. drawing tools + menu groups      (ROADMAP §2 row 2, P0-02)
 *   C. strategy-tester metric rows      (ROADMAP §2 row 9, P5)
 *   D. unit/MT5/E2E gate sizes          (ROADMAP §1.4 header)
 *   E. phase budget arithmetic          (ROADMAP §3 milestone totals)
 *   F. gate map — every phase suite is registered in the E2E gate
 *   G. port hygiene — new suites use the documented free ranges
 *   H. roadmap document hygiene (no P14 typo, links resolve, R304 cross-link)
 *
 * Run: node tests/unit/test_roadmap_consistency.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { readSource } from './source-utils.mjs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RAW = fs.readFileSync(path.join(ROOT, 'docs/ROADMAP-PANELS.md'), 'utf8');
/* Shared helpers: a check that reads prose as code fails on a correct file, so
   every "does this source contain X" test strips comments first. */
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
const read = (p) => fs.readFileSync(path.resolve(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

/* Persian digits -> ASCII, so a count written in either script compares equal.
   The document is written in Persian and therefore uses ۰-۹; every regex below
   would silently match nothing without this. ٫ (Persian decimal) becomes '.'
   and ٬ (Persian thousands) disappears, so "۱٫۵ روز" parses as 1.5. */
const FA = '۰۱۲۳۴۵۶۷۸۹';
function normalize(s) {
  return String(s)
    .replace(/[۰-۹]/g, (d) => String(FA.indexOf(d)))
    .replace(/٫/g, '.')
    .replace(/٬/g, '');
}
const ROADMAP = normalize(RAW);

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ok ' + label); }
  else { fail++; console.log('  FAIL: ' + label + (extra === undefined ? '' : ' — ' + extra)); }
};

function num(s) {
  return Number(normalize(s));
}

/* ---------- A. right-panel tabs ---------- */
{
  const html = readSource('src/renderer/index.html');
  const tabs = [...html.matchAll(/class="rt-btn"\s+data-tab="([^"]+)"/g)].map((m) => m[1]);
  ok(tabs.length === 10, 'the app has 10 right-panel tabs', `found ${tabs.length}: ${tabs.join(',')}`);

  /* every tab must have a panel module or an inline body — a tab that opens
     nothing is the "empty state" bug P0-05 exists to prevent */
  ok(new Set(tabs).size === tabs.length, 'no duplicate tab id');

  const m = /همهٔ \*{0,2}(\d+)\*{0,2} تب راست/.exec(ROADMAP);
  ok(!!m, 'the roadmap states a right-panel tab count');
  ok(m && num(m[1]) === tabs.length,
    'the roadmap tab count matches the app',
    m ? `roadmap says ${m[1]}, app has ${tabs.length}` : '');

  const listM = /\(`([^`]+)`\)/.exec(ROADMAP.slice(ROADMAP.indexOf('دو عددی که باید حفظ'), ROADMAP.indexOf('دو عددی که باید حفظ') + 400));
  ok(!!listM, 'the roadmap lists the tabs by name');
  if (listM) {
    const named = listM[1].split(',').map((s) => s.trim()).filter(Boolean);
    ok(named.length === tabs.length, 'the listed tab names count matches', `${named.length} names`);
    ok(named.every((n) => tabs.includes(n)), 'every listed tab exists in the app',
      named.filter((n) => !tabs.includes(n)).join(','));
  }
}

/* ---------- B. drawing tools + menu groups ---------- */
{
  const ui = readSource('src/renderer/js/drawing/ui.js');
  const groupsSrc = /const GROUPS = \[([\s\S]*?)\n  \];/.exec(ui);
  ok(!!groupsSrc, 'the drawing toolbar declares GROUPS');
  const groupCount = groupsSrc ? (groupsSrc[1].match(/\{ id: '/g) || []).length : 0;

  /* Registered tools: TOOLS.x = {...} plus helper registrations whose first
     argument is the tool id (forkTool('pitchfork', ...), polyTool('hs', ...)). */
  const dir = path.join(ROOT, 'src/renderer/js/drawing');
  const walk = (d) => fs.readdirSync(d).flatMap((f) => {
    const p = path.join(d, f);
    return fs.statSync(p).isDirectory() ? walk(p) : (f.endsWith('.js') ? [p] : []);
  });
  const ids = new Set();
  for (const p of walk(dir)) {
    const s = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
    for (const m of s.matchAll(/TOOLS\.([A-Za-z0-9_]+)\s*=/g)) ids.add(m[1]);
    for (const m of s.matchAll(/TOOLS\[\s*['"]([A-Za-z0-9_]+)['"]\s*\]\s*=/g)) ids.add(m[1]);
    for (const m of s.matchAll(/^\s*(?:const\s+)?([A-Za-z0-9_]+)\(\s*'([a-z][a-z0-9_]{1,})'\s*,/gm)) {
      if (/tool|pattern|wave|arrow|mark|fork|position|freehand|poly|shape/i.test(m[1])) ids.add(m[2]);
    }
  }

  /* Every id the menus reference must be registered — a menu row that arms
     nothing is a dead button the toolbar audit cannot see (it only clicks the
     base tool of each group). */
  const refs = new Set();
  for (const m of (groupsSrc ? groupsSrc[1] : '').matchAll(/tools:\s*\[([^\]]*)\]/g)) {
    for (const t of m[1].matchAll(/'([A-Za-z0-9_]+)'/g)) refs.add(t[1]);
  }
  ok(refs.size > 0, 'the flyouts reference tool ids');
  const missing = [...refs].filter((x) => !ids.has(x));
  ok(missing.length === 0, 'every tool named in a flyout is registered', missing.join(','));

  const unused = [...ids].filter((x) => !refs.has(x));
  ok(unused.length === 0, 'every registered tool is reachable from a flyout', unused.join(','));

  const toolM = /\*{0,2}(\d+)\*{0,2} ابزار در \*{0,2}(\d+)\*{0,2} گروه/.exec(ROADMAP);
  ok(!!toolM, 'the roadmap states a tool and group count (P0-02)');
  if (toolM) {
    ok(num(toolM[1]) === ids.size, 'the roadmap tool count matches the registry',
      `roadmap ${toolM[1]}, registry ${ids.size}`);
    ok(num(toolM[2]) === groupCount, 'the roadmap group count matches GROUPS',
      `roadmap ${toolM[2]}, GROUPS ${groupCount}`);
  }
}

/* ---------- C. strategy-tester metric rows ---------- */
{
  const tester = readSource('src/renderer/js/panels/tester.js');
  /* ROUND324 (roadmap P5-01): the rows MOVED to `tester-csv.js` so the panel and
     the CSV export share ONE definition (the round's whole point). The gate follows
     the source of truth: the row model file. Counting them in the panel would now
     only prove the panel has no rows of its own — which is the desired state. */
  const model = readSource('src/renderer/js/panels/tester-csv.js');
  const rows = [...model.matchAll(/^\s+\['([a-z0-9]+)',\s*'[A-Z]/gm)];
  /* 27 = the All/Long/Short table (ROUND194). Pinned because P5 restructures it
     and a silent row loss is invisible in the UI until a user counts. */
  ok(rows.length === 27, 'the tester renders 27 metric rows', `found ${rows.length}`);
  const mm = /\*{0,2}(\d+)\*{0,2} (?:ردیف )?متریک/.exec(ROADMAP);
  ok(!!mm, 'the roadmap states the metric count');
  ok(mm && num(mm[1]) === rows.length, 'the roadmap metric count matches the row model',
    mm ? `roadmap ${mm[1]}, model ${rows.length}` : '');
  /* and the panel must NOT carry a second copy of the rows */
  const dupInPanel = [...tester.matchAll(/^\s+\['([a-z0-9]+)',\s*'Net Profit'/gm)];
  ok(dupInPanel.length === 0, 'the panel has no second copy of the summary rows');
  ok(/perfRows\(/.test(tester), 'the panel renders the shared rows');
  ok(/perfCsv\(/.test(tester), 'the export writes the shared rows');
}

/* ---------- D. gate sizes ---------- */
{
  const unitDir = path.join(ROOT, 'tests/unit');
  const unitSuites = fs.readdirSync(unitDir)
    .filter((f) => f.endsWith('.mjs') && f !== 'source-utils.mjs');
  const head = ROADMAP.slice(0, ROADMAP.indexOf('## ۱'));
  const u = /verify (\d+)\/(\d+)/.exec(head);
  ok(!!u, 'the roadmap header states the unit gate size');
  ok(u && num(u[1]) === unitSuites.length && num(u[2]) === unitSuites.length,
    'the roadmap unit count matches tests/unit',
    u ? `roadmap ${u[1]}/${u[2]}, dir ${unitSuites.length}` : '');

  /* This suite is part of the count it asserts, so it must be IN the dir. */
  ok(unitSuites.includes('test_roadmap_consistency.mjs'),
    'the consistency suite itself is counted by the gate');

  const mt5 = fs.readdirSync(path.join(ROOT, 'tests/provider')).filter((f) => /^test_.*\.py$/.test(f));
  const mt5Tests = mt5.reduce((n, f) => n + (fs.readFileSync(path.join(ROOT, 'tests/provider', f), 'utf8').match(/def test_/g) || []).length, 0);
  /* Roadmap hard-codes "mt5 (۲۰ تست)" — Persian 20. */
  const mt = /mt5 \((\d+) تست\)/.exec(ROADMAP);
  ok(!!mt, 'the roadmap states the MT5 test count');
  ok(mt && num(mt[1]) === mt5Tests, 'the roadmap MT5 count matches tests/provider',
    mt ? `roadmap ${mt[1]}, provider ${mt5Tests}` : '');

  const gate = readSource('scripts/checks/e2e-gate.mjs');
  const curated = /const CURATED = \[([\s\S]*?)\n\];/.exec(gate);
  const curatedCount = curated ? (curated[1].match(/^\s*'[^']+\.py',/gm) || []).length : 0;
  const e = /check:e2e\s*→\s*(\d+)\/(\d+)/.exec(ROADMAP);
  ok(!!e, 'the roadmap states the curated E2E size');
  ok(e && num(e[1]) === curatedCount && num(e[2]) === curatedCount,
    'the roadmap E2E count matches CURATED',
    e ? `roadmap ${e[1]}/${e[2]}, gate ${curatedCount}` : '');
}

/* ---------- E. phase budget arithmetic ---------- */
{
  /* Phase rows look like `| ۵ | تستر استراتژی | ۷ | **A: ...** |`. */
  const rowRe = /^\| ([^|]+?) \| [^|]+ \| (\d+(?:\.\d+)?) \|/gm;
  const days = [];
  for (const m of ROADMAP.matchAll(rowRe)) {
    const d = num(m[2]);
    if (Number.isFinite(d) && d > 0 && m[1].trim() !== 'فاز') days.push({ phase: m[1].trim(), d });
  }
  ok(days.length === 17, 'all 17 phase rows declare a day budget', `found ${days.length}`);

  const sum = (n) => days.slice(0, n).reduce((a, x) => a + x.d, 0);
  /* A = through phase 5, B = through phase 10, C = through phase 12, D = all */
  const A = sum(6), B = sum(11), C = sum(16), D = sum(days.length);

  const total = days.reduce((a, x) => a + x.d, 0);
  for (const [label, value] of [['A', A], ['B', B], ['C', C], ['D', D]]) {
    ok(Number.isInteger(value), `milestone ${label} is a whole number of days`, String(value));
  }
  const stated = /A = (\d+) · B = (\d+) · C = (\d+) · D = (\d+)/.exec(ROADMAP);
  ok(!!stated, 'the roadmap states the four milestone totals');
  if (stated) {
    ok(num(stated[1]) === A && num(stated[2]) === B && num(stated[3]) === C && num(stated[4]) === D,
      'the milestone totals equal the sum of their phase rows',
      `stated ${stated.slice(1, 5).join('/')} vs computed ${[A, B, C, D].join('/')}`);
  }
  /* The "N نفر-روز ≈ M ماه" sentence must use the same D. */
  const sent = /(\d+) نفر-روز/.exec(ROADMAP);
  ok(sent && num(sent[1]) === D, 'the headline day total equals the phase sum',
    sent ? `headline ${sent[1]}, sum ${D} (total ${total})` : '');
}

/* ---------- F. gate map ---------- */
{
  const gate = readSource('scripts/checks/e2e-gate.mjs');
  const panelBlock = /const PANEL_SUITES = \[([\s\S]*?)\n\];/.exec(gate);
  ok(!!panelBlock, 'the E2E gate declares PANEL_SUITES');
  const registered = panelBlock
    ? [...panelBlock[1].matchAll(/'([^']+\.py)'/g)].map((m) => m[1])
    : [];

  /* Every suite the roadmap's gate map promises must be in PANEL_SUITES,
     otherwise it will be "runnable but never run" (ROADMAP §5). */
  const mapM = /## 5\) نگاشت گیت‌ها([\s\S]*?)\n## /.exec(ROADMAP);
  ok(!!mapM, 'the roadmap has a gate map section');
  if (mapM) {
    const promised = [...mapM[1].matchAll(/`(e2e_round\d+[a-z_]*\.py)`/g)].map((m) => m[1]);
    const notRegistered = promised.filter((f) => !registered.includes(f));
    ok(notRegistered.length === 0, 'every E2E suite in the gate map is registered',
      notRegistered.join(','));
    ok(promised.length > 0, 'the gate map promises suites');
  }

  /* `--panels` must exist or the registered suites run nowhere. */
  ok(/--panels/.test(gate), 'the gate has a --panels selector');
  ok(/check:e2e:panels/.test(readSource('package.json')),
    'package.json exposes check:e2e:panels');
  ok(/check:e2e:panels/.test(readSource('.github/workflows/ci.yml')),
    'CI runs check:e2e:panels in its own step');

  /* ROUND305: ci.yml skips docs-only pushes, so this suite -- which compares
     documents to code -- would never run on a documentation change. A separate
     workflow closes that hole; if it is deleted the hole silently reopens. */
  const docsWf = '.github/workflows/docs-consistency.yml';
  ok(fs.existsSync(path.join(ROOT, docsWf)), 'a docs-only workflow exists', docsWf);
  if (fs.existsSync(path.join(ROOT, docsWf))) {
    const wf = readSource(docsWf);
    ok(/docs\/\*\*/.test(wf), 'it triggers on docs/**');
    ok(/test_roadmap_consistency\.mjs/.test(wf), 'it runs this suite');
    ok(/test_release_script\.mjs/.test(wf), 'it runs the release-script suite');
    /* it must stay cheap: no install, no browser. Comments are stripped first —
       the file's own documentation says "no Playwright, no npm install", which
       is a description, not a step. */
    const wfCode = wf.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
    ok(!/npm install/.test(wfCode), 'it does not install dependencies');
    ok(!/playwright|electron-builder|npm run dist/i.test(wfCode),
      'it does not boot a browser or a build');
  }
  /* and ci.yml must not have grown a job that can never run */
  const ci = readSource('.github/workflows/ci.yml');
  ok(!/docs:-pre-v-all-prose/.test(ci), 'ci.yml has no impossible docs job');

  /* ROUND320: a class name must belong to ONE panel.
     The trailing UI's `.ts-row` collided with Time & Sales' `.ts-row`, so a 130px
     flex basis landed on the first cell of every T&S row and pushed that panel
     14px wide — a bug that hid for a full round because the R309 overflow sweep
     usually runs with a different tab active. A scoped selector cannot leak. */
  /* comments are stripped first: this very comment naming `.ts-row` would
     otherwise match, which is the third time that lesson has come up */
  const tradeCss = stripComments(read('src/renderer/css/trade.css'));
  const leakyTsRow = (tradeCss.match(/^([^{]*\.ts-row\b[^{]*)\{/gm) || [])
    .filter((r) => r && /\.trail-|#trail-settings|#closeby-list/.test(r));
  ok(leakyTsRow.length === 0, 'no trailing rule targets `.ts-row` (Time & Sales owns it)',
    leakyTsRow.join(' '));
  ok(/#trail-settings \.trail-row/.test(tradeCss),
    'the trailing rows are container-scoped');
  ok(/#closeby-list \.cb-row/.test(tradeCss), 'the close-by rows are container-scoped');

  /* ROUND321 (roadmap P4-04): the OCO rules must stay in ONE place.

     `Oco.candidates` decides what the picker offers and `Oco.link` decides what is
     accepted. If the view grew its own copy of those rules they would drift, and
     the drift would look like a picker offering a row that the link then refuses —
     a bug the user reads as "the app is broken". This pins the single copy. */
  const ocoSrc = read('src/renderer/js/trade/oco.js');
  const ocoViewSrc = read('src/renderer/js/trade/oco-view.js');
  ok(/candidates\(orders, ticket, state\)/.test(ocoSrc),
    'the candidate rules live in the engine');
  ok(!/same direction|different symbol|already linked/.test(ocoViewSrc),
    'the view does NOT re-implement the eligibility reasons', 'duplicated rules in oco-view.js');
  /* and the sweep must be driven from the app's own tick, not from a click */
  const dockSrc = read('src/renderer/js/trade/dock.js');
  ok(/OcoView\.sweep\(\)/.test(dockSrc),
    'the OCO sweep runs on the dock tick (an event-only OCO misses a restart)');
  /* the demo overlay drew NO pending SL/TP before P4-04 — pin that it does now */
  const rtSrc = read('src/renderer/js/trade/replaytrade.js');
  ok(/_kind: 'sl', _ticket: o\.ticket/.test(rtSrc),
    'the demo overlay draws a PENDING order\'s SL');
  ok(/_kind: 'tp', _ticket: o\.ticket/.test(rtSrc),
    'the demo overlay draws a PENDING order\'s TP');

  /* ROUND322 (roadmap P4-05): the trade sounds and the log filter are shared code.
     A stop being hit and a position opening must not sound the same, and that is a
     ONE-LINE table entry away from regressing — so pin the four distinct entries
     and the fact that the panel routes through them. */
  const sndSrc = read('src/renderer/js/trade/trade-sound.js');
  ok(/sl: 'sl'/.test(sndSrc) && /tp: 'tp'/.test(sndSrc) && /margincall: 'margincall'/.test(sndSrc),
    'the trade sounds map every roadmap event to its own sound');
  const alertPanelSrc = read('src/renderer/js/panels/alerts.js');
  ok(/playTradeSound\(/.test(alertPanelSrc),
    'the Alerts panel plays the trade sounds, not the price-alert sound');
  ok(/TradeLog\.filter\(/.test(alertPanelSrc),
    'the log list is fed by the shared filter (count and rows cannot disagree)');
  ok(/TradeAlerts\.fire\('margincall'/.test(read('src/renderer/js/trade/replaytrade.js')),
    'a stop-out raises a margincall trade event');

  /* ROUND323 (roadmap P4-05 is done; P4-06 is the CSV): a DEAL is not a TRADE.
     MT5 books two deals per closed position, so the export MUST pair them or the
     user gets two half-rows per trade in Excel. Pin the pairing existing, and that
     the dock routes through it (a second CSV builder would drift). */
  const csvSrc = read('src/renderer/js/trade/history-csv.js');
  ok(/entry\) === ENTRY_IN/.test(csvSrc) && /ENTRY_OUT/.test(csvSrc),
    'the history CSV pairs IN deals with OUT deals');
  ok(/\\uFEFF/.test(csvSrc), 'the CSV carries a UTF-8 BOM (Excel on Windows)');
  const dockSrc2 = read('src/renderer/js/trade/dock.js');
  ok(/HistoryCsv\.pairs\(/.test(dockSrc2) && /HistoryCsv\.download\(/.test(dockSrc2),
    'the History tab exports through the shared history CSV module');

  /* ROUND326 (roadmap P5-03): the shared report. Two invariants that a plausible
     refactor would break silently:
       - the HTML must not grow an external reference (a <link> or a remote img
         makes the file stop working offline, which only shows up at the recipient);
       - the picture must be built from the SHARED summary rows, not a subset, or a
         row added to the panel never reaches the exported image. */
  const repSrc = read('src/renderer/js/panels/tester-report.js');
  ok(/function esc\(v\)/.test(repSrc) && /&amp;/.test(repSrc),
    'the report escapes every dynamic value');
  ok(/<style>/.test(repSrc), 'the report inlines its CSS');
  ok(!/<link[^>]*>/i.test(repSrc), 'the report declares no external stylesheet');
  const repPngSrc = read('src/renderer/js/panels/report-png.js');
  ok(/perfRows\(r\)/.test(repPngSrc) && !/perfRows\(r\)\.slice/.test(repPngSrc),
    'the PNG draws the FULL shared row set (no subset)');
  ok(/perfRows/.test(repSrc) && !/perfSummary\(/.test(repSrc),
    'the report reuses the row model instead of recomputing the table');

  /* ROUND327 (roadmap P5-04): the comparison. Two rules that a "simplification"
     would quietly invert or hide:
       - a LOWER drawdown is better, so the direction table must say so;
       - a descriptive metric (a trade count) has NO winner. */
  const cmpSrc = read('src/renderer/js/panels/tester-compare.js');
  ok(/maxDD: -1/.test(cmpSrc) && /maxDDpct: -1/.test(cmpSrc),
    'the comparison knows a smaller drawdown is better');
  ok(/trades: 0/.test(cmpSrc), 'a trade count has no better direction');
  ok(/kind: 'n\/a'/.test(cmpSrc), 'an undefined value is reported as n/a, not a tie');

  /* ROUND328 (roadmap P6-01/P6-02): the completion index is GENERATED and must not
     drift from the engine, and the popup must stay out of prose. Both are one-line
     regressions that no UI check would notice. */
  const symSrc = read('src/core/pine/symbols.js');
  ok(/function \(/.test(symSrc) && /method shorthand/.test(symSrc),
    'the parameter parser handles BOTH declaration styles');
  ok(/'none'/.test(symSrc), 'the context parser can say "not a completion position"');
  /* the generated index is a real artefact with real content */
  let idxJson = null;
  try { idxJson = JSON.parse(read('src/renderer/js/panels/pine-symbols.json')); } catch (e) { idxJson = null; }
  ok(!!idxJson && idxJson.total > 300, 'the generated symbol index is present and populated',
    idxJson && idxJson.total);
  ok(!!idxJson && !!idxJson.namespaces.ta && idxJson.namespaces.ta.length > 20,
    'and it covers the ta namespace');
  ok(!!idxJson && /gen-pine-symbols/.test(String(idxJson.generated || '')),
    'and it records the generator that produced it', idxJson && idxJson.generated);
  /* the editor wires the popup to the real keys */
  const edSrc = read('src/renderer/js/panels/pine-editor.js');
  ok(/PineComplete\.accept\(\)/.test(edSrc), 'Tab/Enter accept the popup item');
  ok(/code: 'Space'/.test(edSrc) || /ctrlKey && e\.code === 'Space'/.test(edSrc),
    'Ctrl+Space opens the popup manually');
  ok(/paintSignature/.test(edSrc), 'the editor paints the signature line');

  /* ROUND329 (roadmap P6-03): version history + diff. The store must de-dupe (an
     autosave loop would otherwise evict the deliberate edits) and the diff must be
     an LCS, not a line-by-line compare (which reports every line after an insertion
     as changed). */
  const verSrc = read('src/renderer/js/panels/pine-versions.js');
  ok(/newest\.source === src/.test(verSrc), 'a version is only stored when the source changed');
  ok(/lcs\[i \+ 1\]\[j\]/.test(verSrc), 'the diff is an LCS, not a positional compare');
  ok(/MAX_VERSIONS = 50/.test(verSrc), 'the history is capped at 50');
  ok(/PineVersions\.push\(/.test(edSrc), 'the editor snapshots on save');
  ok(/PineVersions\.remove\(/.test(edSrc), 'deleting a script drops its history');

  /* ROUND330 (roadmap P6-04): the profiler judges THROUGHPUT, not raw time — a long
     chart must not be blamed for having history loaded. And one sample is not a
     verdict. */
  const profSrc = read('src/renderer/js/panels/pine-profile.js');
  ok(/SLOW_BARS_PER_SEC/.test(profSrc) && /barsPerSec < SLOW_BARS_PER_SEC/.test(profSrc),
    'the slow flag considers throughput, not just the pass duration');
  ok(/samples \|\| 0\) < 2/.test(profSrc), 'a single sample is not a verdict');
  ok(/rank\(rows\)/.test(profSrc), 'the panel ranks the worst script first');
  ok(/Profile\.record\(/.test(edSrc), 'the editor feeds the profiler from real runs');

  /* ROUND331 (roadmap P6-05): the sample gallery. The central guarantee is that every
     sample COMPILES — a broken starter teaches the user the app is broken. That is
     proven in test_round331_pine_gallery (against the real compiler); here we pin the
     shape so the count cannot silently drop. */
  const galSrc = read('src/renderer/js/panels/pine-gallery.js');
  const sampleCount = (galSrc.match(/^\s+id: 'gallery:/gm) || []).length;
  ok(sampleCount === 12, 'the gallery ships twelve samples', sampleCount);
  ok((galSrc.match(/group: 'Quick start'/g) || []).length >= 2
    && (galSrc.match(/group: 'Strategy'/g) || []).length >= 2,
  'and every group has content');
  ok(/openGallery/.test(edSrc), 'the editor opens the gallery');

  /* ROUND332 (roadmap P7-01): Time & Sales. The panel shipped with NO CSS for its
     rows, so every tick stacked five lines; and a pause that only stops painting
     still collects. Both are one-line regressions, so both are pinned. */
  const tsCss = read('src/renderer/css/panels.css');
  ok(/\.ts-cols, \.ts-row \{[^}]*display: grid/.test(tsCss.replace(/\n/g, ' ')),
    'the T&S rows are a grid, not stacked blocks', tsCss.slice(0, 0));
  ok(/grid-template-columns: 62px 1fr 1fr 1fr 44px/.test(tsCss),
    'the header and the rows share ONE column declaration');
  const tsSrc = read('src/renderer/js/panels/timesales.js');
  ok(/if \(this\._paused\) return;/.test(tsSrc), 'a paused panel does not collect ticks');
  ok(/requestAnimationFrame/.test(tsSrc), 'paints are batched into an animation frame');
  ok(/largeThreshold\(/.test(tsSrc), 'the large-trade highlight is relative, not fixed');
  const tsFilterSrc = read('src/renderer/js/panels/ts-filter.js');
  ok(/prev == null/.test(tsFilterSrc),
    'the tick rule rejects a missing previous price (Number(null) is 0)');

  /* ROUND333 (roadmap P7-02): the news calendar. Three rules that a plausible
     refactor would quietly invert. */
  const nfSrc = read('src/renderer/js/panels/news-filter.js');
  ok(/METALS_AND_INDICES\.test\(sym\)[\s\S]{0,200}\/\^\[A-Z\]\{6\}/.test(nfSrc),
    'the metals/indices rule runs BEFORE the FX-pair rule (XAUUSD is not "XAU")');
  ok(/\.every\(\(term\) => hay\.includes\(term\)\)/.test(nfSrc),
    'search is AND, not OR');
  ok(/Date\.UTC\(\+p\.year, p\.monthIdx, \+p\.day, 0, 0, 0\)/.test(nfSrc),
    'the week edge comes from the LOCAL date, not a divided wall clock');
  const newsSrc = read('src/renderer/js/panels/news.js');
  ok(/winE\(News\.items/.test(newsSrc), 'the panel filters through the shared engine');
  ok(/newsTooltip\(/.test(newsSrc), 'the chart tooltip is built in one place');
  ok(!/function inDayRange/.test(newsSrc),
    'the old duplicate day-range rule is gone (one answer to "which week")');

  /* ROUND334 (roadmap P7-03): event alerts. The trigger must be BEFORE the release
     and the fired key must be stable across a calendar reload. */
  const naSrc = read('src/renderer/js/panels/news-alerts.js');
  ok(/Number\(ev\.time\) - lead \* 60/.test(naSrc), 'the alert fires BEFORE the release');
  ok(/Math\.random/.test(naSrc) === false, 'the fired key is stable (no random, no position)');
  ok(/GRACE_SEC/.test(naSrc), 'a missed alert has a grace window');
  ok(/News\.tickAlerts/.test(newsSrc), 'the panel runs the alert clock');
  ok(/alertOn === true/.test(newsSrc), 'event alerts default OFF');

  /* ROUND335 (roadmap P7-04): DATA-BLOCKED. There is no dividends feed, and the
     requirement is honesty: the section must exist, invent nothing, and SAY why it is
     empty. The structure must also be ready for a feed. */
  const dvSrc = read('src/renderer/js/panels/dividends.js');
  ok(/kind: 'no-feed'/.test(dvSrc), 'the no-feed state is its own kind');
  ok(/REASONS\.noFeed/.test(dvSrc) && /no dividends feed/i.test(dvSrc),
    'and it names the missing feed in words');
  ok(/if \(ex == null && pay == null\) return null;/.test(dvSrc),
    'a row with no date is DROPPED, never placed at "now"');
  ok(/familyOf\(symbol\) === 'equity'/.test(dvSrc),
    'only equities are said to pay dividends');
  ok(/News\.setDividends/.test(newsSrc), 'the panel exposes a feed entry point that repaints');
  ok(/news-dividends/.test(read('src/renderer/index.html')),
    'the corporate-actions section exists in the calendar tab');

  /* ROUND337 (roadmap P8-01): the three chart styles. Each has one decision that a
     plausible refactor inverts. */
  const stSrc = read('src/renderer/js/chart/styles.js');
  ok(/value: Number\(b\.close\) - origin/.test(stSrc),
    'a column is a DELTA from a base, not the raw close');
  ok(/c > prevClose/.test(stSrc), 'the HLC colour compares the PREVIOUS close');
  ok(/bodyFraction\(b\.volume, m\)/.test(stSrc),
    'the volume candle body is scaled by volume');
  ok(/bodyH <= 0 \? c :/.test(stSrc),
    'a zero-volume body collapses to a flat line instead of a full bar');
  const dataSrc = read('src/renderer/js/chart/manager/data.js');
  ok(/style === 'columns'\) \{[\s\S]{0,120}applyOptions\(\{ base: columnBase\(bars\) \}\)/.test(dataSrc),
    'the histogram base is set to the value the transform subtracted');
  ok(/Manager\.ensureHlcLow/.test(read('src/renderer/js/chart/manager/render.js')),
    'switching style removes the HLC low series (no ghost line)');
  ok(['columns', 'hlc', 'vcandles'].every((id) =>
    new RegExp("id: '" + id + "'").test(read('src/core/state.js'))),
  'all three styles are in the catalog');

  /* ROUND338 (roadmap P8-02): the automatic volume profile. */
  const vpSrc = read('src/renderer/js/chart/volume-profile.js');
  ok(/const shifted = Number\(t\) \+ off;/.test(vpSrc),
    'the session boundary uses the BROKER offset, not UTC');
  ok(/const share = realSpan > 1e-12 \? \(ov \/ realSpan\)/.test(vpSrc),
    'a bar volume is DISTRIBUTED over its range, not dumped on the midpoint');
  ok(/if \(right >= left\)/.test(vpSrc),
    'the value area grows outward from the POC, heaviest first');
  ok(/approximated: !sawVolume/.test(vpSrc),
    'a volume-less feed is reported as approximated, not as volume');
  const vpoSrc = read('src/renderer/js/chart/volume-profile-overlay.js');
  ok(/this\.paint\.bind\(this\)/.test(vpoSrc),
    'the painter is BOUND (an unbound one silently never draws)');
  ok(/overlayMarkPainters/.test(vpoSrc), 'it registers as a chart mark painter');
  ok(/\^_cache\.clear\(\)/.test(vpoSrc.source || vpoSrc) || /_cache\.clear\(\)/.test(vpoSrc),
    'the cache is bounded');
  ok(/time-weighted/.test(vpoSrc), 'the no-volume case is LABELLED on the canvas');

  /* ROUND339 (roadmap P8-03): the price-scale menu + the status line. */
  const smSrc = read('src/renderer/js/chart/scale-menu.js');
  ok(/if \(p\.pctScale\) return 'percent';/.test(smSrc) && /if \(p\.logScale\) return 'log';/.test(smSrc),
    'the scale mode is read from the pane FLAGS (one source of truth)');
  ok(/id: 'invert', label: 'Invert scale', kind: 'toggle'/.test(smSrc),
    'invert is its OWN toggle, not an exclusive mode');
  ok(/p\.logScale = id === 'log';[\s\S]{0,200}p\.pctScale = id === 'percent';/.test(smSrc),
    'choosing a mode clears the other flag');
  const tbSrc = read('src/renderer/js/chart/toolbar.js');
  ok(/Toolbar\.applyScale = function/.test(tbSrc),
    'the menu and the toolbar buttons share ONE applier');
  ok(/invertScale: chg\.invert/.test(tbSrc),
    'invert uses the price-scale option (reversing time would invert the wrong axis)');
  ok(!/setVisibleLogicalRange\(\{ from: lr\.to/.test(tbSrc),
    'invert does not reverse the visible time range');
  const rdSrc = read('src/renderer/js/chart/manager/render.js');
  ok(/scale: scaleRecord\(p\)/.test(rdSrc) && /applyScaleRecord\(pane, keep\.scale\)/.test(rdSrc),
    'the scale choice persists with the pane and is restored');
  const sfSrc = read('src/renderer/js/chart/status-fields.js');
  ok(/\{ id: 'spread'[^}]*def: true/.test(sfSrc),
    'the status-line spread default matches settings.js (an absent key means ON)');
  const setSrc = read('src/renderer/js/chart/settings.js');
  ok(/StatusFields\.isOn\(Settings\.conf, f\.id\)/.test(setSrc),
    'the last status-line field cannot be turned off (one guard, in Settings.set)');

  /* ROUND340 (roadmap P8-04): per-sub-pane maximize + legend layout.
     The phase's own gate file was REGISTERED but never written — the gate treats a
     missing suite as "pending its phase", so it silently ran 33 of 34. Pin the file
     itself so the phase cannot claim a green it never ran. */
  ok(fs.existsSync(path.join(ROOT, 'tests/archive/e2e/e2e_round313_chart_core.py')),
    "phase 8's assigned gate exists on disk (a registered-but-missing suite is not a gate)");
  const paneSrc = read('src/renderer/js/chart/manager/pane.js');
  ok(/Manager\.toggleMaxSub = function/.test(paneSrc),
    'a single indicator sub-pane can be maximized');
  ok(/String\(s\.instId\) === String\(pane\._maxSub\)/.test(paneSrc),
    'the sub-pane id is compared by String (numbers vs dataset strings)');
  ok(/pane\.mainWrap\.style\.display = 'none'/.test(paneSrc) && /pane\._mainPlotH = 0;/.test(paneSrc),
    'maximizing hides the price pane and zeroes its plot height');
  ok(/pane\.mainWrap\.style\.display = '';/.test(paneSrc),
    'restoring brings the price pane back');
  ok(/classList\.toggle\('lg-one-row', conf\.stRows === '1'\)/.test(read('src/renderer/js/chart/manager/layout.js')),
    'the legend layout is a class toggle driven by stRows');
  ok(/stRows: '2'/.test(setSrc), 'the legend defaults to two rows');
  ok(/rowSelect\('Rows', 'stRows'/.test(setSrc), 'and the user can choose one row');

  /* ROUND341 (roadmap P9-01): the two engine bugs the indicator wave exposed.
     Both are silent-wrong-number classes, so the SOURCE is pinned as well as
     the behaviour in test_round341_indicator_wave.mjs — a refactor that keeps
     the tests green by changing both sides still has to pass these. */
  const mthSrc = read('src/core/pine/stdlib/math.js');
  ok(/args\.length === 2 && scalarSource/.test(mthSrc),
    'math.sum(source, length) is the SLIDING sum (not varargs addition)');
  ok(/if \(site\.win\.length < L\) return NA;/.test(mthSrc),
    'the sliding window returns na until it is full (no partial sum)');
  const taSrc = read('src/core/pine/stdlib/ta.js');
  ok(/tr\(site\) \{\s*return taFns\.tr\(site\);/.test(taSrc),
    'bare ta.tr is a SERIES VARIABLE (an unregistered one hands back the function object)');

  /* ROUND314/315: catch the module-alias mismatch that shipped twice —
     `Indicators` vs `deps.indicators` (R305) and `CONDS.BY_ID` where the file
     imported `Conds` (R315). Both are ReferenceErrors only AT CALL TIME, so a
     unit test of another function never runs them.

     The check is deliberately narrow, because a broad "ALL-CAPS must be defined"
     rule cannot tell a module alias from a local constant with the same letters
     (`alerts.js` has a LOCAL `CONDS` array that shadowed the imported one in the
     proof run). What it CAN prove: every `X.member` where X looks like a module
     alias (Mixed/LowerCamelCase namespace) has that exact name imported. */
  const aliasFiles = [
    'src/renderer/js/panels/alerts.js',
    'src/renderer/js/chart/toolbar.js',
    'src/renderer/js/drawing/ui.js',
    'src/renderer/js/panels/watchlist.js',
    'src/renderer/js/panels/objects.js',
    'src/renderer/js/panels/datawindow.js',
    'src/renderer/js/chart/pine-ui/runtime.js',
    'src/renderer/js/chart/pine-ui/templates.js',
    'src/renderer/js/ui/shortcuts.js',
    'src/renderer/js/ui/command-sources.js',
  ];
  /* namespaces this project imports, so the check knows what to look for */
  const NS_RE = /import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from/g;
  const aliasProblems = [];
  for (const f of aliasFiles) {
    const raw = read(f);
    const s = stripComments(raw);
    const namespaces = [...s.matchAll(NS_RE)].map((m) => m[1]);
    /* every identifier imported by name also counts (so `BY_ID` used alone is
       satisfied only when the file really imports BY_ID) */
    for (const m of s.matchAll(/^import\s*\{([^}]+)\}\s*from/gm)) {
      for (const part of m[1].split(',')) {
        const n = part.trim().split(/\s+as\s+/).pop().trim();
        if (/^[A-Z][A-Z0-9_]{2,}$/.test(n)) namespaces.push(n);
      }
    }
    /* for each imported-by-name ALL-CAPS symbol that the file USES as `X.Y`,
       it must also be in an import list (it is, by construction) — the real risk
       is a name used but never imported at all, which a plain scan finds: */
    for (const m of s.matchAll(/(^|[^.\w$])([A-Z][A-Z0-9_]{2,})\.([A-Za-z_$][\w$]*)/g)) {
      const name = m[2];
      if (['JSON', 'Math', 'Object', 'Array', 'Number', 'String', 'Date', 'Promise', 'Map',
        'Set', 'RegExp', 'Error', 'URL', 'Intl', 'Symbol'].includes(name)) continue;
      /* a LOCAL constant/let/var of the same name is legitimate (shadowing is a
         code smell, not this bug) — but it must be DECLARED somewhere */
      const declared = new RegExp('(?:const|let|var|function|class)\\s+' + name + '\\b').test(s)
        || new RegExp('(?:as\\s+)' + name + '\\b').test(s)
        || new RegExp('\\{[^}]*\\b' + name + '\\b[^}]*\\}\\s*from').test(s);
      if (!declared) aliasProblems.push(`${f}: ${name}.${m[3]}`);
    }
  }
  ok(aliasProblems.length === 0,
    'no file uses an ALL-CAPS alias it never declared (the R305/R315 bug class)',
    [...new Set(aliasProblems)].slice(0, 6).join(' | '));

  /* ROUND305: the boot call and the sources must agree on KEY NAMES. This is a
     silent-zero class of bug: `app.js` passed `Indicators` while the source read
     `deps.indicators`, so the palette shipped with 148 commands and none of the
     27 indicators. No unit test could see it (they inject their own keys) and the
     palette looked fine. The E2E caught it; this check makes the next one a
     unit-test failure instead of a live-browser discovery. */
  const appSrc = readSource('src/renderer/js/app.js');
  const srcSrc = readSource('src/renderer/js/ui/command-sources.js');

  /* keys the source reads off `deps.` — comments stripped first, because the
     module's own comments NAME keys (`deps.indicators`) and a check that reads
     prose as code fails on a correct file (the docs-workflow check learned this
     the same day). */
  const readKeys = new Set([...stripComments(srcSrc).matchAll(/\bdeps\.([A-Za-z][A-Za-z0-9_]*)/g)].map((m) => m[1]));
  /* keys the boot call passes (the object literal inside wireSources({ ... })) */
  const bootCall = /wireSources\(\{([\s\S]*?)\n      \}\);/.exec(appSrc);
  ok(!!bootCall, 'app.js calls wireSources() with an object literal');
  if (bootCall) {
    const passedKeys = new Set();
    /* bare identifiers (`Manager,`) and `key: value` pairs both count */
    for (const m of stripComments(bootCall[1]).matchAll(/(?:^|,)\s*([A-Za-z][A-Za-z0-9_]*)\s*(?=[,:])/g)) passedKeys.add(m[1]);
    /* a passed identifier also satisfies its lowercase form: `Indicators` ->
       `indicators` is intentional naming, but the check below is what caught the
       real bug, so it compares EXACT names only. */
    const missing = [...readKeys].filter((k) => !passedKeys.has(k));
    ok(missing.length === 0,
      'every key the sources read is passed at boot (no silent-zero wiring)',
      missing.join(','));
  }

  /* the indicator source must read the facade's lowercase key — this is the
     specific rename that broke it */
  ok(/deps\.indicators/.test(srcSrc),
    'the indicator source reads deps.indicators');
  ok(!/deps\.Indicators\b/.test(srcSrc),
    'the indicator source must not read deps.Indicators (that key is never passed)');
  ok(/indicators:\s*Indicators/.test(appSrc),
    'app.js passes the catalog facade as `indicators:`');
}

/* ---------- G. port hygiene ---------- */
{
  /* The roadmap §1.3 documents the free ranges; every suite that is NEW (i.e.
     named in PANEL_SUITES) must use a unique pair inside them, because those
     are the suites that will be sharded first. */
  const roadmapRange = /HTTP (\d+)[–-](\d+)\D{1,8}WS (\d+)[–-](\d+)/.exec(ROADMAP);
  ok(!!roadmapRange, 'the roadmap documents the free port ranges');
  if (roadmapRange) {
    const [hLo, hHi, wLo, wHi] = roadmapRange.slice(1).map(Number);
    ok(hLo < hHi && wLo < wHi, 'the documented ranges are well formed', roadmapRange[0]);

    const gate = readSource('scripts/checks/e2e-gate.mjs');
    const panelBlock = /const PANEL_SUITES = \[([\s\S]*?)\n\];/.exec(gate);
    const panels = panelBlock ? [...panelBlock[1].matchAll(/'([^']+\.py)'/g)].map((m) => m[1]) : [];
    const dir = path.join(ROOT, 'tests/archive/e2e');
    const problems = [];
    const seen = new Set();
    for (const f of panels) {
      const p = path.join(dir, f);
      if (!fs.existsSync(p)) continue; /* pending phase */
      const s = fs.readFileSync(p, 'utf8');
      /* Read the port DEFAULTS, whatever the syntax:
           PORT_HTTP, PORT_WS = 9080, 8930
           PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT','9080')), int(…)
         The env-overridable form is what makes a suite shard-safe (CI sets the
         port per shard), so the checker must accept it and validate the default
         inside it. Taking the first two integers on the line handles both. */
      const line = (/^PORT_HTTP.*$/m.exec(s) || [''])[0];
      const ints = [...line.matchAll(/\d{4}/g)].map((m) => Number(m[0]));
      if (ints.length < 2) { problems.push(`${f}: no PORT_HTTP/PORT_WS pair`); continue; }
      const [h, w] = ints;
      if (h < hLo || h > hHi) problems.push(`${f}: HTTP ${h} outside ${hLo}-${hHi}`);
      if (w < wLo || w > wHi) problems.push(`${f}: WS ${w} outside ${wLo}-${wHi}`);
      const key = `${h}/${w}`;
      if (seen.has(key)) problems.push(`${f}: pair ${key} already used by another panel suite`);
      seen.add(key);
    }
    ok(problems.length === 0, 'every written panel suite uses a unique documented port pair',
      problems.join(' | '));
  }
}

/* ---------- H. document hygiene ---------- */
{
  /* A phase-13 task numbered P14 is how the last draft lost a reader. */
  ok(!/P14-\d/.test(ROADMAP), 'no phase-13 task is mis-numbered P14');
  ok(/P13-01/.test(ROADMAP) && /P13-03/.test(ROADMAP), 'phase 13 tasks are numbered P13-*');

  /* Every relative markdown link in the doc must resolve, or the next chat
     follows a 404 instead of the audit. */
  const links = [...ROADMAP.matchAll(/\]\(([^)#]+?)(?:#[^)]*)?\)/g)]
    .map((m) => m[1])
    .filter((l) => !/^https?:/i.test(l) && !l.startsWith('#'));
  const broken = links.filter((l) => !fs.existsSync(path.join(ROOT, 'docs', l)));
  ok(broken.length === 0, 'every internal link in the roadmap resolves', broken.join(','));

  /* The two living documents must know about each other: the roadmap says which
     audit supplied its gaps, and the handoff points at the roadmap. */
  ok(/TV-PARITY-AUDIT-R304\.md/.test(ROADMAP),
    'the roadmap cross-links the R304 parity audit');
  const handoff = readSource('docs/HANDOFF-CURRENT.md');
  ok(/ROADMAP-PANELS\.md/.test(handoff), 'the handoff links the roadmap');

  /* docs/README.md is the index of living documents; an unlisted plan is a plan
     nobody finds. */
  const readme = readSource('docs/README.md');
  ok(/ROADMAP-PANELS\.md/.test(readme), 'docs/README.md lists the roadmap');
  ok(/TV-PARITY-AUDIT-R304\.md/.test(readme), 'docs/README.md lists the R304 audit');

  /* §1.1 rule the whole suite enforces — keep it stated, it is the licence to
     prefer code over document. */
  ok(/کد مرجع است/.test(ROADMAP), 'the "code is the reference" rule is written down');
}

/* ---------- I. version drift between the three sources of truth ---------- */
{
  /* docs/HANDOFF-CURRENT.md §4.1 says "the version lives in three places" and
     release.mjs updates all three. Both were true, but the handoff's own header
     still said 1.9.233 while package.json said 1.9.234 — a stale handoff is how
     the next chat starts from the wrong baseline. */
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  const logger = readSource('src/core/logger.js');
  const appVer = /const APP_VERSION = '([^']+)';/.exec(logger);
  ok(!!appVer, 'src/core/logger.js declares APP_VERSION');
  ok(appVer && appVer[1] === pkg,
    'APP_VERSION equals package.json',
    appVer ? `logger ${appVer[1]}, package ${pkg}` : '');

  const index = readSource('CHANGELOG.md');
  const idxVer = /Current version: \*\*([0-9.]+)\*\*/.exec(index);
  ok(!!idxVer, 'CHANGELOG.md declares the current version');
  ok(idxVer && idxVer[1] === pkg,
    'the CHANGELOG index version equals package.json',
    idxVer ? `index ${idxVer[1]}, package ${pkg}` : '');

  /* The changelog for the current minor line must contain an entry for the
     running version, or a release shipped without notes. */
  const line = pkg.split('.').slice(0, 2).join('.');
  const clPath = `changelog/v${line}.md`;
  const cl = fs.existsSync(path.join(ROOT, clPath)) ? readSource(clPath) : '';
  ok(new RegExp(`^## ${pkg.replace(/\./g, '\\.')} `, 'm').test(cl),
    `the ${line}.x changelog has an entry for ${pkg}`);

  /* The handoff header is the first thing a new chat reads. */
  const handoffHeader = /نسخه: \*\*([0-9.]+)\*\*/.exec(readSource('docs/HANDOFF-CURRENT.md'));
  ok(!!handoffHeader, 'the handoff header states the version');
  ok(handoffHeader && handoffHeader[1] === pkg,
    'the handoff header version equals package.json',
    handoffHeader ? `handoff ${handoffHeader[1]}, package ${pkg}` : '');

  /* ROUND309: a unit suite that pins a literal version goes red on the very next
     release (ROUND296's updater stub hard-coded 1.9.240 and broke at 1.9.241 —
     it had been red on main for three releases before anyone noticed, because
     "the gate is red" had become background noise). This check makes that
     impossible: suite files may not contain the CURRENT version as a literal. */
  const unitDir = path.join(ROOT, 'tests/unit');
  const offenders = [];
  for (const f of fs.readdirSync(unitDir).filter((x) => x.endsWith('.mjs'))) {
    if (f === 'test_roadmap_consistency.mjs') continue; /* this file names it on purpose */
    /* comments are stripped: a comment may NAME the version to explain why it is
       not pinned ("the stub used to hard-code 1.9.240"), and a check that reads
       prose as code fails on a correct file — the same lesson as the docs
       workflow check. */
    const s = stripComments(read(path.join(unitDir, f)));
    /* Only a version-shaped literal that EQUALS the running version is a pin;
       historical fixtures ("1.9.212" in a changelog sample) are fine. */
    if (new RegExp("['\"`]v?" + pkg.replace(/\./g, '\\.') + "['\"`]").test(s)) offenders.push(f);
  }
  ok(offenders.length === 0,
    'no unit suite pins the CURRENT version as a literal (it would break on the next release)',
    offenders.join(','));

  /* The roadmap header pins the unit-gate size; it must be the CURRENT number,
     not the one from the chat that wrote the doc. */
  const head = ROADMAP.slice(0, ROADMAP.indexOf('## 1'));
  const u = /verify (\d+)\/(\d+)/.exec(head);
  const unitSuites = fs.readdirSync(path.join(ROOT, 'tests/unit'))
    .filter((f) => f.endsWith('.mjs') && f !== 'source-utils.mjs').length;
  ok(u && num(u[1]) === unitSuites,
    'the roadmap header tracks the current unit-gate size',
    u ? `roadmap ${u[1]}, dir ${unitSuites}` : '');
}

/* ---------- J. the phase count is not a slogan ---------- */
{
  /* Three documents say "13 phases" (the roadmap, the handoff, the roadmap's
     own §1 intro). When phase 14 is added, all three must be updated in the same
     commit — this is the check that notices. */
  const budgetRows = [...ROADMAP.matchAll(/^\| (\d+(?:[^|]*?)) \| [^|]+ \| \d+(?:\.\d+)? \|/gm)]
    .map((m) => m[1].trim())
    .filter((p) => p !== 'فاز');
  /* Sub-phases are 12الف..12د: they belong to phase 12, not four new phases. */
  const phases = new Set(budgetRows.map((p) => String(p).replace(/[الفبجد]+$/, '')));
  /* `\b` is useless between a digit and a Persian letter (both are non-ASCII
     word chars in this sense), so the boundary is written as "digit, space,
     then فاز" and the terminator is the next non-word character. */
  const declared = /(\d+)\s+فاز(?![ا-ی])/.exec(ROADMAP);
  ok(!!declared, 'the roadmap declares its phase count in prose');
  ok(declared && num(declared[1]) === phases.size,
    'the declared phase count equals the distinct budget rows',
    declared ? `declared ${declared[1]}, rows ${phases.size} (${[...phases].join(',')})` : '');

  const handoff = normalize(readSource('docs/HANDOFF-CURRENT.md')).replace(/\n/g, ' ');
  const h = /(\d+)\s+فاز(?![ا-ی])/.exec(handoff);
  ok(h && num(h[1]) === phases.size,
    'the handoff states the same phase count',
    h ? `handoff ${h[1]}, roadmap ${phases.size}` : 'no count in the handoff');

  ok(phases.size >= 13, 'no phase row has been lost', [...phases].join(','));
}

console.log(`\nROADMAP consistency: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
