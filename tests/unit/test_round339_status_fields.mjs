/**
 * ROUND339 (part 2) — status-line field selection (roadmap P8-03)
 *
 * The legend renders OHLC/change/volume/day-change behind `st*` settings that had NO
 * UI. The gate attacks the two rules that keep the picker honest:
 *
 *  1. THE LAST FIELD CANNOT BE TURNED OFF. An empty status line reads as broken, and
 *     the user who just clicked the only control is not going to guess that they must
 *     re-enable something.
 *  2. THE SETTING KEYS MUST BE THE ONES THE RENDERER READS. A picker keyed on
 *     `stVol` while the legend reads `stVolume` is a menu item that does nothing —
 *     the exact silent-zero class this repo keeps hitting, and it is pinned against
 *     the real source below.
 */
import {
  FIELDS, defaults, isOn, items, toggle, countOn,
} from '../../src/renderer/js/chart/status-fields.js';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass += 1; return; }
  fail += 1;
  console.log('  FAIL: ' + name + (extra === undefined ? '' : ' — ' + JSON.stringify(extra)));
}

/* ---------- A. the keys the RENDERER actually reads ---------- */
{
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
  const src = readFileSync(join(ROOT, 'src/renderer/js/chart/manager/layout.js'), 'utf8');
  /* every key this module offers must appear in the renderer, or the menu item is a
     no-op that looks like a feature */
  const missing = FIELDS.filter((f) => !src.includes(f.key)).map((f) => f.key);
  ok(missing.length === 0, 'every field key is one the legend reads', missing);
  /* and the renderer must actually consult each one as a boolean gate */
  for (const f of FIELDS) {
    ok(new RegExp(f.key + '\\s*!==\\s*false|if \\(S\\.' + f.key + '\\)').test(src),
      'the legend gates "' + f.id + '" on ' + f.key);
  }
}

/* ---------- B. defaults ---------- */
{
  const d = defaults();
  ok(d.stBarTime === true && d.stValues === true && d.stBarChange === true,
    'time, OHLC and change are on by default', d);
  ok(d.stVolume === false && d.stLastDayChange === false,
    'volume and day-change are off by default (the line stays short)', d);
  /* an ABSENT key means the default, not "off" */
  ok(isOn({}, 'volume') === false, 'absent volume -> default (off)');
  ok(isOn({}, 'values') === true, 'absent values -> default (on)');
  ok(isOn({ stVolume: true }, 'volume') === true, 'an explicit true wins');
  ok(isOn({ stValues: false }, 'values') === false, 'an explicit false wins');
  ok(isOn({}, 'nonsense') === false, 'an unknown id is off');
}

/* ---------- C. the last field cannot be turned off ---------- */
{
  /* everything off except ONE */
  const onlyTime = { stValues: false, stBarChange: false, stVolume: false,
    stLastDayChange: false, stSpread: false };
  ok(countOn(onlyTime) === 1, 'exactly one field is on', countOn(onlyTime));
  const r = toggle(onlyTime, 'time');
  ok(r.refused === 'time', 'turning the LAST field off is REFUSED', r.refused);
  ok(isOn(r.settings, 'time') === true, 'and the settings are unchanged', r.settings);
  ok(countOn(r.settings) === 1, 'still one field on');
  /* with two on, either can go */
  const two = Object.assign({}, onlyTime, { stValues: true });
  const r2 = toggle(two, 'time');
  ok(r2.refused === null, 'with two on, turning one off works', r2.refused);
  ok(isOn(r2.settings, 'time') === false, 'and it is off', r2.settings);
  ok(isOn(r2.settings, 'values') === true, 'the other stays on');
}

/* ---------- D. toggling on and off round-trips ---------- */
{
  let s = {};
  const before = isOn(s, 'volume');
  const r = toggle(s, 'volume');
  ok(isOn(r.settings, 'volume') === !before, 'toggling flips the value', r.settings);
  const r2 = toggle(r.settings, 'volume');
  ok(isOn(r2.settings, 'volume') === before, 'and toggling again restores it');
  /* an unknown id is a no-op, not a crash */
  const r3 = toggle({}, 'nonsense');
  ok(r3.refused === null && countOn(r3.settings) === countOn({}), 'an unknown id changes nothing');
  /* the input object is not mutated */
  const orig = { stVolume: true };
  toggle(orig, 'volume');
  ok(orig.stVolume === true, 'toggle does not mutate its input', orig);
}

