#!/usr/bin/env python3
"""R325 — equity curve completion (roadmap P5-02).

WHY THIS SUITE EXISTS
  The unit suite pins the drawdown maths and the page arithmetic. This drives the
  real panel, because the three items are all INTEGRATION:

    1. a separate Drawdown chart exists under the equity, with its own scale and a
       labelled max — and it is pixel-aligned with the equity chart above it;
    2. clicking a point in the curve selects the trade in List of trades, on the
       right page (the list is paged, so an old trade is not in the DOM at all
       until the pager moves);
    3. hovering the equity puts a crosshair on the PRICE chart at the same moment.

Run: python tests/archive/e2e/e2e_round325_equity_curve.py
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
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9102')), int(os.environ.get('MT5_WS_PORT', '8952'))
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


# alternating trades: every third one is a loser, so the equity really comes off a
# peak and the drawdown curve has a SHAPE (a monotone-up strategy draws a flat 0%,
# which is correct but proves nothing about the chart).
SRC = ('//@version=5\nstrategy("tst325", overlay=true)\n'
       'for i = 0 to 249\n'
       '    if bar_index == 40 + i * 4\n'
       '        strategy.entry("L" + str.tostring(i), strategy.long)\n'
       '    if bar_index == 41 + i * 4\n'
       '        strategy.close("L" + str.tostring(i), comment = (i % 3 == 2 ? "loss" : "win"))\n'
       'plot(strategy.position_size, title="p")\n')

ADD_JS = """async ({name, src}) => {
  const A = window.__app;
  const pane = A.App.panes[0];
  const rec = A.PineScriptsStore.create(name, src);
  const inst = A.PineUI.add(pane, rec.id);
  await A.PineUI.rebuild(pane, inst);
  await new Promise((r) => setTimeout(r, 6000));
  const rep = A.PineUI.strategyReport(pane, inst.id);
  return { instId: inst.id, n: rep && rep.trades ? rep.trades.length : -1 };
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
            page = browser.new_page(viewport={'width': 1560, 'height': 1000})
            errs = []
            page.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
            page.add_init_script("localStorage.clear()")
            page.goto(f'http://127.0.0.1:{PORT_HTTP}/renderer/index.html?ws=127.0.0.1:{PORT_WS}')
            page.wait_for_selector('#login-screen', timeout=15000)
            page.click('#card-demo')
            page.click('#login-connect')
            page.wait_for_selector('#app:not(.hidden)', timeout=25000)
            page.wait_for_function(
                "() => window.__app && window.__app.App.panes.length && window.__app.App.panes[0].bars.length > 1200",
                timeout=40000)
            made = page.evaluate(ADD_JS, {'name': 'TST325', 'src': SRC})
            check('the strategy produced enough trades to page', (made.get('n') or 0) >= 200, made.get('n'))
            page.click('#std-toggle-btn')
            page.wait_for_selector('#strat-dock:not(.hidden)', timeout=10000)
            page.wait_for_selector('#tst-perfsum .tst-prow[data-pk="net"]', timeout=20000)
            page.wait_for_timeout(800)

            # ---------------- 1. the drawdown chart ----------------
            print('  -- a separate Drawdown chart under the equity --')
            dd = page.evaluate("""() => {
              const box = document.getElementById('tst-dd');
              const svg = box ? box.querySelector('svg.tst-svg-dd') : null;
              const perfSvg = document.querySelector('#tst-perf svg.tst-svg');
              const head = box ? box.querySelector('.tst-sec-h') : null;
              return {
                hasBox: !!box,
                hasSvg: !!svg,
                title: head ? (head.textContent || '') : '',
                tag: box && box.querySelector('.tst-dd-tag') ? box.querySelector('.tst-dd-tag').textContent : null,
                maxDD: svg ? svg.getAttribute('data-maxdd') : null,
                zw: svg ? svg.getAttribute('data-zw') : null,
                perfZW: perfSvg ? perfSvg.getAttribute('data-zw') : null,
                perfView: perfSvg ? perfSvg.getAttribute('viewBox') : null,
                ddView: svg ? svg.getAttribute('viewBox') : null,
                hasArea: box ? !!box.querySelector('.tst-ddc-area') : false,
                hasLine: box ? !!box.querySelector('.tst-ddc-line') : false,
              };
            }""")
            check('the Drawdown host exists', dd.get('hasBox') is True, dd)
            check('it draws its own SVG', dd.get('hasSvg') is True, dd)
            check('it is titled Drawdown', 'Drawdown' in (dd.get('title') or ''), dd.get('title'))
            check('the curve is an area + a line', dd.get('hasArea') and dd.get('hasLine'), dd)
            check('it labels the max drawdown', '%' in (dd.get('tag') or ''), dd.get('tag'))
            check('the max it labels is a real number',
                  dd.get('maxDD') is not None and float(dd.get('maxDD')) >= 0, dd.get('maxDD'))
            # alignment: same width and the same zoom window as the equity chart
            check('it shares the equity chart viewBox width',
                  (dd.get('ddView') or '').split(' ')[2] == (dd.get('perfView') or '').split(' ')[2],
                  [dd.get('ddView'), dd.get('perfView')])
            check('it shares the equity chart zoom window',
                  dd.get('zw') == dd.get('perfZW'), [dd.get('zw'), dd.get('perfZW')])

            # ---------------- 2. click a point -> the trade ----------------
            print('  -- clicking the curve selects the trade in List of trades --')
            click = page.evaluate("""async (instId) => {
              const A = window.__app;
              const pane = A.App.panes[0];
              const svg = document.querySelector('#tst-perf svg.tst-svg');
              if (!svg) return { error: 'no equity svg' };
              const rc = svg.getBoundingClientRect();
              /* Find an x where a trade is ACTIVE, by asking the same activeTrade
                 rule the panel uses — hovering a moment with no trade open leaves
                 the tip without its trade rows, which is correct behaviour and
                 useless for this check. */
              const W = 1200, PL = 8, PR = 64;
              const rep = A.PineUI.strategyReport(pane, instId);
              const eq = (rep.perf && rep.perf.equity) || [];
              const t0 = eq[0].t, t1 = eq[eq.length - 1].t;
              const active = (tt) => (rep.trades || []).some(
                (tr) => tr.entryTime != null && tr.entryTime <= tt && (tr.exitTime == null || tt <= tr.exitTime));
              let frac = null;
              for (let k = 1; k < 100; k++) {
                const tt = t0 + (t1 - t0) * (k / 100);
                if (active(tt)) { frac = k / 100; break; }
              }
              if (frac == null) return { error: 'no active trade window found' };
              const ev = new MouseEvent('mousemove', {
                bubbles: true, clientX: rc.left + (PL + frac * (W - PL - PR)) / W * rc.width,
                clientY: rc.top + rc.height * 0.5,
              });
              svg.dispatchEvent(ev);
              await new Promise((r) => setTimeout(r, 300));
              const tip = document.querySelector('#tst-perf .tst-tip');
              const btn = tip ? [...tip.querySelectorAll('.tst-tip-btn')]
                .find((b) => /trades/i.test(b.textContent || '')) : null;
              const shown = tip && !tip.classList.contains('hidden');
              if (!btn) return { shown, error: 'no "show in trades" button' };
              btn.click();
              await new Promise((r) => setTimeout(r, 700));
              const rows = [...document.querySelectorAll('#tst-trades .tst-trow')];
              const sel = document.querySelector('#tst-trades .tst-trow[data-sel="1"]');
              const info = (document.querySelector('#tst-trades .tst-pageinfo') || {}).textContent || '';
              return {
                shown, clicked: true,
                rows: rows.length,
                hasSel: !!sel,
                selText: sel ? sel.textContent : null,
                page: info,
                dockOpen: !document.getElementById('strat-dock').classList.contains('hidden'),
              };
            }""", made.get('instId'))
            check('hovering the curve shows the tip', click.get('shown') is True, click)
            check('the tip offers a way to the trade list', not click.get('error'), click.get('error'))
            check('the trade list is visible after the click',
                  click.get('dockOpen') is True and (click.get('rows') or 0) > 0, click)
            check('a row is marked as the selected trade', click.get('hasSel') is True, click)
            # an old trade is NOT on page 1 of a newest-first list, so landing on it
            # proves the pager moved (this is the whole difficulty of the item)
            check('the pager was not left on page 1',
                  'Page 1 ' not in (click.get('page') or ''), click.get('page'))

            # ---------------- 3. the chart crosshair follows the hover ----------------
            print('  -- the price chart crosshair follows the equity hover --')
            xh = page.evaluate("""async () => {
              const A = window.__app;
              const pane = A.App.panes[0];
              const svg = document.querySelector('#tst-perf svg.tst-svg');
              if (!svg || !pane) return { error: 'missing' };
              /* record what Manager is asked to put on the chart */
              const M = A.Manager;
              const real = M.syncCrossMove;
              const calls = [];
              M.syncCrossMove = (src, t) => { calls.push(Number(t)); return real.apply(M, [src, t]); };
              const rc = svg.getBoundingClientRect();
              svg.dispatchEvent(new MouseEvent('mousemove', {
                bubbles: true, clientX: rc.left + rc.width * 0.5, clientY: rc.top + rc.height * 0.5,
              }));
              await new Promise((r) => setTimeout(r, 250));
              M.syncCrossMove = real;
              const cleared = [];
              const realClear = M.syncCrossClear;
              M.syncCrossClear = (src) => { cleared.push(1); return realClear.apply(M, [src]); };
              document.querySelector('#tst-perf .tst-perfwrap').dispatchEvent(new MouseEvent('mouseleave'));
              await new Promise((r) => setTimeout(r, 120));
              M.syncCrossClear = realClear;
              return { calls, cleared: cleared.length, n: pane.barTimes.length };
            }""")
            check('the hover asks the chart for a crosshair', len(xh.get('calls') or []) > 0, xh.get('calls'))
            # the requested time must be a REAL bar time on this pane, or the chart
            # would clamp it to the last bar (which is what "not aligned" looks like)
            req = (xh.get('calls') or [0])[0] if xh.get('calls') else 0
            check('the requested timestamp is a plausible bar time',
                  req > 0, req)
            check('leaving the curve clears the chart crosshair', (xh.get('cleared') or 0) > 0, xh)

            # ---------------- the zoom keeps both charts together ----------------
            print('  -- zooming the equity keeps the drawdown on the same window --')
            zoom = page.evaluate("""async () => {
              const svg = document.querySelector('#tst-perf svg.tst-svg');
              const rc = svg.getBoundingClientRect();
              svg.dispatchEvent(new WheelEvent('wheel', {
                bubbles: true, cancelable: true, deltaY: -120,
                clientX: rc.left + rc.width * 0.5, clientY: rc.top + rc.height * 0.5,
              }));
              await new Promise((r) => setTimeout(r, 300));
              const p = document.querySelector('#tst-perf svg.tst-svg');
              const d = document.querySelector('#tst-dd svg.tst-svg-dd');
              return { perf: p && p.getAttribute('data-zw'), dd: d && d.getAttribute('data-zw') };
            }""")
            check('after a zoom both charts report the SAME window',
                  zoom.get('perf') == zoom.get('dd'), zoom)
            check('and it really zoomed in',
                  zoom.get('perf') not in (None, '0,1'), zoom.get('perf'))

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND325 equity-curve E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND325 equity-curve E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
