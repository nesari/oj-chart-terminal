/**
 * test_round318_watchlist_alert.mjs — one condition across N symbols
 * (roadmap P3-03).
 *
 * TradingView's most-used alert is "this condition on my whole watchlist". Before
 * this the user needed forty dialogs, and the panel would then show forty rows.
 *
 * Pinned here:
 *   A. `symbols: []` replaces `symbol: ''` WITHOUT breaking the old shape — every
 *      existing saved alert still loads and still fires
 *   B. a tick for a symbol the set does not contain does nothing
 *   C. a tick for a member fires, and the alert CLOSES after the pass
 *   D. FORTY SYMBOLS DO NOT MAKE FORTY TOASTS: the symbols are coalesced into one
 *      announcement that names how many fired
 *   E. `syncSubs` subscribes to every member (an armed-but-unsubscribed alert is
 *      the worst state an alert can be in)
 *
 * Run: node tests/unit/test_round318_watchlist_alert.mjs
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

const alerts = read('src/renderer/js/panels/alerts.js');
const toolbar = read('src/renderer/js/chart/toolbar.js');

/* ---------- A. the two shapes coexist ---------- */
{
  ok(/Alerts\.createList = function \(symbols, cond, price, opts\)/.test(alerts),
    'createList() exists');
  ok(/symbols: list, cond, price,/.test(alerts), 'it stores `symbols: []` instead of a single symbol');
  ok(/Alerts\.create = function \(symbol, cond, price, opts\)/.test(alerts),
    'the single-symbol create() is untouched');
  /* the read path must handle BOTH, or saved alerts break */
  ok(/const watches = Array\.isArray\(a\.symbols\) \? a\.symbols\.includes\(symbol\) : a\.symbol === symbol;/.test(alerts),
    'the tick path accepts both shapes (no migration needed for saved alerts)');
  ok(/if \(Array\.isArray\(a\.symbols\)\) \{\s*for \(const s of a\.symbols\)/.test(alerts),
    'the subscription path accepts both shapes');
}

/* ---------- B/C. membership + closing ---------- */
{
  /* the membership test must exclude non-members */
  ok(/if \(!watches \|\| !a\.active \|\| a\.fired\) continue;/.test(alerts),
    'a non-member tick is skipped, and an inactive/fired alert is skipped');

  /* a list alert fires by COLLECTING, not by setting fired per symbol */
  ok(/if \(Array\.isArray\(a\.symbols\)\) \{\s*a\._fired = a\._fired \|\| \[\];/.test(alerts),
    'a member tick collects the symbol instead of firing immediately');
  ok(/if \(!a\._fired\.includes\(symbol\)\) a\._fired\.push\(symbol\)/.test(alerts),
    'the same symbol cannot be counted twice in one pass');

  /* and closes once at the end of the pass */
  ok(/for \(const a of Alerts\.list\) \{\s*if \(!Array\.isArray\(a\.symbols\) \|\| !a\._fired \|\| !a\._fired\.length\) continue;/.test(alerts),
    'the end-of-pass sweep only looks at list alerts that collected something');
  ok(/a\.fired = true;\s*a\.active = false;\s*a\.firedAt = Date\.now\(\);/.test(alerts),
    'and closes the alert like a normal one');
}

/* ---------- D. coalescing (the reason this feature is usable) ---------- */
{
  ok(/function announceList\(a, firedSymbols\)/.test(alerts), 'there is a single announcement function');
  ok(/const n = firedSymbols\.length;/.test(alerts), 'it counts the fired symbols');
  ok(/slice\(0, 3\)/.test(alerts), 'it names at most three, so a forty-symbol alert is one line not a wall',
    'slice(0, 3)');
  ok(/`\+\$\{n - 3\}`|n - 3/.test(alerts), 'and says how many more');
  ok(/`\$\{n\} symbols/.test(alerts), 'the many-symbol wording says the count first');
  /* exactly one toast call in that function: a loop of toasts is the bug */
  const fn = /function announceList\([\s\S]*?\n  \}/.exec(alerts);
  ok(!!fn, 'announceList was located');
  if (fn) {
    const toasts = (fn[0].match(/UI\.toast/g) || []).length;
    ok(toasts === 1, 'it shows ONE toast regardless of how many symbols fired', String(toasts));
  }
}

/* ---------- E. subscriptions ---------- */
{
  ok(/if \(Array\.isArray\(a\.symbols\)\) \{\s*for \(const s of a\.symbols\) if \(typeof s === 'string' && s\) wanted\.add\(s\);/.test(alerts),
    'every member of a list alert gets a subscription (armed and silent is the worst state)');
}

/* ---------- the dialog exposes the scope ---------- */
{
  ok(/name="ae-scope"/.test(toolbar), 'the dialog offers a scope choice');
  ok(/value="list"/.test(toolbar), 'including "Watchlist"');
  ok(/listSyms\.length \? '' : ' disabled'/.test(toolbar),
    'the watchlist option is disabled when the list is empty (a dead option is worse than none)');
  ok(/Alerts\.createList\(listSyms, first\.id, first\.value, opts\)/.test(toolbar),
    'choosing the watchlist calls createList with the whole list');
}

/* ---------- the panel shows ONE row per list alert ---------- */
{
  ok(/const isList = Array\.isArray\(a\.symbols\);/.test(alerts), 'the row knows it is a list alert');
  ok(/`\$\{a\.symbols\.length\} symbols`/.test(alerts), 'it shows the count, not forty rows');
  ok(/sym\.title = a\.symbols\.join\(', '\)/.test(alerts),
    'the full list is in the tooltip, so the information is still reachable');
}

console.log(`\nROUND318 watchlist alert: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
