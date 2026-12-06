/**
 * test_round354_e2e_wait_discipline.mjs — the flake-shaped waits that no longer exist.
 *
 * ROUND354's whole premise: a FIXED sleep after an action is a guess about how
 * long the app takes, and a guess is wrong exactly when the machine is busy —
 * which is when the gate runs. Seven panel suites were converted to condition
 * waits (`settle`, `settle_boot`, `settle_quote`) and one real bug was found by
 * doing it (the ladder opened empty until the next tick).
 *
 * Converting them is only worth anything if the pattern cannot come back. A new
 * panel suite copied from an old one would reintroduce it silently. So this gate
 * pins the SHAPE of the gate's own suite list:
 *
 *   1. Every gated panel suite that exists must import a shared wait helper. A
 *      suite with no shared helper is, by construction, still sleeping.
 *   2. No gated panel suite may consist ONLY of fixed waits: if it has
 *      `wait_for_timeout` it must also have at least one condition wait
 *      (`settle`, `settle_boot`, `settle_quote`, or Playwright's
 *      `wait_for_function`). That is the exact shape of the flakes that were
 *      fixed — many sleeps, zero conditions.
 *   3. The suites converted in ROUND354 must stay converted: zero fixed waits
 *      and a shared imported helper. This is the regression anchor.
 *
 * The assertion is deliberately about the FILE TEXT, not about a live run: this
 * gate costs milliseconds and runs in `npm run verify`, so a regression is caught
 * on the commit that introduces it rather than forty minutes into the E2E gate.
 *
 * Run: node tests/unit/test_round354_e2e_wait_discipline.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const GATE = path.join(ROOT, 'scripts', 'checks', 'e2e-gate.mjs');
const E2E = path.join(ROOT, 'tests', 'archive', 'e2e');
const HELPER = path.join(E2E, 'e2e_teardown.py');

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ok  ' + label); }
  else { fail++; console.log('  FAIL ' + label + (extra === undefined ? '' : ' - ' + JSON.stringify(extra))); }
};

/** The gate's own list — read, never duplicated. A copy would drift. */
function panelSuites() {
  const src = fs.readFileSync(GATE, 'utf8');
  const m = /const PANEL_SUITES = \[([\s\S]*?)\n\];/.exec(src);
  if (!m) throw new Error('PANEL_SUITES not found in ' + GATE);
  return [...m[1].matchAll(/'([^']+\.py)'/g)].map((x) => x[1]);
}

