#!/usr/bin/env python3
"""R339 — the price-scale menu and the status line (roadmap P8-03).

WHY THIS SUITE EXISTS
  The unit gate pins the option model. This drives the real chart, because a menu can
  be perfectly modelled and still: open at the wrong place, apply nothing, or disagree
  with the axis it claims to describe:

    1. right-click ON the price axis opens "Price scale"; a right-click on the PLOT
       does not (the axis is the target, not the whole chart);
    2. choosing Logarithmic really changes the ENGINE mode AND the pane flag, and the
       menu re-opens with it checked;
    3. Invert is INDEPENDENT: log + invert can both be on, and choosing Percent keeps
       invert;
    4. margins are applied to the price scale and re-open as checked;
    5. the choice PERSISTS and survives a pane rebuild (the flag is what the data path
       re-reads);
    6. the status line refuses to turn off its LAST field.

Run: python tests/archive/e2e/e2e_round339_scale_menu.py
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
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9128')), int(os.environ.get('MT5_WS_PORT', '8978'))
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


def pane_geo(page):
    return page.evaluate("""() => {
      const A = window.__app;
      const p = A.App.activePane || A.App.panes[0];
      const r = (p.mainWrap || p.chart.chartElement().parentElement).getBoundingClientRect();
      let aw = 60;
      try { aw = p.chart.priceScale('right').width() || aw; } catch (e) {}
      return { ax: r.right - aw / 2, ay: r.top + 120, mx: r.left + r.width / 2, my: r.top + 120,
               right: r.right, aw: aw };
    }""")


def open_menu(page, geo):
    page.mouse.click(geo['ax'], geo['ay'], button='right')
    page.wait_for_selector('.popup', timeout=4000)


def menu_state(page, geo):
    open_menu(page, geo)
    st = page.evaluate("""() => {
      const pop = document.querySelector('.popup');
      if (!pop) return null;
      const items = Array.from(pop.querySelectorAll('.pu-item')).map((b) => ({
        text: b.textContent.trim(), hl: b.classList.contains('hl'),
      }));
      const titles = Array.from(pop.querySelectorAll('.pu-title')).map((t) => t.textContent.trim());
      return { items, titles };
    }""")
    page.mouse.click(geo['mx'], geo['my'])  # dismiss (any outside click closes it)
    page.wait_for_timeout(80)
    return st


def click_item(page, geo, text):
    open_menu(page, geo)
    page.click('.popup .pu-item:has-text("%s")' % text)
    page.wait_for_timeout(120)


def scale_state(page):
    return page.evaluate("""() => {
      const A = window.__app;
      const p = A.App.activePane || A.App.panes[0];
      const ps = p.chart.priceScale('right');
      const o = ps.options();
      return { mode: o.mode, invertEngine: o.invertScale === true,
               margins: o.scaleMargins, log: p.logScale === true, pct: p.pctScale === true,
               invert: p.invertScale === true,
               logBtn: document.getElementById('scale-log-btn')?.classList.contains('on') || false,
               pctBtn: document.getElementById('scale-pct-btn')?.classList.contains('on') || false };
    }""")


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
            geo = pane_geo(page)

            # ---------------- 1. the menu opens ON the axis only ----------------
            print('  -- the axis menu opens on a right-click over the price scale --')
            open_menu(page, geo)
            shape = page.evaluate("""() => {
              const pop = document.querySelector('.popup');
              return pop ? { text: pop.textContent, items: pop.querySelectorAll('.pu-item').length,
                             titles: Array.from(pop.querySelectorAll('.pu-title')).map((t) => t.textContent) } : null;
            }""")
            check('a right-click on the axis opens a popup', shape is not None, shape)
            if shape:
                for label in ('Linear', 'Logarithmic', 'Percent', 'Invert scale', 'Tight'):
                    check('the menu offers "%s"' % label, label in shape['text'], shape['text'][:160])
                check('the groups are titled', 'Scale' in shape['titles'] and 'Margins' in shape['titles'],
                      shape['titles'])
                check('it is a real menu, not one item', shape['items'] >= 10, shape['items'])
            page.mouse.click(geo['mx'], geo['my'])
            page.wait_for_timeout(120)

            # a right-click in the MIDDLE of the plot must NOT open the scale menu
            page.mouse.click(geo['mx'], geo['my'], button='right')
            page.wait_for_timeout(200)
            mid = page.evaluate("""() => {
              const pop = document.querySelector('.popup');
              return pop ? pop.textContent : null;
            }""")
            check('a right-click on the PLOT does not open the price-scale menu',
                  mid is None or 'Price scale' not in mid, mid)
            page.keyboard.press('Escape')
            page.wait_for_timeout(80)

            # ---------------- 2. Logarithmic reaches the ENGINE and the FLAG ----------------
            print('  -- choosing Logarithmic changes the engine AND the flag --')
            click_item(page, geo, 'Logarithmic')
            st = scale_state(page)
            check('the engine is in log mode', st['mode'] == 1, st)
            check('the pane flag says log', st['log'] is True and st['pct'] is False, st)
            check('the toolbar Log button lit up', st['logBtn'] is True, st)
            m = menu_state(page, geo)
            hl = [i['text'] for i in (m or {}).get('items', []) if i.get('hl')]
            check('re-opening the menu shows Logarithmic checked', any('Logarithmic' in x for x in hl), hl)
            check('and Linear is NOT checked', not any(x.strip() == 'Linear' for x in hl), hl)

            # ---------------- 3. invert is INDEPENDENT of the mode ----------------
            print('  -- invert is independent of the scale mode --')
            click_item(page, geo, 'Invert scale')
            st = scale_state(page)
            check('invert flips the price axis in the ENGINE', st['invertEngine'] is True, st)
            check('and the pane flag', st['invert'] is True, st)
            check('the scale is STILL logarithmic', st['mode'] == 1 and st['log'] is True, st)
            m = menu_state(page, geo)
            hl = [i['text'] for i in (m or {}).get('items', []) if i.get('hl')]
            check('the menu shows BOTH log and invert checked',
                  any('Logarithmic' in x for x in hl) and any('Invert scale' in x for x in hl), hl)

            click_item(page, geo, 'Percent')
            st = scale_state(page)
            check('Percent changes the engine mode', st['mode'] == 2, st)
            check('Percent CLEARS the log flag', st['log'] is False and st['pct'] is True, st)
            check('and invert SURVIVES the mode change', st['invert'] is True and st['invertEngine'] is True, st)
            check('the toolbar % button lit and Log went dark', st['pctBtn'] is True and st['logBtn'] is False, st)

            # ---------------- 4. margins ----------------
            print('  -- the margin presets reach the price scale --')
            click_item(page, geo, 'Tight')
            st = scale_state(page)
            mg = st.get('margins') or {}
            check('the price scale margins are tight', abs((mg.get('top') or -1) - 0.02) < 0.001
                  and abs((mg.get('bottom') or -1) - 0.02) < 0.001, mg)
            m = menu_state(page, geo)
            hl = [i['text'] for i in (m or {}).get('items', []) if i.get('hl')]
            check('the menu re-opens with Tight checked', any(x.strip() == 'Tight' for x in hl), hl)

            # ---------------- 5. the choice PERSISTS across a pane rebuild ----------------
            print('  -- the choice is persisted and survives a rebuild --')
            click_item(page, geo, 'Logarithmic')
            stored = page.evaluate("""() => {
              const b = JSON.parse(localStorage.getItem('mt5_boot_panes') || 'null');
              return b && b.panes && b.panes[0] ? b.panes[0].scale : null;
            }""")
            check('the scale is written into the saved pane record',
                  stored is not None and stored.get('log') is True, stored)
            rebuilt = page.evaluate("""async () => {
              const A = window.__app;
              A.Manager.setLayout(A.App.layout, false);
              await new Promise((r) => setTimeout(r, 900));
              const p = A.App.panes[0];
              return { log: p.logScale === true, pct: p.pctScale === true,
                       mode: p.chart.priceScale('right').options().mode,
                       invert: p.invertScale === true,
                       invertEngine: p.chart.priceScale('right').options().invertScale === true };
            }""")
            check('after the rebuild the pane flag is still log', rebuilt.get('log') is True, rebuilt)
            check('and the ENGINE is still in log mode', rebuilt.get('mode') == 1, rebuilt)
            check('invert survived too', rebuilt.get('invert') is True and rebuilt.get('invertEngine') is True,
                  rebuilt)

            # tidy up the chart state for the remaining checks
            geo = pane_geo(page)
            click_item(page, geo, 'Linear')
            st = scale_state(page)
            check('Linear clears both flags', st['mode'] == 0 and st['log'] is False and st['pct'] is False, st)

            # ---------------- 6. the status line cannot be emptied ----------------
            print('  -- the status line refuses to drop its last field --')
            guard = page.evaluate("""() => {
              const A = window.__app;
              const S = A.Settings;
              const keys = ['stBarTime', 'stValues', 'stBarChange', 'stVolume', 'stLastDayChange', 'stSpread'];
              const before = {};
              for (const k of keys) before[k] = S.conf[k];
              /* turn everything off except one */
              for (let i = 1; i < keys.length; i++) S.set(keys[i], false);
              const oneLeft = keys.filter((k) => S.conf[k] !== false).length;
              /* now try to kill the last one */
              S.set(keys[0], false);
              const stillOn = keys.filter((k) => S.conf[k] !== false).length;
              /* measured BEFORE the restore, or this reads the restored value */
              const refused = S.conf[keys[0]] !== false;
              /* restore */
              for (const k of keys) { if (before[k] !== undefined) S.set(k, before[k]); }
              return { oneLeft, stillOn, refused };
            }""")
            check('exactly one field can be left on', guard.get('oneLeft') == 1, guard)
            check('turning that LAST field off is refused', guard.get('stillOn') == 1, guard)
            check('and the refused field is still on', guard.get('refused') is True, guard)

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND339 scale menu E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND339 scale menu E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
