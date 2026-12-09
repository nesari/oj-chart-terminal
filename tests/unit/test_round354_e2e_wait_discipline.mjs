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

/** The gate's own lists — read, never duplicated. A copy would drift. */
function suiteList(name) {
  const src = fs.readFileSync(GATE, 'utf8').replace(/\r\n/g, '\n');
  const m = new RegExp('const ' + name + ' = \\[([\\s\\S]*?)\\n\\];').exec(src);
  if (!m) throw new Error(name + ' not found in ' + GATE);
  return [...m[1].matchAll(/'([^']+\.py)'/g)].map((x) => x[1]);
}
const panelSuites = () => suiteList('PANEL_SUITES');
const curatedSuites = () => suiteList('CURATED');

const count = (s, re) => (s.match(re) || []).length;
const CONDITION_WAITS = /\b(settle|settle_boot|settle_quote|settle_dialog|settle_no_dialog)\s*\(|\.wait_for_function\s*\(/g;

console.log('[1] the shared helper exists and is dependency-free');
{
  ok(fs.existsSync(HELPER), 'tests/archive/e2e/e2e_teardown.py exists');
  const src = fs.readFileSync(HELPER, 'utf8').replace(/\r\n/g, '\n');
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

console.log('[2] no gated suite is fixed-waits-only');
{
  const suites = panelSuites();
  ok(suites.length >= 40, 'the gate list is read from the gate (' + suites.length + ' suites)');
  const blind = [];
  for (const f of [...suites, ...curatedSuites()]) {
    const p = path.join(E2E, f);
    if (!fs.existsSync(p)) continue;        /* a not-yet-written suite is the gate's job, not this one */
    const s = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
    const sleeps = count(s, /\.wait_for_timeout\s*\(/g);
    const conds = count(s, CONDITION_WAITS);
    if (sleeps > 0 && conds === 0) blind.push(f + ' (' + sleeps + ' fixed, 0 condition)');
  }
  ok(blind.length === 0,
    'every PANEL and CURATED suite that sleeps also waits on a condition at least once',
    blind);
}

console.log('[2b] no gated suite sleeps 1-3s right after the app appears');
{
  /* ROUND354: this is the specific shape that was converted fifteen times. A
     suite that boots, reaches `#app:not(.hidden)` and then sleeps two seconds is
     guessing at how long the manager + trade stack take. The condition it needs
     is `bars.length` (or a settle/wait_for_function on the same thing). Checked
     for BOTH lists because the audit suite that broke CI was in CURATED and the
     first version of this gate only looked at PANELS.

     The check is "a 1-3s sleep in the WINDOW between the app becoming visible
     and the first real condition". A sleep after a condition (e.g. one frame for
     a repaint) is a different thing and is not flagged. */
  const bad = [];
  for (const f of [...panelSuites(), ...curatedSuites()]) {
    const p = path.join(E2E, f);
    if (!fs.existsSync(p)) continue;
    const lines = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n').split(/\r?\n/);
    const i = lines.findIndex((l) => /wait_for_selector\('#app/.test(l));
    if (i < 0) continue;
    const window = [];
    for (let k = i + 1; k < Math.min(lines.length, i + 14) && window.length < 8; k++) {
      const t = lines[k].trim();
      if (t) window.push(t);
    }
    const condAt = window.findIndex((t) => /settle\(|wait_for_function|bars\.length/.test(t));
    const before = condAt < 0 ? window : window.slice(0, condAt);
    if (before.some((t) => /wait_for_timeout\((?:1[0-9]00|2[0-9]00|3000)\)/.test(t))) bad.push(f);
  }
  ok(bad.length === 0, 'no suite sleeps 1-3s before waiting on a condition', bad);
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
    const s = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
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
    const s = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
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
    const s = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
    ok(/from e2e_teardown import [^\n]*\bsettle_quote\b/.test(s),
      f + ' imports settle_quote');
    ok(/settle_quote\s*\(page\)/.test(s), f + ' calls settle_quote(page) before its first order');
  }
}

console.log('[6] the ladder does not wait for a tick to show its own pane');
{
  const p = path.join(ROOT, 'src', 'renderer', 'js', 'trade', 'ladder.js');
  const s = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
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

console.log('[6b] the load gate covers the suites that only failed in the full run');
{
  /* ROUND320/321/323 passed standalone and failed in the panel run, because the
     panel run is where other suites have just held the ports and the CPU. If they
     are not in the load gate, the only way to discover that again is a 40-minute
     panel run. */
  const p = path.join(ROOT, 'scripts', 'checks', 'e2e-load-gate.py');
  ok(fs.existsSync(p), 'the load gate exists');
  const src = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
  for (const f of ['e2e_round320_trailing.py', 'e2e_round321_oco.py', 'e2e_round323_history_csv.py']) {
    ok(src.includes(f), f + ' is in the load gate list');
  }
  /* and its retry policy must match the real gate, or it reports failures the
     real gate would have accepted */
  ok(/def looks_like_boot_timeout/.test(src), 'the load gate classifies boot timeouts');
  ok(/ASSERT_FAIL/.test(src), 'and refuses to retry a suite that reached its assertions');
  ok(/def run_with_retry/.test(src), 'and mirrors the real gate\'s retry');
}

console.log('[6c] the ink probe reports the PEAK, not the last sample');
{
  /* ROUND354: the demo feed repaints while the probe samples, so `ink = sample()`
     returned a trough as the answer — 160 after a peak of thousands, against a
     >200 threshold. That is the whole failure, and it cannot be reproduced on
     demand (it needs the sample to land mid-clear), so the guard has to be
     structural rather than a re-run.
     ROUND355 found the same shape a second time in the volume profile overlay. */
  for (const [file, rx] of [
    ['e2e_round313_chart_core.py', /ink = Math\.max\(ink, sample\(\)\)/],
    ['e2e_round338_volume_profile.py', /ink = Math\.max\(ink, sampleInk\(\)\)/],
  ]) {
    const p = path.join(E2E, file);
    ok(fs.existsSync(p), file + ' exists');
    const s = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
    ok(rx.test(s), file + ' keeps the maximum ink seen');
    ok(!/^\s+ink = sample(?:Ink)?\(\);/m.test(s),
      file + ' does not overwrite the peak with the most recent sample');
  }
}

console.log('[6d] the Gann rail is gated for straightness, not just its 2:1 ratio');
{
  /* ROUND355: the 2:1 ratio assertion CANNOT catch the per-bar-ATR bug, because
     both rails share the scale. The audit needs the slope-change count and the
     collector needs the longer window it reads; deleting either silently
     removes the only gate for that bug. */
  const audit = fs.readFileSync(path.join(E2E, 'audit_r303_indicator_math.py'), 'utf8')
    .replace(/\r\n/g, '\n');
  ok(/seriesTail/.test(audit), 'the collector ships a 60-bar window');
  ok(/vals\.length - 60/.test(audit), 'and it is 60 bars, not the 6-bar tail');
  ok(/slope_changes/.test(audit), 'the audit counts slope changes');
  ok(/the 1x1 rail is not a straight line/.test(audit),
    'and fails when the rail is not straight');
  ok(/correct : 7-14 slope changes|47-58/.test(audit),
    'the threshold is documented against measured numbers');

  /* the lamp: the scale is captured at the pivot, not recomputed per bar */
  const cat = fs.readFileSync(path.join(ROOT, 'src', 'core', 'pine', 'builtins-catalog.js'), 'utf8')
    .replace(/\r\n/g, '\n');
  ok(/var float gannSlope = na/.test(cat), 'the fan stores its slope in a var');
  ok(/gannSlope := math\.sign/.test(cat), 'and assigns it only when a swing is accepted');
  ok(/^slope = nz\(gannSlope, 0\)$/m.test(cat),
    'the plotted slope is the stored one, not a live expression');
}

console.log('[7] a failing suite explains itself in the gate log');
{
  /* ROUND354: CI failed audit_r303 with a bare "FAIL 82700ms" and NOTHING else.
     The gate filtered the tail down to lines containing FAIL/Error/Traceback, and
     when the child was killed for running over budget its buffered output never
     arrived, so the filter matched nothing and printed nothing. A red gate that
     cannot say why is worse than no gate: someone has to reproduce the failure
     blind. Two fixes are pinned here. */
  const src = fs.readFileSync(GATE, 'utf8').replace(/\r\n/g, '\n');
  ok(/PYTHONUNBUFFERED/.test(src),
    'the gate runs suites unbuffered, so output survives a kill');
  ok(/r\.tail/.test(src),
    'the gate keeps a rolling tail of printed lines, not only the full string');
  ok(/if \(!tail\.length\) return;/.test(src) === false,
    'the failure printer never silently prints nothing');
  /* ROUND358: the 1.9.284 tag run printed a traceback HEADER and the final
     "reading 'open'" message, and every `File "...", line N` frame was filtered
     out — so the failing line could not be identified from the log at all.
     The printer is now a pure function, so its behaviour is asserted, not its
     source text. */
  const { failureTail } = await import('../../scripts/checks/e2e-gate.mjs');
  const tb = [
    '  -- a demo position --',
    'Traceback (most recent call last):',
    '  File "e2e_round320_trailing.py", line 250, in main',
    '    backward = page.evaluate("""(rec) => {',
    '  File "playwright/sync_api/_generated.py", line 9236, in evaluate',
    "playwright._impl._errors.Error: Page.evaluate: TypeError: Cannot read properties of undefined (reading 'open')",
  ];
  const picked = failureTail(tb, []);
  ok(picked[0].includes('Traceback'), 'a traceback is printed from its header');
  ok(picked.some((l) => l.includes('e2e_round320_trailing.py') && l.includes('line 250')),
    'and its frames survive, so the failing line is named', picked);
  ok(picked[picked.length - 1].includes("reading 'open'"),
    'and the final message still ends the tail', picked);
  const flood = Array.from({ length: 40 }, (_, i) => '  FAIL check ' + i);
  ok(failureTail(flood, []).length === 8, 'a FAIL flood is capped at 8 lines');
  ok(failureTail(['one', 'two'], []).length === 2, 'a quiet failure falls back to the tail');
}

console.log(`\nROUND354 E2E wait discipline: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
