#!/usr/bin/env python3
"""ROUND351 / roadmap P13-01 — the panel profiler, in the live Diagnostics panel.

The profiler's value is decided by three things this suite checks:
  1. it is OFF until asked (an always-on profiler taxes every render),
  2. starting it makes a REAL panel appear in the table with real numbers,
  3. the numbers are plausible (a panel that renders reports renders, and a
     deliberately slow render reports as slow).

Run: python tests/archive/e2e/e2e_round316_profiler.py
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
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9102')), int(os.environ.get('MT5_WS_PORT', '8955'))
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
            page.wait_for_timeout(1200)

            # ---------------- 1. the panel exists and the profiler is OFF ----------------
            print('  -- the Diagnostics panel shows the profiler, and it starts OFF --')
            page.evaluate("() => window.__app.RightPanel.showTab('diagnostics')")
            page.wait_for_timeout(500)
            ui = page.evaluate("""() => {
              const A = window.__app;
              return { hasWrap: !!document.getElementById('dg-perf-wrap'),
                       hasToggle: !!document.getElementById('dg-perf-toggle'),
                       on: A.Profiler.on(),
                       panels: A.Profiler.all().length };
            }""")
            check('the profiler block is in Diagnostics', ui.get('hasWrap') is True and ui.get('hasToggle') is True, ui)
            check('it starts OFF', ui.get('on') is False, ui)
            check('and has recorded nothing', ui.get('panels') == 0, ui)

            # ---------------- 2. start it and get REAL panel numbers ----------------
            print('  -- starting it measures a real panel --')
            page.click('#dg-perf-toggle')
            page.wait_for_timeout(400)
            started = page.evaluate("""() => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              /* render the data window a few times: a real panel doing real work */
              for (let i = 0; i < 8; i++) A.DataWindow.update(pane, pane.bars[pane.bars.length - 1], undefined);
              return { on: A.Profiler.on(), all: A.Profiler.all() };
            }""")
            check('clicking Start turns it ON', started.get('on') is True, started)
            allp = started.get('all') or []
            ok_panels = [p for p in allp if p.get('renders', 0) > 0]
            check('a real panel is measured', len(ok_panels) >= 1, allp)
            dw = next((p for p in allp if p.get('name') == 'Data Window'), None)
            check('the Data Window is one of them', dw is not None, [p.get('name') for p in allp])
            check('it reports a POSITIVE render count', (dw or {}).get('renders', 0) > 0, dw)
            check('with a finite last time', (dw or {}).get('lastMs') is not None
                  and (dw or {}).get('lastMs') >= 0, dw)

            # ---------------- 3. the table on screen shows it ----------------
            print('  -- the on-screen table shows the measured panel --')
            page.wait_for_timeout(1200)
            rows = page.evaluate("""() => [...document.querySelectorAll('#dg-perf .dg-perf-row')]
                .map((r) => ({ name: (r.querySelector('.dg-perf-name') || {}).textContent,
                                n: (r.querySelector('.dg-perf-n') || {}).textContent,
                                ms: (r.querySelector('.dg-perf-ms') || {}).textContent }))""")
            check('the table has at least one row', len(rows) >= 1, rows)
            check('the Data Window row is on screen', any(r.get('name') == 'Data Window' for r in rows), rows)
            check('its render count is a number', all(str(r.get('n', '')).isdigit() for r in rows if r.get('name')), rows)

            # ---------------- 4. a SLOW render is reported as slow ----------------
            print('  -- a deliberately slow render shows up as slow --')
            slow = page.evaluate("""() => {
              const A = window.__app;
              const before = A.Profiler.panel('Synthetic Slow');
              A.Profiler.measure('Synthetic Slow', () => {
                const t0 = Date.now();
                while (Date.now() - t0 < 25) { /* burn 25ms */ }
              });
              const p = A.Profiler.panel('Synthetic Slow');
              const s = A.Profiler.summary();
              return { ms: p && p.lastMs, slowest: s.slowest && s.slowest.name, over16: s.over16 };
            }""")
            check('a 25ms render records at least 20ms', (slow.get('ms') or 0) >= 20, slow)
            check('and it becomes the slowest panel', slow.get('slowest') == 'Synthetic Slow', slow)
            check('and counts as OVER a frame', (slow.get('over16') or 0) >= 1, slow)

            # ---------------- 5. stop is a real stop ----------------
            print('  -- Stop stops recording --')
            page.click('#dg-perf-toggle')
            page.wait_for_timeout(300)
            stopped = page.evaluate("""() => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              const before = (A.Profiler.panel('Data Window') || {}).renders || 0;
              for (let i = 0; i < 5; i++) A.DataWindow.update(pane, pane.bars[pane.bars.length - 1], undefined);
              const after = (A.Profiler.panel('Data Window') || {}).renders || 0;
              return { on: A.Profiler.on(), before, after };
            }""")
            check('the toggle turned it OFF', stopped.get('on') is False, stopped)
            check('and no further renders were recorded',
                  stopped.get('after') == stopped.get('before'), stopped)

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND351 profiler E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND351 profiler E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
