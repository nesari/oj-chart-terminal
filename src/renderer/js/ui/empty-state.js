/**
 * Shared empty states (ROUND309 / roadmap P0-05)
 *
 * Every right-panel tab had its own way of saying "there is nothing here":
 *
 *   alerts       .alert-empty  (no CSS at all — plain text)
 *   objects      .obj-empty    (styled)
 *   news         .news-empty   (no CSS)
 *   tester       .tst-empty    (no CSS)
 *   datawindow   (no empty state; the box just stayed blank)
 *   timesales    (no empty state; an empty list)
 *
 * So the same situation looked like five different products, and three of the
 * five were unstyled. This module is the ONE shape:
 *
 *     icon + one-line title + optional hint + optional action button
 *
 * and the CSS lives under `.rt-empty`, so a panel gets it by calling
 * `EmptyState.render(box, {...})` instead of inventing a class.
 *
 * Rules kept from the panels it replaces:
 *   - the icon is decorative (`aria-hidden`), the text carries the meaning;
 *   - the hint is optional and never longer than one short sentence — a wall of
 *     text in an empty panel reads as an error;
 *   - the action button is optional, and when present it is the ONE next step
 *     ("Add symbol", not a menu).
 *
 * @module ui/empty-state
 */

import { U } from '../core/util.js';
import { icon } from './icons.js';

const EmptyState = {
  /**
   * Render an empty state into `box`, replacing whatever was there.
   *
   * @param {HTMLElement} box
   * @param {object} opts
   *   icon    {string} icon name (defaults to 'info')
   *   title   {string} the one line that says what is missing
   *   hint    {string} optional second line, how to fix it
   *   action  {{ label: string, run: Function }} optional single next step
   *   compact {boolean} no icon — for narrow columns (data window)
   */
  render(box, opts) {
    if (!box) return null;
    const o = opts || {};
    U.clear(box);
    const wrap = U.el('div', 'rt-empty' + (o.compact ? ' rt-empty-compact' : ''), box);
    if (!o.compact) {
      const ic = U.el('span', 'rt-empty-ic', wrap);
      ic.innerHTML = icon(o.icon || 'info');
      ic.setAttribute('aria-hidden', 'true');
    }
    const t = U.el('div', 'rt-empty-title', wrap);
    t.textContent = String(o.title || 'Nothing here yet');
    if (o.hint) {
      const h = U.el('div', 'rt-empty-hint', wrap);
      h.textContent = String(o.hint);
    }
    if (o.action && o.action.label && typeof o.action.run === 'function') {
      const b = U.el('button', 'rt-empty-act', wrap);
      b.type = 'button';
      b.textContent = String(o.action.label);
      b.addEventListener('click', (e) => { e.preventDefault(); o.action.run(); });
    }
    return wrap;
  },

  /** True when `box` currently shows an empty state (used by the E2E to tell
   *  "empty" from "broken": a panel that renders nothing at all is neither). */
  showing(box) {
    return !!(box && box.querySelector && box.querySelector('.rt-empty'));
  },
};

/* The copy for each tab, in one place so a reviewer can read what a user sees
   without opening eight modules. `hint` is deliberately actionable. */
const COPY = {
  watchlist: { icon: 'bookmark', title: 'No symbols yet', hint: 'Add one with + in the panel header.', action: 'Add symbol' },
  alerts: { icon: 'bell', title: 'No alerts yet', hint: 'Right-click the chart to create one at a price.' },
  objects: { icon: 'tree', title: 'No objects on this chart', hint: 'Draw something with the left toolbar.' },
  timesales: { icon: 'timesales', title: 'Waiting for ticks', hint: 'Time & Sales fills as the feed ticks.' },
  news: { icon: 'news', title: 'No events in this range', hint: 'Try a wider range or clear the filters.' },
  diagnostics: { icon: 'info', title: 'No log entries yet', hint: 'Messages appear here as the app logs.' },
  datawindow: { icon: 'doc', title: 'No data', hint: 'Hover the chart.', compact: true },
  screener: { icon: 'grid', title: 'No scan yet', hint: 'Pick a saved script and press Scan.' },
  tester: { icon: 'grid', title: 'No strategy report yet', hint: 'Add a strategy script to the chart to run one.' },
  trade: { icon: 'exchange', title: 'No open positions', hint: 'Place an order from the chart.' },
};

export { EmptyState, COPY };
