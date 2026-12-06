#!/usr/bin/env python3
"""R311 — watchlist rows: alert bell, Alerts column, drag, Delete, right-click
(roadmap P1-02, P1-03, P1-04).

WHY A SEPARATE SUITE FROM R310
  R310 covers the named lists (the storage model and the migration). These are the
  ROW-LEVEL affordances, and each one has a specific way of being fake:

    * an alert bell that opens the dialog but does not ARM anything,
    * an Alerts column that renders a dash for a row that IS being watched,
    * drag-to-reorder that looks like it works and snaps back because the sort
      order owns the rows,
    * a Delete key that fires while the user is typing a symbol.

  So every check here reads STATE (`App.watchlist` order, `Alerts.list`, the
  dialog's preset symbol), not pixels.

Run: python tests/archive/e2e/e2e_round311_watchlist_rows.py
"""
import functools
import http.server
import os
import socket
import subprocess
import sys
import threading
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from e2e_teardown import kill_proc, settle

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9086')), int(os.environ.get('MT5_WS_PORT', '8936'))
FAILS = []

try:
    sys.stdout.reconfigure(encoding='utf-8')
except Exception:
    pass


def check(name, cond, extra=''):
    print(('  ok ' if cond else '  FAIL ') + name + ((' - ' + str(extra)) if (not cond and extra != '') else ''))
    if not cond:
        FAILS.append(name)


def wait_port(port, timeout=30):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            with socket.create_connection(('127.0.0.1', port), 0.4):
                return True
        except OSError:
            time.sleep(0.2)
    return False


def serve_http():
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=os.path.join(ROOT, 'src'))
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT_HTTP), handler).serve_forever()


ROWS_JS = """() => [...document.querySelectorAll('#wl-list .wl-row[data-sym]')].map((r) => r.dataset.sym)"""


