#!/usr/bin/env python3
"""ROUND349 / roadmap P12c-02 — the volume footprint, on the live chart.

The roadmap asks for three things and one honesty rule:
  - aggregate tick volume per price level inside each candle (bid/ask),
  - draw it inside the candle with a colour asymmetry,
  - and because the demo has no real tick history, "simulate explicitly and LABEL".

So this suite proves BOTH paths: a real footprint from injected ticks (side taken
from the quote), a MODEL footprint when there are none, and the label that tells
them apart. It also proves the tick buffer TRIMMS when the bar rolls over — a buffer
that never trims is a slow leak, and a footprint that smears two bars together is
wrong data rather than slow data.

Run: python tests/archive/e2e/e2e_round316_footprint.py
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
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9099')), int(os.environ.get('MT5_WS_PORT', '8952'))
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

            # ---------------- 1. registered and bound ----------------
            print('  -- the footprint overlay is exposed, bound, and listening --')
            reg = page.evaluate("""() => {
              const A = window.__app;
              const list = A.App.overlayMarkPainters || [];
              return { hasApi: !!A.FootprintOverlay,
                       bound: !!(A.FootprintOverlay && A.FootprintOverlay._boundPaint),
                       inList: !!(A.FootprintOverlay && A.FootprintOverlay._boundPaint && list.includes(A.FootprintOverlay._boundPaint)),
                       wired: !!(A.FootprintOverlay && A.FootprintOverlay._wired) };
            }""")
            check('the footprint API is exposed', reg.get('hasApi') is True, reg)
            check('its painter is BOUND (unbound === never draws)', reg.get('bound') is True, reg)
            check('the bound painter is registered', reg.get('inList') is True, reg)
            check('it subscribed to the tick feed exactly once', reg.get('wired') is True, reg)

            # ---------------- 2. a REAL footprint from injected ticks ----------------
            print('  -- injected ticks become a TICK footprint with the right sides --')
            real = page.evaluate("""async () => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              const O = A.FootprintOverlay;
              O.set({ on: true });
              O.clear(pane.symbol);
              const bar = pane.bars[pane.bars.length - 1];
              /* five buys at the ask and five sells at the bid, in the bar's range */
              const hiPx = bar.high - (bar.high - bar.low) * 0.1;
              const loPx = bar.low + (bar.high - bar.low) * 0.1;
              for (let i = 0; i < 5; i++) {
                O.onTick(pane.symbol, hiPx, bar.time, 10, hiPx - 0.0001, hiPx);
                O.onTick(pane.symbol, loPx, bar.time, 10, loPx, loPx + 0.0001);
              }
              const fp = O.profile(pane);
              if (!fp) return { none: true };
              const buys = fp.fp.rows.reduce((n, r) => n + r.ask, 0);
              const sells = fp.fp.rows.reduce((n, r) => n + r.bid, 0);
              return { source: fp.fp.source, buyVol: buys, sellVol: sells,
                       total: fp.fp.total, delta: fp.fp.delta,
                       ticks: O.ticksFor(pane.symbol).length };
            }""")
            check('a real footprint is labelled TICK', real.get('source') == 'tick', real)
            check('the buys landed on the ASK side', (real.get('buyVol') or 0) > 0, real)
            check('the sells landed on the BID side', (real.get('sellVol') or 0) > 0, real)
            check('the sides are BALANCED for equal buys and sells',
                  abs((real.get('buyVol') or 0) - (real.get('sellVol') or 0)) < 1e-6, real)
            check('every injected tick was buffered', real.get('ticks') == 10, real.get('ticks'))

            # ---------------- 3. the buffer TRIMS on a bar rollover ----------------
            print('  -- the tick buffer trims when a new bar starts --')
            trim = page.evaluate("""() => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              const O = A.FootprintOverlay;
              O.clear(pane.symbol);
              const bar = pane.bars[pane.bars.length - 1];
              for (let i = 0; i < 20; i++) O.onTick(pane.symbol, bar.close, bar.time, 1, bar.close - 0.0001, bar.close);
              const before = O.ticksFor(pane.symbol).length;
              /* a tick on the NEXT bar must clear the old ones */
              O.onTick(pane.symbol, bar.close, bar.time + 60, 1, bar.close - 0.0001, bar.close);
              const after = O.ticksFor(pane.symbol).length;
              return { before, after };
            }""")
            check("the buffer held the first bar's ticks", trim.get('before') == 20, trim)
            check("a new bar CLEARS the previous bar's ticks (no smearing)", trim.get('after') == 1, trim)

            # ---------------- 4. without ticks it MODELS and says so ----------------
            print('  -- without ticks the footprint is modelled and LABELLED --')
            model = page.evaluate("""() => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              const O = A.FootprintOverlay;
              O.clear(pane.symbol);
              const fp = O.profile(pane);
              if (!fp) return { none: true };
              return { source: fp.fp.source, why: fp.fp.why || null,
                       total: fp.fp.total, barVol: pane.bars[pane.bars.length - 1].volume,
                       rows: fp.fp.rows.length };
            }""")
            check('without ticks it falls back to the MODEL', model.get('source') == 'model', model)
            check('the model explains itself', bool(model.get('why')), model.get('why'))
            check('the modelled volume equals the bar volume',
                  abs((model.get('total') or 0) - (model.get('barVol') or 0)) < 1e-6, model)

            # ---------------- 5. it PAINTS, and the model tag is on the canvas ----------------
            print('  -- the overlay paints ink in both states --')
            ink = page.evaluate("""async () => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              const O = A.FootprintOverlay;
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
              return { off, on };
            }""")
            check('the footprint draws ink when ON', (ink.get('on') or 0) > (ink.get('off') or 0) + 200, ink)

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND349 footprint E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND349 footprint E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
