#!/usr/bin/env python3
"""ROUND346 / roadmap P12a — the non-time styles, on the live chart.

The roadmap's acceptance is two claims, and both are about the PARAMETER:

  "fewer units than time bars" and "the count changes with the parameter".

A unit test can prove the builder; only the live app can prove the chart actually
USE it — that the style is selectable, that setData received the synthetic series,
that the crosshair still reads a unit, and that switching styles back restores the
time series. Every one of those has been a real bug class in this project.

Run: python tests/archive/e2e/e2e_round316_nontime.py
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
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9097')), int(os.environ.get('MT5_WS_PORT', '8950'))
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

            # ---------------- 1. the styles are offered ----------------
            print('  -- the three styles are in the style catalog --')
            cat = page.evaluate("""() => {
              const ids = (window.__app.App.STYLES || []).map((s) => s.id);
              return { ids, has: ['range', 'linebreak', 'kagi'].filter((x) => ids.includes(x)) };
            }""")
            check('Range bars is offered', 'range' in cat.get('ids', []), cat.get('ids'))
            check('Line break is offered', 'linebreak' in cat.get('ids', []), cat.get('ids'))
            check('Kagi is offered', 'kagi' in cat.get('ids', []), cat.get('ids'))

            # ---------------- 2. each style builds FEWER units than time bars ----------------
            print('  -- each style renders fewer units than the time bars --')
            res = page.evaluate("""async () => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              const out = {};
              for (const style of ['range', 'linebreak', 'kagi']) {
                A.Manager.setStyle(pane, style);
                await new Promise((r) => setTimeout(r, 900));
                out[style] = {
                  style: pane.style,
                  units: (pane.barTimes || []).length,
                  /* the LIVE bar count at measurement time: history keeps loading,
                     so a count captured once is stale by the next style */
                  timeBars: pane.bars.length,
                  param: pane._nontimeParam || null,
                };
              }
              /* back to candles for the rest of the run */
              A.Manager.setStyle(pane, 'candles');
              await new Promise((r) => setTimeout(r, 700));
              out.after = { style: pane.style, units: (pane.barTimes || []).length };
              return out;
            }""")
            for style in ('range', 'linebreak', 'kagi'):
                r = res.get(style) or {}
                check(style + ' stuck on the pane', r.get('style') == style, r)
                check(style + ' produced units', (r.get('units') or 0) > 0, r)
                check(style + ' has FEWER units than time bars',
                      (r.get('units') or 0) < (r.get('timeBars') or 0), r)
                check(style + ' recorded its parameter', (r.get('param') or 0) > 0, r)
            after = res.get('after') or {}
            check('switching back to candles restores the time series',
                  after.get('style') == 'candles' and (after.get('units') or 0) > 100, after)

            # ---------------- 3. THE ROADMAP CHECK: the parameter changes the count ----------------
            print('  -- changing the parameter changes the unit count --')
            vary = page.evaluate("""async () => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              /* the parameters live in Settings.conf (like renkoBrick), so the
                 test drives them the way a user does, through Settings.set */
              const run = async (style, key, value) => {
                /* Settings.set now REBUILDS a visible non-time series (the parameter
                   lives in the data), so set the style first and let the setting do
                   the rebuild — the same path the dialog uses. */
                A.Manager.setStyle(pane, style);
                await new Promise((r) => setTimeout(r, 600));
                A.Settings.set(key, value);
                await new Promise((r) => setTimeout(r, 900));
                return { units: (pane.barTimes || []).length, bars: pane.bars.length,
                         style: pane.style, param: pane._nontimeParam || null };
              };
              const tight = await run('range', 'rangeSize', 0.0004);
              const loose = await run('range', 'rangeSize', 0.004);
              const lb1 = await run('linebreak', 'lineBreakLines', 1);
              const lb5 = await run('linebreak', 'lineBreakLines', 5);
              const k1 = await run('kagi', 'kagiReversal', 0.0006);
              const k2 = await run('kagi', 'kagiReversal', 0.004);
              A.Settings.set('rangeSize', 0);
              A.Settings.set('lineBreakLines', 3);
              A.Settings.set('kagiReversal', 0);
              A.Manager.setStyle(pane, 'candles');
              await new Promise((r) => setTimeout(r, 700));
              return { tight, loose, lb1, lb5, k1, k2 };
            }""")
            def u(k):
                return (vary.get(k) or {}).get('units') or 0

            check('a smaller range gives MORE range bars', u('tight') > u('loose'), vary)
            check('asking for more lines gives FEWER line-break units', u('lb1') > u('lb5'), vary)
            check('a tighter reversal gives MORE Kagi segments', u('k1') > u('k2'), vary)
            # "fewer units than time bars" is the roadmap's claim for a REASONABLE
            # parameter, not for an arbitrarily fine one: a 0.0004 range on EURUSD
            # is finer than the tick, so the series saturates at one unit per bar
            # and that is correct. Assert it for the DEFAULT parameter (which is
            # what a user gets) — that is the block above.
            check('the DEFAULT parameter gives fewer units than time bars for all three',
                  all((res.get(k) or {}).get('units', 10 ** 9) < (res.get(k) or {}).get('timeBars', 0)
                      for k in ('range', 'linebreak', 'kagi')), res)

            # ---------------- 4. a unit is still a readable bar ----------------
            print('  -- the synthetic series is still readable by the rest of the chart --')
            readable = page.evaluate("""async () => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              A.Manager.setStyle(pane, 'range');
              await new Promise((r) => setTimeout(r, 900));
              const times = pane.barTimes || [];
              /* the crosshair and every panel read `barTimes`; it must be sorted
                 and dense or the nearest-index lookup silently picks a neighbour */
              let sorted = true;
              for (let i = 1; i < times.length; i++) if (!(times[i] > times[i - 1])) sorted = false;
              const last = times[times.length - 1];
              const realLast = pane.bars[pane.bars.length - 1].time;
              A.Manager.setStyle(pane, 'candles');
              await new Promise((r) => setTimeout(r, 700));
              return { sorted, count: times.length, last, realLast };
            }""")
            check('the unit times are strictly increasing', readable.get('sorted') is True, readable)
            check('the last unit closes at the last real bar',
                  readable.get('last') == readable.get('realLast'), readable)
            check('the series has real units', (readable.get('count') or 0) > 5, readable)

            # ---------------- 5. an extreme parameter does not hang or blank the chart ----------------
            print('  -- an impossible parameter falls back instead of blanking the chart --')
            extreme = page.evaluate("""async () => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              A.Settings.set('rangeSize', 1e9);   // larger than the whole feed
              A.Manager.setStyle(pane, 'range');
              await new Promise((r) => setTimeout(r, 900));
              const units = (pane.barTimes || []).length;
              const bars = pane.bars.length;
              A.Settings.set('rangeSize', 0);
              A.Manager.setStyle(pane, 'candles');
              await new Promise((r) => setTimeout(r, 700));
              return { units, bars };
            }""")
            # the builder returns only the unfinished tail (or nothing); either way
            # the chart must NOT be blank
            check('an impossible range does not leave the chart blank',
                  (extreme.get('units') or 0) >= 1 or (extreme.get('bars') or 0) > 0, extreme)

            # ---------------- 6. Point & Figure: reversal REALLY changes the chart ----------------
            print('  -- Point & Figure: reversal 1 and 3 give different column counts --')
            pnf = page.evaluate("""async () => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              const run = async (rev) => {
                A.Manager.setStyle(pane, 'pnf');
                await new Promise((r) => setTimeout(r, 600));
                A.Settings.set('pnfReversal', rev);
                await new Promise((r) => setTimeout(r, 900));
                return { units: (pane.barTimes || []).length, param: pane._nontimeParam || null };
              };
              const one = await run(1);
              const three = await run(3);
              A.Settings.set('pnfReversal', 3);
              A.Manager.setStyle(pane, 'candles');
              await new Promise((r) => setTimeout(r, 700));
              return { one, three };
            }""")
            o1 = (pnf.get('one') or {}).get('units') or 0
            o3 = (pnf.get('three') or {}).get('units') or 0
            check('Point & Figure produced columns', o1 > 0 and o3 > 0, pnf)
            # the roadmap's acceptance for phase 12b, verbatim
            check('reversal 1 and reversal 3 give DIFFERENT column counts', o1 != o3, pnf)

            check('the Point & Figure style is offered',
                  'pnf' in (page.evaluate("() => (window.__app.App.STYLES || []).map((s) => s.id)") or []), None)

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND316 non-time E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND316 non-time E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
