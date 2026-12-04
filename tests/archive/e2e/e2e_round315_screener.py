#!/usr/bin/env python3
"""ROUND345 / roadmap P11-03 — the Screener, end to end on the live app.

The roadmap's acceptance: "a screener with five demo symbols". What this proves
that the unit suite cannot:

  1. the panel is REACHABLE (a rail tab with no render is the "runnable but never
     run" bug),
  2. a scan over five symbols produces five rows with real values,
  3. the requests were SERIAL — the roadmap's constraint. A parallel engine would
     still produce five rows, so the count proves nothing on its own; this counts
     in-flight requests as the app makes them,
  4. a BROKEN symbol does not lose the table (one error row, the rest usable),
  5. clicking a row opens that symbol on the chart (the point of a screener),
  6. the table SORTS and keeps error rows at the bottom.

Run: python tests/archive/e2e/e2e_round315_screener.py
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
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9093')), int(os.environ.get('MT5_WS_PORT', '8947'))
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


# A tiny script whose LAST plot is a number the test can verify: the close minus
# its own SMA. Running it across symbols must give a DIFFERENT value per symbol
# (that is what makes a screener useful), so "all rows equal" is a failure.
SCRIPT = """//@version=6
indicator("Screener Probe", overlay = false)
plot(close - ta.sma(close, 20), "Distance", color = #2962ff)
"""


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

            # ---------------- 1. the panel is reachable ----------------
            print('  -- the Screener is a real panel, not a dead tab --')
            reach = page.evaluate("""() => {
              const btn = document.querySelector('#right-tabs .rt-btn[data-tab="screener"]');
              const tab = document.getElementById('tab-screener');
              return { btn: !!btn, tab: !!tab, api: !!(window.__app && window.__app.ScreenerPanel) };
            }""")
            check('the rail has a Screener button', reach.get('btn') is True, reach)
            check('the tab body exists', reach.get('tab') is True, reach)
            check('the panel API is on the facade', reach.get('api') is True, reach)

            page.click('#right-tabs .rt-btn[data-tab="screener"]')
            page.wait_for_timeout(400)
            body = page.evaluate("""() => {
              const b = document.getElementById('screener-body');
              return { visible: !!b && !b.closest('.rtab').classList.contains('hidden'),
                       hasRun: !!document.querySelector('#screener-body .scr-run'),
                       hasSelect: !!document.querySelector('#screener-body .scr-select') };
            }""")
            check('opening the tab renders its controls', body.get('hasRun') is True and body.get('hasSelect') is True, body)

            # ---------------- 2. a scan over five symbols ----------------
            print('  -- a scan over five symbols produces five usable rows --')
            scan = page.evaluate("""async (src) => {
              const A = window.__app;
              const P = A.ScreenerPanel;
              /* the panel reads the script from the saved store; inject the probe
                 through the API so the test does not depend on a store entry */
              P.setTf('M15');
              const D = A.ScreenerPanel;
              /* instrument the feed so the test can count in-flight requests */
              const feed = A.App.feed;
              const origBars = feed.bars.bind(feed);
              let inFlight = 0, maxInFlight = 0, calls = 0;
              /* ONLY the screener's own requests count. The chart keeps loading its
                 background history (and the watchlist streams ticks), so a GLOBAL
                 counter reports two "in flight" whenever a background load happens
                 to overlap — which is not the engine's parallelism, and made this
                 check fail on every run after the panel became reachable. Tag the
                 calls that come from the scan by the symbols it scans and the
                 count it asks for. */
              const SCAN = new Set(['EURUSD', 'GBPUSD', 'USDJPY', 'XAUUSD', 'BTCUSD']);
              feed.bars = function (symbol, tf, count, to) {
                const mine = SCAN.has(symbol) && count === 300;
                if (mine) { calls++; inFlight++; maxInFlight = Math.max(maxInFlight, inFlight); }
                const done = () => { if (mine) inFlight--; };
                return origBars(symbol, tf, count, to).then(
                  (v) => { done(); return v; },
                  (e) => { done(); throw e; });
              };
              const res = await P.run({ source: src, symbols: ['EURUSD', 'GBPUSD', 'USDJPY', 'XAUUSD', 'BTCUSD'], bars: 300 });
              feed.bars = origBars;
              return { rows: res.rows || [], ran: res.ran, failed: res.failed,
                       calls, maxInFlight };
            }""", SCRIPT)
            rows = scan.get('rows') or []
            check('five symbols produce five rows', len(rows) == 5, len(rows))
            ok_rows = [r for r in rows if r.get('status') == 'ok']
            check('the scan ran the script on every symbol', len(ok_rows) == 5, scan.get('ran'))
            check('every good row carries a numeric value',
                  all(isinstance(r.get('value'), (int, float)) for r in ok_rows), rows)
            # the whole point of a screener: different symbols give different readings
            vals = [round(float(r['value']), 8) for r in ok_rows]
            check('the readings really differ per symbol', len(set(vals)) > 1, vals)
            check('the feed was actually asked for bars', (scan.get('calls') or 0) >= 5, scan.get('calls'))

            # ---------------- 3. the requests were SERIAL ----------------
            print('  -- requests are serial (one WebSocket, as the roadmap requires) --')
            check('at no point were two requests in flight', scan.get('maxInFlight') == 1, scan.get('maxInFlight'))

            # ---------------- 4. one broken symbol does not lose the table ----------------
            print('  -- a symbol that returns nothing becomes an ERROR row --')
            broken = page.evaluate("""async (src) => {
              const A = window.__app;
              const P = A.ScreenerPanel;
              const feed = A.App.feed;
              const origBars = feed.bars.bind(feed);
              feed.bars = function (symbol, tf, count, to) {
                if (symbol === 'NOPE') return Promise.resolve({ bars: [] });
                return origBars(symbol, tf, count, to);
              };
              const res = await P.run({ source: src, symbols: ['EURUSD', 'NOPE', 'GBPUSD'], bars: 200 });
              feed.bars = origBars;
              return { rows: res.rows || [], ran: res.ran, failed: res.failed };
            }""", SCRIPT)
            brows = broken.get('rows') or []
            check('all three symbols still get a row', len(brows) == 3, len(brows))
            check('the empty symbol is an error', broken.get('failed') == 1, broken)
            bad = [r for r in brows if r.get('symbol') == 'NOPE']
            check('the error row says WHY', bool(bad and bad[0].get('error')), bad)
            check('the symbols AFTER the failure still ran', broken.get('ran') == 2, broken)

            # ---------------- 5. sorting keeps errors at the bottom ----------------
            print('  -- the table sorts, and error rows sink --')
            sort = page.evaluate("""() => {
              const A = window.__app;
              const P = A.ScreenerPanel;
              /* build a mixed table directly to test the ordering contract */
              P.state.rows = [
                { symbol: 'C', value: 3, barTime: 1, error: null, status: 'ok' },
                { symbol: 'A', value: 1, barTime: 1, error: null, status: 'ok' },
                { symbol: 'BAD', value: null, barTime: null, error: 'x', status: 'error' },
                { symbol: 'B', value: 2, barTime: 1, error: null, status: 'ok' },
              ];
              P.state.sortKey = 'value';
              P.state.sortDir = 'desc';
              P.render();
              const cells = [...document.querySelectorAll('#screener-body .scr-row:not(.scr-head) .scr-symbol')]
                .map((c) => c.textContent);
              /* now click the header to flip the direction */
              const heads = [...document.querySelectorAll('#screener-body .scr-row.scr-head .scr-cell')];
              const vh = heads.find((h) => /value/i.test(h.textContent));
              vh.click();
              const asc = [...document.querySelectorAll('#screener-body .scr-row:not(.scr-head) .scr-symbol')]
                .map((c) => c.textContent);
              return { desc: cells, asc };
            }""")
            check('descending by value puts the biggest first', sort.get('desc', [])[:1] == ['C'], sort.get('desc'))
            check('and the error row is LAST', sort.get('desc', [])[-1:] == ['BAD'], sort.get('desc'))
            check('clicking the header flips to ascending', sort.get('asc', [])[:1] == ['A'], sort.get('asc'))
            check('the error row stays last in ascending too', sort.get('asc', [])[-1:] == ['BAD'], sort.get('asc'))

            # ---------------- 6. clicking a row opens the symbol ----------------
            print('  -- clicking a row opens that symbol on the chart --')
            opened = page.evaluate("""async () => {
              const A = window.__app;
              const P = A.ScreenerPanel;
              P.state.rows = [
                { symbol: 'XAUUSD', value: 1, barTime: 1, error: null, status: 'ok' },
              ];
              P.state.sortKey = 'value';
              P.state.sortDir = 'desc';
              P.render();
              const row = document.querySelector('#screener-body .scr-row:not(.scr-head)');
              if (!row) return { error: 'no row rendered' };
              const pane = A.App.activePane || A.App.panes[0];
              const before = pane.symbol;
              /* dispatch a real click event: a synthetic .click() on a div with no
                 listener would silently do nothing and look like a product bug */
              row.dispatchEvent(new MouseEvent('click', { bubbles: true }));
              await new Promise((r) => setTimeout(r, 1500));
              return { before, symbol: pane.symbol,
                       hasManager: !!(A.Manager && A.Manager.setSymbol),
                       handlers: row.onclick != null };
            }""")
            check('the pane switched to the clicked symbol', opened.get('symbol') == 'XAUUSD', opened)

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND315 screener E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND315 screener E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
