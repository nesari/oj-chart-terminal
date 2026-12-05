/**
 * ROUND352 / roadmap P13-02 — the help sheet and the first-run tour.
 *
 * A help sheet that lists the DEFAULT keys instead of the live ones teaches keys
 * that no longer work; a tour that highlights an empty rectangle is worse than none.
 * Those two failures are the whole subject here:
 *
 *   - `buildRows` must read the registry AFTER overrides, so an overridden binding
 *     shows the key that is actually in force;
 *   - `planTour` must DROP a step whose target is missing, not show a callout at
 *     nowhere.
 *
 * Run: node tests/unit/test_round352_help.mjs
 */
import { readFileSync } from 'node:fs';
import { Help, TOUR, buildRows, planTour, shouldTour } from '../../src/renderer/js/ui/help.js';
import { Shortcuts } from '../../src/renderer/js/ui/shortcuts.js';

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ok  ' + label); }
  else { fail++; console.log('  FAIL ' + label + (extra !== undefined ? ' - ' + JSON.stringify(extra) : '')); }
};

console.log('[1] the sheet is built from the LIVE registry');
{
  const actions = [
    { id: 'save', title: 'Save layout', group: 'Chart', keys: 'ctrl+s', defaultKeys: 'ctrl+s' },
    { id: 'palette', title: 'Command palette', group: 'Panels', keys: 'ctrl+k', defaultKeys: 'ctrl+k' },
    { id: 'buy', title: 'Buy', group: 'Trading', keys: 'b', defaultKeys: 'b' },
  ];
  const rows = buildRows(actions);
  ok(rows.length === 3, 'one group per distinct group', rows.map((r) => r.group));
  ok(rows[0].group === 'Chart', 'Chart comes first', rows[0].group);
  ok(rows[1].group === 'Panels', 'then Panels', rows[1].group);
  ok(rows[2].group === 'Trading', 'then Trading', rows[2].group);
  ok(rows[0].rows[0].keys === 'ctrl+s', 'the binding is carried', rows[0].rows[0]);
}

console.log('\n[2] an OVERRIDE is what the sheet shows');
{
  const actions = [
    { id: 'save', title: 'Save layout', group: 'Chart', keys: 'alt+s', defaultKeys: 'ctrl+s', overridden: true },
  ];
  const rows = buildRows(actions);
  ok(rows[0].rows[0].keys === 'alt+s', 'the overridden key is shown, not the default', rows[0].rows[0]);
  ok(rows[0].rows[0].overridden === true, 'and the row is marked as overridden');
  /* against the REAL registry, every row must have a non-empty binding */
  Shortcuts.load();
  const real = buildRows(Shortcuts.actions());
  ok(real.length > 0, 'the real registry produces groups', real.length);
  const flat = real.reduce((n, g) => n + g.rows.length, 0);
  ok(flat === Shortcuts.actions().length, 'every action appears exactly once', [flat, Shortcuts.actions().length]);
  ok(real.every((g) => g.rows.every((r) => typeof r.keys === 'string' && r.keys.length > 0)),
    'every listed action has a printable binding', real.flatMap((g) => g.rows.filter((r) => !r.keys)));
}

console.log('\n[3] the tour drops steps whose target is missing');
{
  const all = planTour(() => true);
  ok(all.steps.length === TOUR.length, 'every step runs when every target exists', all.steps.length);
  ok(all.skipped.length === 0, 'and nothing is skipped');

  const none = planTour(() => false);
  ok(none.steps.length === 0, 'no step runs when nothing exists', none.steps.length);
  ok(none.skipped.length === TOUR.length, 'all are reported as skipped', none.skipped);

  /* a PARTIAL build: skip exactly the missing one, keep the rest in order */
  const missing = TOUR[2].target;
  const partial = planTour((sel) => sel !== missing);
  ok(partial.steps.length === TOUR.length - 1, 'one step is dropped', partial.steps.length);
  ok(partial.skipped.includes(TOUR[2].id), 'and it is the right one', partial.skipped);
  ok(partial.steps[0].id === TOUR[0].id, 'the surviving steps keep their order', partial.steps.map((s) => s.id));
  /* a throwing exists() must not break the tour */
  const throws = planTour(() => { throw new Error('bad selector'); });
  ok(throws.steps.length === 0 && throws.skipped.length === TOUR.length,
    'a throwing selector skips rather than crashes', throws.skipped.length);
}

console.log('\n[4] the tour is a one-time thing');
{
  ok(shouldTour(null) === true, 'a fresh install gets the tour', shouldTour(null));
  ok(shouldTour(false) === true, 'false means not seen', shouldTour(false));
  ok(shouldTour(true) === false, 'true means seen', shouldTour(true));
  ok(shouldTour('1') === false && shouldTour(1) === false, 'the stored string/number forms count too');
}

console.log('\n[5] every tour target is a REAL selector in the app');
{
  const html = readFileSync(new URL('../../src/renderer/index.html', import.meta.url), 'utf8');
  /* the ids the tour points at must exist in the markup — a step that can only be
     skipped is a step that should not be in the list */
  const missing = TOUR.filter((s) => {
    const m = /#([a-zA-Z0-9_-]+)/.exec(s.target);
    if (!m) return false;
    const id = m[1];
    /* either an id="x" or a data-tab / class hook the markup carries */
    return !(html.includes('id="' + id + '"') || html.includes("data-tab=\"" + id + "\"")
      || html.includes('class="' + id));
  }).map((s) => s.id);
  ok(missing.length === 0, 'no tour step points at an id the markup does not carry', missing);
}

console.log('\n[6] the module is pure');
{
  const src = readFileSync(new URL('../../src/renderer/js/ui/help.js', import.meta.url), 'utf8');
  ok(!/\bdocument\./.test(src), 'no DOM in the data module (the renderer paints)');
  ok(/TOUR/.test(src) && /buildRows/.test(src) && /planTour/.test(src),
    'the three pieces are exported');
  ok(Help.TOUR === TOUR, 'the facade exposes the same list');
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
