/**
 * ROUND352 / roadmap P13-02 — the help sheet and the first-run tour.
 *
 * Two pieces of onboarding, and they fail in different ways:
 *
 *  1. THE `?` SHEET lists EVERY shortcut the app actually has, grouped, with the
 *     binding that is in force AFTER the user's overrides. A help sheet built from
 *     the DEFAULT table rather than the live registry is worse than none: it
 *     teaches keys that no longer do anything. So `buildRows` reads the registry.
 *
 *  2. THE TOUR is five steps that POINT AT REAL UI, not a slideshow. Each step
 *     names a selector and what it is for; if the target does not exist on this
 *     build the step is SKIPPED rather than pointing at nothing — a highlight box
 *     around an empty rectangle is how a tour loses trust in step one.
 *
 * Both are pure data here (`buildRows`, `planTour`) so the grouping, the override
 * resolution and the skip logic are unit-testable; the DOM parts live in the
 * renderer and stay thin.
 *
 * @module ui/help
 */

/** The step list, in the order a new user needs them. */
export const TOUR = [
  {
    id: 'symbol',
    title: 'Pick a symbol',
    body: 'The watchlist on the right is your universe. Click a row to load it on the chart.',
    target: '#right-tabs .rt-btn[data-tab="watchlist"]',
  },
  {
    id: 'style',
    title: 'Choose how the chart draws',
    body: 'Candles, bars, line, Renko, range bars, Kagi or Point & Figure — the style button is in the top toolbar.',
    target: '#style-btn',
  },
  {
    id: 'indicators',
    title: 'Add indicators',
    body: 'The Indicators button opens the catalog: 77 scripts, all running on the same engine as your own Pine.',
    target: '#indicators-btn',
  },
  {
    id: 'draw',
    title: 'Draw on the chart',
    body: 'The left rail holds the drawing tools. Right-click the price axis for scale options, right-click the chart for more.',
    target: '#left-toolbar',
  },
  {
    id: 'shortcuts',
    title: 'Learn the keys',
    body: 'Press ? at any time for this sheet. Ctrl+K opens the command palette if you forget where something lives.',
    target: '#about-btn',
  },
];

/**
 * Build the rows for the `?` sheet from the LIVE registry.
 *
 * @param {Array} actions  Shortcuts.actions() — { id, title, group, keys }
 * @returns {Array<{ group, rows: Array<{ id, title, keys }> }>}
 */
export function buildRows(actions) {
  const list = Array.isArray(actions) ? actions : [];
  const groups = new Map();
  for (const a of list) {
    if (!a || !a.id) continue;
    const g = a.group || 'Other';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push({
      id: a.id,
      title: a.title || a.id,
      /* the binding IN FORCE: an override must show, or the sheet teaches a key
         that does nothing */
      keys: a.keys || a.defaultKeys || '',
      overridden: !!a.overridden,
    });
  }
  /* a stable group order: Chart, Panels, Trading, then the rest alphabetically —
     the order a user looks for things, not the order the table happened to be in */
  const rank = (g) => {
    const i = ['Chart', 'Panels', 'Trading', 'Drawing'].indexOf(g);
    return i < 0 ? 99 : i;
  };
  return [...groups.keys()]
    .sort((a, b) => (rank(a) - rank(b)) || a.localeCompare(b))
    .map((g) => ({ group: g, rows: groups.get(g) }));
}

/**
 * Which tour steps can actually run on this build.
 *
 * `exists(selector)` is supplied by the renderer (a real `querySelector`). A step
 * whose target is missing is DROPPED, never shown pointing at nothing.
 *
 * @returns {{steps: Array, skipped: string[]}}
 */
export function planTour(exists) {
  const has = typeof exists === 'function' ? exists : () => false;
  const steps = [];
  const skipped = [];
  for (const s of TOUR) {
    let found = false;
    try { found = !!has(s.target); } catch (e) { found = false; }
    if (found) steps.push(s);
    else skipped.push(s.id);
  }
  return { steps, skipped };
}

/**
 * Has the tour already been seen? A tour that reappears on every launch is a
 * nag; this is the one bit of state it needs.
 */
export function shouldTour(stored) {
  return stored !== true && stored !== '1' && stored !== 1;
}

export const Help = { TOUR, buildRows, planTour, shouldTour };

export default Help;
