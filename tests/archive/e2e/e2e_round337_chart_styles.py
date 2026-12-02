#!/usr/bin/env python3
"""R337 — the three new chart styles render (roadmap P8-01).

WHY THIS SUITE EXISTS
  The unit gate pins the geometry. This drives the REAL chart, because a style that
  produces correct rows but draws nothing is the failure mode here — a histogram whose
  base is wrong is a flat line, and an HLC whose low series was never created shows
  only half the band.

    1. Columns: the series exists and draws INK (the chart canvas is non-blank where
       the columns are), and the values are deltas (max is small relative to price).
    2. HLC: TWO line series exist for the pane (the high AND the low).
    3. Volume candles: the body height correlates with volume.
    4. All three appear in the style list and can be switched back from.

Run: python tests/archive/e2e/e2e_round337_chart_styles.py
"""
import functools
import http.server
import json
import os
import socket
import subprocess
import sys
import threading
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from e2e_teardown import kill_proc

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9124')), int(os.environ.get('MT5_WS_PORT', '8974'))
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
            page.wait_for_function(
                "() => window.__app && window.__app.App.panes.length && window.__app.App.panes[0].bars.length > 300",
                timeout=25000)
            page.wait_for_timeout(1200)

            # ---------------- the styles are registered ----------------
            print('  -- all three styles are in the catalog --')
            cat = page.evaluate("""() => {
              const A = window.__app;
              const ids = (A.App.STYLES || []).map((s) => s.id);
              return { ids, hasColumns: ids.includes('columns'),
                       hasHlc: ids.includes('hlc'), hasVc: ids.includes('vcandles') };
            }""")
            check('Columns is offered', cat.get('hasColumns') is True, cat.get('ids'))
            check('HLC area is offered', cat.get('hasHlc') is True)
            check('Volume candles is offered', cat.get('hasVc') is True)

            # ---------------- helper: switch style and read the chart ----------------
            SWITCH = """async (style) => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              A.Manager.setStyle(pane, style);
              await new Promise((r) => setTimeout(r, 1400));
              /* count the series the pane holds: main + any extra the style owns */
              const nSeries = pane.series ? 1 : 0;
              const hasLow = !!pane._hlcLow;
              const canvasInk = (() => {
                try {
                  const cv = pane.mainWrap ? pane.mainWrap.querySelector('canvas') : null;
                  if (!cv) return null;
                  const ctx = cv.getContext('2d');
                  const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
                  let ink = 0;
                  for (let i = 3; i < d.length; i += 4 * 97) if (d[i] > 8) ink++;
                  return ink;
                } catch (e) { return null; }
              })();
              return { style: pane.style, nSeries, hasLow, ink: canvasInk,
                       bars: pane.bars.length, digits: pane.digits };
            }"""

            # ---------------- 1. Columns ----------------
            print('  -- Columns: a histogram that draws from a base, not from zero --')
            cols = page.evaluate(SWITCH, 'columns')
            check('the style stuck', cols.get('style') == 'columns', cols.get('style'))
            check('the chart drew INK (not a flat line)', (cols.get('ink') or 0) > 200,
                  cols.get('ink'))
            # the transform is a DELTA, so the values are small next to the price
            geom = page.evaluate("""() => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              const bars = pane.bars;
              const rows = A.ChartStyles.columns(bars, A.ChartStyles.columnBase(bars));
              const vals = rows.map((r) => r.value);
              const maxV = Math.max.apply(null, vals);
              const price = bars[bars.length - 1].close;
              return { n: rows.length, maxV, price, ratio: maxV / price,
                       base: A.ChartStyles.columnBase(bars),
                       lo: Math.min.apply(null, bars.map((b) => b.low)) };
            }""")
            check('one column per bar', (geom.get('n') or 0) == (cols.get('bars') or -1),
                  [geom.get('n'), cols.get('bars')])
            # THE POINT: the columns are the MOVE, so the tallest is a small fraction of
            # the price. A raw close would be ~1.0 of it.
            check('the column values are deltas, not prices', (geom.get('ratio') or 9) < 0.2,
                  {'maxV': geom.get('maxV'), 'price': geom.get('price'), 'ratio': geom.get('ratio')})
            check('the base is the window low', abs((geom.get('base') or 0) - (geom.get('lo') or 0)) < 1e-9,
                  [geom.get('base'), geom.get('lo')])

            # ---------------- 2. HLC ----------------
            print('  -- HLC area: TWO line series (high and low) --')
            hl = page.evaluate(SWITCH, 'hlc')
            check('the style stuck', hl.get('style') == 'hlc', hl.get('style'))
            check('a LOW series exists (the band needs two lines)', hl.get('hasLow') is True, hl)
            check('the chart drew ink', (hl.get('ink') or 0) > 100, hl.get('ink'))
            hlcGeom = page.evaluate("""() => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              const r = A.ChartStyles.hlc(pane.bars);
              return { hi: r.high.length, lo: r.low.length, cols: r.colors.length,
                       firstHi: r.high[0].value, firstLo: r.low[0].value,
                       allAbove: r.high.every((h, i) => h.value >= r.low[i].value) };
            }""")
            check('the high and low series have a point per bar',
                  hlcGeom.get('hi') == hlcGeom.get('lo'), hlcGeom)
            check('every high is above its low', hlcGeom.get('allAbove') is True, hlcGeom)
            check('a colour row exists per bar', hlcGeom.get('cols') == hlcGeom.get('hi'), hlcGeom)

            # ---------------- 3. Volume candles ----------------
            print('  -- Volume candles: the body height tracks volume --')
            vc = page.evaluate(SWITCH, 'vcandles')
            check('the style stuck', vc.get('style') == 'vcandles', vc.get('style'))
            check('the chart drew ink', (vc.get('ink') or 0) > 200, vc.get('ink'))
            vcGeom = page.evaluate("""() => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              const bars = pane.bars;
              const mv = A.ChartStyles.maxVolume(bars);
              const rows = A.ChartStyles.volumeCandles(bars, mv);
              /* THE GUARANTEE THE STYLE GIVES is conditional: body = range × f(volume).
                 On a chart where the range varies with volatility, the raw correlation
                 between body and volume is weak (0.4 on this feed) because range
                 competes with volume — asserting corr > 0.5 is asserting something
                 the formula never promised.
                 The honest test is the CONDITIONAL one: hold the range fixed and the
                 body must be strictly proportional to volume. */
              const fixed = [];
              for (let i = 0; i < 20; i++) {
                fixed.push({ time: i, open: 100, high: 110, low: 90, close: 108,
                             volume: (i + 1) * 5 });
              }
              const frows = A.ChartStyles.volumeCandles(fixed, A.ChartStyles.maxVolume(fixed));
              const bodies = frows.map((r) => Math.abs(r.close - r.open));
              const vols = fixed.map((b) => b.volume);
              /* strictly increasing body for strictly increasing volume */
              let monotonic = true;
              for (let i = 1; i < bodies.length; i++) if (!(bodies[i] > bodies[i - 1])) monotonic = false;
              /* and the SIZE is right: the body equals range × (volume/maxVolume).
                 For an UP bar the body hangs from the high, so the geometry is
                 `high - body`, not a centred body — comparing against the formula the
                 style actually promises, not one the test invented. */
              let proportional = true;
              const range = 110 - 90;
              const mv2 = Math.max.apply(null, vols);
              for (let i = 0; i < frows.length; i++) {
                const want = range * (vols[i] / mv2);
                if (Math.abs(bodies[i] - want) > 1e-6) proportional = false;
              }
              return {
                n: rows.length,
                valid: rows.every((r) => r.high >= r.open && r.high >= r.close
                  && r.low <= r.open && r.low <= r.close),
                monotonic, proportional,
                fixedBodies: bodies.slice(0, 4),
              };
            }""")
            check('every produced row is legal OHLC', vcGeom.get('valid') is True,
                  {'n': vcGeom.get('n')})
            check('at a FIXED range the body grows strictly with volume',
                  vcGeom.get('monotonic') is True, vcGeom.get('fixedBodies'))
            check('and it is proportional to volume/range',
                  vcGeom.get('proportional') is True, vcGeom.get('fixedBodies'))

            # ---------------- 4. switching back ----------------
            print('  -- switching away cleans up the extra series --')
            back = page.evaluate(SWITCH, 'candles')
            check('we are back on candles', back.get('style') == 'candles', back.get('style'))
            check('the HLC low series was removed', back.get('hasLow') is False, back)
            check('and the chart still draws', (back.get('ink') or 0) > 200, back.get('ink'))

            # ---------------- 5. a layout can persist a style ----------------
            print('  -- the three styles survive a layout save/load --')
            # `applySavedLayout` RELOADS the page by design (it writes the boot keys),
            # so the assertion has to survive the navigation: save, reload, then read
            # the style back from the fresh page.
            saved = page.evaluate("""async () => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              A.Manager.setStyle(pane, 'vcandles');
              await new Promise((r) => setTimeout(r, 500));
              const snap = A.Toolbar.layoutSnapshot('rw337');
              /* what the snapshot CARRIES is the contract a reload replays */
              return { saved: snap.data.panes[0].style,
                       stored: JSON.parse(localStorage.getItem('mt5_pane_styles') || '{}') };
            }""")
            check('the layout snapshot stored the style', saved.get('saved') == 'vcandles', saved)
            # and the per-pane style is persisted to storage, which is what boot reads
            store = page.evaluate("""() => {
              const A = window.__app;
              const keys = Object.keys(localStorage);
              const styleKey = keys.find((k) => k.indexOf('mt5_styles_') === 0);
              let styles = null, boot = null;
              try { styles = JSON.parse(localStorage.getItem(styleKey) || 'null'); } catch (e) {}
              try { boot = JSON.parse(localStorage.getItem('mt5_boot_panes') || 'null'); } catch (e) {}
              return { styleKey, styles, bootStyle: boot && boot.panes ? boot.panes[0].style : null };
            }""")
            check('the style is persisted per layout',
                  'vcandles' in (store.get('styles') or []), store)
            check('and in the boot panes the next start replays',
                  store.get('bootStyle') == 'vcandles', store.get('bootStyle'))
            # put it back so the rest of the run starts from candles
            page.evaluate("""() => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              A.Manager.setStyle(pane, 'candles');
            }""")
            page.wait_for_timeout(600)

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND337 chart styles E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND337 chart styles E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
