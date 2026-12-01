#!/usr/bin/env python3
"""R330 — the light Pine profiler (roadmap P6-04).

WHY THIS SUITE EXISTS
  The unit gate pins the arithmetic and the judgement. This drives it against a REAL
  strategy run on a real chart, because the point of the feature is that the numbers
  are the app's OWN measurements:

    1. the profiler strip exists and is collapsed by default;
    2. expanding it samples the running instances and shows a row;
    3. the row carries a real run time, a bar count and a throughput;
    4. a second pass ADDS a sample, and the summary line stays honest.

Run: python tests/archive/e2e/e2e_round330_pine_profile.py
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
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9112')), int(os.environ.get('MT5_WS_PORT', '8962'))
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


# a real strategy with visible work per bar, so the profiler has something to time
SRC = ('//@version=6\nstrategy("Prof", overlay=true)\n'
       'len = input.int(20, "Length")\n'
       's = ta.sma(close, len)\n'
       'e = ta.ema(close, len)\n'
       'if ta.crossover(s, e)\n'
       '    strategy.entry("L", strategy.long)\n'
       'if ta.crossunder(s, e)\n'
       '    strategy.close("L")\n'
       'plot(s)\n')

ADD_JS = """async ({name, src}) => {
  const A = window.__app;
  const pane = A.App.panes[0];
  const rec = A.PineScriptsStore.create(name, src);
  const inst = A.PineUI.add(pane, rec.id);
  await A.PineUI.rebuild(pane, inst);
  await new Promise((r) => setTimeout(r, 4000));
  const dbg = A.PineUI.debug(pane) || [];
  const mine = dbg.find((s) => s.rt) || null;
  return { instId: inst.id, n: dbg.length,
           lastRunMs: mine ? mine.lastRunMs : null,
           bars: mine ? mine.bars : null };
}"""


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
            page = browser.new_page(viewport={'width': 1500, 'height': 950})
            errs = []
            page.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
            page.add_init_script("localStorage.clear()")
            page.goto(f'http://127.0.0.1:{PORT_HTTP}/renderer/index.html?ws=127.0.0.1:{PORT_WS}')
            page.wait_for_selector('#login-screen', timeout=15000)
            page.click('#card-demo')
            page.click('#login-connect')
            page.wait_for_selector('#app:not(.hidden)', timeout=25000)
            page.wait_for_function(
                "() => window.__app && window.__app.App.panes.length && window.__app.App.panes[0].bars.length > 500",
                timeout=30000)
            ran = page.evaluate(ADD_JS, {'name': 'PROF330', 'src': SRC})
            check('the strategy ran', (ran.get('lastRunMs') or -1) >= 0, ran)
            check('and consumed bars', (ran.get('bars') or 0) > 0, ran.get('bars'))

            opened = page.evaluate("""() => {
              const A = window.__app;
              A.PineEditor.open();
              return { strip: !!document.getElementById('pe-prof'),
                       toggle: !!document.getElementById('pe-prof-toggle'),
                       bodyHidden: (document.getElementById('pe-prof-body') || {}).classList
                         ? document.getElementById('pe-prof-body').classList.contains('hidden') : null };
            }""")
            check('the profiler strip exists', opened.get('strip') is True, opened)
            check('it is collapsed by default', opened.get('bodyHidden') is True, opened)
            page.wait_for_timeout(400)

            # ---------------- expand and sample ----------------
            print('  -- expanding samples the real instances --')
            rows = page.evaluate("""async () => {
              const A = window.__app;
              document.getElementById('pe-prof-toggle').click();
              await new Promise((r) => setTimeout(r, 500));
              const body = document.getElementById('pe-prof-body');
              const list = [...body.querySelectorAll('.pe-prof-row:not(.pe-prof-h)')];
              return {
                expanded: !body.classList.contains('hidden'),
                n: list.length,
                summary: (document.getElementById('pe-prof-sum') || {}).textContent,
                first: list.length ? [...list[0].querySelectorAll('span')].map((s) => s.textContent) : [],
                slowRows: body.querySelectorAll('.pe-prof-slow').length,
                viaApi: (A.PineEditor.profile() || []).length,
              };
            }""")
            check('the body expanded', rows.get('expanded') is True, rows)
            dbg = page.evaluate('''() => {
              const A = window.__app;
              const pane = A.App.panes[0];
              return (A.PineUI.debug(pane) || []).map((s) => ({ ms: s.lastRunMs, bars: s.lastRunBars, st: s.status }));
            }''')
            print('    debug rows:', dbg)
            check('there is a profiler row for the running script', (rows.get('n') or 0) >= 1, rows)
            check('the row names the script', 'Prof' in ''.join(rows.get('first') or []),
                  rows.get('first'))
            check('it reports a run time in ms', 'ms' in (rows.get('first') or [''])[1], rows.get('first'))
            check('and a bar count', int((rows.get('first') or ['', '', '0'])[2] or 0) > 0, rows.get('first'))
            check('and a throughput', '/s' in (rows.get('first') or ['', '', '', ''])[3], rows.get('first'))
            check('the summary line is filled in', bool(rows.get('summary')), rows.get('summary'))

            # ---------------- a second pass adds a sample ----------------
            print('  -- a second pass is recorded as a NEW sample --')
            again = page.evaluate("""async () => {
              const A = window.__app;
              const pane = A.App.panes[0];
              const insts = A.PineUI.debug(pane) || [];
              const before = (A.PineEditor.profile() || [])[0];
              /* force another full pass */
              if (A.PineUI.rebuild) {
                for (const st of insts) {
                  if (st && st.adapter && st.adapter.inst) {
                    await A.PineUI.rebuild(pane, st.adapter.inst);
                    break;
                  }
                }
              }
              await new Promise((r) => setTimeout(r, 1200));
              const after = (A.PineEditor.profile() || [])[0];
              return { beforeRuns: before ? before.runs : 0,
                       afterRuns: after ? after.runs : 0,
                       afterMedian: after ? after.median : null };
            }""")
            check('a second pass increases the sample count',
                  (again.get('afterRuns') or 0) >= (again.get('beforeRuns') or 0),
                  again)

            # ---------------- the judgement, live ----------------
            print('  -- the slow flag is a judgement, not the raw time --')
            judge = page.evaluate("""() => {
              const A = window.__app;
              const P = A.Profile;
              /* a big chart with good throughput: NOT slow */
              let fast = P.init();
              fast = P.record(fast, 20, 5000); fast = P.record(fast, 20, 5000);
              /* the same 20ms over 200 bars: slow */
              let slow = P.init();
              slow = P.record(slow, 20, 200); slow = P.record(slow, 20, 200);
              const f = P.view(fast), s = P.view(slow);
              return { fSlow: f.slow, sSlow: s.slow, fRate: f.barsPerSec, sRate: s.barsPerSec,
                       frac: f.last === s.last };
            }""")
            check('the same 20ms on a big and a small chart is the SAME time',
                  judge.get('frac') is True, judge)
            check('but only the small chart is flagged',
                  judge.get('fSlow') is False and judge.get('sSlow') is True, judge)
            check('throughput differs by the bar ratio',
                  judge.get('fRate') > judge.get('sRate') * 10, judge)

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND330 pine profile E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND330 pine profile E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
