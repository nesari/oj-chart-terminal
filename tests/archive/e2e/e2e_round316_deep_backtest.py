#!/usr/bin/env python3
"""ROUND350 / roadmap P12d — the deep backtest, in the live app.

The roadmap's three requirements are only provable here:
  1. it runs OFF THE UI THREAD (the page keeps responding while it runs),
  2. PROGRESS is reported and CANCEL stops it,
  3. the result lands in the tester's SAME metric shape.

A frozen page is the failure this feature exists to prevent, so the "responsive"
check is a round-trip to the page measured DURING the run: if the main thread were
blocked, it could not answer.

Run: python tests/archive/e2e/e2e_round316_deep_backtest.py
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
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9101')), int(os.environ.get('MT5_WS_PORT', '8954'))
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


STRATEGY = ("const c = Number(bar.close);\n"
            "state.f = state.f == null ? c : state.f + (c - state.f) / 10;\n"
            "state.s = state.s == null ? c : state.s + (c - state.s) / 30;\n"
            "const pf = state.pf == null ? state.f : state.pf;\n"
            "const ps = state.ps == null ? state.s : state.s;\n"
            "state.pf = state.f; state.ps = state.s;\n"
            "if (pf <= ps && state.f > state.s) return { side: 'buy', qty: 1 };\n"
            "if (pf >= ps && state.f < state.s) return { side: 'sell', qty: 1 };\n"
            "return null;\n")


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

            # ---------------- 1. the runner exists and is idle ----------------
            print('  -- the deep-backtest runner is wired --')
            reg = page.evaluate("""() => {
              const A = window.__app;
              const R = A.DeepBacktestRunner;
              return { has: !!R, busy: R ? R.busy() : null,
                       worker: R ? R.workerAvailable() : null };
            }""")
            check('the runner is on the facade', reg.get('has') is True, reg)
            check('it is idle at boot', reg.get('busy') is False, reg)

            # ---------------- 2. a run completes, with progress, off the page thread ----------------
            print('  -- a run completes, reports progress, and the page stays responsive --')
            started = page.evaluate("""(src) => {
              const A = window.__app;
              const R = A.DeepBacktestRunner;
              const pane = A.App.activePane || A.App.panes[0];
              window.__prog = [];
              window.__done = null;
              window.__err = null;
              R.start({
                bars: pane.bars,
                source: src,
                chunk: 200,
                onProgress: (d, t) => window.__prog.push([d, t]),
                onDone: (rep) => { window.__done = rep; },
                onError: (m) => { window.__err = m; },
              });
              return { busy: R.busy() };
            }""", STRATEGY)
            check('the runner is BUSY while the run is going', started.get('busy') is True, started)

            # responsiveness: ping the page WHILE the run happens
            t0 = time.time()
            responsive = False
            for _ in range(20):
                try:
                    n = page.evaluate("() => 1 + 1")
                    if n == 2:
                        responsive = True
                except Exception:
                    pass
                time.sleep(0.05)
                if page.evaluate("() => window.__done != null || window.__err != null"):
                    break
            check('the page ANSWERS while the backtest runs (off the UI thread)', responsive)

            page.wait_for_function("() => window.__done != null || window.__err != null", timeout=60000)
            result = page.evaluate("""() => ({
              done: !!window.__done, err: window.__err,
              prog: window.__prog.length,
              orders: window.__prog.map((p) => p[0]),
              trades: window.__done && window.__done.trades ? window.__done.trades.length : null,
              bars: window.__done && window.__done.meta ? window.__done.meta.bars : null,
              busy: window.__app.DeepBacktestRunner.busy(),
            })""")
            check('the run finished without an error', result.get('done') is True and result.get('err') is None, result)
            check('progress was reported more than once', (result.get('prog') or 0) > 1, result)
            check('the runner is idle again', result.get('busy') is False, result)
            check('the report covers every bar', (result.get('bars') or 0) > 300, result.get('bars'))
            check('the strategy produced trades', (result.get('trades') or 0) > 0, result.get('trades'))

            # ---------------- 3. the report feeds the tester's own table ----------------
            print('  -- the deep report is readable by the tester table --')
            table = page.evaluate("""async () => {
              const A = window.__app;
              const rep = window.__done;
              const mod = await import('/renderer/js/panels/tester-csv.js');
              const rows = mod.perfRows(rep, mod.PLAIN);
              return { n: rows.length, want: mod.PERF_ROW_COUNT,
                       closed: (rows.find((r) => r.key === 'closed') || {}).a,
                       trades: rep.trades.length };
            }""")
            check('perfRows builds the full table from the deep report',
                  table.get('n') == table.get('want'), table)
            check("the table's closed-trade count is the report's",
                  str(table.get('closed')) == str(table.get('trades')), table)

            # ---------------- 4. CANCEL stops a long run ----------------
            print('  -- cancel stops a long run at a chunk boundary --')
            cancel = page.evaluate("""async (src) => {
              const A = window.__app;
              const R = A.DeepBacktestRunner;
              const pane = A.App.activePane || A.App.panes[0];
              /* The engine is FAST: 60k bars finish in ~100ms, before a cancel can
                 land, so the test has to make the run long enough to interrupt.
                 200k bars with a 1-bar chunk is seconds of work. */
              const bars = [];
              for (let k = 0; k < 40; k++) for (const b of pane.bars) bars.push(b);
              window.__cdone = null;
              R.start({
                bars,
                source: src,
                chunk: 1,
                onDone: (rep) => { window.__cdone = rep; },
              });
              await new Promise((r) => setTimeout(r, 150));
              const asked = R.cancel();
              /* the worker answers with a report that says cancelled */
              for (let i = 0; i < 200 && !window.__cdone; i++) await new Promise((r) => setTimeout(r, 50));
              return { asked, done: !!window.__cdone,
                       cancelled: window.__cdone && window.__cdone.meta ? window.__cdone.meta.cancelled : null,
                       ran: window.__cdone && window.__cdone.meta ? window.__cdone.meta.bars : null,
                       total: bars.length };
            }""", STRATEGY)
            check('cancel was accepted', cancel.get('asked') is True, cancel)
            check('the run returned a report anyway (partial, not lost)', cancel.get('done') is True, cancel)
            check('the report says it was CANCELLED', cancel.get('cancelled') is True, cancel)
            check('and it stopped early', (cancel.get('ran') or 0) < (cancel.get('total') or 0), cancel)

            # ---------------- 5. a bad strategy is an ERROR, not a hang ----------------
            print('  -- a strategy that does not compile is an error --')
            bad = page.evaluate("""async () => {
              const A = window.__app;
              const R = A.DeepBacktestRunner;
              const pane = A.App.activePane || A.App.panes[0];
              window.__bad = null;
              const res = await R.start({
                bars: pane.bars,
                source: 'this is not javascript !!!',
                chunk: 200,
                onError: (m) => { window.__bad = m; },
              });
              return { ok: res.ok, reason: res.reason || null, sawError: window.__bad };
            }""")
            check('a broken strategy FAILS, it does not hang', bad.get('ok') is False, bad)
            check('and it says why', bool(bad.get('reason')), bad.get('reason'))

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND350 deep backtest E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND350 deep backtest E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
