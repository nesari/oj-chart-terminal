#!/usr/bin/env python3
"""ROUND352 / roadmap P13-02 — the `?` help sheet.

The sheet must be a real screen, not a list in memory:
  1. `?` opens it, and it lists the shortcuts with the LIVE bindings,
  2. filtering narrows it,
  3. an OVERRIDDEN binding shows the key actually in force (a sheet built from the
     defaults teaches keys that no longer work),
  4. it closes on Esc,
  5. "Customise" leads to the editor.

It must also not take the screen on its own: no auto-opening modal at boot.

Run: python tests/archive/e2e/e2e_round316_help.py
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
from e2e_teardown import kill_proc

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9103')), int(os.environ.get('MT5_WS_PORT', '8956'))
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
    threading.Thread(target=serve_http, daemon=True).start()
    env = dict(os.environ, MT5_WS_PORT=str(PORT_WS))
    prov = subprocess.Popen([sys.executable, os.path.join(ROOT, 'provider', 'demo.py')],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env)
    if not (wait_port(PORT_HTTP) and wait_port(PORT_WS)):
        print('http/provider did not come up')
        kill_proc(prov)
        return 1
    try:
        from playwright.sync_api import sync_playwright
        with sync_playwright() as pw:
            try:
                browser = pw.chromium.launch(headless=True)
            except Exception:
                browser = pw.chromium.launch(channel='chrome', headless=True)
            page = browser.new_page(viewport={'width': 1500, 'height': 900})
            errs = []
            page.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
            page.goto('about:blank')
            page.evaluate('() => { try { localStorage.clear(); } catch (e) {} }')
            page.goto(f'http://127.0.0.1:{PORT_HTTP}/renderer/index.html?ws=127.0.0.1:{PORT_WS}')
            page.wait_for_selector('#login-screen', timeout=15000)
            page.click('#card-demo')
            page.click('#login-connect')
            page.wait_for_selector('#app:not(.hidden)', timeout=25000)
            page.wait_for_function(
                "() => window.__app && window.__app.App.panes.length && window.__app.App.panes[0].bars.length > 300",
                timeout=25000)
            page.wait_for_timeout(1500)

            # ---------------- 1. nothing opens on its own ----------------
            print('  -- the sheet does not take the screen at boot --')
            boot = page.evaluate("""() => ({
              sheet: !!document.getElementById('help-sheet'),
              modal: [...document.querySelectorAll('.dialog-backdrop:not(.hidden)')].length,
              offer: !!document.querySelector('.help-offer'),
            })""")
            check('no help sheet at boot', boot.get('sheet') is False, boot)
            check('no modal of any kind at boot', boot.get('modal') == 0, boot)
            check('no onboarding strip hijacking input', boot.get('offer') is False, boot)

            # ---------------- 2. `?` opens it, with rows ----------------
            print('  -- "?" opens the sheet with the live shortcuts --')
            page.keyboard.press('Shift+Slash')
            page.wait_for_timeout(500)
            sheet = page.evaluate("""() => {
              const s = document.getElementById('help-sheet');
              if (!s) return { none: true };
              const rows = [...s.querySelectorAll('.help-row')];
              return { none: false, rows: rows.length,
                       groups: [...s.querySelectorAll('.help-sec')].map((g) => g.textContent),
                       firstKeys: rows.length ? rows[0].querySelector('.help-keys').textContent : null };
            }""")
            check('"?" opened the sheet', sheet.get('none') is False, sheet)
            check('it lists many shortcuts', (sheet.get('rows') or 0) > 5, sheet.get('rows'))
            check('grouped by section', len(sheet.get('groups') or []) >= 1, sheet.get('groups'))
            check('rows print a binding', bool(sheet.get('firstKeys')), sheet.get('firstKeys'))

            # ---------------- 3. an OVERRIDE is what the sheet shows ----------------
            print('  -- an overridden binding is what the sheet shows --')
            page.evaluate("() => { const h = document.getElementById('help-sheet'); if (h) h.remove(); }")
            page.evaluate("() => window.__app.Shortcuts.assign('tool-rect', 'Ctrl+Alt+R')")
            page.evaluate("() => window.__app.Shortcuts._dialog && window.__app.Shortcuts._dialog.close && window.__app.Shortcuts._dialog.close()")
            page.evaluate("() => window.__app.HelpSheet.open()")
            page.wait_for_timeout(300)
            over = page.evaluate("""() => {
              const s = document.getElementById('help-sheet');
              if (!s) return { none: true };
              const row = [...s.querySelectorAll('.help-row')]
                .find((r) => /Rectangle/i.test(r.querySelector('.help-name').textContent));
              return { none: false,
                       keys: row ? row.querySelector('.help-keys').textContent : null,
                       marked: row ? row.classList.contains('help-overridden') : false };
            }""")
            check('the Rectangle row is on the sheet', over.get('none') is False, over)
            check('it shows the OVERRIDDEN key, not the default',
                  over.get('keys') and 'Ctrl' in over.get('keys') and 'Alt' in over.get('keys'), over.get('keys'))
            check('and the row is marked as overridden', over.get('marked') is True, over)

            # ---------------- 4. filtering ----------------
            print('  -- typing filters the list --')
            page.fill('#help-sheet .help-q', 'layout')
            page.wait_for_timeout(300)
            filt = page.evaluate("""() => [...document.querySelectorAll('#help-sheet .help-row .help-name')]
                .map((n) => n.textContent)""")
            check('filtering narrows the list', len(filt) >= 1 and len(filt) < 20, filt)
            check('and the matches are relevant',
                  all('layout' in f.lower() or 'save' in f.lower() for f in filt) if filt else False, filt)
            page.fill('#help-sheet .help-q', 'zzzz-no-match-zzzz')
            page.wait_for_timeout(300)
            empty = page.evaluate("() => !!document.querySelector('#help-sheet .help-empty')")
            check('a no-match search says so', empty is True, empty)

            # ---------------- 5. Esc closes ----------------
            print('  -- Esc closes the sheet --')
            page.keyboard.press('Escape')
            page.wait_for_timeout(300)
            closed = page.evaluate("() => !document.getElementById('help-sheet')")
            check('Esc removed the sheet', closed is True, closed)

            # ---------------- 6. Customise leads to the editor ----------------
            print('  -- "Customise" opens the editor --')
            page.evaluate("() => window.__app.HelpSheet.open()")
            page.wait_for_timeout(300)
            page.click('#help-sheet .help-edit')
            page.wait_for_timeout(400)
            editor = page.evaluate("""() => ({
              sheet: !!document.getElementById('help-sheet'),
              editor: !!document.querySelector('.dialog-backdrop:not(.hidden) #sc-filter'),
            })""")
            check('the editor is open', editor.get('editor') is True, editor)
            check('and the sheet is gone', editor.get('sheet') is False, editor)

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND352 help E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND352 help E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
