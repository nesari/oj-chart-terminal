/**
 * test_round357_ind_templates.mjs — the two reported indicator-settings faults.
 *
 * USER REPORT (both seen in the real app):
 *   A. The settings dialog had FOUR buttons — Remove / Default / Defaults / Save
 *      as… — where two read as the same thing, and a "save" also appeared
 *      nested under "Defaults". Pressing Save produced an error.
 *   B. "Save as…" did nothing at all; the diagnostics log carried
 *      "prompt() is not supported."
 *
 * WHAT WAS ACTUALLY WRONG
 *   A. `buildTemplateRow` added its own "Default" while the dialog's action bar
 *      kept "Defaults"; two controls, one behaviour. The template row also
 *      appended in DOM order, so "Apply template" appeared wherever the last
 *      render left it.
 *   B. `ind-templates.js` called window.prompt(). Electron's renderer does not
 *      implement it: it returns null and logs. Worse, the project's replacement
 *      (U.promptDialog) mounted into the SAME #popup-layer and called
 *      U.clear(layer) first — so once "Save as…" was pointed at it, it would
 *      have deleted the very dialog it was opened from. That is pinned here too,
 *      because "fix A, break B" is the cheapest way to regress this.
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
const e2e357 = read('scripts/checks/round357_templates_live.py');

/* ------------------------------------------------------------------ [1] A/B */
console.log('[1] no bare window.prompt() call anywhere in the template row');
{
  /* `prompt(` as a CALL, not the file's prose about window.prompt(). Strip
     comments first so a comment may still explain the history. */
  const code = tpl.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  ok(!/(^|[^.\w])prompt\s*\(/.test(code), 'ind-templates.js has no prompt() call');
  ok(/U\.promptDialog\(/.test(code), 'it uses the in-app U.promptDialog instead');
  ok((code.match(/U\.promptDialog\(/g) || []).length >= 2,
     'both Save-as and Rename go through the dialog');
}

/* ------------------------------------------------------------------- [2] B */
console.log('[2] U.promptDialog stacks instead of wiping the popup layer');
{
  const start = util.indexOf('promptDialog: function');
  ok(start > 0, 'U.promptDialog exists');
  const rawBody = start > 0 ? util.slice(start, util.indexOf('\n  },', start) + 4) : '';
  /* comments may explain the old behaviour; only CODE is pinned */
  const body = rawBody.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  ok(body.length > 100, 'the function body was located');
  /* The destructive bit. `U.clear(layer)` before building would delete the
     settings dialog (same #popup-layer) the prompt was opened from. */
  ok(!/U\.clear\(layer\)/.test(body), 'it does NOT clear the whole popup layer');
  ok(/back\.remove\(\)/.test(body), 'it removes only its own backdrop on finish');
  ok(/layer\.querySelector\(/.test(body),
     'it hides the layer only when the prompt was the last thing in it');
  ok(/addEventListener\('keydown', onKey, true\)/.test(body),
     'Enter/Escape are captured ahead of the parent dialog handler');
  ok(/stopImmediatePropagation\(\)/.test(body),
     'and swallowed so the parent dialog does not also react');
  ok(/removeEventListener\('keydown', onKey, true\)/.test(body),
     'the capture listener is removed on finish (no leak per prompt)');
}

/* ------------------------------------------------------------------- [3] A */
console.log('[3] exactly one reset control, in a stable order');
{
  ok(/ind-tpl-default/.test(tpl), 'the template row owns an ind-tpl-default button');
  ok(/textContent = 'Default'|'Default'/.test(tpl), 'it is labelled "Default" (singular)');
  /* The dialog's own Defaults must be hidden while the row is mounted. */
  ok(/ownDefaults[\s\S]{0,120}classList\.add\('hidden'\)/.test(dlg),
     'pine-ui hides the dialog\'s own .ist-defaults when the row is present');
  /* Its handler must still exist: other callers (and the row's own onDefault)
     reach it by class, so removing it would break the reset. */
  ok(/defBtn[\s\S]{0,80}addEventListener\('click'/.test(dlg),
     'the hidden .ist-defaults keeps its click handler');
  /* Ordering: Apply must be re-inserted between Save and Default, not appended
     at the end, or the row reshuffles every time a template is saved. */
  ok(/insertBefore\(holder, defBtn\)/.test(tpl),
     'Apply is inserted before Default after each render');
  ok(!/btn\('Defaults'/.test(tpl), 'no second "Defaults" button is created here');
  ok(/ist-remove/.test(dlg), 'the dialog\'s Remove (delete instance) button is untouched');
}

/* ------------------------------------------------------------------- [4] */
console.log('[4] clearing every template lives in the Apply menu, not the action bar');
{
  ok(/ind-tpl-clear/.test(tpl), 'a clear-all control exists');
  ok(/IndTemplates\.remove\(type, t\.name\)/.test(tpl), 'it removes through the store, per type');
  ok(/if \(list\.length > 1\)/.test(tpl),
     'it only appears when there is more than one template (no dead row)');
  ok(/\.ind-tpl-clear\b/.test(css), 'the control is styled');
  ok(/\.ind-tpl-foot\b/.test(css), 'and separated from the per-template rows');
}

/* ------------------------------------------------------------------- [5] */
console.log('[5] the live gates would go red on a revert');
{
  /* Panel suite (runs in CI): must drive the real prompt, prove the dialog
     survives it, and count the reset buttons. */
  ok(/u-prompt-dlg/.test(e2e308), 'e2e_round308 drives the real prompt dialog');
  ok(/settingsAlive/.test(e2e308), 'e2e_round308 proves the dialog survives the prompt');
  ok(/exactly ONE visible reset button/.test(e2e308),
     'e2e_round308 counts the visible reset buttons');
  ok(!/window\.prompt\s*=/.test(e2e308),
     'e2e_round308 no longer stubs window.prompt (that path is gone)');
  /* The focused acceptance script carries the same three proofs. */
  ok(/exactly ONE visible reset button/.test(e2e357), 'round357 live check counts resets');
  ok(/prompt\(\) is not supported/.test(e2e357),
     'round357 live check rejects the "prompt() is not supported" log line');
  ok(/the prompt has a text input/.test(e2e357), 'round357 live check types into the prompt');
}

console.log('');
if (fail) { console.log(`round357 ind-templates: ${fail} FAILED, ${pass} passed`); process.exit(1); }
console.log(`round357 ind-templates: all green (${pass} checks)`);
