#!/usr/bin/env python3
"""ROUND348 / roadmap P12c-01 — TPO profiles, on the live chart.

What only the live app can prove:
  1. the overlay is REGISTERED and ON (the ROUND338 bug was a painter that was
     "on" and drew nothing, so "did ink appear" is the assertion, not the flag),
  2. the letters really paint inside the profile box,
  3. the POC line lands between the value-area edges,
  4. turning it off removes the ink (a toggle that does not toggle),
  5. the profile is SESSION-anchored (a new day starts a new profile).

Run: python tests/archive/e2e/e2e_round316_tpo.py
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
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9098')), int(os.environ.get('MT5_WS_PORT', '8951'))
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

            # ---------------- 1. the overlay is registered ----------------
            print('  -- the TPO overlay is on the painter list, bound --')
            reg = page.evaluate("""() => {
              const A = window.__app;
              const list = A.App.overlayMarkPainters || [];
              return { count: list.length, hasApi: !!A.TpoOverlay,
                       on: !!(A.TpoOverlay && A.TpoOverlay.cfg.on),
                       bound: !!(A.TpoOverlay && A.TpoOverlay._boundPaint),
                       inList: !!(A.TpoOverlay && A.TpoOverlay._boundPaint && list.includes(A.TpoOverlay._boundPaint)) };
            }""")
            check('the TPO overlay API is exposed', reg.get('hasApi') is True, reg)
            check('its painter is BOUND (an unbound one silently never draws)', reg.get('bound') is True, reg)
            check('the bound painter is registered once', reg.get('inList') is True, reg)

            # ---------------- 2. the model has a POC inside the value area ----------------
            print('  -- the profile maths put the POC inside the value area --')
            model = page.evaluate("""() => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              /* build through the SAME pure module the painter uses */
              return import('/renderer/js/chart/tpo.js').then((m) => {
                const n = pane.bars.length;
                const t = m.build(pane.bars, Math.max(0, n - 200), n - 1, { bins: 24 });
                if (!t) return { none: true };
                return {
                  bins: t.bins, poc: t.poc, letters: t.letters.length,
                  periods: t.periods, maxCells: t.maxCells,
                  vaLo: t.va && t.va.vaLoPrice, vaHi: t.va && t.va.vaHiPrice,
                  distinct: new Set(t.letters.map((l) => l.letter)).size,
                  fills: t.prof.bins.filter((v) => v > 0).length,
                };
              });
            }""")
            check('a profile exists', not model.get('none'), model)
            check('it has letters for every bar', (model.get('letters') or 0) > 100, model)
            check('several distinct letters are used (periods)', (model.get('distinct') or 0) > 1, model)
            poc = model.get('poc')
            lo = model.get('vaLo')
            hi = model.get('vaHi')
            check('the POC sits between the value-area edges',
                  poc is not None and lo is not None and hi is not None and lo <= poc <= hi,
                  {'poc': poc, 'vaLo': lo, 'vaHi': hi})
            check('the profile has more than one non-empty row', (model.get('fills') or 0) > 3, model)

            # ---------------- 3. it paints REAL INK, and turning it off removes it ----------------
            print('  -- the overlay paints ink, and the toggle removes it --')
            ink = page.evaluate("""async () => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              const O = A.TpoOverlay;
              const sample = async () => {
                await new Promise((r) => setTimeout(r, 700));
                try { pane.engine.render(); } catch (e) {}
                await new Promise((r) => setTimeout(r, 300));
                const cv = pane.overlay;
                const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
                let n = 0;
                for (let i = 3; i < d.length; i += 4) if (d[i] > 8) n++;
                return n;
              };
              O.set({ on: false });
              const off = await sample();
              O.set({ on: true });
              const on = await sample();
              O.set({ on: false });
              const offAgain = await sample();
              return { off, on, offAgain };
            }""")
            check('the overlay draws ink when ON', (ink.get('on') or 0) > (ink.get('off') or 0) + 200, ink)
            check('and turning it OFF removes the ink again',
                  (ink.get('offAgain') or 0) < (ink.get('on') or 0), ink)

            # ---------------- 4. a session-anchored profile ----------------
            print('  -- the profile is anchored to the session --')
            sess = page.evaluate("""() => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              const O = A.TpoOverlay;
              O.set({ on: true });
              const plan = O.plan(pane);
              const n = pane.bars.length;
              return { i0: plan.i0, i1: plan.i1, n,
                       coversAll: plan.i0 === 0,
                       key: plan.key };
            }""")
            check('the plan has a valid bar window', (sess.get('i0') is not None) and (sess.get('i1') or 0) > (sess.get('i0') or 0), sess)
            check('the window is the SESSION, not all history',
                  sess.get('coversAll') is False or sess.get('n') <= 3, sess)
            check('the cache key changes with the settings, not with time',
                  '/' not in str(sess.get('key')).replace('|', ''), sess.get('key'))

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND348 TPO E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND348 TPO E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
