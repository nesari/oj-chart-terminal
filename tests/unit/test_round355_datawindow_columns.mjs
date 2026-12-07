/**
 * test_round355_datawindow_columns.mjs — P2-02: column selection in the Data Window.
 *
 * The panel is a list of label/value ROWS grouped into sections (Price,
 * Indicators, Series). "Columns" here means which of those GROUPS are visible: a
 * row carries one number, so calling a row a column would be a lie.
 *
 * Three behaviours are the whole feature, and each has a failure mode that a user
 * notices immediately:
 *
 *   A. THE CHOICE PERSISTS. A setting that resets on reload is a setting the user
 *      stops touching after the second time.
 *   B. IT SURVIVES A RE-RENDER. This is the one that breaks silently: the panel
 *      rebuilds its rows on every new bar/symbol, so a hidden group reappears on
 *      the first tick unless the render path re-applies the choice.
 *   C. COPY HONOURS IT. "Copy the table" that includes rows the user hid is a
 *      copy that disagrees with the screen — the exact bug copyAsText's first
 *      rule exists to prevent.
 *
 * Plus: the Price block cannot be hidden (it is the panel's purpose), and a
 * stored value that is garbage must not break the render.
 *
 * Run: node tests/unit/test_round355_datawindow_columns.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ok  ' + label); }
  else { fail++; console.log('  FAIL ' + label + (extra === undefined ? '' : ' - ' + JSON.stringify(extra))); }
};

const src = read('src/renderer/js/panels/datawindow.js');
const html = read('src/renderer/index.html');
const css = read('src/renderer/css/panels.css');

console.log('[1] the control exists and is wired');
{
  ok(/id="dw-cols"/.test(html), 'the header has a column button');
  ok(/DataWindow\.init = function[\s\S]*?dw-cols/.test(src),
    'init() wires it');
  ok(/DataWindow\.toggleColumns = function/.test(src), 'a popup builder exists');
  ok(/COLUMN_GROUPS/.test(src) && /'Price'/.test(src) && /'Indicators'/.test(src) && /'Series'/.test(src),
    'the three groups are named once, in one constant');
  /* the persisted key is stable: renaming it silently resets every user */
  ok(/'mt5_dw_columns'/.test(src), 'the storage key is the documented one');
}

console.log('[2] A. the choice persists');
{
  ok(/U\.lsGet\(COL_KEY/.test(src), 'it reads the stored choice');
  ok(/U\.lsSet\(COL_KEY/.test(src), 'and writes it back');
  /* a stored value must be validated, not trusted */
  ok(/JSON\.parse/.test(src) && /Array\.isArray/.test(src),
    'a corrupted stored value cannot break the panel');
  ok(/COLUMN_GROUPS\.includes/.test(src),
    'only known group names are accepted from storage');
  ok(/catch \(e\) \{ return new Set\(\); \}/.test(src) || /catch \(e\) \{ return new Set\(\)/.test(src),
    'a parse failure falls back to "nothing hidden"');
}

console.log('[3] B. it survives a re-render');
{
  /* the render runs on every bar/tick; the call must be at the END of the
     render function so both the rebuild branch and the number-only branch pass
     through it */
  const m = /function dataWindowUpdate\(pane, bar, atIndex\) \{([\s\S]*?)\n\};/.exec(src);
  ok(!!m, 'dataWindowUpdate is one function');
  const body = m ? m[1] : '';
  const at = body.lastIndexOf('applyColumns()');
  ok(at > 0, 'the render calls applyColumns()');
  ok(at > body.indexOf('/* always refresh the price numbers'),
    'and calls it AFTER the number-refresh branch, not inside a branch');
  /* the if/else has two arms; a call inside one arm would hide the group only
     half the time */
  const beforeElse = body.slice(0, body.indexOf('/* always refresh the price numbers'));
  ok(!/applyColumns\(\)/.test(beforeElse),
    'it is not hidden inside the rebuild arm (which would miss the tick path)');
}

console.log('[4] C. copy honours the choice');
{
  const m = /DataWindow\.copyAsText = function \(onlyRow\) \{([\s\S]*?)\n\};/.exec(src);
  ok(!!m, 'copyAsText is one function');
  ok(!!m && /dw-col-hidden/.test(m[1]),
    'copyAsText skips hidden rows');
  /* and it must skip BEFORE pushing, not filter the text afterwards (a trailing
     tab from a skipped row is the bug that looks fine in the panel) */
  const body = m ? m[1] : '';
  ok(body.indexOf('dw-col-hidden') < body.indexOf('lines.push'),
    'the skip happens before the row is serialised');
}

console.log('[5] the Price block is not hideable');
{
  ok(/cb\.disabled = g === 'Price'/.test(src),
    'the Price checkbox is disabled in the menu');
  /* and the apply function refuses it even if storage says otherwise */
  ok(/hidden\.has\(section\) && section !== 'Price'/.test(src) || /section === 'Price'/.test(src),
    'applyColumns refuses to hide Price even if storage asks');
}

console.log('[6] the popup closes the way every popup here does');
{
  ok(/document\.removeEventListener\('mousedown', away, true\)/.test(src),
    'a click outside removes the mousedown listener');
  ok(/if \(existing\) \{ existing\.remove\(\); return existing; \}/.test(src),
    'a second click on the button closes it (toggle, not stack)');
}

console.log('[7] the hidden class is actually hidden in CSS');
{
  ok(/\.dw-col-hidden\s*\{[^}]*display\s*:\s*none/.test(css),
    '.dw-col-hidden hides the element');
}

console.log('[8] the docs and the roadmap agree that this shipped');
{
  const roadmap = read('docs/ROADMAP-PANELS.md');
  const sec = /## P2-02[\s\S]*?(?=\n## )/.exec(roadmap);
  ok(!!sec, 'P2-02 exists in the roadmap');
  ok(!!sec && /\[x\]/.test(sec[0]), 'it is ticked');
  ok(!!sec && !/\[ \]/.test(sec[0]), 'it has no unchecked item left');
  ok(!!sec && /dw-cols/.test(sec[0]), 'and names the control that implements it');
}

console.log(`\nROUND355 datawindow columns: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
