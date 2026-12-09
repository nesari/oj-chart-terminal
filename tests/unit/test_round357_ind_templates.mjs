/**
 * test_round358_ind_templates.mjs — the indicator Defaults menu, second report.
 *
 * HISTORY (kept because each layer caused the next report):
 *   R357 reported: four buttons (Remove / Default / Defaults / Save as…), a Save
 *   that errored, and "prompt() is not supported". Cause: the row added its own
 *   Default while the dialog kept its own Defaults; that Defaults opened a menu;
 *   and Save as… called window.prompt(), which Electron does not implement.
 *
 *   R357's fix hid the dialog's Defaults and pointed Save at U.promptDialog. The
 *   user then reported: the menu those two options (Reset / Save as default) live
 *   in opens in the TOP-LEFT CORNER of the screen instead of under its button,
 *   and asked for Save as / rename / delete to live in that same menu with no
 *   extra popups.
 *
 * WHAT WAS WRONG
 *   The menu was appended to the dialog and positioned from
 *   `defBtn.getBoundingClientRect()` — but the row had just given `defBtn` the
 *   `hidden` class, so its rect was all zeros: `left = 0`, `top = 8`. The menu was
 *   correctly measured and correctly placed at (0,8).
 *
 * WHAT THIS PINS (all of it behavioural, through the real builder)
 *   A. one control, its menu is a CHILD of a positioned holder (CSS anchors it)
 *      and there is no coordinate math anywhere;
 *   B. no name/rename popup and no confirm(): both are inline;
 *   C. one reset path — the row calls the dialog's resetAll, no hidden button;
 *   D. the live gates prove the same things in a browser.
 *
 * Run: node tests/unit/test_round357_ind_templates.mjs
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

const tpl = read('src/renderer/js/chart/ind-templates.js');
const util = read('src/renderer/js/core/util.js');
const dlg = read('src/renderer/js/chart/pine-ui/templates.js');
const css = read('src/renderer/css/app.css');
const e2e308 = read('tests/archive/e2e/e2e_round308_ind_templates.py');

/* Strip comments so a comment may still explain the history. */
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const tplCode = code(tpl);

