#!/usr/bin/env python3
"""ROUND155 e2e — table dashboards render as DOM on the live app.

Boots demo feed + renderer, then for each dashboard script
(LuxAlgo Sessions, Wyckoff):
  [1] adds the script from the repo corpus (input dashboard flag ON),
  [2] asserts .pine-table divs exist in the DOM with real cell text
      (e.g. "Sessions [LuxAlgo]"), zero page errors;
  [3] eye-off hides the tables, eye-on restores them.
"""
import http.server, functools, os, socket, subprocess, sys, threading, time, json

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
PORT_HTTP, PORT_WS = 8955, 8883
FAILS = []

try:
    sys.stdout.reconfigure(encoding='utf-8')
except Exception:
    pass

def check(name, cond, extra=''):
    print(('  ✓ ' if cond else '  ✗ ') + name + ((' — ' + str(extra)) if (not cond and extra != '') else ''))
    if not cond:
        FAILS.append(name)

def wait_port(port, timeout=25):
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

ADD_JS = """async ({name, src, flagTitle}) => {
  const A = window.__app;
  const pane = A.App.panes[0];
  /* ROUND365: pass the flag at creation like a saved layout, instead of
     adding with defaults and rebuilding 2.5s later. The old flow left the
     default full pass running while a second full pass started; on Wyckoff's
     5000 bars the extra pass pushed the suite past the gate's 90s ceiling. */
  const { compile } = await import('/core/pine/compile.js');
  const c = compile(src);
  const ci = c.ok ? c.collectInputs({
    tfSec: (A.App.tfById[pane.tf] || {}).sec || 60, symbol: pane.symbol,
    mintick: 0.00001, serverOffSec: 0,
  }) : { ok: false };
  const defs = (ci.ok && ci.inputs) || [];
  const def = defs.find((d) => d.title === flagTitle);
  const inputs = {};
  if (def) inputs[def.id] = true;
  const rec = A.PineScriptsStore.create(name, src);
  const inst = A.PineUI.add(pane, rec.id, inputs);
  return { instId: inst.id, flagFound: !!def };
}"""

ENGINE_JS = """(instId) => {
  const A = window.__app;
  const pane = A.App.panes[0];
  const st = A.PineUI.debug(pane).find((s) => s.adapter && s.adapter.inst && s.adapter.inst.id === instId);
  if (!st) return { status: 'missing', tables: 0, cells: 0, err: '' };
  let cells = 0, tables = 0;
  if (st.status === 'ok' && st.rt && st.rt.store && st.rt.store.table) {
    for (const t of st.rt.store.table.values()) {
      tables++;
      for (const c of t.cells.values()) if (c.text) cells++;
    }
  }
  return { status: st.status, tables, cells, err: JSON.stringify((st.errors || []).slice(0, 1)) };
}"""

TABLES_JS = """(instId) => {
  const sel = '.pine-table[data-inst="' + instId + '"]';
  const tables = [...document.querySelectorAll(sel)].filter((t) => !t.classList.contains('hidden'));
  const texts = tables.map((t) => t.textContent).join(' | ');
  const cellEls = [...document.querySelectorAll(sel + ':not(.hidden) .pine-tcell')];
  const filled = cellEls.filter((d) => d.textContent.trim() !== '').length;
  return { n: tables.length, cells: cellEls.length, filled, texts: texts.slice(0, 2000) };
}"""

EYE_JS = """(instId) => {
  const A = window.__app;
  const pane = A.App.panes[0];
  A.PineUI.toggleVisible(pane, instId);
}"""


def poll(fn, timeout=45.0, done=lambda v: True):
    """Condition-based wait (ROUND365: no fixed sleep after an action)."""
    deadline = time.time() + timeout
    val = fn()
    while not done(val) and time.time() < deadline:
        time.sleep(0.2)
        val = fn()
    return val

def main():
    threading.Thread(target=serve_http, daemon=True).start()
    env = dict(os.environ, MT5_WS_PORT=str(PORT_WS))
    prov = subprocess.Popen([sys.executable, os.path.join(ROOT, 'provider', 'demo.py')],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env)
    if not (wait_port(PORT_HTTP) and wait_port(PORT_WS)):
        print('http/provider did not come up'); prov.terminate(); return 1
    corpus = os.path.join(ROOT, 'fixtures', 'pine', 'corpus')
    cases = [
        ('Sessions155', 'sessions.pine', 'Dashboard', 'Sessions [LuxAlgo]'),
        ('Wyckoff155', 'wyckoff.pine', 'Show Status Table', 'Structure'),
    ]
    try:
        from playwright.sync_api import sync_playwright
        with sync_playwright() as p:
            try:
                browser = p.chromium.launch(args=['--no-sandbox', '--disable-dev-shm-usage'])
            except Exception:
                browser = p.chromium.launch(channel='chrome', args=['--no-sandbox', '--disable-dev-shm-usage'])
            page = browser.new_page(viewport={'width': 1560, 'height': 900})
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.goto(f'http://127.0.0.1:{PORT_HTTP}/renderer/index.html?ws=127.0.0.1:{PORT_WS}')
            page.wait_for_timeout(900)
            page.click('#login-connect')
            page.wait_for_selector('#app:not(.hidden)', timeout=20000)
            page.wait_for_function("() => window.__app && window.__app.App.panes.length && window.__app.App.panes[0].bars.length > 100", timeout=25000)
            for name, f, flag, needle in cases:
                with open(os.path.join(corpus, f), encoding='utf-8') as fh:
                    src = fh.read()
                r = page.evaluate(ADD_JS, {'name': name, 'src': src, 'flagTitle': flag})
                e = poll(lambda: page.evaluate(ENGINE_JS, r['instId']),
                         timeout=45.0 if r['flagFound'] else 1.0,
                         done=lambda v: (v['status'] == 'ok' and v['cells'] > 0) or v['status'] == 'error')
                print('    engine:', e.get('cells'), e.get('status'), str(e.get('err'))[:160])
                check(name + ' flag input found', r['flagFound'] is True, r)
                dom = lambda: page.evaluate(TABLES_JS, r['instId'])
                t = poll(dom, timeout=8.0, done=lambda v: v['n'] >= 1 and v['cells'] > 5)
                check(name + ' tables in DOM', t['n'] >= 1, t)
                check(name + ' cells rendered', t['cells'] > 5, t['cells'])
                check(name + ' cells filled', t['filled'] > 5, t)
                check(name + ' real text ("%s")' % needle, needle in t['texts'], t['texts'][:120])
                page.evaluate(EYE_JS, r['instId'])
                t2 = poll(dom, timeout=5.0, done=lambda v: v['n'] == 0)
                check(name + ' eye-off hides tables', t2['n'] == 0, t2)
                page.evaluate(EYE_JS, r['instId'])
                t3 = poll(dom, timeout=5.0, done=lambda v: v['n'] >= 1 and v['cells'] > 5)
                check(name + ' eye-on restores tables', t3['n'] >= 1, t3)
            check('zero page errors', len(errors) == 0, errors[:3])
            browser.close()
    finally:
        prov.terminate()
    print('ROUND155: %d failed' % len(FAILS) if FAILS else 'ROUND155: all green')
    return 1 if FAILS else 0

if __name__ == '__main__':
    sys.exit(main())
