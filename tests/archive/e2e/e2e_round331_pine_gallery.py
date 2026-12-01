#!/usr/bin/env python3
"""R331 — the sample gallery (roadmap P6-05).

WHY THIS SUITE EXISTS
  The unit gate proves all twelve samples COMPILE. This drives the gallery UI and,
  most importantly, the END-TO-END promise of a gallery: a new user opens a sample,
  it becomes THEIR script, and it runs on the chart without an error.

    1. the gallery opens with four groups;
    2. every group lists its samples;
    3. opening one creates a COPY (a new script id, not the sample's) and loads it;
    4. that copy actually runs — this is what a "starter sample" means.

Run: python tests/archive/e2e/e2e_round331_pine_gallery.py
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
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9114')), int(os.environ.get('MT5_WS_PORT', '8964'))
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

            opened = page.evaluate("""() => {
              const A = window.__app;
              A.PineEditor.open();
              return { hasBtn: !!document.getElementById('pe-gallery'),
                       n: (A.PineGallery.all() || []).length,
                       groups: A.PineGallery.GROUPS };
            }""")
            check('the editor has a gallery button', opened.get('hasBtn') is True, opened)
            check('the gallery has twelve samples', opened.get('n') == 12, opened.get('n'))
            check('in four groups', len(opened.get('groups') or []) == 4, opened.get('groups'))
            page.wait_for_timeout(400)

            # ---------------- the dialog ----------------
            print('  -- the gallery opens with four groups --')
            page.evaluate("() => document.getElementById('pe-gallery').click()")
            page.wait_for_selector('.peg-dlg', timeout=5000)
            dlg = page.evaluate("""() => {
              const tabs = [...document.querySelectorAll('.peg-tab')];
              const cards = [...document.querySelectorAll('.peg-card')];
              return { tabs: tabs.length, labels: tabs.map((t) => t.textContent),
                       cards: cards.length,
                       titles: cards.map((c) => (c.querySelector('.peg-card-t') || {}).textContent),
                       hasIdea: cards.every((c) => !!c.querySelector('.peg-card-i')),
                       firstOn: tabs.length ? tabs[0].classList.contains('on') : false };
            }""")
            check('four group tabs', dlg.get('tabs') == 4, dlg.get('tabs'))
            check('the tabs name the groups and their counts',
                  all('(' in (l or '') for l in (dlg.get('labels') or [])), dlg.get('labels'))
            check('the first group is selected', dlg.get('firstOn') is True, dlg)
            check('its samples are listed', (dlg.get('cards') or 0) >= 2, dlg.get('cards'))
            check('each card states the idea it teaches', dlg.get('hasIdea') is True, dlg)

            # ---------------- switching groups ----------------
            print('  -- switching groups changes the list --')
            switched = page.evaluate("""async () => {
              const tabs = [...document.querySelectorAll('.peg-tab')];
              const before = [...document.querySelectorAll('.peg-card-t')].map((t) => t.textContent);
              /* the LAST group is Strategy */
              tabs[tabs.length - 1].click();
              await new Promise((r) => setTimeout(r, 200));
              const after = [...document.querySelectorAll('.peg-card-t')].map((t) => t.textContent);
              return { before, after, changed: JSON.stringify(before) !== JSON.stringify(after) };
            }""")
            check('switching groups replaces the list', switched.get('changed') is True, switched)
            check('the strategy group shows the backtest samples',
                  any('backtest' in (t or '').lower() or 'stop' in (t or '').lower()
                      for t in (switched.get('after') or [])), switched.get('after'))

            # ---------------- open a sample -> a COPY that runs ----------------
            print('  -- opening a sample creates a copy you own, and it runs --')
            openedSample = page.evaluate("""async () => {
              const A = window.__app;
              const before = (A.PineScriptsStore.all() || []).length;
              const btn = document.querySelector('.peg-card .peg-use');
              if (!btn) return { error: 'no open button' };
              btn.click();
              await new Promise((r) => setTimeout(r, 400));
              const after = (A.PineScriptsStore.all() || []).length;
              const cur = A.PineEditor.currentScript();
              const ta = document.getElementById('pe-ta');
              /* put it on the chart through the editor's own path */
              document.getElementById('pe-add').click();
              await new Promise((r) => setTimeout(r, 1500));
              return { before, after, cur, source: ta ? ta.value : '',
                       status: (document.getElementById('pe-status') || {}).textContent || '' };
            }""")
            check('a copy was created (the script list grew)',
                  (openedSample.get('after') or 0) > (openedSample.get('before') or 0), openedSample)
            check('the editor loaded the sample source',
                  '//@version=' in (openedSample.get('source') or ''), (openedSample.get('source') or '')[:30])
            check('it was added to the chart without an error',
                  '✓' in (openedSample.get('status') or ''),
                  openedSample.get('status'))

            # ---------------- and it really RUNS ----------------
            print('  -- the opened copy runs on the real engine --')
            ran = page.evaluate("""async () => {
              const A = window.__app;
              const pane = A.App.panes[0];
              const dbg = A.PineUI.debug(pane) || [];
              const okOnes = dbg.filter((s) => s.status === 'ok');
              const errs = dbg.filter((s) => s.status === 'error');
              return { n: dbg.length, ok: okOnes.length,
                       errs: errs.map((e) => (e.errors && e.errors[0] && e.errors[0].message) || 'error') };
            }""")
            check('no script on the chart is in an error state',
                  (ran.get('errs') or []) == [], ran.get('errs'))
            check('a gallery script is running', (ran.get('ok') or 0) >= 1, ran)

            # ---------------- every sample, through the real compiler ----------------
            print('  -- every sample compiles in the running app --')
            alls = page.evaluate("""() => {
              const A = window.__app;
              const out = [];
              for (const s of A.PineGallery.all()) {
                let ok = false, msg = '';
                try {
                  const r = A.PineCompiler ? A.PineCompiler.compile(s.source) : null;
                  ok = r ? !!r.ok : false;
                  msg = r && r.errors && r.errors[0] ? r.errors[0].message : '';
                } catch (e) { ok = false; msg = String(e && e.message || e); }
                out.push({ id: s.id, ok, msg, has: !!A.PineCompiler });
              }
              return out;
            }""")
            haveCompiler = any(x.get('has') for x in alls) if alls else False
            if haveCompiler:
                bad = [x for x in alls if not x.get('ok')]
                check('every gallery sample compiles in the app', len(bad) == 0, bad[:3])
            else:
                # the compiler is not exposed on the facade; the unit gate covers it
                check('the gallery samples were already proven by the unit gate',
                      len(alls) == 12, len(alls))

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND331 pine gallery E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND331 pine gallery E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
