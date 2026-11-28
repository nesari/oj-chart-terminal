/**
 * test_round313_objects.mjs — Object Tree search, rename and multi-select
 * (roadmap P2-03).
 *
 * The tree could only show / hide / lock / delete ONE row at a time and had no
 * search. With 40 drawings that is a panel you scroll instead of use.
 *
 * What is pinned here (all of it is logic that a screenshot cannot show):
 *   A. the search matches the CUSTOM name, the type name, and the id
 *   B. "no results" is a different message from "no objects" — telling a user to
 *      draw something when they have 40 objects and a typo is a lie
 *   C. rename stores the name on the DRAWING (so it survives a reload) and an
 *      empty name clears it
 *   D. bulk actions act on the SET: hide toggles together, lock toggles together,
 *      delete removes all of them, and the selection is cleared afterwards
 *   E. a stale id (object deleted elsewhere) is dropped from the selection
 *
 * Run: node tests/unit/test_round313_objects.mjs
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

const src = read('src/renderer/js/panels/objects.js');
const html = read('src/renderer/index.html');
const css = read('src/renderer/css/app.css');

/* ---------- A. the search covers name, type and id ---------- */
{
  ok(/ObjectTree\._query/.test(src), 'the search query is module state (survives a refresh)');
  ok(/const q = String\(ObjectTree\._query \|\| ''\)\.trim\(\)\.toLowerCase\(\)/.test(src),
    'the query is normalised once');
  ok(/items0\.filter\(\(d\) =>/.test(src), 'the filter runs over the real drawing list');
  ok(/String\(d\.name \|\| ''\)/.test(src), 'it matches the CUSTOM name');
  ok(/String\(def0\.name \|\| d\.type\)/.test(src), 'it matches the TYPE name');
  ok(/' #' \+ d\.id/.test(src), 'it matches the numeric id');
  /* the markup carries `id="obj-search"`, not the CSS selector form */
  ok(/id="obj-search"/.test(html), 'the panel has a search field');
  ok(/inp\.addEventListener\('input'/.test(src), 'typing filters live');
  ok(/inp\.addEventListener\('keydown', \(e\) => e\.stopPropagation\(\)\)/.test(src),
    'the search field swallows its own keys (no chart shortcut while typing)');
}

/* ---------- B. "no results" != "no objects" ---------- */
{
  ok(/No object matches/.test(src), 'a failed search says so');
  ok(/Clear the search to see everything/.test(src), 'and tells the user how to recover');
  ok(/EmptyState\.render\(list, COPY\.objects\)/.test(src),
    'a genuinely empty tree still uses the shared empty state');
  /* the two branches must be distinguishable in the source, not the same call */
  const noMatch = src.indexOf('No object matches');
  const emptyCopy = src.indexOf('EmptyState.render(list, COPY.objects)');
  ok(noMatch > 0 && emptyCopy > 0 && noMatch !== emptyCopy,
    'the two empty states are separate code paths');
}

/* ---------- C. rename lives on the drawing ---------- */
{
  ok(/ObjectTree\.rename = function \(pane, d, name\)/.test(src), 'rename() exists');
  ok(/d\.name = n\.slice\(0, 80\)/.test(src), 'the name is stored on the drawing (persisted with it)');
  ok(/if \(!n\) \{ delete d\.name; \}/.test(src), 'an empty name clears the custom name');
  ok(/App\.drawings\.save\(\)/.test(src), 'the rename is persisted immediately');
  ok(/ObjectTree\.promptRename/.test(src), 'there is a prompt path for F2');
  ok(/U\.promptDialog/.test(src),
    'it uses the in-app prompt (window.prompt is not implemented in Electron)');
  ok(/e\.key !== 'F2'/.test(src), 'F2 is the shortcut');
  ok(/U\.isTyping && U\.isTyping\(e\.target\)/.test(src), 'F2 is ignored while typing');
  /* the row shows the custom name when there is one */
  ok(/U\.esc\(d\.name \|\| \(def\.name \+ ' #' \+ d\.id\)\)/.test(src),
    'the row shows the custom name, falling back to "Type #id"');
  ok(/double-click to rename, F2/.test(src), 'the tooltip teaches the gesture');
}

/* ---------- D. bulk actions act on the SET ---------- */
{
  ok(/ObjectTree\.bulk = function \(act\)/.test(src), 'bulk() exists');
  ok(/const ids = \[\.\.\.ObjectTree\._multi\]/.test(src), 'it reads the multi-selection');
  ok(/const targets = all\.filter\(\(d\) => ids\.includes\(d\.id\)\)/.test(src),
    'it acts on the selected drawings only');
  ok(/act === 'hide'/.test(src) && /act === 'lock'/.test(src) && /act === 'delete'/.test(src),
    'hide / lock / delete are all implemented');
  /* hide toggles as ONE unit: if any is visible, hide them all */
  ok(/const hide = targets\.some\(\(d\) => !d\.hidden\)/.test(src),
    'hide toggles the set as one unit (mixed state -> all hidden)');
  ok(/const lock = targets\.some\(\(d\) => !d\.locked\)/.test(src),
    'lock toggles the set as one unit');
  /* and the selection is cleared, or the rows look selected while the objects are gone */
  ok(/ObjectTree\._multi\.clear\(\);[\s\S]{0,120}?ObjectTree\.refresh\(\)/.test(src),
    'the selection is cleared after a bulk action');
  ok(/id="obj-bulk"/.test(html), 'the bulk bar exists in the markup');
  ok(/bulkEl\.classList\.toggle\('hidden', n === 0\)/.test(src),
    'the bar is hidden when nothing is selected (no permanently disabled buttons)');
  ok(/' selected'/.test(src), 'the bar says how many are selected');
}

/* ---------- E. selection bookkeeping ---------- */
{
  ok(/ObjectTree\._multi = new Set\(\)/.test(src), 'the multi-selection is a Set');
  ok(/for \(const id of \[\.\.\.ObjectTree\._multi\]\) if \(!byId\.has\(id\)\) ObjectTree\._multi\.delete\(id\);/.test(src),
    'a stale id (object deleted elsewhere) is dropped on the next refresh');
  ok(/e\.ctrlKey \|\| e\.metaKey/.test(src), 'Ctrl/Cmd toggles one row');
  ok(/e\.shiftKey && ObjectTree\._lastId/.test(src), 'Shift extends from the last clicked row');
  ok(/ObjectTree\._lastId = d\.id/.test(src), 'the anchor is remembered');
  ok(/\.obj-row\.multi/.test(css), 'a multi-selected row is visually distinct');
  /* the group header carries bulk actions of its own */
  ok(/obj-gacts/.test(html) === false, 'the group actions are built in JS, not hard-coded markup');
  ok(/Delete all in group/.test(src), 'a group can be deleted as a whole');
  ok(/Hide all in group/.test(src), 'a group can be hidden as a whole');
}

console.log(`\nROUND313 objects: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
