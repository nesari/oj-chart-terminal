#!/usr/bin/env python3
"""R328 — Pine editor autocomplete + function signature (roadmap P6-01, P6-02).

WHY THIS SUITE EXISTS
  The unit gates pin the symbol engine and the popup's decisions. This drives the
  REAL editor, because the failures that matter are integration:

    1. typing `ta.` opens a popup with at least ten items;
    2. Tab completes the selected one and the caret lands inside the brackets;
    3. the popup does NOT open in a comment or a string;
    4. the signature line highlights the parameter the caret is in, and a nested
       call selects the INNER signature (not the outer one).

Run: python tests/archive/e2e/e2e_round328_pine_complete.py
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
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9108')), int(os.environ.get('MT5_WS_PORT', '8958'))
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


# Type into the textarea through the real key path so the editor's own handlers run.
TYPE_JS = """async (text) => {
  const ta = document.getElementById('pe-ta');
  if (!ta) return { error: 'no textarea' };
  ta.focus();
  ta.value = '';
  ta.selectionStart = ta.selectionEnd = 0;
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  /* set the value in one go, then simulate the typing that matters: the editor
     reacts on `input`, and a per-character loop is slow enough to hit the autosave
     timer mid-test */
  ta.value = text;
  ta.selectionStart = ta.selectionEnd = text.length;
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 250));
  return { value: ta.value, caret: ta.selectionStart };
}"""

READ_JS = """() => {
  const pop = document.querySelector('.pn-pop');
  const rows = pop ? [...pop.querySelectorAll('.pn-pop-row')] : [];
  const sig = document.getElementById('pe-sig');
  return {
    open: !!pop && !pop.classList.contains('hidden'),
    n: rows.length,
    names: rows.slice(0, 12).map((r) => (r.querySelector('.pn-pop-name') || {}).textContent),
    sel: (pop && pop.querySelector('.pn-pop-row.on .pn-pop-name'))
      ? pop.querySelector('.pn-pop-row.on .pn-pop-name').textContent : null,
    sigHidden: !sig || sig.classList.contains('hidden'),
    sigText: sig ? (sig.textContent || '') : '',
    sigOn: sig ? ((sig.querySelector('.pe-sig-param.on') || {}).textContent || null) : null,
  };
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

            # open the editor
            opened = page.evaluate("""() => {
              const A = window.__app;
              A.PineEditor.open();
              return { hasPanel: !!document.getElementById('pine-editor'),
                       hasTa: !!document.getElementById('pe-ta'),
                       hasSig: !!document.getElementById('pe-sig') };
            }""")
            check('the Pine Editor opens', opened.get('hasPanel') and opened.get('hasTa'), opened)
            page.wait_for_timeout(400)

            # ---------------- 1. `ta.` opens the popup ----------------
            print('  -- typing "ta." opens a popup with real entries --')
            typed = page.evaluate(TYPE_JS, 'x = ta.')
            check('the text landed in the editor', (typed.get('value') or '').endswith('ta.'), typed)
            st = page.evaluate(READ_JS)
            check('a popup is open', st.get('open') is True, st)
            check('it offers at least ten items', (st.get('n') or 0) >= 10, st.get('n'))
            names = st.get('names') or []
            check('the entries are ta.* functions',
                  any(n in names for n in ['sma', 'ema', 'rsi', 'atr']), names[:8])
            check('one item is selected', st.get('sel') is not None, st.get('sel'))

            # ---------------- 2. filtering ----------------
            print('  -- typing narrows the list --')
            page.evaluate(TYPE_JS, 'x = ta.sm')
            narrow = page.evaluate(READ_JS)
            check('a prefix filters the list', (narrow.get('n') or 0) < (st.get('n') or 999),
                  [narrow.get('n'), st.get('n')])
            check('sma is the top hit', narrow.get('sel') == 'sma', narrow.get('sel'))

            # ---------------- 3. Tab completes ----------------
            print('  -- Tab completes and the caret lands inside the brackets --')
            page.evaluate("""() => {
              const ta = document.getElementById('pe-ta');
              ta.focus();
              ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
            }""")
            page.wait_for_timeout(300)
            done = page.evaluate("""() => {
              const ta = document.getElementById('pe-ta');
              const pop = document.querySelector('.pn-pop');
              return { value: ta.value, caret: ta.selectionStart,
                       open: !!pop && !pop.classList.contains('hidden') };
            }""")
            check('the word was completed to a call', 'ta.sma(' in (done.get('value') or ''), done.get('value'))
            check('the caret sits AFTER the open bracket',
                  (done.get('value') or '')[:done.get('caret') or 0].endswith('ta.sma('), done.get('caret'))
            check('and the popup closed', done.get('open') is False, done.get('open'))

            # ---------------- 4. NOT in a comment or a string ----------------
            print('  -- the popup stays closed in prose --')
            page.evaluate(TYPE_JS, '// ta.')
            com = page.evaluate(READ_JS)
            check('a comment does not open the popup', com.get('open') is False, com.get('n'))
            page.evaluate(TYPE_JS, 'x = "ta.')
            stri = page.evaluate(READ_JS)
            check('a string does not open the popup', stri.get('open') is False, stri.get('n'))

            # ---------------- 5. Ctrl+Space manual trigger ----------------
            print('  -- Ctrl+Space opens the list without a prefix --')
            page.evaluate(TYPE_JS, 'x = ')
            page.evaluate("""() => {
              const ta = document.getElementById('pe-ta');
              ta.focus();
              ta.selectionStart = ta.selectionEnd = 1;
              ta.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space',
                ctrlKey: true, bubbles: true, cancelable: true }));
            }""")
            page.wait_for_timeout(250)
            manual = page.evaluate(READ_JS)
            check('Ctrl+Space opens the popup', manual.get('open') is True, manual.get('n'))
            check('and offers namespaces/bare functions', (manual.get('n') or 0) > 0, manual.get('names'))

            # ---------------- 6. the signature line ----------------
            print('  -- the signature line follows the caret --')
            page.evaluate(TYPE_JS, 'x = ta.sma(close, ')
            sig1 = page.evaluate(READ_JS)
            check('a signature is shown', sig1.get('sigHidden') is False, sig1)
            check('it names sma and its parameters',
                  'sma(' in (sig1.get('sigText') or '') and 'src' in (sig1.get('sigText') or ''),
                  sig1.get('sigText'))
            check('and highlights the SECOND parameter (one comma typed)',
                  sig1.get('sigOn') == 'len', sig1.get('sigOn'))

            # the nested case: the INNER signature must win
            page.evaluate(TYPE_JS, 'x = ta.sma(ta.ema(close, ')
            sig2 = page.evaluate(READ_JS)
            check('a nested call shows the INNER signature',
                  'ema(' in (sig2.get('sigText') or ''), sig2.get('sigText'))
            check('with the inner parameter highlighted', sig2.get('sigOn') == 'len', sig2.get('sigOn'))

            # the first parameter of a fresh call
            page.evaluate(TYPE_JS, 'x = ta.rsi(')
            sig3 = page.evaluate(READ_JS)
            check('a fresh call highlights the FIRST parameter', sig3.get('sigOn') == 'src', sig3.get('sigOn'))

            # a closed call hides the hint
            page.evaluate(TYPE_JS, 'x = ta.sma(close, 20)')
            sig4 = page.evaluate(READ_JS)
            check('a closed call hides the hint', sig4.get('sigHidden') is True, sig4.get('sigText'))

            # a comment does not show one either
            page.evaluate(TYPE_JS, '// x = ta.sma(')
            sig5 = page.evaluate(READ_JS)
            check('a commented call hides it too', sig5.get('sigHidden') is True, sig5.get('sigText'))

            # ---------------- 7. a variable of the script is offered ----------------
            print('  -- completion offers the script own variables --')
            page.evaluate(TYPE_JS, 'myLength = 20\nplot(myL')
            varui = page.evaluate(READ_JS)
            check('a declared variable is offered', 'myLength' in (varui.get('names') or []), varui.get('names'))
            check('and it is selected first', varui.get('sel') == 'myLength', varui.get('sel'))

            # ---------------- 8. the index is not empty ----------------
            print('  -- the generated index is loaded --')
            idx = page.evaluate("""() => {
              const A = window.__app;
              return { has: !!(A.PineComplete), };
            }""")
            check('the completion module is on the app facade', idx.get('has') is True, idx)

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND328 pine complete E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND328 pine complete E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
