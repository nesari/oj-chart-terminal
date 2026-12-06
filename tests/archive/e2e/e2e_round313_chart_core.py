#!/usr/bin/env python3
"""R313/chart-core — the phase-8 gate (roadmap P8-04 and the phase's own claims).

The roadmap assigns the WHOLE of phase 8 to this file, so it asserts the claims a
"chart core" must keep no matter which sub-task touched it:

  1. all three new chart styles (Columns / HLC area / Volume candles) draw INK —
     a style that silently renders a flat line is worse than a missing style;
  2. the session volume profile puts its POC INSIDE the price range it profiled;
  3. maximizing ONE indicator sub-pane really gives it the chart (and restoring
     gives the price pane back) — the whole-chart maximize already existed, the
     per-sub-pane one is P8-04;
  4. the legend layout setting produces one visual row vs two.

Run: python tests/archive/e2e/e2e_round313_chart_core.py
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
from e2e_teardown import kill_proc, settle

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9129')), int(os.environ.get('MT5_WS_PORT', '8979'))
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
            page.add_init_script("localStorage.clear()")
            page.goto(f'http://127.0.0.1:{PORT_HTTP}/renderer/index.html?ws=127.0.0.1:{PORT_WS}')
            page.wait_for_selector('#login-screen', timeout=15000)
            page.click('#card-demo')
            page.click('#login-connect')
            page.wait_for_selector('#app:not(.hidden)', timeout=25000)
            settle(page, "() => window.__app && window.__app.App.panes.length && window.__app.App.panes[0].bars.length > 300", 60000)

            # ---------------- 1. the three styles draw ink ----------------
            print('  -- every phase-8 style draws INK --')
            SWITCH = """async (style) => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              A.Manager.setStyle(pane, style);
              /* POLL for ink instead of sleeping once: under a parallel gate the
                 browser is competing for CPU, and a single 1.2s wait sampled a
                 canvas the library had not painted yet (observed: hlc drew 0 ink
                 here and ~9000 when the same suite ran alone). Two seconds is the
                 ceiling; the loop returns as soon as paint has landed.

                 ROUND354: keep the MAX ink ever seen, not the last sample. The
                 demo feed repaints while this loop runs, so a sample can land
                 while the canvas is half-cleared — and `ink = Math.max(ink, sample())` then
                 returned that trough as the answer (observed: 160 after a peak of
                 thousands, failing a >200 threshold). "Did it EVER draw ink" is
                 the question, so the max is the honest statistic. */
              const sample = () => {
                const cv = pane.mainWrap ? pane.mainWrap.querySelector('canvas') : null;
                if (!cv) return 0;
                try {
                  const ctx = cv.getContext('2d');
                  const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
                  let n = 0;
                  for (let i = 3; i < d.length; i += 4 * 97) if (d[i] > 8) n++;
                  return n;
                } catch (e) { return 0; }
              };
              let ink = 0;
              for (let k = 0; k < 20; k++) {
                await new Promise((r) => setTimeout(r, 100));
                ink = Math.max(ink, sample());
                if (ink > 200) break;
              }
              return { style: pane.style, ink };
            }"""
            for style in ('columns', 'hlc', 'vcandles'):
                st = page.evaluate(SWITCH, style)
                check('style "%s" stuck' % style, st.get('style') == style, st)
                check('style "%s" drew ink' % style, (st.get('ink') or 0) > 200, st.get('ink'))
            # back to candles for the rest of the run
            page.evaluate(SWITCH, 'candles')

            # ---------------- 2. the session POC is inside the price range ----------------
            print('  -- the session volume profile keeps its POC inside the range --')
            poc = page.evaluate("""() => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              const V = A.VolumeProfile;
              const off = (A.App.feed && A.App.feed.serverOffSec) || 0;
              const r = V.rangeFor('session', pane.bars, { serverOffSec: off });
              if (!r) return { none: true };
              const prof = V.rows(pane.bars, r.i0, r.i1, { bins: 24 });
              const va = V.poc(prof, 70);
              if (!prof || !va) return { none: true };
              let lo = Infinity, hi = -Infinity;
              for (let i = r.i0; i <= r.i1; i++) {
                if (pane.bars[i].low < lo) lo = pane.bars[i].low;
                if (pane.bars[i].high > hi) hi = pane.bars[i].high;
              }
              return { poc: va.pocPrice, lo, hi, n: r.i1 - r.i0 + 1 };
            }""")
            check('a session profile exists', not poc.get('none'), poc)
            check('the POC is inside the session price range',
                  poc.get('poc') is not None and (poc.get('lo') or 0) <= poc['poc'] <= (poc.get('hi') or 0),
                  poc)
            check('the session covers real bars', (poc.get('n') or 0) > 3, poc.get('n'))

            # ---------------- 3. maximize ONE indicator sub-pane ----------------
            print('  -- a single indicator sub-pane can fill the chart and give it back --')
            added = page.evaluate("""async () => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              A.IndicatorsUI.add(pane, 'rsi');
              for (let i = 0; i < 60; i++) {
                if (pane._subs && pane._subs.size >= 1) break;
                await new Promise((r) => setTimeout(r, 100));
              }
              await new Promise((r) => setTimeout(r, 500));
              return { subs: pane._subs ? pane._subs.size : 0,
                       rects: (pane._subRects || []).length,
                       mainH: pane._mainPlotH || 0,
                       subH: (pane._subRects || [])[0] ? pane._subRects[0].plotH : null,
                       hasBtn: !!pane.root.querySelector('.ind-max'),
                       hostH: pane.host.clientHeight };
            }""")
            check('an indicator sub-pane exists', (added.get('subs') or 0) >= 1, added)
            check('the stack has the sub-pane and a price pane', (added.get('rects') or 0) >= 1
                  and (added.get('mainH') or 0) > 0, added)
            check('the sub-pane has a maximize button', added.get('hasBtn') is True, added)
            before_sub = added.get('subH') or 0
            before_main = added.get('mainH') or 0
            host_h = added.get('hostH') or 0

            page.click('.pane-root .ind-max')
            page.wait_for_timeout(600)
            maxed = page.evaluate("""() => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              const r = pane._subRects || [];
              return { rects: r.length, h: r[0] ? r[0].plotH : null,
                       mainH: pane._mainPlotH || 0,
                       mainHidden: pane.mainWrap.style.display === 'none',
                       maxSub: pane._maxSub || null,
                       btnOn: !!pane.root.querySelector('.ind-max.on'),
                       hostH: pane.host.clientHeight };
            }""")
            check('maximizing keeps one sub-pane rect', maxed.get('rects') == 1, maxed)
            check('the price pane is hidden', maxed.get('mainHidden') is True, maxed)
            check('the price pane reports zero plot height', maxed.get('mainH') == 0, maxed)
            check('the maximized pane fills the host',
                  abs((maxed.get('h') or 0) - ((maxed.get('hostH') or 0) - 26)) <= 3, maxed)
            check('it is BIGGER than before', (maxed.get('h') or 0) > before_sub + 20,
                  {'before': before_sub, 'after': maxed.get('h')})
            check('the button now offers restore', maxed.get('btnOn') is True, maxed)
            check('the state names the sub-pane', bool(maxed.get('maxSub')), maxed)

            page.click('.pane-root .ind-max')
            page.wait_for_timeout(600)
            restored = page.evaluate("""() => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              const r = pane._subRects || [];
              return { rects: r.length, subH: r[0] ? r[0].plotH : null,
                       mainH: pane._mainPlotH || 0,
                       mainShown: pane.mainWrap.style.display !== 'none',
                       maxSub: pane._maxSub || null,
                       btnOn: !!pane.root.querySelector('.ind-max.on') };
            }""")
            check('restore brings the price pane back', restored.get('mainShown') is True, restored)
            check('with its previous height', abs((restored.get('mainH') or 0) - before_main) <= 2,
                  {'before': before_main, 'after': restored.get('mainH')})
            check('and the sub-pane returns to its slot', (restored.get('rects') or 0) >= 1, restored)
            check('the sub-pane height returns', abs((restored.get('subH') or 0) - before_sub) <= 2,
                  {'before': before_sub, 'after': restored.get('subH')})
            check('the maximize mode is cleared', not restored.get('maxSub'), restored)
            check('and the button offers maximize again', restored.get('btnOn') is False, restored)

            # ---------------- 4. the legend layout ----------------
            print('  -- the legend layout is one visual row or two --')
            def legend_rows(rows_value):
                return page.evaluate("""(rows) => {
                  const A = window.__app;
                  const pane = A.App.activePane || A.App.panes[0];
                  A.Settings.set('stRows', rows);
                  A.Manager.updateLegend(pane);
                  const lg = pane.els.legend;
                  const r1 = pane.els.lgOhlc.parentElement.querySelector('.lg-row1');
                  const a = r1.getBoundingClientRect(), b = pane.els.lgOhlc.getBoundingClientRect();
                  return { cls: lg.classList.contains('lg-one-row'),
                           gap: Math.round(b.top - a.top), w1: Math.round(a.width) };
                }""", rows_value)

            two = legend_rows('2')
            check('two rows is the default layout', two.get('cls') is False, two)
            check('and the values sit BELOW the symbol row', (two.get('gap') or 0) >= 8, two)
            one = legend_rows('1')
            check('one row puts them on the SAME line', one.get('cls') is True, one)
            check('with no vertical gap', abs(one.get('gap') or 0) <= 6, one)
            legend_rows('2')

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND313 chart core E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND313 chart core E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