/* ---------- E. items() reports availability ---------- */
{
  const it = items({}, { available: { volume: false } });
  const vol = it.find((x) => x.id === 'volume');
  ok(vol && vol.available === false,
    'a field the feed cannot fill is reported UNAVAILABLE (not hidden)', vol);
  ok(vol && vol.label === 'Volume', 'and it keeps its label, so the user can find it');
  /* the item count is the full catalog whatever is available */
  ok(it.length === FIELDS.length, 'every field is listed', it.length);
  /* checked state agrees with isOn */
  for (const f of it) ok(f.checked === isOn({}, f.id), '"' + f.id + '" checked state matches');
  /* the keys ride along, so the UI can write the right setting */
  ok(it.every((x) => FIELDS.some((f) => f.key === x.key)), 'every item carries its setting key');
}

/* ---------- F. the catalog is coherent ---------- */
{
  const ids = FIELDS.map((f) => f.id);
  const keys = FIELDS.map((f) => f.key);
  ok(new Set(ids).size === ids.length, 'field ids are unique', ids);
  ok(new Set(keys).size === keys.length, 'setting keys are unique', keys);
  ok(FIELDS.length >= 5, 'the roadmap names OHLC, Change, Volume, Spread and Time', FIELDS.length);
  ok(FIELDS.every((f) => typeof f.label === 'string' && f.label.length > 0),
    'every field has a label');
}

/* ---------- G. THIS catalog's defaults ARE settings.js's defaults ---------- *
 * The spread field shipped as `def: false` while settings.js defaulted `stSpread`
 * to TRUE and the legend gates it with `!== false`. The menu therefore said "off"
 * over a visible chip — the exact "menu disagrees with the chart" failure this round
 * exists to close, so it is pinned against the real DEFAULT block rather than a
 * second hand-kept copy.
 */
{
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
  const src = readFileSync(join(ROOT, 'src/renderer/js/chart/settings.js'), 'utf8');
  for (const f of FIELDS) {
    /* the factory default as the SETTINGS dialog declares it */
    const m = new RegExp('\\b' + f.key + ':\\s*(true|false)\\b').exec(src);
    ok(m !== null, 'settings.js declares a default for ' + f.key);
    if (m) {
      ok((m[1] === 'true') === f.def,
        'the picker default for "' + f.id + '" matches settings.js (' + m[1] + ')',
        { catalog: f.def, settings: m[1] });
    }
  }
  /* and the guard's key list is the same set, or the guard protects a key no field
     owns (or misses one the renderer shows) */
  const guard = /const STATUS_LINE_KEYS = \[([\s\S]*?)\];/.exec(src);
  ok(guard !== null, 'the settings guard has its key list');
  if (guard) {
    const guarded = (guard[1].match(/'([^']+)'/g) || []).map((x) => x.slice(1, -1)).sort();
    const expected = FIELDS.map((f) => f.key).sort();
    ok(JSON.stringify(guarded) === JSON.stringify(expected),
      'the guard protects exactly the status-line fields', { guarded, expected });
  }
}

/* ---------- H. the renderer's gating rule is the one isOn implements ---------- */
{
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
  const src = readFileSync(join(ROOT, 'src/renderer/js/chart/manager/layout.js'), 'utf8');
  /* `!== false` fields read ON when the key is absent; truthy fields read OFF.
     isOn must return the same thing for an EMPTY settings object. */
  const strictOff = ['stVolume', 'stLastDayChange'];
  for (const f of FIELDS) {
    const absent = isOn({}, f.id);
    const expectedAbsent = strictOff.includes(f.key) ? false : true;
    ok(absent === expectedAbsent,
      '"' + f.id + '" is ' + (expectedAbsent ? 'ON' : 'OFF') + ' when the key is absent',
      { got: absent });
    /* and the source really gates it the way we think */
    if (strictOff.includes(f.key)) {
      ok(new RegExp('if \\(S\\.' + f.key + '\\)').test(src),
        f.key + ' is gated truthily by the legend');
    } else {
      ok(new RegExp('S\\.' + f.key + '\\s*!==\\s*false').test(src),
        f.key + ' is gated with !== false by the legend');
    }
  }
}

console.log(`\nROUND339 status fields: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
