/**
 * ROUND352 / roadmap P13-02 — the `?` help sheet (the DOM half).
 *
 * A read-only list of every shortcut, grouped, with the binding IN FORCE. The data
 * comes from `ui/help.js::buildRows`, which reads the live registry — a sheet built
 * from the default table would teach keys the user has overridden away.
 *
 * Two behaviours that make it a help sheet rather than a wall of text:
 *   - it is searchable (typing narrows by title and by key), because a user who
 *     presses `?` usually knows roughly what they are looking for;
 *   - a row with an OVERRIDDEN binding is marked, so "why does Ctrl+S do nothing"
 *     has an answer on the same screen.
 *
 * The editor is one click away: the sheet lists, the editor edits. Mixing the two
 * is why the old `?` was a puzzle.
 *
 * @module ui/help-sheet
 */

import { U } from '../core/util.js';
import { icon } from './icons.js';
import { Shortcuts } from './shortcuts.js';
import { buildRows } from './help.js';

const HelpSheet = {
  _open: false,

  isOpen() {
    const d = document.getElementById('help-sheet');
    return !!(d && !d.classList.contains('hidden'));
  },

  close() {
    const layer = document.getElementById('popup-layer');
    const d = document.getElementById('help-sheet');
    if (d) d.remove();
    if (layer && !layer.querySelector('.dialog-backdrop:not(.hidden)')) layer.classList.add('hidden');
    this._open = false;
  },

  /** Open the sheet. Idempotent: a second `?` does not stack two dialogs. */
  open() {
    if (this.isOpen()) return;
    const layer = document.getElementById('popup-layer');
    if (!layer) return;
    layer.classList.remove('hidden');
    const back = U.el('div', 'dialog-backdrop', layer);
    back.id = 'help-sheet';
    const dlg = U.el('div', 'dialog help-dialog', back);

    const h = U.el('div', 'help-head', dlg);
    const title = U.el('span', 'help-title', h);
    title.textContent = 'Keyboard shortcuts';
    const q = U.el('input', 'help-q', h);
    q.type = 'search';
    q.placeholder = 'Filter by name or key\u2026';
    const edit = U.el('button', 'help-edit', h);
    edit.textContent = 'Customise\u2026';
    edit.title = 'Rebind a shortcut';
    const x = U.el('button', 'mini-btn help-x', h);
    x.innerHTML = icon('x');
    x.title = 'Close';
    x.addEventListener('click', () => this.close());

    const body = U.el('div', 'help-body', dlg);
    const foot = U.el('div', 'help-foot', dlg);
    foot.textContent = 'Press ? to open this sheet, Esc to close.';

    /* one render of the (possibly filtered) list */
    const paint = (needle) => {
      body.innerHTML = '';
      const rows = buildRows(Shortcuts.actions());
      const q = String(needle || '').trim().toLowerCase();
      let shown = 0;
      for (const g of rows) {
        const hits = g.rows.filter((r) => !q
          || String(r.title).toLowerCase().includes(q)
          || String(r.keys).toLowerCase().includes(q)
          || String(g.group).toLowerCase().includes(q));
        if (!hits.length) continue;
        const sec = U.el('div', 'help-sec', body);
        sec.textContent = g.group;
        for (const r of hits) {
          shown++;
          const row = U.el('div', 'help-row' + (r.overridden ? ' help-overridden' : ''), body);
          const n = U.el('span', 'help-name', row);
          n.textContent = r.title;
          if (r.overridden) n.title = 'Rebound by you';
          const k = U.el('span', 'help-keys', row);
          /* print the key as a set of caps so a chord reads as a chord */
          k.innerHTML = String(r.keys || '').split('+')
            .map((part) => '<kbd>' + U.esc(part) + '</kbd>').join('<i>+</i>');
        }
      }
      if (!shown) {
        const empty = U.el('div', 'help-empty', body);
        empty.textContent = 'No shortcut matches \u201c' + String(needle || '') + '\u201d';
      }
    };
    paint('');
    q.addEventListener('input', () => paint(q.value));
    edit.addEventListener('click', () => {
      this.close();
      Shortcuts.open();
    });

    /* Esc closes; a click on the backdrop does too (the convention everywhere) */
    back.addEventListener('click', (e) => { if (e.target === back) this.close(); });
    this._onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); this.close(); }
    };
    document.addEventListener('keydown', this._onKey);
    back.addEventListener('DOMNodeRemoved', () => {
      if (this._onKey) { document.removeEventListener('keydown', this._onKey); this._onKey = null; }
    });
    this._open = true;
    try { q.focus(); } catch (e) {}
  },

  /** Show the sheet once, on the first run. */
  tour() {
    this.open();
  },

  /**
   * Offer the first-run tour WITHOUT taking the screen.
   *
   * An auto-opening modal is a blocked first action (and it turned 13 E2E suites red
   * the moment it existed), so the offer is a small dismissible strip with two
   * buttons. Choosing "Show me" opens the sheet; dismissing stores the seen bit so
   * the strip never returns.
   */
  offerTour() {
    try {
      if (this.isOpen()) return;
      const host = document.getElementById('app') || document.body;
      if (!host) return;
      const strip = U.el('div', 'help-offer', host);
      const t = U.el('span', 'help-offer-text', strip);
      t.textContent = 'New here? The keyboard shortcuts are one press away.';
      const yes = U.el('button', 'help-offer-btn', strip);
      yes.textContent = 'Show me';
      const no = U.el('button', 'help-offer-btn help-offer-no', strip);
      no.textContent = 'Dismiss';
      const done = (open) => {
        try { U.lsSet('mt5_help_seen', true); } catch (e) {}
        strip.remove();
        if (open) this.open();
      };
      yes.addEventListener('click', () => done(true));
      no.addEventListener('click', () => done(false));
      /* it must not outlive the session's patience either */
      setTimeout(() => { try { strip.remove(); U.lsSet('mt5_help_seen', true); } catch (e) {} }, 20000);
    } catch (e) { /* an offer must never break the app */ }
  },
};

export { HelpSheet };