const count = (s, re) => (s.match(re) || []).length;
const CONDITION_WAITS = /\b(settle|settle_boot|settle_quote|settle_dialog|settle_no_dialog)\s*\(|\.wait_for_function\s*\(/g;

console.log('[1] the shared helper exists and is dependency-free');
{
  ok(fs.existsSync(HELPER), 'tests/archive/e2e/e2e_teardown.py exists');
  const src = fs.readFileSync(HELPER, 'utf8');
  ok(/^def settle\(/m.test(src), 'it defines settle()');
  ok(/^def settle_boot\(/m.test(src), 'it defines settle_boot()');
  ok(/^def settle_quote\(/m.test(src), 'it defines settle_quote()');
  ok(/BOOT_READY_JS/.test(src) && /bars\.length > 200/.test(src),
    'settle_boot waits for the same bar condition the suites already polled');
  ok(/No price source/.test(src) || /quote\s*\(/.test(src),
    'settle_quote waits for the trade stack\'s own price precondition');
  /* the helper must not pull anything in: the archived suites run on bare Python */
  const imports = [...src.matchAll(/^(?:import|from)\s+([\w.]+)/gm)].map((m) => m[1]);
  const allowed = new Set(['os', 'signal', 'subprocess', 'sys', 'time']);
  ok(imports.every((i) => allowed.has(i)),
    'it imports only the standard library', imports.filter((i) => !allowed.has(i)));
}

console.log('[2] no gated panel suite is fixed-waits-only');
{
  const suites = panelSuites();
  ok(suites.length >= 40, 'the gate list is read from the gate (' + suites.length + ' suites)');
  const blind = [];
  for (const f of suites) {
    const p = path.join(E2E, f);
    if (!fs.existsSync(p)) continue;        /* a not-yet-written suite is the gate's job, not this one */
    const s = fs.readFileSync(p, 'utf8');
    const sleeps = count(s, /\.wait_for_timeout\s*\(/g);
    const conds = count(s, CONDITION_WAITS);
    if (sleeps > 0 && conds === 0) blind.push(f + ' (' + sleeps + ' fixed, 0 condition)');
  }
  ok(blind.length === 0,
    'every suite that sleeps also waits on a condition at least once',
    blind);
}

console.log('[3] the ROUND354 conversions stay converted');
{
  /* these were the worst offenders: fixed waits and nothing else */
  const converted = [
    'e2e_round311_watchlist_rows.py',
    'e2e_round305_command_palette.py',
    'e2e_round307_shortcuts.py',
    'e2e_round306_chart_menu.py',
    'e2e_round312_datawindow.py',
    'e2e_round319_ladder.py',
    'e2e_round310_watchlists.py',
  ];
  const listed = new Set(panelSuites());
  for (const f of converted) {
    /* a converted suite removed from the gate would silently stop running it */
    ok(listed.has(f), f + ' is still in PANEL_SUITES');
    const p = path.join(E2E, f);
    if (!fs.existsSync(p)) { ok(false, f + ' exists'); continue; }
    const s = fs.readFileSync(p, 'utf8');
    ok(count(s, /\.wait_for_timeout\s*\(/g) === 0,
      f + ' has no fixed waits left', count(s, /\.wait_for_timeout\s*\(/g));
    ok(/from e2e_teardown import [^\n]*\bsettle\b/.test(s),
      f + ' imports the shared settle helper');
  }
}

console.log('[4] the eleven boot-sleep conversions use settle_boot');
{
  const boot = [
    'e2e_round309_consistency.py',
    'e2e_round313_objects.py',
    'e2e_round316_delivery.py',
    'e2e_round308_ind_templates.py',
    'e2e_round320_trailing.py',
    'e2e_round321_oco.py',
    'e2e_round315_alerts.py',
    'e2e_round317_alert_editor.py',
    'e2e_round318_watchlist_alert.py',
    'e2e_round322_trade_sound.py',
    'e2e_round323_history_csv.py',
  ];
  const listed = new Set(panelSuites());
  for (const f of boot) {
    ok(listed.has(f), f + ' is still in PANEL_SUITES');
    const p = path.join(E2E, f);
    if (!fs.existsSync(p)) { ok(false, f + ' exists'); continue; }
    const s = fs.readFileSync(p, 'utf8');
    ok(/from e2e_teardown import [^\n]*\bsettle_boot\b/.test(s),
      f + ' imports settle_boot');
    ok(/settle_boot\s*\(page\)/.test(s), f + ' calls settle_boot(page)');
    /* the boot sleep it replaced must be gone. A 2-3s sleep in the first lines
       after the app became visible is the exact shape that was removed. */
    const head = s.slice(0, s.length);
    ok(!/wait_for_selector\('#app:not\(\.hidden\)'[\s\S]{0,400}?wait_for_timeout\((?:2|3)000\)/.test(head),
      f + ' no longer sleeps 2-3s right after the app appears');
  }
}

console.log('[5] the two order suites wait for a quote, not just bars');
{
  for (const f of ['e2e_round320_trailing.py', 'e2e_round321_oco.py']) {
    const p = path.join(E2E, f);
    const s = fs.readFileSync(p, 'utf8');
    ok(/from e2e_teardown import [^\n]*\bsettle_quote\b/.test(s),
      f + ' imports settle_quote');
    ok(/settle_quote\s*\(page\)/.test(s), f + ' calls settle_quote(page) before its first order');
  }
}

console.log('[6] the ladder does not wait for a tick to show its own pane');
{
  const p = path.join(ROOT, 'src', 'renderer', 'js', 'trade', 'ladder.js');
  const s = fs.readFileSync(p, 'utf8');
  ok(/seedFromPane\s*\(/.test(s), 'the ladder can seed its mid from the chart');
  ok(/if \(this\._mid == null\) this\.seedFromPane\(\)/.test(s),
    'rows() seeds itself, so build() never renders an empty ladder on a live pane');
  /* the seed must NOT invent a price: no bare default */
  const fn = /seedFromPane\(pane\) \{([\s\S]*?)\n  \},/.exec(s);
  ok(!!fn, 'seedFromPane has a body');
  if (fn) {
    ok(/Number\(last\.close\)/.test(fn[1]), 'it reads the pane\'s last close');
    ok(/Number\.isFinite\(px\)/.test(fn[1]) && /px\s*<=\s*0/.test(fn[1]),
      'and refuses a missing/zero price instead of inventing one');
  }
}

console.log(`\nROUND354 E2E wait discipline: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
