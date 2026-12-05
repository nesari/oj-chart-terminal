#!/usr/bin/env python3
"""ROUND353 / roadmap P13-03 — the final sweep.

The roadmap asks for one pass over every surface in both themes, in a browser as
well as the desktop shell. "Looks fine" is not a gate, so the sweep asserts the
three things a theme or locale bug actually breaks:

  1. EVERY RIGHT-PANEL TAB OPENS AND RENDERS — a tab that throws or paints an empty
     shell on one theme is a surface that is broken half the time.
  2. TEXT STAYS LEGIBLE — computed foreground and background must have a real
     contrast ratio, on both themes. A token left at a dark value on the light theme
     is exactly the bug a "sweep" is for.
  3. NO CONSOLE ERRORS anywhere in the pass — a theme switch that throws is a switch
     a user loses their settings to.

Run: python tests/archive/e2e/e2e_round316_sweep.py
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
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9105')), int(os.environ.get('MT5_WS_PORT', '8958'))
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
            page.on('pageerror', lambda e: errs.append(str(e)))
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
            page.wait_for_timeout(1500)

            # ---------------- 1. every tab, in both themes ----------------
            # ROUND353: `tester` is a rail button that opens the BOTTOM dock, not a
            # right-panel body - it has no `#tab-tester`, so including it here would
            # assert a surface that was never meant to exist.
            tabs = page.evaluate("() => [...document.querySelectorAll('#right-tabs .rt-btn[data-tab]')].map((b) => b.dataset.tab)")
            tabs = [t for t in tabs if t != 'tester']
            check('the rail has the right-panel tabs (the tester is a dock, not a body)',
                  len(tabs) >= 8, tabs)

            for theme in ('dark', 'light'):
                print(f'  -- every panel tab renders on the {theme} theme --')
                page.evaluate(f"() => window.__app.Theme.apply('{theme}')")
                page.wait_for_timeout(400)
                ok_all = []
                for t in tabs:
                    r = page.evaluate("""(tab) => {
                      try {
                        window.__app.RightPanel.showTab(tab);
                      } catch (e) { return { err: String(e && e.message || e) }; }
                      const el = document.getElementById('tab-' + tab);
                      if (!el) return { missing: true };
                      const vis = !el.classList.contains('hidden');
                      const txt = (el.textContent || '').trim();
                      return { err: null, missing: false, vis, len: txt.length,
                               h: el.getBoundingClientRect().height };
                    }""", t)
                    ok_all.append((t, r))
                broken = [t for (t, r) in ok_all if r.get('err') or r.get('missing')]
                hidden = [t for (t, r) in ok_all if not r.get('err') and not r.get('vis')]
                stubs = [t for (t, r) in ok_all if not r.get('err') and r.get('vis') and (r.get('len') or 0) < 3]
                check(f'{theme}: every tab opens without throwing', len(broken) == 0, broken)
                check(f'{theme}: every tab becomes visible', len(hidden) == 0, hidden)
                check(f'{theme}: no tab renders an empty shell', len(stubs) == 0, stubs)

            # ---------------- 2. contrast on both themes ----------------
            print('  -- text stays legible on both themes --')
            for theme in ('dark', 'light'):
                page.evaluate(f"() => window.__app.Theme.apply('{theme}')")
                page.wait_for_timeout(350)
                page.evaluate("() => window.__app.RightPanel.showTab('datawindow')")
                page.wait_for_timeout(250)
                ratio = page.evaluate("""() => {
                  /* a real contrast ratio on body text — a dark token left on the
                     light theme is exactly what a sweep exists to catch */
                  const parse = (c) => {
                    const m = /rgba?\\(([^)]+)\\)/.exec(c || '');
                    if (!m) return null;
                    const p = m[1].split(',').map((x) => parseFloat(x));
                    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
                  };
                  const lum = (c) => {
                    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
                    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
                  };
                  /* walk up for a non-transparent background */
                  const bgOf = (el) => {
                    let n = el;
                    while (n) {
                      const c = parse(getComputedStyle(n).backgroundColor);
                      if (c && c.a > 0.5) return c;
                      n = n.parentElement;
                    }
                    return { r: 255, g: 255, b: 255, a: 1 };
                  };
                  const body = document.querySelector('#right-content .rhead') || document.body;
                  const fg = parse(getComputedStyle(body).color) || { r: 0, g: 0, b: 0, a: 1 };
                  const bg = bgOf(body);
                  const L1 = lum(fg), L2 = lum(bg);
                  const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
                  return { ratio: Math.round(ratio * 100) / 100, fg: getComputedStyle(body).color,
                           bg: getComputedStyle(body).backgroundColor,
                           light: document.body.classList.contains('theme-light') };
                }""")
                check(f'{theme}: the theme class really applied',
                      ratio.get('light') == (theme == 'light'), ratio)
                check(f'{theme}: body text has a real contrast ratio (>= 3:1)',
                      (ratio.get('ratio') or 0) >= 3, ratio)

            # ---------------- 3. the chart still draws after switching back ----------------
            print('  -- the chart survives a theme round-trip --')
            page.evaluate("() => window.__app.Theme.apply('dark')")
            page.wait_for_timeout(600)
            ink = page.evaluate("""() => {
              const pane = window.__app.App.activePane || window.__app.App.panes[0];
              const cv = pane.mainWrap ? pane.mainWrap.querySelector('canvas') : null;
              if (!cv) return -1;
              const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
              let n = 0;
              for (let i = 3; i < d.length; i += 4 * 97) if (d[i] > 8) n++;
              return n;
            }""")
            check('the chart still draws ink after the round-trip', (ink or 0) > 100, ink)

            # ---------------- 4. the documented boot theme ----------------
            # ROUND62 made this DELIBERATE: the app always opens in DARK. The toggle
            # works and persists for the session, but a launch starts from the
            # factory default. Asserting "light survives a reload" was asserting
            # against a decision, not a bug.
            print('  -- every launch opens on the documented dark theme --')
            page.evaluate("() => window.__app.Theme.apply('light')")
            page.wait_for_timeout(300)
            page.reload()
            page.wait_for_selector('#login-screen', timeout=15000)
            page.click('#card-demo')
            page.click('#login-connect')
            page.wait_for_selector('#app:not(.hidden)', timeout=25000)
            page.wait_for_function(
                "() => window.__app && window.__app.App.panes.length && window.__app.App.panes[0].bars.length > 300",
                timeout=25000)
            page.wait_for_timeout(1000)
            booted = page.evaluate("""() => ({
              light: document.body.classList.contains('theme-light'),
              mode: window.__app.Theme.mode,
            })""")
            check('the app opens DARK after a light session (round 62, by design)',
                  booted.get('light') is False and booted.get('mode') == 'dark', booted)

            check('no console errors across the whole sweep', len(errs) == 0, errs[:5])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND353 sweep E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND353 sweep E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
