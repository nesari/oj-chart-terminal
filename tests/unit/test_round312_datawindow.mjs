/**
 * test_round312_datawindow.mjs — the Data Window's indicator rows (roadmap P2-01).
 *
 * The panel used to show only OHLCV. TradingView lists every plot of every script
 * with its own colour, which is the bridge between "the chart draws a line" and
 * "the line is 68.4".
 *
 * The risky parts, and what this pins:
 *   A. the VALUE FORMATTER. A price-like number must follow the pane digits; an
 *      oscillator must keep enough decimals to be useful; a MACD near zero must
 *      not collapse to "0.00". A formatter that rounds 0.00012 to 0 is a wrong
 *      number, not a cosmetic choice.
 *   B. the ENGINE READER'S SHAPE (`PineUI.valuesAt`): scripts with no value at
 *      the requested bar are SKIPPED (not rendered as a permanent dash row), a
 *      hidden script is skipped, and the colour comes from the plot itself.
 *   C. the grouping: one group per script, in the order the engine reports.
 *
 * Run: node tests/unit/test_round312_datawindow.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ok ' + label); }
  else { fail++; console.log('  FAIL: ' + label + (extra === undefined ? '' : ' — ' + extra)); }
};

/* ---------- A. the formatter ---------- */
{
  const src = read('src/renderer/js/panels/datawindow.js');
  /* the function is exported so the test can call it without a DOM */
  const m = /function fmtValue\(v, digits\) \{([\s\S]*?)\n\}/.exec(src);
  ok(!!m, 'fmtValue is a standalone function');
  /* a tiny U stub is enough: fmtPrice is the only dependency used */
  const U = { fmtPrice: (v, d) => Number(v).toFixed(d == null ? 5 : d) };
  const fmtValue = new Function('U', 'return function fmtValue(v, digits) {' + m[1] + '\n}')(U);

  ok(fmtValue(null) === '—', 'null renders as a dash');
  ok(fmtValue(NaN) === '—', 'NaN renders as a dash, not "NaN"');
  ok(fmtValue(Infinity) === '—', 'Infinity renders as a dash');
  ok(fmtValue(true) === 'true', 'a boolean renders as text');

  /* price-scale values follow the pane digits */
  ok(fmtValue(1.08432, 5) === '1.08432', 'a price keeps the pane digits', fmtValue(1.08432, 5));
  ok(fmtValue(2350.5, 2) === '2350.50', 'a big price uses the pane digits', fmtValue(2350.5, 2));

  /* oscillators keep meaningful decimals */
  ok(fmtValue(68.4213, 5) === '68.42130', 'an RSI keeps at least 4 significant decimals', fmtValue(68.4213, 5));
  ok(!/^68\.42$/.test(fmtValue(68.4213, 5)), 'it is not truncated to 2 decimals', fmtValue(68.4213, 5));
  /* THE regression this formatter exists for: a value that does NOT survive the
     price precision must fall through to the ratio branch. If `priceExact` is
     forced true, every one of these collapses to a rounded (wrong) price. */
  const macd = fmtValue(0.000123, 5);
  ok(macd !== '0.00000' && macd !== '0', 'a small MACD does not collapse to zero', macd);
  ok(/^0\.0001/.test(macd), 'it keeps significant digits instead', macd);
  const macdNeg = fmtValue(-0.000431, 5);
  ok(macdNeg !== '-0.00043' && macdNeg !== '-0.00000',
    'a small negative MACD keeps its significant digits (not the price rounding)', macdNeg);
  const ratio = fmtValue(0.6213, 2);
  ok(ratio !== '0.62', 'a ratio is NOT rounded to the price precision', ratio);

  /* a zero is a real value, not a dash */
  ok(fmtValue(0, 2) === '0.00', 'exactly zero is a value, not an empty cell', fmtValue(0, 2));
}

