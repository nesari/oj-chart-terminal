/**
 * Price-scale menu model (ROUND339 / roadmap P8-03)
 *
 * The engine already APPLIES log and percent scales (`pane.logScale` / `pane.pctScale`
 * are read in `manager/history.js`), and there are toolbar toggles for both. What the
 * roadmap asks for is the menu a user actually reaches for: a right-click ON the price
 * axis offering every scale option in one place.
 *
 * WHY A MODEL RATHER THAN A LIST OF BUTTONS. A menu that builds its own items drifts
 * from the state it represents: a tick added in the UI and not in the state layer is a
 * menu that says "Linear" while the chart is logarithmic. So `items(state)` returns
 * `{ id, label, checked, group }`, and the UI renders whatever the model says.
 *
 * THE FOUR OPTIONS AND WHAT EACH ACTUALLY DOES:
 *
 *   Linear    mode 0. Leaves `logScale`/`pctScale` false.
 *   Log       mode 1, `logScale` true. Prices are placed by their RATIO, so equal
 *             percentage moves are equal distances — the point of it.
 *   Percent   mode 2, `pctScale` true. The axis is re-based to the first visible bar.
 *   Invert    `pane.invertScale`. Flips the axis. LWC has no option for it, so the
 *             caller reverses the visible range — which is why the model reports it as
 *             a FLAG and not a mode.
 *
 * SCALE MARGINS are separate: they are a pair of fractions, and offering "scale
 * margins" as a checkbox would be a lie about what it does. The model reports them as
 * a group of named presets so the menu can show the current one.
 *
 * @module chart/scale-menu
 */

/** The three exclusive scale modes. */
const MODES = [
  { id: 'linear', label: 'Linear' },
  { id: 'log', label: 'Logarithmic' },
  { id: 'percent', label: 'Percent' },
];

/** Named margin presets, as top/bottom fractions. */
const MARGINS = [
  { id: 'tight', label: 'Tight', top: 0.02, bottom: 0.02 },
  { id: 'normal', label: 'Normal', top: 0.1, bottom: 0.1 },
  { id: 'loose', label: 'Loose', top: 0.2, bottom: 0.2 },
  { id: 'top', label: 'Room above', top: 0.25, bottom: 0.05 },
  { id: 'bottom', label: 'Room below', top: 0.05, bottom: 0.25 },
];

/** Which mode a pane is in, from its flags. The flags are the source of truth. */
function modeOf(pane) {
  const p = pane || {};
  if (p.pctScale) return 'percent';
  if (p.logScale) return 'log';
  return 'linear';
}

/** Which preset matches the pane's margins, or null when it matches none. */
function marginOf(pane) {
  const m = (pane && pane.scaleMargins) || {};
  const top = Number(m.top), bottom = Number(m.bottom);
  if (!isFinite(top) || !isFinite(bottom)) return null;
  const hit = MARGINS.find((x) => Math.abs(x.top - top) < 1e-6 && Math.abs(x.bottom - bottom) < 1e-6);
  return hit ? hit.id : null;
}

/**
 * The menu, as data.
 *
 * Returns groups: `[{ title, items: [{ id, label, kind, checked, disabled }] }]`.
 *   kind 'mode'    one of MODES, exclusive
 *   kind 'toggle'  a flag (inverted)
 *   kind 'margin'  one of the presets, exclusive
 */
function items(pane) {
  const p = pane || {};
  const mode = modeOf(p);
  const marg = marginOf(p);
  return [
    {
      title: 'Scale',
      items: MODES.map((m) => ({
        id: m.id, label: m.label, kind: 'mode', checked: mode === m.id, disabled: false,
      })),
    },
    {
      title: 'Options',
      items: [
        /* INVERT IS NOT A MODE: the chart can be logarithmic AND inverted, so it must
           not clear the scale. Reporting it as its own toggle is what keeps the two
           independent — a menu that treats them as one list silently drops one. */
        { id: 'invert', label: 'Invert scale', kind: 'toggle', checked: p.invertScale === true, disabled: false },
        { id: 'auto', label: 'Auto scale', kind: 'toggle', checked: p.autoScale !== false, disabled: false },
      ],
    },
    {
      title: 'Margins',
      items: MARGINS.map((m) => ({
        id: m.id, label: m.label, kind: 'margin', checked: marg === m.id,
        disabled: false,
      })),
    },
  ];
}

/**
 * Apply a menu choice to a pane. Returns the pane so the caller can repaint.
 *
 * `apply` is injected (`({ mode, invert, auto, margins })`) because the rendering of a
 * mode lives in the manager and this module must stay testable without a chart handle.
 */
function choose(pane, id, apply) {
  const p = pane || {};
  const out = {};
  if (MODES.some((m) => m.id === id)) {
    /* the flags are what the engine reads, so setting one CLEARS the other */
    p.logScale = id === 'log';
    p.pctScale = id === 'percent';
    out.mode = id;
  } else if (id === 'invert') {
    p.invertScale = !p.invertScale;
    out.invert = p.invertScale;
  } else if (id === 'auto') {
    p.autoScale = p.autoScale === false;
    out.auto = p.autoScale;
  } else if (MARGINS.some((m) => m.id === id)) {
    const m = MARGINS.find((x) => x.id === id);
    p.scaleMargins = { top: m.top, bottom: m.bottom };
    out.margins = { top: m.top, bottom: m.bottom };
  } else {
    return p;
  }
  if (typeof apply === 'function') { try { apply(out); } catch (e) {} }
  return p;
}

export { items, choose, modeOf, marginOf, MODES, MARGINS };
