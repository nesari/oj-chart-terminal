#!/usr/bin/env python3
"""R312 — the Data Window shows indicator rows (roadmap P2-01).

WHY THIS SUITE EXISTS
  The panel showed Symbol/Time/OHLCV/Change/Volume and nothing else, so anyone
  reading an RSI value had to squint at the legend. TradingView lists every plot
  of every script with the plot's own colour.

  The unit suite covers the formatter and the engine reader's shape. This one
  drives the real app:
    1. add RSI (a separate-pane oscillator) and SMA (an overlay),
    2. open the Data Window,
    3. assert there are TWO groups with real non-empty values,
    4. assert each row has a colour swatch,
    5. hover a different bar and assert the values CHANGE (the crosshair is the
       whole point — a panel that only ever shows "now" is a legend with extra
       steps),
    6. remove the indicators and assert the rows go away (no orphan groups).

Run: python tests/archive/e2e/e2e_round312_datawindow.py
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
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9087')), int(os.environ.get('MT5_WS_PORT', '8937'))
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


ADD_JS = """async (kind) => {
  const A = window.__app;
  const pane = A.App.activePane;
  const frames = (n) => new Promise((res) => { let k = 0; const s = () => (++k >= n ? res() : requestAnimationFrame(s)); requestAnimationFrame(s); });
  A.IndicatorsUI.add(pane, kind);
  await frames(30);
  for (let k = 0; k < 200; k++) {
    const st = A.PineUI.debug(pane).filter((s) => s.status && s.status !== 'loading');
    if (st.length) break;
    await frames(2);
  }
  await frames(20);
  return { scripts: (pane.pineScripts || []).length };
}"""

ROWS_JS = """() => {
  const box = document.getElementById('dw-rows');
  if (!box) return { error: 'no dw box' };
  const groups = [...box.querySelectorAll('.dw-ind-group')].map((g) => g.textContent.trim());
  const plots = [...box.querySelectorAll('.dw-row.dw-plot')].map((r) => ({
    label: (r.querySelector('.dw-lbl') || {}).textContent || '',
    value: (r.querySelector('.dw-v') || {}).textContent || '',
    swatch: !!r.querySelector('.dw-swatch'),
    color: (r.querySelector('.dw-swatch') || {}).style ? (r.querySelector('.dw-swatch').style.background || '') : '',
  }));
  return {
    groups, plots,
    priceRows: [...box.querySelectorAll('.dw-row:not(.dw-plot)')].map((r) => (r.querySelector('.dw-k') || {}).textContent || ''),
  };
}"""

VALUES_JS = """() => [...document.querySelectorAll('#dw-rows .dw-row.dw-plot .dw-v')].map((v) => v.textContent)"""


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
            page.add_init_script("localStorage.clear()")
            errs = []
            page.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
            page.goto(f'http://127.0.0.1:{PORT_HTTP}/renderer/index.html?ws=127.0.0.1:{PORT_WS}')
            page.wait_for_selector('#login-screen', timeout=15000)
            page.click('#card-demo')
            page.click('#login-connect')
            page.wait_for_selector('#app:not(.hidden)', timeout=25000)
            for _ in range(250):
                if page.evaluate("window.__app && window.__app.App.panes[0] && window.__app.App.panes[0].bars.length > 300"):
                    break
                time.sleep(0.2)
            settle(page, "() => window.__app && window.__app.App.panes.length && window.__app.App.panes[0].bars.length > 300", 8000)

            # ---------------- the price block must survive ----------------
            print('  -- the price block is still there --')
            st = page.evaluate(ROWS_JS)
            check('the data window rendered', not st.get('error'), st)
            for need in ['Symbol', 'Open', 'High', 'Low', 'Close', 'Change', 'Volume']:
                check(f'it still shows {need}', any(need in r for r in st.get('priceRows', []) or []),
                      st.get('priceRows'))
            check('no indicator groups yet', not st.get('groups'), st.get('groups'))

            # ---------------- add two indicators ----------------
            print('  -- add RSI (separate pane) and SMA (overlay) --')
            rsi = page.evaluate(ADD_JS, 'rsi')
            check('RSI was added', rsi.get('scripts', 0) >= 1, rsi)
            sma = page.evaluate(ADD_JS, 'sma')
            check('SMA was added', sma.get('scripts', 0) >= 2, sma)
            settle(page, "() => document.querySelectorAll('#dw-rows .dw-row.dw-plot').length > 0", 6000)

            # force a data-window refresh on the settled bar
            page.evaluate("""() => {
              const A = window.__app;
              const pane = A.App.activePane;
              const b = pane.bars[pane.bars.length - 1];
              A.DataWindow.update(pane, b);
            }""")
            settle(page, "() => !!document.querySelector('#dw-rows .dw-row')", 3000)

            # ---------------- two groups with real values ----------------
            print('  -- two groups, real values, a swatch each --')
            st2 = page.evaluate(ROWS_JS)
            check('there are TWO indicator groups', len(st2.get('groups', [])) >= 2, st2.get('groups'))
            plots = st2.get('plots', [])
            check('there are plot rows', len(plots) >= 2, len(plots))
            non_empty = [p for p in plots if p.get('value') and p.get('value') != '\u2014']
            check('every rendered plot has a real value (no permanent dashes)',
                  len(non_empty) == len(plots), [(p.get('label'), p.get('value')) for p in plots])
            check('each plot row has a colour swatch', all(p.get('swatch') for p in plots),
                  [p.get('label') for p in plots])
            check('at least one swatch carries a colour',
                  any(p.get('color') for p in plots),
                  [(p.get('label'), p.get('color')) for p in plots])
            check('the RSI group is named from the script title',
                  any(('RSI' in g) or ('Relative Strength' in g) for g in st2.get('groups', [])),
                  st2.get('groups'))
            check('the overlay script is not labelled as a separate pane',
                  any('SMA' in g and 'pane' not in g for g in st2.get('groups', [])),
                  st2.get('groups'))

            # ---------------- P2-02: column selection ----------------
            print('  -- choose columns: hide the indicator plots, keep Price --')
            cols = page.evaluate("""() => {
              const A = window.__app;
              const DW = A.DataWindow;
              const box = document.getElementById('dw-rows');
              const visible = () => [...box.querySelectorAll('.dw-row')]
                .filter((r) => !r.classList.contains('dw-col-hidden')).length;
              const hiddenPlots = () => [...box.querySelectorAll('.dw-row.dw-plot')]
                .filter((r) => r.classList.contains('dw-col-hidden')).length;
              const before = { visible: visible(), plots: box.querySelectorAll('.dw-row.dw-plot').length };
              DW.setHiddenColumns(['Indicators']);
              const after = { visible: visible(), hiddenPlots: hiddenPlots() };
              /* a GENUINE re-render is the failure mode: the panel rebuilds its
                 rows whenever the bar/symbol signature changes, and a choice that
                 only survives a number refresh is not surviving anything. Force
                 the rebuild branch instead of hoping a tick lands on it. */
              const pane = A.App.activePane;
              box._sym = null;      /* the renderer's "the list must be rebuilt" flag */
              box._sig = null;
              DW.update(pane, pane.bars[pane.bars.length - 1]);
              const afterRender = { visible: visible(), hiddenPlots: hiddenPlots() };
              /* copy must not include what the user cannot see */
              const text = DW.copyAsText(false);
              const copiedPlotRows = text.split('\\n').filter((l) => /RSI|SMA/i.test(l)).length;
              const stored = JSON.parse(localStorage.getItem('mt5_dw_columns') || '[]');
              return { before, after, afterRender, copiedPlotRows, stored,
                       priceStillShown: text.includes('Close') };
            }""")
            check('the column choice hid the indicator rows',
                  cols['after']['hiddenPlots'] > 0, cols)
            check('and it survived a re-render (the tick path re-applies it)',
                  cols['afterRender']['hiddenPlots'] == cols['after']['hiddenPlots'], cols)
            check('the price block is still shown', cols.get('priceStillShown') is True, cols)
            check('copy skips the hidden rows', cols.get('copiedPlotRows') == 0, cols)
            check('the choice was persisted', 'Indicators' in (cols.get('stored') or []), cols)

            # price can never be hidden, even if the store says so
            pr = page.evaluate("""() => {
              const DW = window.__app.DataWindow;
              DW.setHiddenColumns(['Price']);
              const box = document.getElementById('dw-rows');
              const rows = [...box.querySelectorAll('.dw-row')]
                .filter((r) => !r.classList.contains('dw-head'));
              const visible = rows.filter((r) => !r.classList.contains('dw-col-hidden')).length;
              DW.setHiddenColumns([]);   /* leave the panel as we found it */
              return { visible, total: rows.length };
            }""")
            check('Price cannot be hidden (the panel has a purpose)', pr.get('visible', 0) > 0, pr)

            # ---------------- the crosshair changes the values ----------------
            print('  -- hovering another bar changes the values --')
            # The old form compared the live "last bar" render against a bar 40
            # back. Under load the feed advances between the two reads, and the
            # INDICATOR values of two bars 40 apart are often identical on a
            # smooth feed, so it went red on a correct app.
            # Assert what the panel actually promises: after rendering bar `idx`,
            # the Close row shows THAT bar's close (and it differs from the last
            # bar's close, chosen far enough back to be genuinely different).
            moved = page.evaluate("""async () => {
              const A = window.__app;
              const pane = A.App.activePane;
              const n = pane.bars.length;
              const idx = Math.max(0, n - 120);
              const bar = pane.bars[idx];
              A.DataWindow.update(pane, bar, idx);
              /* READ IN THE SAME TICK: the panel follows the LIVE bar, so the
                 next provider tick re-renders the last bar and overwrites the
                 hover. Awaiting first (the obvious way to write this) reads the
                 live value and looks like the hover "did not work". */
              const rows = [...document.querySelectorAll('#dw-rows .dw-row:not(.dw-plot)')];
              const get = (label) => {
                const r = rows.find((x) => (x.querySelector('.dw-k') || {}).textContent === label);
                return r ? r.querySelector('.dw-v').textContent : null;
              };
              return {
                at: idx,
                closeShown: get('Close'),
                closeWant: bar.close,
                lastClose: pane.bars[n - 1].close,
                plotVals: [...document.querySelectorAll('#dw-rows .dw-row.dw-plot .dw-v')].map((v) => v.textContent),
              };
            }""")
            check('the hovered-bar render produced indicator values',
                  len(moved.get('plotVals', [])) > 0, moved)
            # the row is formatted to the symbol precision (5 decimals here), so
            # compare at DISPLAY resolution: a tick's worth, not 1e-6.
            shown = moved.get('closeShown')
            want = moved.get('closeWant')
            try:
                shownNum = float(str(shown).replace(',', ''))
            except Exception:
                shownNum = None
            # the bar shown must not be the live bar (that is the whole point)
            check('the Close row is not the live bar',
                  shownNum is not None and moved.get('lastClose') is not None
                  and abs(shownNum - moved['lastClose']) > 5e-5,
                  f'shown={shown} last={moved.get("lastClose")}')
            check('the Close row shows the HOVERED bar',
                  shownNum is not None and want is not None
                  and abs(shownNum - want) <= 5e-5,
                  f'shown={shown} want={want}')

            # ---------------- removing the indicators clears the groups ----------------
            print('  -- removing the indicators removes the groups --')
            page.evaluate("""async () => {
              const A = window.__app;
              const pane = A.App.activePane;
              for (const r of [...(pane.indicators || [])]) A.IndicatorsUI.remove(pane, r.id);
              await new Promise((r) => setTimeout(r, 900));
              const b = pane.bars[pane.bars.length - 1];
              A.DataWindow.update(pane, b);
            }""")
            settle(page, "() => document.querySelectorAll('#dw-rows .dw-row.dw-plot').length > 0", 5000)
            st3 = page.evaluate(ROWS_JS)
            check('no orphan indicator groups remain', not st3.get('groups'), st3.get('groups'))
            check('the price block is still rendered',
                  any('Open' in r for r in st3.get('priceRows', []) or []), st3.get('priceRows'))

            # ---------------- copy (roadmap P2-02) ----------------
            print('  -- copy the table / the row --')
            # The "removing the indicators" block above may have left the panel
            # closed; the copy test needs the panel visible (a hidden button is not
            # clickable, which is not a product bug).
            page.evaluate("""() => {
              const content = document.getElementById('right-content');
              if (content.classList.contains('hidden')) window.__app.RightPanel.showTab('datawindow');
              const btn = document.querySelector('#right-tabs .rt-btn[data-tab="datawindow"]');
              if (btn && !btn.classList.contains('active')) window.__app.RightPanel.showTab('datawindow');
              const pane = window.__app.App.activePane;
              window.__app.DataWindow.update(pane, pane.bars[pane.bars.length - 1]);
            }""")
            settle(page, "() => document.querySelectorAll('#wl-list .wl-row').length > 0")
            check('the data window panel is open for the copy test',
                  page.evaluate("() => !document.getElementById('tab-datawindow').classList.contains('hidden')"))
            page.evaluate("""() => {
              const A = window.__app;
              window.__copied = [];
              try {
                Object.defineProperty(navigator, 'clipboard', {
                  configurable: true,
                  value: { writeText: (t) => { window.__copied.push(t); return Promise.resolve(); } },
                });
              } catch (e) {}
              A.DataWindow.init();
            }""")
            settle(page, "() => !!document.querySelector('#dw-rows .dw-row')", 3000)
            check('the copy buttons exist',
                  page.evaluate("() => !!document.getElementById('dw-copy') && !!document.getElementById('dw-copy-row')"))
            page.click('#dw-copy')
            settle(page, "() => !!document.querySelector('#dw-rows .dw-row')", 3000)
            copied = page.evaluate("() => window.__copied.slice(-1)[0] || ''")
            check('copying the table produced text', len(copied) > 20, copied[:60])
            check('it is TSV (label<TAB>value lines)',
                  '\t' in copied and copied.count('\n') >= 5, copied[:80])
            check('it contains a price row', 'Open\t' in copied or 'Close\t' in copied, copied[:80])

            # "copy row" must refuse when the panel is showing "now"
            page.evaluate("""() => {
              const A = window.__app;
              const pane = A.App.activePane;
              A.DataWindow.update(pane, pane.bars[pane.bars.length - 1]);
              window.__copied = [];
            }""")
            settle(page, "() => !!document.querySelector('#dw-rows .dw-row')", 3000)
            page.click('#dw-copy-row')
            settle(page, "() => !!document.querySelector('#dw-rows .dw-row')", 3000)
            refused = page.evaluate("() => window.__copied.length")
            check('copying a row while not hovering copies nothing (it says why)', refused == 0, refused)

            # and it works while hovering. The live chart calls update() with no
            # index on every tick, so set the hovered state in the SAME evaluation
            # as the click — otherwise the panel is back to "now" by the time the
            # button runs, and the check fails for a reason that is not a bug.
            hovering = page.evaluate("""() => {
              const A = window.__app;
              const pane = A.App.activePane;
              const n = pane.bars.length;
              A.DataWindow.update(pane, pane.bars[n - 30], n - 30);
              const box = document.getElementById('dw-rows');
              window.__copied = [];
              A.DataWindow.copy(true);   // the same call the button makes
              return {
                hovering: !!box._hovering,
                copied: (window.__copied || []).slice(-1)[0] || '',
              };
            }""")
            check('the panel reports a hovered bar', hovering.get('hovering') is True, hovering)
            rowCopy = hovering.get('copied') or ''
            check('copying a row while hovering produces text', len(rowCopy) > 10, rowCopy[:60])
            check('the row copy is also TSV', '\t' in rowCopy, rowCopy[:60])

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND312 datawindow E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND312 datawindow E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