/* ---------- B. the engine reader's shape ---------- */
{
  const src = read('src/renderer/js/chart/pine-ui/runtime.js');
  ok(/valuesAt\(pane, atIndex\)/.test(src), 'PineUI.valuesAt exists');
  ok(/p\.values\[idx\]/.test(src), 'it reads the plot value at the requested bar');
  ok(/if \(v == null \|\| \(typeof v === 'number' && !Number\.isFinite\(v\)\)\) continue;/.test(src),
    'a plot with no value at that bar is SKIPPED (no permanent dash rows)');
  ok(/inst\.visible === false/.test(src), 'a hidden script is skipped');
  ok(/p\.colors\[idx\]/.test(src) || /Array\.isArray\(p\.colors\)/.test(src),
    'the colour comes from the plot itself');
  ok(/st\.rt\.out\.plots/.test(src),
    'the values come from the ENGINE, not the DOM (a render bug must not change a number)');
  ok(/atIndex == null \? p\.values\.length - 1 : atIndex/.test(src),
    'omitting the index gives the last settled bar');
}

/* ---------- C. the panel wiring ---------- */
{
  const src = read('src/renderer/js/panels/datawindow.js');
  ok(/valuesAt\(pane, atIndex\)/.test(src), 'the panel asks the engine for the values');
  ok(/for \(const g of groups\)/.test(src), 'it renders one GROUP per script');
  ok(/dw-swatch/.test(src), 'each plot row carries its colour swatch');
  ok(/sw\.style\.background = opts\.color/.test(src),
    'the swatch colour is applied via CSSOM (round-81 CSP forbids inline style attributes)');

  /* the crosshair must win over "last bar" */
  const layout = read('src/renderer/js/chart/manager/layout.js');
  ok(/hoverIdx = i/.test(layout), 'the legend computes the hovered bar index');
  ok(/DataWindow\.update\(pane, b, hoverIdx == null \? undefined : hoverIdx\)/.test(layout),
    'the hovered index reaches the Data Window');

  /* and the price block must still be there (this must not become an
     indicator-only panel) */
  for (const k of ['Open', 'High', 'Low', 'Close', 'Change', 'Volume']) {
    ok(new RegExp('<span class="dw-k">' + k + '</span>').test(src),
      `the price block still shows ${k}`);
  }
}

/* ---------- D. one shape with the rest of the UI ---------- */
{
  const css = read('src/renderer/css/app.css');
  ok(/\.dw-sec \{/.test(css), 'the group heading is styled');
  ok(/\.dw-swatch \{/.test(css), 'the colour swatch is styled');
  ok(/\.dw-swatch-none \{/.test(css), 'a plot without a colour still gets a visible marker');
}

/* ---------- E. copy (roadmap P2-02) ---------- */
{
  const src2 = read('src/renderer/js/panels/datawindow.js');
  const html2 = read('src/renderer/index.html');
  ok(/DataWindow\.copyAsText = function \(onlyRow\)/.test(src2), 'the copy builder exists');
  ok(/label \+ '\\t' \+ v\.textContent\.trim\(\)/.test(src2),
    'it builds TSV (a spreadsheet pastes it without a dialog)');
  ok(/if \(onlyRow && !box\._hovering\) return '';/.test(src2),
    '"copy row" refuses when the panel is not showing a hovered bar');
  ok(/navigator\.clipboard\.writeText/.test(src2), 'it uses the clipboard API');
  ok(/document\.execCommand\('copy'\)/.test(src2),
    'it falls back for a browser that denies the clipboard');
  ok(/id="dw-copy"/.test(html2) && /id="dw-copy-row"/.test(html2),
    'both buttons exist in the markup');
  ok(/DataWindow\.init = function \(\)/.test(src2), 'the buttons are wired by an init');
  ok(/if \(c && !c\._wired\)/.test(src2), 'init is idempotent (a re-boot cannot double-bind)');
  const app = read('src/renderer/js/app.js');
  ok(/DataWindow\.init/.test(app), 'the app calls DataWindow.init() at boot');
}

console.log(`\nROUND312 datawindow: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
