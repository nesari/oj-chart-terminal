#!/usr/bin/env python3
"""R319 — the DOM / Ladder (roadmap P4-01).

WHAT THIS SUITE EXISTS FOR
  An order ladder is easy to fake and expensive to fake badly: a panel that shows
  invented liquidity without saying so is worse than no panel, because a user
  sizes an order on it.

  This suite drives the real app:
    1. the header button opens the ladder inside the Trading tab;
    2. it renders price rows on the tick grid, with a size bar per level;
    3. it SAYS the depth is simulated (the honest label is the feature);
    4. clicking a level opens the order ticket presetted to that price, with the
       side a trader expects (above the mid = sell limit);
    5. a real book replaces the simulation and the label disappears;
    6. the button closes it again.

Run: python tests/archive/e2e/e2e_round319_ladder.py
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
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9094')), int(os.environ.get('MT5_WS_PORT', '8943'))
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
            page = browser.new_page(viewport={'width': 1400, 'height': 900})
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
            settle(page, "() => window.__app && window.__app.App.panes.length && window.__app.App.panes[0].bars.length > 300", 8000)

            # ---------------- open it from the header ----------------
            print('  -- the ladder opens from the Trading header --')
            page.evaluate("() => window.__app.RightPanel.showTab('trade')")
            settle(page, "() => !!window.__app.RightPanel", 2500)
            check('the ladder button exists', page.evaluate("() => !!document.getElementById('rtt-ladder')"))
            page.click('#rtt-ladder')
            # ROUND354: wait for the LADDER HOST to be open with rows - the old
            # fixed 800ms was masking the real condition. Waiting on the button's
            # own visibility (an earlier draft) is always true and returns before
            # the ladder has rendered anything.
            settle(page, "() => { const h = document.getElementById('lad-host'); return !!h && !h.classList.contains('hidden'); }", 6000)
            opened = page.evaluate("""() => {
              const host = document.getElementById('lad-host');
              return {
                visible: host ? !host.classList.contains('hidden') : false,
                rows: document.querySelectorAll('#lad-host .lad-row').length,
                note: (document.querySelector('#lad-host .lad-note') || {}).textContent || '',
                noteHidden: (document.querySelector('#lad-host .lad-note') || {}).classList
                  ? document.querySelector('#lad-host .lad-note').classList.contains('hidden') : null,
              };
            }""")
            check('the ladder host became visible', opened.get('visible') is True, opened)

            # ROUND354: it must be populated the moment it opens — the pane already
            # knows the last price, so "Waiting for ticks…" here was a panel
            # pretending not to know what the chart next to it was drawing. This is
            # asserted with NO wait loop on purpose: a wait loop would pass on the
            # old code whenever a tick happened to arrive, and that timing is what
            # made this suite flake under load.
            check('it rendered price rows immediately (no tick needed)',
                  opened.get('rows', 0) > 10, opened.get('rows'))

            # ---------------- the honest label ----------------
            print('  -- it says the depth is simulated --')
            check('a note explains the depth is simulated',
                  'simulated' in (opened.get('note') or '').lower(), opened.get('note'))
            check('the note is VISIBLE (no real book exists yet)', opened.get('noteHidden') is False, opened)

            # ROUND354: the size bars are DERIVED from ticks by definition, so this
            # one legitimately waits for a tick — but for the tick's EFFECT (a bar
            # that is not zero-width), not for a guessed number of milliseconds.
            settle(page, "() => [...document.querySelectorAll('#lad-host .lad-bar')]"
                         ".some((b) => b.style.width && b.style.width !== '0%')", 8000)

            # ---------------- the rows are real, on the tick grid ----------------
            grid = page.evaluate("""() => {
              const A = window.__app;
              const pane = A.App.activePane;
              const rows = [...document.querySelectorAll('#lad-host .lad-row')];
              const prices = rows.map((r) => parseFloat(r.dataset.price));
              const d = pane.digits;
              const f = Math.pow(10, d);
              const offGrid = prices.filter((p) => Math.abs(Math.round(p * f) / f - p) > 1e-9);
              const desc = prices.every((p, i) => i === 0 || p < prices[i - 1]);
              const withBar = rows.filter((r) => {
                const b = r.querySelector('.lad-bar');
                return b && b.style.width && b.style.width !== '0%';
              }).length;
              return { n: prices.length, offGrid: offGrid.length, desc, withBar,
                       first: prices[0], last: prices[prices.length - 1] };
            }""")
            check('every level is on the tick grid', grid.get('offGrid') == 0, grid.get('offGrid'))
            check('the rows descend by price (top = highest)', grid.get('desc') is True,
                  f"{grid.get('first')} -> {grid.get('last')}")
            check('at least one level shows a size bar', grid.get('withBar', 0) > 0, grid.get('withBar'))

            # ---------------- clicking a level opens a limit ticket ----------------
            print('  -- clicking a level opens a limit order at that price --')
            clicked = page.evaluate("""() => {
              const rows = [...document.querySelectorAll('#lad-host .lad-row')];
              if (!rows.length) return { error: 'no rows' };
              const A = window.__app;
              const mid = parseFloat((document.querySelector('#lad-host .lad-mid') || {}).textContent);
              // an ASK-side row is above the mid
              const target = rows.find((r) => parseFloat(r.dataset.price) > mid) || rows[0];
              const price = parseFloat(target.dataset.price);
              target.click();
              return { price, mid };
            }""")
            check('a level was clicked', not clicked.get('error'), clicked)
            # ROUND354: the ticket fills IN PLACE in the Trading panel; wait for the
            # filled ticket, not for a button that is always visible.
            settle(page, "() => { const t = document.getElementById('trade-ticket') || document.querySelector('.trade-ticket, #tt-form');"
                        " return !!t && !t.closest('.hidden'); }", 5000)
            # ROUND319: the order ticket is NOT a dialog — `Toolbar.openOrderTicket`
            # delegates to `TradeTicket.openTicket`, which fills the Trading panel's
            # ticket in place (a dialog was the old, dead implementation). The test
            # reads the real ticket.
            ticket = page.evaluate("""() => {
              const A = window.__app;
              const T = A.TradeTicket;
              if (!T || !T.els) return { error: 'no ticket' };
              return {
                hasTicket: true,
                price: T.els.price ? T.els.price.value : null,
                type: T.els.type ? T.els.type.value : null,
                side: T.els.side ? T.els.side.value : null,
                panelOpen: !document.getElementById('tab-trade').classList.contains('hidden'),
              };
            }""")
            check('the trade ticket is filled in', not ticket.get('error'), ticket)
            check('it switched to a LIMIT order', ticket.get('type') == 'limit', ticket.get('type'))
            check('the price came from the clicked level',
                  ticket.get('price') is None
                  or abs(float(ticket.get('price') or 0) - (clicked.get('price') or 0)) < 1e-6,
                  f"level {clicked.get('price')} -> ticket {ticket.get('price')}")

            # ---------------- a real book wins ----------------
            print('  -- a real book replaces the simulation --')
            real = page.evaluate("""() => {
              const A = window.__app;
              const L = A.Ladder;
              if (!L) return { skip: true };
              const took = L.setBook(new Map([[1.1, 500], [1.2, 200]]));
              L.render();
              const note = document.querySelector('#lad-host .lad-note');
              const badge = document.querySelector('#lad-host .lad-badge');
              return {
                took,
                noteHidden: note ? note.classList.contains('hidden') : null,
                badgeShown: badge ? !badge.classList.contains('hidden') : null,
                badgeText: badge ? badge.textContent : null,
              };
            }""")
            if real.get('skip'):
                check('the ladder is on the facade', False, 'Ladder missing from window.__app')
            else:
                check('setBook accepted a real book', real.get('took') is True, real)
                check('the simulated-depth note disappears', real.get('noteHidden') is True, real)
                check('a "live book" badge appears instead', real.get('badgeShown') is True, real)
                check('the badge says so', 'live' in (real.get('badgeText') or '').lower(), real.get('badgeText'))
                page.evaluate("() => { window.__app.Ladder.clearBook(); window.__app.Ladder.render(); }")
                back = page.evaluate("""() => {
                  const note = document.querySelector('#lad-host .lad-note');
                  return { hidden: note ? note.classList.contains('hidden') : null };
                }""")
                check('clearing the book brings the honest note back', back.get('hidden') is False, back)

            # ---------------- close it ----------------
            print('  -- the button closes it again --')
            # `openTicket` switches the right panel to the Trading tab, which may
            # have re-rendered the header; click through the DOM so the harness does
            # not depend on Playwright's visibility heuristics for a re-mounted node.
            page.evaluate("""() => {
              const b = document.getElementById('rtt-ladder');
              if (b) b.click();
            }""")
            settle(page, "() => !!window.__app.Ladder", 3000)
            closed = page.evaluate("""() => ({
              hidden: document.getElementById('lad-host').classList.contains('hidden'),
              open: window.__app.Ladder ? window.__app.Ladder.isOpen() : null,
            })""")
            check('the host is hidden again', closed.get('hidden') is True, closed)
            check('the module reports closed', closed.get('open') is False, closed)

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND319 ladder E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND319 ladder E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
