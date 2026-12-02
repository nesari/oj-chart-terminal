/**
 * ROUND339 — the price-scale menu (roadmap P8-03)
 *
 * The engine already APPLIES log/percent scales; the gap is a menu, and a menu's
 * failure mode is DISAGREEING WITH THE STATE it represents. So the gate attacks:
 *
 *  1. THE FLAGS ARE THE SOURCE OF TRUTH. The menu must reflect `logScale`/`pctScale`,
 *     not its own idea of them, or it says "Linear" over a logarithmic axis.
 *  2. INVERT IS NOT A MODE. The chart can be logarithmic AND inverted; a menu that
 *     puts invert in the same exclusive list silently drops one of the two.
 *  3. CHOOSING A MODE CLEARS THE OTHER FLAG, because the engine reads both and the
 *     last one wins in an order the user cannot see.
 */
import {
  items, choose, modeOf, marginOf, MODES, MARGINS,
} from '../../src/renderer/js/chart/scale-menu.js';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass += 1; return; }
  fail += 1;
  console.log('  FAIL: ' + name + (extra === undefined ? '' : ' — ' + JSON.stringify(extra)));
}

const flat = (groups) => groups.reduce((a, g) => a.concat(g.items), []);

/* ---------- A. the mode comes from the pane's flags ---------- */
{
  ok(modeOf({}) === 'linear', 'no flags -> linear');
  ok(modeOf({ logScale: true }) === 'log', 'logScale -> log');
  ok(modeOf({ pctScale: true }) === 'percent', 'pctScale -> percent');
  /* if BOTH were somehow set, percent wins — the same precedence the menu paints, so
     the two cannot disagree about a contradictory state */
  ok(modeOf({ logScale: true, pctScale: true }) === 'percent',
    'percent wins over log when both are set (one precedence, one answer)');
  ok(modeOf(null) === 'linear', 'a null pane is linear');

  /* and the ITEMS agree with modeOf for every flag combination */
  for (const combo of [{}, { logScale: true }, { pctScale: true }]) {
    const list = flat(items(combo));
    const checkedModes = list.filter((i) => i.kind === 'mode' && i.checked).map((i) => i.id);
    ok(checkedModes.length === 1 && checkedModes[0] === modeOf(combo),
      'exactly one mode is checked and it matches the flags', { combo, checkedModes });
  }
}

/* ---------- B. the menu's shape ---------- */
{
  const g = items({});
  ok(g.length === 3, 'three groups: scale, options, margins', g.map((x) => x.title));
  ok(g[0].title === 'Scale' && g[0].items.length === 3, 'three exclusive modes', g[0].items.length);
  ok(g[1].items.some((i) => i.id === 'invert') && g[1].items.some((i) => i.id === 'auto'),
    'invert and auto live in their own group', g[1].items.map((i) => i.id));
  ok(g[2].items.length === MARGINS.length, 'every margin preset is offered', g[2].items.length);
  ok(MODES.length === 3 && MARGINS.length >= 3, 'the catalogs are populated');
  /* every item has the fields the UI needs */
  const all = flat(g);
  ok(all.every((i) => typeof i.id === 'string' && typeof i.label === 'string'
    && typeof i.checked === 'boolean' && typeof i.kind === 'string'),
  'every item carries id/label/checked/kind', all.slice(0, 2));
  /* the three kinds are exactly mode/toggle/margin */
  const kinds = new Set(all.map((i) => i.kind));
  ok(kinds.size === 3 && kinds.has('mode') && kinds.has('toggle') && kinds.has('margin'),
    'three item kinds', Array.from(kinds));
}

/* ---------- C. invert is INDEPENDENT of the mode ---------- */
{
  /* a logarithmic AND inverted pane must report BOTH */
  const both = { logScale: true, invertScale: true };
  const list = flat(items(both));
  const log = list.find((i) => i.id === 'log');
  const inv = list.find((i) => i.id === 'invert');
  ok(log.checked === true && inv.checked === true,
    'log and invert are both checked at once', { log: log.checked, inv: inv.checked });
  /* choosing log does NOT clear invert */
  const p = { logScale: true, invertScale: true };
  choose(p, 'log', null);
  ok(p.invertScale === true, 're-choosing the mode leaves invert alone', p.invertScale);
  /* and choosing invert does NOT clear the mode */
  choose(p, 'invert', null);
  ok(p.logScale === true, 'choosing invert leaves the scale alone', p.logScale);
  ok(p.invertScale === false, 'and flips invert', p.invertScale);
}

/* ---------- D. choosing a mode clears the other flag ---------- */
{
  const p = { logScale: true, pctScale: false };
  choose(p, 'percent', null);
  ok(p.pctScale === true && p.logScale === false,
    'percent CLEARS log (the engine reads both)', p);
  choose(p, 'log', null);
  ok(p.logScale === true && p.pctScale === false, 'and log clears percent', p);
  choose(p, 'linear', null);
  ok(p.logScale === false && p.pctScale === false, 'linear clears both', p);
  ok(modeOf(p) === 'linear', 'and the pane now reports linear');
}

