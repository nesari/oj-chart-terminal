#!/usr/bin/env python3
"""R335 — corporate actions: structure, and honesty about having no feed (P7-04).

WHY THIS SUITE EXISTS
  The roadmap calls this task data-blocked and says to ship the structure with a
  clean empty state, or remove it honestly. This suite is the honesty check:

    1. the section EXISTS in the panel;
    2. it does NOT show invented rows;
    3. it explains WHY it is empty, in words, rather than showing a blank grid (which
       reads as a failed fetch);
    4. when a feed IS present the same renderer draws its rows — proving the data
       path is ready, which is the only part of this task that can be built without
       lying.

Run: python tests/archive/e2e/e2e_round335_dividends.py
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
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9122')), int(os.environ.get('MT5_WS_PORT', '8972'))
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
                "() => window.__app && window.__app.App.panes.length && window.__app.App.panes[0].bars.length > 300",
                timeout=25000)
            page.evaluate("() => window.__app.RightPanel.showTab('news')")
            page.wait_for_function(
                "() => { const A = window.__app; return A.News && A.News.loaded; }",
                timeout=30000)
            page.wait_for_timeout(500)

            # ---------------- 1. the section exists ----------------
            print('  -- the corporate-actions section exists --')
            exists = page.evaluate("""() => {
              const box = document.getElementById('news-dividends');
              return { has: !!box, inNews: !!document.querySelector('#tab-news #news-dividends') };
            }""")
            check('the section is in the calendar tab', exists.get('inNews') is True, exists)

            # ---------------- 2. it invents NOTHING ----------------
            print('  -- with no feed it shows NO invented rows --')
            state = page.evaluate("""() => {
              const box = document.getElementById('news-dividends');
              const rows = box ? box.querySelectorAll('.nd-row').length : -1;
              const empty = box ? box.querySelector('.nd-empty') : null;
              const A = window.__app;
              return {
                rows,
                hasEmptyBlock: !!empty,
                text: empty ? empty.textContent : '',
                kind: empty ? (empty.className || '') : '',
                api: A.News.dividendState ? A.News.dividendState() : null,
                feed: A.News.dividendsFeed === true,
                libRows: A.Dividends.list([]).length,
              };
            }""")
            check('no rows are rendered without a feed', state.get('rows') == 0, state.get('rows'))
            check('the module itself produces no rows from nothing',
                  state.get('libRows') == 0, state.get('libRows'))
            check('there is no feed in this build', state.get('feed') is False, state.get('feed'))

            # ---------------- 3. it SAYS WHY ----------------
            print('  -- the empty state explains itself instead of reading as broken --')
            check('an explanation block is rendered', state.get('hasEmptyBlock') is True, state)
            check('the explanation mentions the missing feed',
                  'feed' in (state.get('text') or '').lower(), state.get('text'))
            check('it is not a bare spinner or a blank',
                  len(state.get('text') or '') > 30, len(state.get('text') or ''))
            check('the reason kind is "no-feed"',
                  (state.get('api') or {}).get('kind') == 'no-feed', state.get('api'))
            check('the block is styled as the no-feed state',
                  'nd-no-feed' in (state.get('kind') or ''), state.get('kind'))

            # ---------------- 4. a symbol that cannot pay says THAT ----------------
            print('  -- a non-equity symbol gets its own, more useful reason --')
            symState = page.evaluate("""() => {
              const A = window.__app;
              const sym = (A.App.activePane || A.App.panes[0]).symbol;
              /* pretend a feed exists, then ask for the reason on THIS symbol */
              A.News.dividendsFeed = true;
              const r = A.News.dividendState();
              A.News.dividendsFeed = false;
              return { sym, r, fam: A.Dividends.familyOf(sym),
                       pays: A.Dividends.paysDividends(sym) };
            }""")
            check('the chart symbol is classified', bool(symState.get('fam')), symState)
            if symState.get('pays') is False:
                check('a symbol that cannot pay dividends says so, naming it',
                      (symState.get('r') or {}).get('kind') == 'not-applicable'
                      and symState.get('sym') in ((symState.get('r') or {}).get('text') or ''),
                      symState.get('r'))

            # ---------------- 5. the data path is READY ----------------
            print('  -- the SAME renderer draws rows when a feed provides them --')
            fed = page.evaluate("""async () => {
              const A = window.__app;
              const now = Math.floor(Date.now() / 1000);
              /* the shape a real feed would send, normalized by the module; the
                 entry point stores AND paints (setting the array alone would not) */
              A.News.setDividends([
                { symbol: 'AAPL', exDate: now + 86400, amount: 0.25, currency: 'USD' },
                { symbol: 'MSFT', exDate: now + 2 * 86400, amount: 0.75, currency: 'USD' },
              ], true);
              await new Promise((r) => setTimeout(r, 300));
              const box = document.getElementById('news-dividends');
              const rows = box ? [...box.querySelectorAll('.nd-row')] : [];
              const out = {
                n: rows.length,
                syms: rows.map((r) => (r.querySelector('.nd-sym') || {}).textContent),
                amts: rows.map((r) => (r.querySelector('.nd-amt') || {}).textContent),
                hasEmpty: box ? !!box.querySelector('.nd-empty') : null,
              };
              /* reset to the honest empty state */
              A.News.setDividends([], false);
              await new Promise((r) => setTimeout(r, 300));
              out.afterReset = document.querySelectorAll('#news-dividends .nd-row').length;
              return out;
            }""")
            check('a feed produces rows', (fed.get('n') or 0) == 2, fed)
            check('with the feed symbol', 'AAPL' in (fed.get('syms') or []), fed.get('syms'))
            check('and the cash amount', any('0.25' in (a or '') for a in (fed.get('amts') or [])),
                  fed.get('amts'))
            check('and the empty block is not also shown', fed.get('hasEmpty') is False, fed)
            check('clearing the feed returns to zero rows', (fed.get('afterReset') or 0) == 0, fed)

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND335 dividends E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND335 dividends E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
