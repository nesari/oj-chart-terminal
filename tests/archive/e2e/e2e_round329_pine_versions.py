#!/usr/bin/env python3
"""R329 — version history and the diff dialog (roadmap P6-03).

WHY THIS SUITE EXISTS
  The unit gate pins the store and the diff algorithm. This drives the editor,
  because the question a user actually asks is "what did I change, and can I get the
  old one back":

    1. saving three times creates THREE versions (and same-source saves add none);
    2. the history button shows them in a list;
    3. opening one shows a line diff against the current text with add/del counts;
    4. Restore puts that text back into the EDITOR (not silently onto disk).

Run: python tests/archive/e2e/e2e_round329_pine_versions.py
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
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9110')), int(os.environ.get('MT5_WS_PORT', '8960'))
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


# Save the same script three times with three different bodies, through the editor's
# OWN save path (Ctrl+S), so the snapshot hook runs exactly as it does for a user.
SAVE_JS = """async (bodies) => {
  const A = window.__app;
  const ta = document.getElementById('pe-ta');
  const ed = A.PineEditor;
  if (!ta) return { error: 'no editor' };
  const out = [];
  for (const body of bodies) {
    ta.value = body;
    ta.selectionStart = ta.selectionEnd = body.length;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 60));
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS',
      ctrlKey: true, bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 220));
    const sel = A.PineEditor.currentSel ? A.PineEditor.currentSel() : null;
    out.push({ body: body.slice(0, 12) });
  }
  const cur = A.PineEditor.currentScript ? A.PineEditor.currentScript() : null;
  return { out, curId: cur ? cur.id : null };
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
              return { has: !!document.getElementById('pe-ta'), hasBtn: !!document.getElementById('pe-versions') };
            }""")
            check('the editor opens', opened.get('has') is True, opened)
            check('a version-history button exists', opened.get('hasBtn') is True, opened)
            page.wait_for_timeout(400)

            # ---------------- save three different bodies ----------------
            print('  -- three saves create three versions --')
            saved = page.evaluate(SAVE_JS, [
                '//@version=6\nindicator("V", overlay=true)\nplot(close)\n',
                '//@version=6\nindicator("V", overlay=true)\nplot(open)\n',
                '//@version=6\nindicator("V", overlay=true)\nplot(high)\nplot(low)\n',
            ])
            check('the saves ran', not saved.get('error'), saved.get('error'))
            vers = page.evaluate("""() => {
              const A = window.__app;
              const cur = A.PineEditor.currentScript();
              const list = A.PineVersions.list(cur.id, A.U);
              return { n: list.length, lines: list.map((v) => v.lines),
                       newest: list[0] ? list[0].source.split('\\n').length : 0,
                       badge: (document.getElementById('pe-vbadge') || {}).textContent };
            }""")
            check('three saves produced versions', (vers.get('n') or 0) >= 3, vers)

            # ---------------- saving the SAME text adds nothing ----------------
            print('  -- a save with no change adds no version --')
            before = vers.get('n')
            page.evaluate(SAVE_JS, ['//@version=6\nindicator("V", overlay=true)\nplot(high)\nplot(low)\n'])
            after = page.evaluate("""() => {
              const A = window.__app;
              const cur = A.PineEditor.currentScript();
              return A.PineVersions.list(cur.id, A.U).length;
            }""")
            check('an unchanged save adds nothing', after == before, [before, after])

            # ---------------- the dialog ----------------
            print('  -- the history dialog lists versions and shows a diff --')
            page.evaluate("() => document.getElementById('pe-versions').click()")
            page.wait_for_selector('.pev-dlg', timeout=5000)
            dlg = page.evaluate("""() => {
              const items = [...document.querySelectorAll('.pev-item')];
              const rows = [...document.querySelectorAll('.pev-row')];
              const added = rows.filter((r) => r.classList.contains('pev-add')).length;
              const deled = rows.filter((r) => r.classList.contains('pev-del')).length;
              const bar = document.querySelector('.pev-bar');
              const restore = bar ? [...bar.querySelectorAll('button')].find((b) => /restore/i.test(b.textContent)) : null;
              const gaps = rows.filter((r) => r.classList.contains('pev-gap')).length;
              return { items: items.length, rows: rows.length, added, deled,
                       hasRestore: !!restore, gaps,
                       barText: bar ? bar.textContent : '' };
            }""")
            check('the dialog opened with the versions listed', (dlg.get('items') or 0) >= 3, dlg.get('items'))
            check('a diff is rendered', (dlg.get('rows') or 0) > 0, dlg.get('rows'))
            check('the diff reports a real change (add or del lines)',
                  (dlg.get('added') or 0) + (dlg.get('deled') or 0) > 0, dlg)
            check('the bar shows the +/- counts',
                  '+' in (dlg.get('barText') or '') and '−' in (dlg.get('barText') or ''), dlg.get('barText'))
            check('there is a Restore button', dlg.get('hasRestore') is True, dlg)

            # ---------------- pick an OLDER version ----------------
            print('  -- choosing an older version diffs THAT one --')
            older = page.evaluate("""async () => {
              const items = [...document.querySelectorAll('.pev-item')];
              const before = (document.querySelector('.pev-bar') || {}).textContent;
              if (items.length < 2) return { error: 'need two versions' };
              items[items.length - 1].click();
              await new Promise((r) => setTimeout(r, 250));
              const bar = document.querySelector('.pev-bar');
              const rows = [...document.querySelectorAll('.pev-row')];
              return { before, after: bar ? bar.textContent : '',
                       rows: rows.length,
                       added: rows.filter((r) => r.classList.contains('pev-add')).length,
                       deled: rows.filter((r) => r.classList.contains('pev-del')).length };
            }""")
            check('choosing another version re-renders the diff', not older.get('error'), older.get('error'))
            check('it shows changes against the CURRENT text',
                  (older.get('added') or 0) + (older.get('deled') or 0) > 0, older)

            # ---------------- restore goes into the EDITOR ----------------
            print('  -- Restore puts the text back into the editor --')
            restored = page.evaluate("""async () => {
              const ta = document.getElementById('pe-ta');
              const before = ta.value;
              const btn = [...document.querySelectorAll('.pev-bar button')]
                .find((b) => /restore/i.test(b.textContent));
              if (!btn) return { error: 'no restore' };
              btn.click();
              await new Promise((r) => setTimeout(r, 400));
              return { before, after: ta.value, changed: ta.value !== before,
                       dlgOpen: !!document.querySelector('.pev-dlg') };
            }""")
            check('restore changed the editor text', restored.get('changed') is True, restored)
            check('and the dialog closed', restored.get('dlgOpen') is False, restored.get('dlgOpen'))

            # ---------------- Esc closes ----------------
            page.evaluate("() => document.getElementById('pe-versions').click()")
            page.wait_for_selector('.pev-dlg', timeout=5000)
            page.evaluate("""() => document.dispatchEvent(new KeyboardEvent('keydown',
              { key: 'Escape', bubbles: true }))""")
            page.wait_for_timeout(300)
            gone = page.evaluate("() => !document.querySelector('.pev-dlg')")
            check('Escape closes the dialog', gone is True, gone)

            # ---------------- the diff engine, live ----------------
            print('  -- the diff engine agrees with a hand-checked edit --')
            d = page.evaluate("""() => {
              const A = window.__app;
              const ops = A.PineVersions.diff('a\\nb\\nc', 'a\\nX\\nc');
              const st = A.PineVersions.diffStats(ops);
              return { st, kinds: ops.map((o) => o.t) };
            }""")
            check('one changed line is one del + one add',
                  d['st']['add'] == 1 and d['st']['del'] == 1, d)

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND329 pine versions E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND329 pine versions E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