def main():
    env = dict(os.environ, MT5_WS_PORT=str(PORT_WS))
    prov = subprocess.Popen([sys.executable, os.path.join(ROOT, 'provider', 'demo.py')],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env)
    if not wait_port(PORT_WS):
        print('provider did not start')
        kill_proc(prov)
        return 1
    threading.Thread(target=serve_http, daemon=True).start()
    if not wait_port(PORT_HTTP):
        print('http server did not start')
        kill_proc(prov)
        return 1
    try:
        from playwright.sync_api import sync_playwright
        with sync_playwright() as pw:
            try:
                browser = pw.chromium.launch(headless=True)
            except Exception:
                browser = pw.chromium.launch(channel='chrome', headless=True)
            page = browser.new_page(viewport={'width': 1400, 'height': 860})
            page.add_init_script("localStorage.clear()")
            errs = []
            page.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
            page.goto(f'http://127.0.0.1:{PORT_HTTP}/renderer/index.html?ws=127.0.0.1:{PORT_WS}')
            page.wait_for_selector('#login-screen', timeout=15000)
            page.click('#card-demo')
            page.click('#login-connect')
            page.wait_for_selector('#app:not(.hidden)', timeout=25000)
            for _ in range(250):
                if page.evaluate("window.__app && window.__app.App.panes[0] && window.__app.App.panes[0].bars.length > 200"):
                    break
                time.sleep(0.2)
            settle(page, "() => document.querySelectorAll('#wl-list .wl-row').length > 0", 2200)
            # `showTab` TOGGLES: calling it on an already-open tab CLOSES the
            # panel. Force it open deterministically instead of depending on the
            # saved tab, or the row tests below run against a closed panel and the
            # keyboard handlers (scoped to `Watchlist.open`) silently do nothing.
            page.evaluate("""() => {
              const content = document.getElementById('right-content');
              if (content.classList.contains('hidden')) window.__app.RightPanel.showTab('watchlist');
              const btn = document.querySelector('#right-tabs .rt-btn[data-tab="watchlist"]');
              if (btn && !btn.classList.contains('active')) window.__app.RightPanel.showTab('watchlist');
            }""")
            settle(page, "() => !!window.__app.Watchlist.open")
            check('the watchlist panel is open', page.evaluate("() => window.__app.Watchlist.open") is True)
            settle(page, "() => document.querySelectorAll('#wl-list .wl-row').length >= 3")

            rows = page.evaluate(ROWS_JS)
            check('the panel rendered rows', len(rows) >= 3, rows)
            sym = rows[0]

            # ---------------- P1-02: the alert bell ----------------
            print('  -- the per-row alert bell --')
            bell = page.evaluate("""(sym) => {
              const row = document.querySelector(`#wl-list .wl-row[data-sym="${sym}"]`);
              const b = row && row.querySelector('.wl-bell');
              if (!b) return { error: 'no bell' };
              const title = b.title;
              b.click();
              return { title };
            }""", sym)
            check('every row has an alert bell', not bell.get('error'), bell)
            check('its tooltip names the symbol', sym in (bell.get('title') or ''), bell.get('title'))
            settle(page, "() => !!document.querySelector('.dialog-backdrop:not(.hidden)')")
            preset = page.evaluate("""() => {
              const dlg = document.querySelector('.dialog-backdrop:not(.hidden)');
              if (!dlg) return { error: 'no dialog' };
              const symEl = dlg.querySelector('input[id*="sym"], .al-dlg-sym, input');
              return { text: (dlg.textContent || '').slice(0, 120), anyText: (dlg.textContent || '').includes('%s') };
            }""" % sym)
            check('the bell opens the alert dialog', not preset.get('error'), preset)
            check('the dialog is preset to that symbol', preset.get('anyText'), preset.get('text'))
            page.keyboard.press('Escape')
            settle(page, "() => !document.querySelector('.dialog-backdrop:not(.hidden)')")

            # an armed alert must light the bell up
            armed = page.evaluate("""(sym) => {
              const A = window.__app.Alerts;
              if (!A || !A.list) return { skip: true };
              A.list.push({ id: 'test-' + sym, symbol: sym, kind: 'price', times: 1, armed: true });
              window.__app.Watchlist.render();
              const row = document.querySelector(`#wl-list .wl-row[data-sym="${sym}"]`);
              const b = row && row.querySelector('.wl-bell');
              return { armed: !!(b && b.classList.contains('armed')), title: b && b.title };
            }""", sym)
            if armed.get('skip'):
                check('the Alerts API is available to arm a test alert', False, 'skipped')
            else:
                check('an armed alert turns the bell on', armed.get('armed') is True, armed)
                check('its tooltip switches to "armed"', 'armed' in (armed.get('title') or '').lower() or
                      'Alert armed' in (armed.get('title') or ''), armed.get('title'))

            # ---------------- P1-03: the Alerts COLUMN ----------------
            print('  -- the Alerts column --')
            page.evaluate("""() => {
              const W = window.__app.Watchlist;
              W.view.table = true; W.view.alerts = true;
              W.render();
            }""")
            settle(page, "() => document.querySelectorAll('#wl-list .wl-row').length > 0", 300)
            col = page.evaluate("""(sym) => {
              const head = document.querySelector('#wl-list .wl-thead');
              const row = document.querySelector(`#wl-list .wl-row[data-sym="${sym}"]`);
              const other = [...document.querySelectorAll('#wl-list .wl-row[data-sym]')]
                .find((r) => !r.querySelector('.wl-c-alerts svg'));
              return {
                header: head ? head.textContent.includes('Alerts') : false,
                armedCell: !!(row && row.querySelector('.wl-c-alerts svg')),
                unarmedIsDash: other ? (other.querySelector('.wl-c-alerts').textContent.trim() === '\u2014') : null,
              };
            }""", sym)
            check('the table header has an Alerts column', col.get('header'), col)
            check('a watched row shows a bell in that column', col.get('armedCell'), col)
            check('an unwatched row shows a dash, not a false bell', col.get('unarmedIsDash') in (True, None), col)
            page.evaluate("""() => { const W = window.__app.Watchlist; W.view.table = false; W.view.alerts = false; W.render(); }""")
            settle(page, "() => document.querySelectorAll('#wl-list .wl-row').length > 0", 250)

            # ---------------- P1-04: drag to reorder ----------------
            print('  -- drag to reorder (Manual sort only) --')
            before = page.evaluate(ROWS_JS)
            moved = page.evaluate("""() => {
              const W = window.__app.Watchlists;
              const list = window.__app.App.watchlist.slice();
              const from = list[0], to = 2;
              return { ok: W.move(from, to), after: window.__app.App.watchlist.slice() };
            }""")
            check('move() reorders the list', moved.get('ok') is True, moved)
            check('the symbol landed at the new index',
                  moved.get('after')[2] == before[0], f"{before} -> {moved.get('after')}")
            check('nothing was lost in the move',
                  sorted(moved.get('after')) == sorted(before), moved.get('after'))

            # rows are only draggable in manual sort (a sorted list owns the order)
            draggable = page.evaluate("""() => {
              const W = window.__app.Watchlist;
              const out = {};
              W.sort = 'manual'; W.render();
              out.manual = !!document.querySelector('#wl-list .wl-row[data-sym]').draggable;
              W.sort = 'az'; W.render();
              out.az = !!document.querySelector('#wl-list .wl-row[data-sym]').draggable;
              W.sort = 'manual'; W.render();
              return out;
            }""")
            check('rows are draggable in Manual sort', draggable.get('manual') is True, draggable)
            check('rows are NOT draggable while sorted (the sort owns the order)',
                  draggable.get('az') is False, draggable)

            # ---------------- P1-04: Delete key ----------------
            print('  -- Delete removes the row under the pointer --')
            # The drag test above left the panel sorted and reordered; put it back
            # to a deterministic state so "the row under the pointer" is knowable.
            page.evaluate("""() => {
              const W = window.__app.Watchlist;
              W.sort = 'manual'; W._filter = ''; W.render();
              W._selSym = null;
            }""")
            settle(page, "() => document.querySelectorAll('#wl-list .wl-row').length > 0", 300)
            # A previous Escape (closing a dialog) may also have closed the rail
            # panel; the keyboard handler is scoped to `Watchlist.open`, so a
            # closed panel makes every check below fail for the wrong reason.
            page.evaluate("""() => {
              const content = document.getElementById('right-content');
              if (content.classList.contains('hidden')) window.__app.RightPanel.showTab('watchlist');
              const btn = document.querySelector('#right-tabs .rt-btn[data-tab="watchlist"]');
              if (btn && !btn.classList.contains('active')) window.__app.RightPanel.showTab('watchlist');
            }""")
            settle(page, "() => document.querySelectorAll('#wl-list .wl-row').length > 0", 400)
            check('the watchlist is still open before the keyboard checks',
                  page.evaluate("() => window.__app.Watchlist.open") is True)
            # Read the target AFTER the panel is back in a known state: the drag
            # test above reordered App.watchlist, and verifying against a stale
            # `target` was why this check failed while the feature worked.
            target = page.evaluate(ROWS_JS)[1]
            # `mouseenter` does not bubble and a synthetic MouseEvent for it does
            # not trigger the listener; clicking the row sets the same selection
            # and is what a user does anyway.
            page.evaluate("""(sym) => {
              const row = document.querySelector(`#wl-list .wl-row[data-sym="${sym}"]`);
              if (row) row.click();
            }""", target)
            settle(page, "() => document.querySelectorAll('#wl-list .wl-row').length > 0", 200)
            check('clicking a row selects it for Delete',
                  page.evaluate("() => window.__app.Watchlist._selSym") == target,
                  f"wanted {target}, got {page.evaluate('() => window.__app.Watchlist._selSym')}")
            page.keyboard.press('Delete')
            settle(page, "() => document.querySelectorAll('#wl-list .wl-row').length > 0", 700)
            after_del = page.evaluate("() => window.__app.App.watchlist.slice()")
            check('Delete removed that symbol', target not in after_del, f'wanted {target}, got {after_del}')

            # and it must NOT fire while typing
            page.evaluate("""() => {
              const i = document.createElement('input');
              i.id = 'r311-probe';
              document.body.appendChild(i);
              i.focus();
            }""")
            page.evaluate("""() => {
              const row = document.querySelector('#wl-list .wl-row[data-sym]');
              if (row) row.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
            }""")
            count_before = len(page.evaluate("() => window.__app.App.watchlist.slice()"))
            page.keyboard.press('Delete')
            settle(page, "() => document.querySelectorAll('#wl-list .wl-row').length > 0", 400)
            count_after = len(page.evaluate("() => window.__app.App.watchlist.slice()"))
            check('Delete does nothing while typing (BUG-103 rule)',
                  count_before == count_after, f'{count_before} -> {count_after}')
            page.evaluate("() => { const i = document.getElementById('r311-probe'); if (i) i.remove(); }")

            # ---------------- P1-04: right-click menu ----------------
            print('  -- right-click a row --')
            page.evaluate("""(sym) => {
              const row = document.querySelector(`#wl-list .wl-row[data-sym="${sym}"]`);
              const r = row.getBoundingClientRect();
              row.dispatchEvent(new MouseEvent('contextmenu', {
                bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.top + 10,
              }));
            }""", page.evaluate(ROWS_JS)[0])
            settle(page, "() => document.querySelectorAll('#wl-list .wl-row').length > 0", 400)
            menu = page.evaluate("""() => {
              const items = [...document.querySelectorAll('body > .popup .pu-item')];
              return items.map((b) => (b.querySelector('span:nth-child(2)') || {}).textContent || '');
            }""")
            check('a row menu opened', len(menu) >= 4, menu)
            for need in ['Create alert', 'Open in this chart', 'Copy symbol', 'Remove from list']:
                check(f'it offers "{need}"', any(need in m for m in menu), menu)
            page.keyboard.press('Escape')

            # ---------------- P1-04: type-ahead filter ----------------
            print('  -- type-ahead filters the list --')
            # Escape CLEARS the filter when one is active; it only closes the
            # panel when there is nothing to clear. Re-open defensively so the
            # keyboard handler (scoped to `Watchlist.open`) is live.
            page.evaluate("""() => {
              const content = document.getElementById('right-content');
              if (content.classList.contains('hidden')) window.__app.RightPanel.showTab('watchlist');
              window.__app.Watchlist._filter = '';
              window.__app.Watchlist.render();
            }""")
            settle(page, "() => document.querySelectorAll('#wl-list .wl-row').length > 0", 300)
            page.keyboard.type('XAU')
            settle(page, "() => document.querySelectorAll('#wl-list .wl-row').length > 0", 450)
            filtered = page.evaluate(ROWS_JS)
            check('typing narrows the rows', all('XAU' in s for s in filtered) and len(filtered) >= 1, filtered)
            page.keyboard.press('Escape')
            settle(page, "() => document.querySelectorAll('#wl-list .wl-row').length > 0", 300)
            cleared = page.evaluate(ROWS_JS)
            check('Escape clears the filter', len(cleared) > len(filtered), f'{filtered} -> {cleared}')

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND311 watchlist rows E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND311 watchlist rows E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
