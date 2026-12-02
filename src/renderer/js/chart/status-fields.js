/**
 * Status-line field selection (ROUND339 / roadmap P8-03)
 *
 * The legend already RENDERS time / OHLC / change / volume / day-change, each gated by
 * a `st*` setting — but there is no UI to choose them, so in practice the user gets
 * the defaults and cannot turn "day change" on or volume off without editing storage.
 *
 * This module is the field catalog and the rules, kept separate from the renderer so
 * the menu and the legend cannot disagree about what "volume" means.
 *
 * TWO RULES THAT ARE NOT OBVIOUS, and both are about not lying:
 *
 *  1. AT LEAST ONE field stays on. A status line with nothing enabled renders an EMPTY
 *     row that looks broken, and the user's next move is to wonder what happened rather
 *     than to re-enable a field. The last one cannot be turned off.
 *
 *  2. A field the feed cannot fill is SHOWN as unavailable, not silently hidden. Volume
 *     on a feed that never sends it is the important case: hiding the option teaches
 *     nothing, and showing "V —" tells the user why the number is missing.
 *
 * @module chart/status-fields
 */

/**
 * The fields, in the order they read on the line, each with the setting key the
 * renderer already consults (`layout.js::updateLegend`). `key` is that exact string —
 * a mismatch here is a menu item that appears to do nothing.
 */
const FIELDS = [
  { id: 'time', key: 'stBarTime', label: 'Time', def: true },
  { id: 'values', key: 'stValues', label: 'OHLC', def: true },
  { id: 'change', key: 'stBarChange', label: 'Change', def: true },
  { id: 'volume', key: 'stVolume', label: 'Volume', def: false },
  { id: 'daychange', key: 'stLastDayChange', label: 'Day change', def: false },
  /* the live spread chip is part of the same row (ROUND98) and belongs in the picker
     for the same reason: it is a field the user may want off. Its factory default is
     ON (settings.js), and the renderer gates it with `!== false`, so an absent key
     means SHOWN — reporting it as off here would make the menu lie about the chart. */
  { id: 'spread', key: 'stSpread', label: 'Spread', def: true },
];

const BY_ID = new Map(FIELDS.map((f) => [f.id, f]));

/** The defaults as a settings patch. */
function defaults() {
  const out = {};
  for (const f of FIELDS) out[f.key] = f.def;
  return out;
}

/** Is a field ON, given the settings object (an ABSENT key means its default)? */
function isOn(settings, id) {
  const f = BY_ID.get(String(id));
  if (!f) return false;
  const s = settings || {};
  return s[f.key] === undefined ? f.def : s[f.key] !== false;
}

/**
 * The menu items. `available` marks a field the feed cannot fill — the UI greys it but
 * keeps it visible, so the user learns WHY rather than wondering where it went.
 */
function items(settings, opts) {
  const o = opts || {};
  const s = settings || {};
  const avail = o.available || {};
  return FIELDS.map((f) => ({
    id: f.id, label: f.label, key: f.key,
    checked: isOn(s, f.id),
    available: avail[f.id] !== false,
  }));
}

/**
 * Toggle a field. Returns `{ settings, refused }`.
 *
 * TURNING OFF THE LAST ENABLED FIELD IS REFUSED: `refused` names the field and the
 * settings come back unchanged. Silently allowing it produces the empty row described
 * in the module note, and a user who has just clicked the only visible control is not
 * going to guess that they need to turn something back on.
 */
function toggle(settings, id) {
  const s = Object.assign({}, settings || {});
  const f = BY_ID.get(String(id));
  if (!f) return { settings: s, refused: null };
  const on = isOn(s, id);
  if (on) {
    /* would this turn the LAST one off? */
    const others = FIELDS.filter((x) => x.id !== f.id && isOn(s, x.id));
    if (!others.length) return { settings: s, refused: id };
    s[f.key] = false;
  } else {
    s[f.key] = true;
  }
  return { settings: s, refused: null };
}

/** How many fields are on (the legend can warn instead of rendering an empty row). */
function countOn(settings) {
  return FIELDS.filter((f) => isOn(settings, f.id)).length;
}

export { FIELDS, defaults, isOn, items, toggle, countOn };
