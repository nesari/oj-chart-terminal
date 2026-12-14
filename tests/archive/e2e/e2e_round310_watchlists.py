#!/usr/bin/env python3
"""R310 — named watchlists (roadmap P1-01).

WHAT THIS SUITE EXISTS FOR
  The app had ONE list. Splitting it into named lists is mostly a storage change,
  and the danger is not the UI: it is the MIGRATION. If the first upgrade loses the
  user's symbols, every other feature of this round is worthless.

  So this suite drives the real panel and asserts:
    1. the switcher shows the active list's NAME (not a generic "Watchlist"),
    2. creating a list, adding a symbol, switching, and switching back really
       moves the SYMBOLS — read from App.watchlist, which is what every other
       part of the app uses,
    3. the lists survive a reload (the migration is persisted, not in memory),
    4. deleting the active list moves the pointer instead of leaving a dangling id,
    5. the last list cannot be deleted.

Run: python tests/archive/e2e/e2e_round310_watchlists.py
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
# Shard-safe: overridable, defaults from the roadmap's free ranges (see §1.3).
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9085')), int(os.environ.get('MT5_WS_PORT', '8935'))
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


STATE_JS = """() => {
  const A = window.__app;
  const W = A.Watchlists;
  const lab = document.getElementById('wl-switcher-label');
  return {
    label: lab ? lab.textContent : null,
    activeId: W ? W.activeId() : null,
    lists: W ? W.lists().map((l) => ({ id: l.id, name: l.name, symbols: l.symbols })) : [],
    appWatchlist: (A.App.watchlist || []).slice(),
    stored: (() => { try { return JSON.parse(localStorage.getItem('mt5_wl_lists') || 'null'); } catch (e) { return null; } })(),
    legacy: (() => { try { return JSON.parse(localStorage.getItem('mt5_watchlist') || 'null'); } catch (e) { return null; } })(),
  };
}"""

SWITCHER_OPEN_JS = """() => {
  const btn = document.getElementById('wl-switcher');
  if (!btn) return { error: 'no switcher' };
  btn.click();
  const items = [...document.querySelectorAll('body > .popup .pu-item')];
  return {
    n: items.length,
    labels: items.map((b) => (b.querySelector('span:nth-child(2)') || {}).textContent || '').slice(0, 8),
  };
}"""


def main():
    env = dict(os.environ, MT5_WS_PORT=str(PORT_WS))
    prov = subprocess.Popen([sys.executable, os.path.join(ROOT, 'provider', 'demo.py')],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env)
    if not wait_port(PORT_WS):
        print('provider did not start')
        kill_proc(prov)
        return 1
    threading.Thread(target=serve_http, daemon=True).start()
    if not wait_port(PORT_HTTP):
        print('http server did not start')
        kill_proc(prov)
        return 1
    try:
        from playwright.sync_api import sync_playwright
        with sync_playwright() as pw:
            try:
                browser = pw.chromium.launch(headless=True)
            except Exception:
                browser = pw.chromium.launch(channel='chrome', headless=True)
            page = browser.new_page(viewport={'width': 1400, 'height': 860})
            # One-shot clear so the reload below keeps storage.
            page.add_init_script(
                "if (!sessionStorage.getItem('r310')) { localStorage.clear(); sessionStorage.setItem('r310','1'); }")
            errs = []
            page.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
            page.goto(f'http://127.0.0.1:{PORT_HTTP}/renderer/index.html?ws=127.0.0.1:{PORT_WS}')
            page.wait_for_selector('#login-screen', timeout=15000)
            page.click('#card-demo')
            page.click('#login-connect')
            page.wait_for_selector('#app:not(.hidden)', timeout=25000)
            for _ in range(250):
                if page.evaluate("window.__app && window.__app.App.panes[0] && window.__app.App.panes[0].bars.length > 200"):
                    break
                time.sleep(0.2)
            settle(page, "() => window.__app && window.__app.App.panes.length && window.__app.App.panes[0].bars.length > 300", 8000)

            # ---------------- migration + the switcher --------------------
            print('  -- the migrated default list shows its name --')
            page.evaluate("() => window.__app.RightPanel.showTab('watchlist')")
            settle(page, "() => !!window.__app.Watchlist.open", 3000)
            st = page.evaluate(STATE_JS)
            check('exactly one list exists after the upgrade', len(st['lists']) == 1, st['lists'])
            check('it is named "My symbols" (not a generic label)',
                  st['lists'] and st['lists'][0]['name'] == 'My symbols', st['lists'])
            check('the switcher label shows that name', st['label'] == 'My symbols', st['label'])
            check('the migrated list carries the factory symbols',
                  st['lists'] and len(st['lists'][0]['symbols']) >= 5,
                  st['lists'] and st['lists'][0]['symbols'])
            check('App.watchlist mirrors the active list',
                  st['appWatchlist'] == st['lists'][0]['symbols'], st['appWatchlist'])

            sw = page.evaluate(SWITCHER_OPEN_JS)
            check('the switcher opens a menu', sw.get('n', 0) >= 3, sw)
            check('the menu lists the current list with its count',
                  any(l.startswith('My symbols') for l in sw.get('labels', [])), sw.get('labels'))
            page.keyboard.press('Escape')
            settle(page, "() => !document.querySelector('.dialog-backdrop:not(.hidden)')")

            # ---------------- create a second list -----------------------
            print('  -- a second named list, with its own symbols --')
            made = page.evaluate("""async () => {
              const W = window.__app.Watchlists;
              const l = W.create('Crypto', ['BTCUSD']);
              if (!l) return { error: 'create refused' };
              W.setActive(l.id);
              W.addSymbol('ETHUSD');
              await new Promise((r) => setTimeout(r, 200));
              window.__app.Watchlist.render();
              window.__app.Watchlist.renderSwitcher();
              return { id: l.id };
            }""")
            check('the second list was created and activated', not made.get('error'), made)

            st2 = page.evaluate(STATE_JS)
            check('the switcher label now shows "Crypto"', st2['label'] == 'Crypto', st2['label'])
            check('App.watchlist is the Crypto list', st2['appWatchlist'] == ['BTCUSD', 'ETHUSD'],
                  st2['appWatchlist'])
            forex = next((l for l in st2['lists'] if l['name'] == 'My symbols'), None)
            check('the first list did NOT gain the crypto symbols',
                  forex and 'ETHUSD' not in forex['symbols'], forex and forex['symbols'])
            check('both lists are in storage', len(st2['lists']) == 2, [l['name'] for l in st2['lists']])

            # the panel really re-rendered with the new symbols
            rows = page.evaluate("""() => [...document.querySelectorAll('#wl-list .wl-row[data-sym]')]
              .map((r) => r.dataset.sym)""")
            check('the panel shows the active list rows', rows == ['BTCUSD', 'ETHUSD'], rows)

            # ---------------- switch back -------------------------------
            print('  -- switching back restores the first list --')
            page.evaluate("""() => {
              const W = window.__app.Watchlists;
              const first = W.lists().find((l) => l.name === 'My symbols');
              W.setActive(first.id);
              window.__app.Watchlist.render();
              window.__app.Watchlist.renderSwitcher();
            }""")
            settle(page, "() => !!window.__app.Watchlists", 3000)
            st3 = page.evaluate(STATE_JS)
            check('the label is back to "My symbols"', st3['label'] == 'My symbols', st3['label'])
            check('App.watchlist follows the switch',
                  'ETHUSD' not in st3['appWatchlist'], st3['appWatchlist'])
            rows2 = page.evaluate("""() => [...document.querySelectorAll('#wl-list .wl-row[data-sym]')]
              .map((r) => r.dataset.sym)""")
            check('the panel rows follow the switch', 'ETHUSD' not in rows2, rows2)

            # ---------------- persistence -------------------------------
            print('  -- the lists survive a reload --')
            page.reload()
            page.wait_for_selector('#login-screen', timeout=15000)
            page.click('#card-demo')
            page.click('#login-connect')
            page.wait_for_selector('#app:not(.hidden)', timeout=25000)
            settle(page, "() => window.__app && window.__app.App.panes.length && window.__app.App.panes[0].bars.length > 300", 8000)
            st4 = page.evaluate(STATE_JS)
            check('both lists are still there', len(st4['lists']) == 2, [l['name'] for l in st4['lists']])
            check('the active list is remembered', st4['label'] == 'My symbols', st4['label'])
            crypto = next((l for l in st4['lists'] if l['name'] == 'Crypto'), None)
            check('the Crypto list kept its symbols', crypto and crypto['symbols'] == ['BTCUSD', 'ETHUSD'],
                  crypto and crypto['symbols'])

            # ---------------- the Spark column (roadmap P1-03) ----------
            print('  -- Spark: 30 daily closes drawn per row --')
            page.evaluate("() => window.__app.RightPanel.showTab('watchlist')")
            settle(page, "() => !!window.__app.Watchlist.open", 4000)
            page.evaluate("""() => {
              const W = window.__app.Watchlist;
              W.view.table = true;
              W.render();
            }""")
            menu = page.evaluate("""() => {
              document.getElementById('wl-view-btn').click();
              const m = document.querySelector('.popup.wl-menu');
              return { items: [...(m ? m.querySelectorAll('.wl-m-item') : [])].map((b) => b.textContent.trim()) };
            }""")
            check('the Customize menu offers Spark', 'Spark' in menu['items'], menu['items'])
            check('and no longer offers Extended Hours (no feed can fill it)',
                  'Extended Hours' not in menu['items'], menu['items'])
            page.evaluate("""() => [...document.querySelectorAll('.popup .wl-m-item')]
              .find((b) => b.textContent.trim() === 'Spark').click()""")
            page.mouse.click(20, 500)  # click-away closes the popup

            SPARK_JS = """() => {
              const W = window.__app.Watchlist;
              const head = document.querySelector('#wl-list .wl-thead');
              const rows = [...document.querySelectorAll('#wl-list .wl-trow')].slice(0, 6);
              const out = rows.map((r) => {
                const cell = r.querySelector('.wl-c-spark');
                const cv = cell && cell.querySelector('canvas.wl-spark');
                const ref = W.ref[r.dataset.sym];
                const o = { sym: r.dataset.sym, cell: !!cell, cv: !!cv, ink: -1,
                            cssW: null, cssH: null, colTop: null, red: 0, green: 0,
                            closes: ref && ref.closes ? ref.closes.slice(-30) : [] };
                if (!cv) return o;
                o.cssW = getComputedStyle(cv).width;
                o.cssH = getComputedStyle(cv).height;
                const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
                const w = cv.width, h = cv.height;
                const colTop = new Array(w).fill(-1);
                let ink = 0;
                for (let y = 0; y < h; y++) {
                  for (let x = 0; x < w; x++) {
                    const i = (y * w + x) * 4;
                    if (d[i + 3] < 8) continue;
                    ink++;
                    if (colTop[x] < 0) colTop[x] = y;
                    if (d[i] > 170 && d[i + 1] < 130 && d[i + 2] < 130) o.red++;
                    else if (d[i + 1] > 130 && d[i] < 130) o.green++;
                  }
                }
                o.ink = ink;
                o.colTop = colTop;
                o.cvW = w; o.cvH = h;
                return o;
              });
              return {
                header: head ? [...head.querySelectorAll('.wl-c')].map((c) => c.textContent) : [],
                rows: out,
              };
            }"""
            spark = None
            deadline_spark = time.time() + 30
            while time.time() < deadline_spark:
                spark = page.evaluate(SPARK_JS)
                rows_now = spark['rows'] if spark else []
                if rows_now and all(r['cv'] and r['ink'] > 5 for r in rows_now):
                    break
                time.sleep(0.3)
            check('the table header gained a Spark column and lost Ext',
                  spark is not None and 'Spark' in spark['header'] and 'Ext' not in spark['header'],
                  spark and spark['header'])
            check('every row paints a 60x16 spark canvas',
                  bool(spark and spark['rows']) and all(
                      r['cv'] and r['cssW'] == '60px' and r['cssH'] == '16px' for r in spark['rows']),
                  spark and [(r['sym'], r['cssW'], r['cssH']) for r in spark['rows']])
            check('the polyline has ink in every row (not an empty canvas)',
                  bool(spark and spark['rows']) and all(r['ink'] > 5 for r in spark['rows']),
                  spark and [(r['sym'], r['ink']) for r in spark['rows']])
            check('the drawing spans the full width (a series, not a dot)',
                  bool(spark and spark['rows']) and all(
                      r['cv'] and r['colTop'] and r['colTop'][0] >= 0 and r['colTop'][-1] >= 0
                      and sum(1 for v in r['colTop'] if v >= 0) > r['cvW'] * 0.9
                      for r in spark['rows']),
                  spark and [(r['sym'], r['cvW'], sum(1 for v in (r['colTop'] or []) if v >= 0))
                             for r in spark['rows']])

            dir_ok, dir_bad = True, []
            for r in (spark['rows'] if spark else []):
                c = r['closes']
                if len(c) < 2 or r['cvW'] is None:
                    continue
                rising = c[-1] >= c[0]
                if r['red'] and r['green']:
                    dir_bad.append((r['sym'], 'two colours', r['red'], r['green'])); dir_ok = False
                elif r['red'] and rising:
                    dir_bad.append((r['sym'], 'red on a rising series', r['red'])); dir_ok = False
                elif r['green'] and not rising:
                    dir_bad.append((r['sym'], 'green on a falling series', r['green'])); dir_ok = False
                # ROUND360b: the slope can only be judged when the price move is
                # VISIBLE. A 0.0001 move over a 16px canvas rounds to the same
                # pixel row, and CI caught this suite calling that "drawn rising"
                # (top 10 vs 10) on a correct paint. Compare in canvas pixels.
                if r['colTop'] and r['colTop'][0] >= 0 and r['colTop'][-1] >= 0 and r.get('cvH'):
                    rng = max(c) - min(c)
                    px_delta = (abs(c[0] - c[-1]) / rng * (r['cvH'] - 2)) if rng > 0 else 0
                    if px_delta >= 1.0:
                        first_higher = c[0] > c[-1]
                        if first_higher and not (r['colTop'][0] < r['colTop'][-1]):
                            dir_bad.append((r['sym'], 'rising prices drawn falling',
                                            r['colTop'][0], r['colTop'][-1])); dir_ok = False
                        if (not first_higher) and not (r['colTop'][0] > r['colTop'][-1]):
                            dir_bad.append((r['sym'], 'falling prices drawn rising',
                                            r['colTop'][0], r['colTop'][-1])); dir_ok = False
            check('the spark colour and slope follow the closes (measured, not assumed)',
                  dir_ok, dir_bad)

            # ROUND360b: the live series can legitimately be flat, so the slope
            # check above skips sub-pixel moves. Pin both directions with a KNOWN
            # series through the panel's own paint call, so "drawn upside down"
            # can never pass just because today's demo data happened to be flat.
            det = page.evaluate("""() => {
              const W = window.__app.Watchlist;
              const row = document.querySelector('#wl-list .wl-trow');
              const cell = row.querySelector('.wl-c-spark');
              const sym = row.dataset.sym;
              const saved = (W.ref[sym] || {}).closes;
              const read = () => {
                const cv = cell.querySelector('canvas.wl-spark');
                if (!cv) return { err: 'no canvas' };
                const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
                const w = cv.width, h = cv.height;
                const colTop = new Array(w).fill(-1);
                let red = 0, green = 0;
                for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
                  const i = (y * w + x) * 4;
                  if (d[i + 3] < 8) continue;
                  if (colTop[x] < 0) colTop[x] = y;
                  if (d[i] > 170 && d[i + 1] < 130) red++;
                  else if (d[i + 1] > 130 && d[i] < 130) green++;
                }
                return { top0: colTop[0], topN: colTop[w - 1], ink: colTop.filter((v) => v >= 0).length, red, green };
              };
              const paint = (closes) => {
                W.ref[sym] = Object.assign({}, W.ref[sym], { closes });
                W.drawSpark(cell, sym);
                return read();
              };
              const up = paint(Array.from({ length: 30 }, (_, i) => 100 + i));
              const down = paint(Array.from({ length: 30 }, (_, i) => 129 - i));
              W.ref[sym] = Object.assign({}, W.ref[sym], { closes: saved });
              W.drawSpark(cell, sym);
              return { up, down };
            }""")
            check('a known rising series is drawn rising and green; a falling one falling and red',
                  det['up']['top0'] > det['up']['topN'] and det['up']['green'] > 0 and det['up']['red'] == 0
                  and det['down']['top0'] < det['down']['topN'] and det['down']['red'] > 0
                  and det['down']['green'] == 0,
                  det)

            off = page.evaluate("""() => {
              const W = window.__app.Watchlist;
              W.view.spark = false;
              W.render();
              return document.querySelectorAll('#wl-list .wl-trow canvas.wl-spark').length;
            }""")
            check('turning the column off removes the canvases', off == 0, off)
            page.evaluate("""() => {
              const W = window.__app.Watchlist;
              W.view.spark = true;
              W.render();
            }""")
            off2 = page.evaluate("""() => {
              const W = window.__app.Watchlist;
              const n = document.querySelectorAll('#wl-list .wl-trow canvas.wl-spark').length;
              W.view.table = false;
              W.render();
              return { n, compact: document.querySelectorAll('#wl-list canvas.wl-spark').length };
            }""")
            check('it repaints when re-enabled, and compact mode does not show it',
                  off2['n'] > 0 and off2['compact'] == 0, off2)

            # ---------------- delete the active list --------------------
            print('  -- deleting the ACTIVE list moves the pointer --')
            deleted = page.evaluate("""() => {
              const W = window.__app.Watchlists;
              const crypto = W.lists().find((l) => l.name === 'Crypto');
              W.setActive(crypto.id);
              const ok = W.remove(crypto.id);
              return { ok, activeId: W.activeId(), left: W.lists().map((l) => l.name) };
            }""")
            check('the delete succeeded', deleted.get('ok') is True, deleted)
            check('one list remains', len(deleted.get('left', [])) == 1, deleted.get('left'))
            check('the active id points at the survivor, not the dead id',
                  deleted.get('activeId') != 'wl-crypto', deleted.get('activeId'))
            page.evaluate("() => { window.__app.Watchlist.render(); window.__app.Watchlist.renderSwitcher(); }")
            settle(page, "() => document.querySelectorAll('#wl-list .wl-row').length > 0")
            st5 = page.evaluate(STATE_JS)
            check('the label shows the survivor', st5['label'] == 'My symbols', st5['label'])
            check('the panel is not empty after the delete',
                  len(page.evaluate("""() => [...document.querySelectorAll('#wl-list .wl-row[data-sym]')]""")) > 0)

            # ---------------- the last list cannot go -------------------
            print('  -- the last list cannot be deleted --')
            last = page.evaluate("""() => {
              const W = window.__app.Watchlists;
              const only = W.lists()[0];
              return { ok: W.remove(only.id), left: W.lists().length };
            }""")
            check('deleting the last list is refused', last.get('ok') is False, last)
            check('the list is still there', last.get('left') == 1, last.get('left'))

            # ---------------- the legacy key is not lost ----------------
            print('  -- the legacy key follows the active list (downgrade safety) --')
            st6 = page.evaluate(STATE_JS)
            check('mt5_wl_lists holds the named model', isinstance(st6.get('stored'), dict), type(st6.get('stored')).__name__)
            check('mt5_watchlist still mirrors it (a downgrade finds its data)',
                  isinstance(st6.get('legacy'), list) and st6['legacy'] == st6['appWatchlist'],
                  st6.get('legacy'))

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND310 watchlists E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND310 watchlists E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