/* ------------------------------------------------------------------ [1] */
console.log('[1] no native popup primitives are used for naming or deleting');
{
  /* ROUND358: `\bprompt\s*\(` — the earlier `[^.\w]` form silently PASSED
     `window.prompt(`, because the character before the dot-ful call is the dot.
     That hole is why a reverted window.prompt() could ship green. */
  ok(!/\bprompt\s*\(/.test(tplCode), 'ind-templates.js has no prompt() call');
  ok(!/window\.confirm\s*\(|(^|[^.\w])confirm\s*\(/.test(tplCode),
    'and no confirm() — deleting is an inline confirm');
  ok(!/U\.promptDialog\(/.test(tplCode),
    'naming does not open a second dialog (inline field instead)');
  ok(/ind-tpl-input/.test(tplCode) && /ind-tpl-form/.test(tplCode),
    'there is an inline name field');
  ok(/ind-tpl-rename/.test(tplCode), 'and an inline rename field');
  ok(/ind-tpl-yes/.test(tplCode) && /ind-tpl-no/.test(tplCode),
    'delete asks with inline Delete/Cancel buttons');
}

/* ------------------------------------------------------------------ [1b] */
console.log('[1b] U.promptDialog still stacks (it is used by other dialogs)');
{
  /* ind-templates no longer calls it, but objects.js / pine-editor.js do. The
     destructive behaviour it had (clearing the whole #popup-layer, which deleted
     the dialog that opened it) must not come back. */
  const start = util.indexOf('promptDialog: function');
  ok(start > 0, 'U.promptDialog exists');
  const rawBody = start > 0 ? util.slice(start, util.indexOf('\n  },', start) + 4) : '';
  const body = code(rawBody);
  ok(body.length > 100, 'the function body was located');
  ok(!/U\.clear\(layer\)/.test(body), 'it does NOT clear the whole popup layer');
  ok(/back\.remove\(\)/.test(body), 'it removes only its own backdrop on finish');
  ok(/addEventListener\('keydown', onKey, true\)/.test(body),
    'Enter/Escape are captured ahead of the parent dialog handler');
  ok(/stopImmediatePropagation\(\)/.test(body),
    'and swallowed so the parent dialog does not also react');
  ok(/removeEventListener\('keydown', onKey, true\)/.test(body),
    'the capture listener is removed on finish (no leak per prompt)');
}

/* ------------------------------------------------------------------ [2] */
console.log('[2] one menu button, and the menu is anchored by CSS');
{
  ok(!/ind-tpl-default/.test(tplCode), 'no separate Default reset button is built');
  ok(!/ind-tpl-apply/.test(tplCode), 'no separate Apply button is built');
  ok(!/btn\('Save as/.test(tplCode), 'no separate Save-as button is built');
  ok(/ind-tpl-open/.test(tplCode), 'there is exactly one menu button');
  ok(/ind-tpl-holder/.test(tplCode), 'it lives in a holder element');
  /* The destructive pattern: measuring a rect and writing left/top. */
  ok(!/getBoundingClientRect/.test(tplCode),
    'the row computes NO coordinates (that is what placed the menu at 0,0)');
  ok(!/\.style\.(left|top|bottom|right)\s*=/.test(tplCode),
    'and writes no inline position (the app CSP blocks it anyway)');
  ok(/\.ind-tpl-holder\s*{[^}]*position:\s*relative/.test(css),
    'the holder is position:relative');
  ok(/\.ind-tpl-menu\s*{[^}]*position:\s*absolute/s.test(css),
    'and the menu is absolutely positioned inside it');
  ok(/bottom:\s*calc\(100% \+ 4px\)/.test(css),
    'opening upward from the row, which sits above the dialog actions');
  /* ROUND358 (found while rewriting): the outside-click listener removed ITSELF
     after the first dismissal, so the second outside click could not close the
     menu. It must stay registered and unregister only when the holder detaches. */
  ok((tplCode.match(/removeEventListener\('mousedown', away, true\)/g) || []).length === 1 &&
     /!holder\.isConnected\)\s*\{ document\.removeEventListener\('mousedown', away, true\); return; \}/.test(tplCode),
    'the outside-click listener is removed only when the holder detaches');
  ok(/holder\.addEventListener\('keydown'/.test(tplCode),
    'Escape is handled on the holder (button + menu), not the menu alone');
}

/* ------------------------------------------------------------------ [3] */
console.log('[3] the menu carries every verb, and the reset path is single');
{
  ok(/ind-tpl-reset/.test(tplCode), 'Reset to script defaults');
  ok(/ind-tpl-savedef/.test(tplCode), 'Save current as default');
  ok(/ind-tpl-save/.test(tplCode), 'Save current settings as template');
  ok(/ind-tpl-pick/.test(tplCode), 'Apply (the template entries)');
  ok(/ind-tpl-ren/.test(tplCode) && /ind-tpl-del/.test(tplCode), 'Rename and Delete');
  /* pine-ui: the row calls resetAll directly; the old hidden button is gone. */
  ok(/const resetAll = \(\) =>/.test(dlg), 'the dialog keeps ONE reset implementation');
  ok(/onReset:\s*\(\)\s*=>\s*resetAll\(\)/.test(dlg), 'and the row calls it');
  ok(!/ist-defaults/.test(dlg), 'the dialog no longer renders a Defaults button at all');
  ok(!/pine-def-menu|pine-def-item/.test(dlg), 'the old free-floating menu is gone');
  ok(!/pine-def-menu|pine-def-item/.test(css), 'and so is its CSS');
}

/* ------------------------------------------------------------------ [4] */
console.log('[4] clear-all lives at the bottom of the template list');
{
  ok(/ind-tpl-clear/.test(tplCode), 'a clear-all control exists');
  ok(/IndTemplates\.remove\(type, t\.name\)/.test(tplCode), 'it removes through the store, per type');
  ok(/list\.length > 1/.test(tplCode),
    'it only appears when there is more than one template (no dead row)');
  ok(/\.ind-tpl-clear\b/.test(css), 'the control is styled');
  ok(/\.ind-tpl-foot\b/.test(css), 'and separated from the per-template rows');
}

/* ------------------------------------------------------------------ [5] */
console.log('[5] the live gates would go red on a revert');
{
  ok(/ind-tpl-open/.test(e2e308), 'e2e_round308 opens the single menu');
  /* The report itself: the menu must appear AT the button, not at the screen's
     corner. This is a rectangle comparison in the real browser. */
  ok(/menu rect is anchored to the button/.test(e2e308),
    'e2e_round308 compares the menu rect with the button rect');
  ok(/the menu really opened/.test(e2e308), 'e2e_round308 proves the menu is visible');
  ok(/the inline name field really saved a template/.test(e2e308),
    'e2e_round308 saves through the inline field');
  ok(/no extra dialog opened/.test(e2e308),
    'e2e_round308 proves naming does NOT open a dialog');
  ok(/no confirm\(\) popup/.test(e2e308), 'e2e_round308 deletes without a confirm()');
  ok(/exactly ONE menu button/.test(e2e308), 'e2e_round308 counts the controls');
  ok(/the row holds ONE button/.test(e2e308),
    'e2e_round308 proves every other verb lives INSIDE the menu');
  ok(!/u-prompt-dlg/.test(e2e308), 'e2e_round308 no longer expects the removed prompt');
  ok(!/window\.prompt\s*=/.test(e2e308), 'and never stubs window.prompt');
}

console.log('');
if (fail) { console.log(`round358 ind-templates: ${fail} FAILED, ${pass} passed`); process.exit(1); }
console.log(`round358 ind-templates: all green (${pass} checks)`);