/* ---------- E. margins are a named preset, and round-trip ---------- */
{
  const p = {};
  ok(marginOf(p) === null, 'no margins set -> no preset');
  choose(p, 'tight', null);
  ok(p.scaleMargins.top === 0.02 && p.scaleMargins.bottom === 0.02, 'tight is applied', p.scaleMargins);
  ok(marginOf(p) === 'tight', 'and reported back', marginOf(p));
  /* every preset round-trips */
  for (const m of MARGINS) {
    const q = {};
    choose(q, m.id, null);
    ok(marginOf(q) === m.id, 'preset "' + m.id + '" round-trips', marginOf(q));
  }
  /* an asymmetric preset (room above) is NOT confused with normal */
  const asym = {};
  choose(asym, 'top', null);
  ok(marginOf(asym) === 'top' && marginOf(asym) !== 'normal',
    'an asymmetric preset is distinguished from normal', marginOf(asym));
  /* a hand-set margin that matches NO preset reports null, not a wrong preset */
  ok(marginOf({ scaleMargins: { top: 0.13, bottom: 0.17 } }) === null,
    'a custom margin matches no preset');
  /* and the menu shows no margin checked in that case */
  const items1 = flat(items({ scaleMargins: { top: 0.13, bottom: 0.17 } }));
  ok(items1.filter((i) => i.kind === 'margin' && i.checked).length === 0,
    'so no margin item is checked');
}

/* ---------- F. apply() is called with what changed ---------- */
{
  let got = null;
  const p = {};
  choose(p, 'log', (ch) => { got = ch; });
  ok(got && got.mode === 'log', 'apply receives the mode', got);
  choose(p, 'invert', (ch) => { got = ch; });
  ok(got && got.invert === true, 'apply receives the invert flip', got);
  choose(p, 'loose', (ch) => { got = ch; });
  ok(got && got.margins && got.margins.top === 0.2, 'apply receives the margins', got);
  /* a throwing apply does not lose the state change */
  const q = {};
  choose(q, 'log', () => { throw new Error('boom'); });
  ok(q.logScale === true, 'a throwing apply still leaves the state consistent', q);
  /* an unknown id is a no-op, not a crash */
  const r = {};
  ok(choose(r, 'nonsense', null) === r, 'an unknown id returns the pane unchanged');
  ok(r.logScale === undefined, 'and changes nothing');
}

/* ---------- G. auto scale ---------- */
{
  /* auto is ON unless explicitly false: a newly created pane has no `autoScale` key */
  const on = flat(items({})).find((i) => i.id === 'auto');
  ok(on.checked === true, 'auto scale is checked by default', on.checked);
  const p = {};
  choose(p, 'auto', null);
  ok(p.autoScale === false, 'toggling it turns auto OFF', p.autoScale);
  choose(p, 'auto', null);
  ok(p.autoScale === true, 'and back on', p.autoScale);
}

/* ---------- H. ONE apply path, and it is the real one ---------- */
{
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
  const tb = readFileSync(join(ROOT, 'src/renderer/js/chart/toolbar.js'), 'utf8');
  const rd = readFileSync(join(ROOT, 'src/renderer/js/chart/manager/render.js'), 'utf8');
  /* the menu and the toolbar buttons must share one applier, or the two drift */
  ok(/Toolbar\.applyScale = function/.test(tb), 'there is a single applyScale');
  const uses = (tb.match(/Toolbar\.applyScale\(/g) || []).length;
  ok(uses >= 3, 'the menu and both toolbar buttons call it', uses);
  /* invert must be the PRICE axis. Reversing the logical range inverts TIME and
     violates LWC\'s own from <= to assertion. */
  ok(/invertScale: chg\.invert/.test(tb), 'invert uses the price-scale option');
  ok(!/setVisibleLogicalRange\(\{ from: lr\.to/.test(tb),
    'invert does NOT reverse the time range');
  /* the toolbar buttons must set the FLAGS, not only the engine mode, or the menu
     reports linear over a logarithmic chart */
  ok(/ScaleMenu\.choose\(pn, target/.test(tb),
    'the log/% buttons go through the same model (flags stay in sync)');
  /* persistence: the scale rides with the pane and is restored with it */
  ok(/scale: scaleRecord\(p\)/.test(rd), 'the scale is persisted with the pane');
  ok(/if \(keep && keep\.scale\) applyScaleRecord\(pane, keep\.scale\)/.test(rd),
    'and restored when the pane is rebuilt');
  ok(/pane\.logScale = s\.log === true/.test(rd),
    'the restore sets the FLAGS the data path re-reads');
}

/* ---------- I. the status-line guard is ONE rule, in the settings layer ---------- */
{
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
  const st = readFileSync(join(ROOT, 'src/renderer/js/chart/settings.js'), 'utf8');
  const sf = readFileSync(join(ROOT, 'src/renderer/js/chart/status-fields.js'), 'utf8');
  ok(/StatusFields\.isOn\(Settings\.conf, f\.id\)/.test(st),
    'the guard asks the field catalog instead of re-implementing the rule');
  ok(/STATUS_LINE_KEYS/.test(st), 'and it protects the status-line keys');
  /* the catalog's spread default must be ON: settings defaults stSpread true and the
     legend gates it `!== false`, so `def: false` made the menu lie */
  ok(/\{ id: 'spread'[^}]*def: true/.test(sf),
    'the spread field defaults ON, matching settings.js and the legend');
}

console.log(`\nROUND339 scale menu: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
