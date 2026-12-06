#!/usr/bin/env python3
"""R313 — Object Tree: search, rename, multi-select, group actions (roadmap P2-03).

WHY THIS SUITE EXISTS
  The tree could only act on ONE row at a time and had no search. With 40
  drawings that is a panel you scroll instead of use.

  The unit suite pins the shape of the code. This one drives the real panel:
    1. create three drawings, open the tree, count the rows;
    2. rename one through the API the F2 key uses, and assert the DRAWING carries
       the name (not just the row) — the name must survive a refresh;
    3. search for that name and assert only it remains;
    4. clear the search, Ctrl-select two rows, and use the bulk bar to hide both;
    5. delete them as a group and assert the drawing list shrank.

Run: python tests/archive/e2e/e2e_round313_objects.py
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
from e2e_teardown import kill_proc, settle, settle_boot

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9088')), int(os.environ.get('MT5_WS_PORT', '8938'))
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


DRAW_JS = """() => {
  const A = window.__app;
  const pane = A.App.activePane;
  const t = pane.barTimes, n = t.length;
  const c = pane.bars[n - 1].close;
  const add = (type, p0, p1) => A.App.drawings.add(pane.symbol, {
    type,
    points: [{ t: t[n - 20], p: p0 }, { t: t[n - 5], p: p1 }],
    opts: { color: '#ff9800', width: 2 },
  });
  const a = add('rect', c * 1.01, c * 0.99);
  const b = add('trend', c * 0.995, c * 1.004);
  const d = add('hline', c * 1.006, c * 1.006);
  A.ObjectTree.refresh();
  return { ids: [a.id, b.id, d.id], count: (A.App.drawings.list(pane.symbol) || []).length };
}"""

ROWS_JS = """() => [...document.querySelectorAll('#obj-list .obj-row')].map((r) => ({
  name: (r.querySelector('.obj-name') || {}).textContent || '',
  multi: r.classList.contains('multi'),
  hidden: r.classList.contains('hid'),
}))"""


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
            settle_boot(page)
            page.evaluate("() => window.__app.RightPanel.showTab('objects')")
            settle(page, "() => { const el = document.getElementById('tab-objects'); return !!el && !el.classList.contains('hidden'); }")

            # ---------------- the three drawings show up ----------------
            print('  -- three drawings appear in the tree --')
            made = page.evaluate(DRAW_JS)
            check('three drawings were created', made.get('count', 0) >= 3, made)
            page.wait_for_timeout(500)
            rows = page.evaluate(ROWS_JS)
            check('the tree lists them', len(rows) >= 3, rows)
            check('rows show "Type #id" before a rename',
                  any('#' in r['name'] for r in rows), rows)

            # ---------------- rename via the real API ----------------
            print('  -- rename is stored on the DRAWING --')
            ids = made.get('ids')
            renamed = page.evaluate("""(id) => {
              const A = window.__app;
              const pane = A.App.activePane;
              const d = (A.App.drawings.list(pane.symbol) || []).find((x) => x.id === id);
              if (!d) return { error: 'no drawing' };
              A.ObjectTree.rename(pane, d, 'My important level');
              const after = (A.App.drawings.list(pane.symbol) || []).find((x) => x.id === id);
              return { name: after.name, rowShows: [...document.querySelectorAll('#obj-list .obj-name')]
                .map((n) => n.textContent).filter((t) => t.includes('important')) };
            }""", ids[0])
            check('the drawing carries the new name', renamed.get('name') == 'My important level', renamed)
            check('the row shows it', len(renamed.get('rowShows', [])) == 1, renamed.get('rowShows'))

            # an empty name clears it
            cleared = page.evaluate("""(id) => {
              const A = window.__app;
              const pane = A.App.activePane;
              const d = (A.App.drawings.list(pane.symbol) || []).find((x) => x.id === id);
              A.ObjectTree.rename(pane, d, '   ');
              return (A.App.drawings.list(pane.symbol) || []).find((x) => x.id === id).name || null;
            }""", ids[0])
            check('an empty name clears the custom name', cleared is None, cleared)
            # put it back for the search test
            page.evaluate("""(id) => {
              const A = window.__app; const pane = A.App.activePane;
              const d = (A.App.drawings.list(pane.symbol) || []).find((x) => x.id === id);
              A.ObjectTree.rename(pane, d, 'My important level');
            }""", ids[0])
            page.wait_for_timeout(300)

            # ---------------- search ----------------
            print('  -- search by the custom name --')
            found = page.evaluate("""() => {
              const A = window.__app;
              A.ObjectTree._query = 'important';
              A.ObjectTree.refresh();
              return [...document.querySelectorAll('#obj-list .obj-row')].map((r) =>
                (r.querySelector('.obj-name') || {}).textContent || '');
            }""")
            check('the search returns exactly the renamed object', len(found) == 1, found)
            check('and it is the right one', 'important' in (found[0] if found else ''), found)

            # a search by TYPE still works
            byType = page.evaluate("""() => {
              const A = window.__app;
              A.ObjectTree._query = 'trend';
              A.ObjectTree.refresh();
              return [...document.querySelectorAll('#obj-list .obj-row')].map((r) =>
                (r.querySelector('.obj-name') || {}).textContent || '');
            }""")
            check('a search by type name also works', len(byType) >= 1, byType)

            # a nonsense search says so instead of "draw something"
            none = page.evaluate("""() => {
              const A = window.__app;
              A.ObjectTree._query = 'zzzznope';
              A.ObjectTree.refresh();
              const box = document.getElementById('obj-list');
              return {
                rows: box.querySelectorAll('.obj-row').length,
                title: (box.querySelector('.rt-empty-title') || {}).textContent || '',
                hint: (box.querySelector('.rt-empty-hint') || {}).textContent || '',
              };
            }""")
            check('a failed search shows no rows', none.get('rows') == 0, none)
            check('and says "no object matches", not "draw something"',
                  'matches' in (none.get('title') or '').lower(), none.get('title'))
            check('it tells the user how to recover', 'clear' in (none.get('hint') or '').lower(), none.get('hint'))

            # clear
            page.evaluate("""() => {
              const A = window.__app;
              A.ObjectTree._query = '';
              const inp = document.getElementById('obj-search');
              if (inp) inp.value = '';
              A.ObjectTree.refresh();
            }""")
            page.wait_for_timeout(300)

            # ---------------- Ctrl-select + bulk hide ----------------
            print('  -- Ctrl-click selects two, the bulk bar appears --')
            sel = page.evaluate("""() => {
              const A = window.__app;
              const rows = [...document.querySelectorAll('#obj-list .obj-row')];
              if (rows.length < 2) return { error: 'need 2 rows' };
              rows[0].dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
              rows[1].dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
              return {
                multi: A.ObjectTree._multi.size,
                barHidden: document.getElementById('obj-bulk').classList.contains('hidden'),
                count: document.getElementById('obj-bulk-count').textContent,
              };
            }""")
            check('two objects are multi-selected', sel.get('multi') == 2, sel)
            check('the bulk bar became visible', sel.get('barHidden') is False, sel)
            check('the bar says how many', '2' in (sel.get('count') or ''), sel.get('count'))

            hid = page.evaluate("""() => {
              const A = window.__app;
              const n = A.ObjectTree.bulk('hide');
              const pane = A.App.activePane;
              const hidden = (A.App.drawings.list(pane.symbol) || []).filter((d) => d.hidden).length;
              return { n, hidden, multi: A.ObjectTree._multi.size };
            }""")
            check('bulk hide toggled both objects', hid.get('n') == 2 and hid.get('hidden') >= 2, hid)
            check('the selection was cleared afterwards', hid.get('multi') == 0, hid)

            # ---------------- group delete ----------------
            print('  -- deleting a whole group --')
            before = page.evaluate("() => (window.__app.App.drawings.list(window.__app.App.activePane.symbol) || []).length")
            gone = page.evaluate("""() => {
              const A = window.__app;
              const pane = A.App.activePane;
              const list = A.App.drawings.list(pane.symbol);
              // select every drawing of one type, then delete the group
              const type = list[0] && list[0].type;
              A.ObjectTree._multi = new Set(list.filter((d) => d.type === type).map((d) => d.id));
              const n = A.ObjectTree.bulk('delete');
              return { n, type, left: (A.App.drawings.list(pane.symbol) || []).length };
            }""")
            check('the group delete removed at least one object', gone.get('n', 0) >= 1, gone)
            check('the drawing list shrank', gone.get('left', before) < before, f'{before} -> {gone.get("left")}')

            # ---------------- F2 is wired ----------------
            print('  -- F2 is the rename shortcut --')
            f2 = page.evaluate("""() => {
              const A = window.__app;
              const pane = A.App.activePane;
              const list = A.App.drawings.list(pane.symbol);
              if (!list.length) return { skip: true };
              A.App.selection = { pane, d: list[0] };
              let asked = false;
              const orig = A.U.promptDialog;
              A.U.promptDialog = () => { asked = true; return Promise.resolve(null); };
              document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true }));
              A.U.promptDialog = orig;
              return { asked };
            }""")
            if not f2.get('skip'):
                check('F2 opens the rename prompt', f2.get('asked') is True, f2)

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND313 objects E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND313 objects E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
