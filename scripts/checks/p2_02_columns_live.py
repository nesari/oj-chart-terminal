"""A live acceptance check for P2-02 — the COLUMN PICKER AS A USER MEETS IT.

The unit test proves the code shape and the 312 E2E drives the API. Neither
clicks the button, opens the menu, ticks a checkbox and looks at what the grid
does. This does, through the real DOM, and then reloads the page to prove the
choice survives a restart (which the API-level test cannot show).

Run: python scripts/checks/p2_02_columns_live.py
"""
import functools
import http.server
import os
import socket
import subprocess
import sys
import threading
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), 'tests', 'archive', 'e2e'))
from e2e_teardown import kill_proc, settle

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
PORT_HTTP, PORT_WS = 9181, 8981
FAILS = []


def check(name, cond, extra=''):
    print(('  ok  ' if cond else '  FAIL ') + name + (('  ' + str(extra)) if (not cond and extra != '') else ''))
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


def serve():
    h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=os.path.join(ROOT, 'src'))
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT_HTTP), h).serve_forever()


def main():
    env = dict(os.environ, MT5_WS_PORT=str(PORT_WS))
    prov = subprocess.Popen([sys.executable, os.path.join(ROOT, 'provider', 'demo.py')],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env)
    if not wait_port(PORT_WS):
        print('provider did not start'); kill_proc(prov); return 1
    threading.Thread(target=serve, daemon=True).start()
    if not wait_port(PORT_HTTP):
        print('http did not start'); kill_proc(prov); return 1
    try:
        from playwright.sync_api import sync_playwright
        with sync_playwright() as pw:
            try:
                browser = pw.chromium.launch(headless=True)
            except Exception:
                browser = pw.chromium.launch(channel='chrome', headless=True)
            page = browser.new_page(viewport={'width': 1400, 'height': 900})
            page.goto(f'http://127.0.0.1:{PORT_HTTP}/renderer/index.html?ws=127.0.0.1:{PORT_WS}')
            page.wait_for_selector('#login-screen', timeout=15000)
            page.click('#card-demo')
            page.click('#login-connect')
            page.wait_for_selector('#app:not(.hidden)', timeout=25000)
            settle(page, "() => window.__app && window.__app.App.panes.length && window.__app.App.panes[0].bars.length > 100", 60000)

            print('  -- open the Data Window panel --')
            page.evaluate("() => window.__app.RightPanel.showTab('datawindow')")
            settle(page, "() => { const t = document.getElementById('tab-datawindow'); return !!t && !t.classList.contains('hidden'); }")
            settle(page, "() => !!document.querySelector('#dw-rows .dw-row')")

            check('the column button is visible',
                  page.evaluate("() => { const b = document.getElementById('dw-cols'); return !!b && b.offsetParent !== null; }"))

            print('  -- click it: the menu opens with three groups --')
            page.click('#dw-cols')
            settle(page, "() => !!document.getElementById('dw-col-menu')")
            items = page.evaluate("""() => [...document.querySelectorAll('#dw-col-menu .dw-col-item')]
                .map((l) => ({ text: l.textContent.trim(), checked: l.querySelector('input').checked,
                               disabled: l.querySelector('input').disabled }))""")
            check('three rows in the menu', len(items) == 3, items)
            check('Price is checked and disabled', any('Price' in i['text'] and i['checked'] and i['disabled'] for i in items), items)
            check('the other two start checked', sum(1 for i in items if i['checked']) == 3, items)

            print('  -- add an indicator so there is a group to hide --')
            page.evaluate("""() => {
              const A = window.__app; const p = A.App.activePane;
              A.IndicatorsUI.add(p, 'rsi');
            }""")
            settle(page, "() => document.querySelectorAll('#dw-rows .dw-row.dw-plot').length > 0")
            page.evaluate("""() => {
              const A = window.__app; const p = A.App.activePane;
              A.DataWindow.update(p, p.bars[p.bars.length - 1]);
            }""")

            print('  -- untick Indicators through the real checkbox --')
            page.evaluate("""() => {
              const items = [...document.querySelectorAll('#dw-col-menu .dw-col-item')];
              const ind = items.find((l) => l.textContent.includes('Indicator'));
              ind.querySelector('input').click();
            }""")
            page.evaluate("() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))")
            shown = page.evaluate("""() => {
              const plots = [...document.querySelectorAll('#dw-rows .dw-row.dw-plot')];
              return { total: plots.length, visible: plots.filter((r) => r.offsetParent !== null).length };
            }""")
            check('the indicator rows are now hidden on screen',
                  shown['total'] > 0 and shown['visible'] == 0, shown)
            check('the price rows are still on screen',
                  page.evaluate("""() => [...document.querySelectorAll('#dw-rows .dw-row')]
                      .filter((r) => !r.classList.contains('dw-plot')).some((r) => r.offsetParent !== null)"""))

            print('  -- close and reopen: the choice is remembered --')
            page.evaluate("() => document.getElementById('dw-col-menu')")
            page.mouse.click(5, 5)          # outside -> the popup closes
            settle(page, "() => !document.getElementById('dw-col-menu')")
            page.click('#dw-cols')
            settle(page, "() => !!document.getElementById('dw-col-menu')")
            re_checked = page.evaluate("""() => {
              const l = [...document.querySelectorAll('#dw-col-menu .dw-col-item')]
                .find((x) => x.textContent.includes('Indicator'));
              return l.querySelector('input').checked;
            }""")
            check('the Indicators box is still unticked', re_checked is False, re_checked)

            print('  -- reload the page: it survives a restart --')
            page.reload()
            page.wait_for_selector('#login-screen', timeout=15000)
            page.click('#card-demo')
            page.click('#login-connect')
            page.wait_for_selector('#app:not(.hidden)', timeout=25000)
            settle(page, "() => window.__app && window.__app.App.panes.length && window.__app.App.panes[0].bars.length > 100", 60000)
            page.evaluate("() => window.__app.RightPanel.showTab('datawindow')")
            settle(page, "() => !!document.querySelector('#dw-rows .dw-row')")
            stored = page.evaluate("() => localStorage.getItem('mt5_dw_columns')")
            check('the choice was written to storage', stored is not None and 'Indicators' in stored, stored)

            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'P2-02 columns (live): {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('P2-02 columns (live): all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
