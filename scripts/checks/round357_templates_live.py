"""Live acceptance for ROUND357 — the indicator-template row and Save-as.

Two reported faults, both checked through the real dialog:
  A. 'Save as…' did nothing: it called window.prompt(), which Electron does not
     implement, so it logged 'prompt() is not supported.' and returned null.
  B. the row showed TWO reset buttons ('Default' and 'Defaults'), one of them
     nested in a menu, which read as a duplicate feature.

Run: python scripts/checks/round357_templates_live.py
"""
import functools
import http.server
import os
import socket
import subprocess
import sys
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, os.path.join(ROOT, 'tests', 'archive', 'e2e'))
from e2e_teardown import kill_proc, settle

PORT_HTTP, PORT_WS = 9193, 8993
FAILS = []


def check(name, cond, extra=''):
    print(('  ok  ' if cond else '  FAIL ') + name + (('  ' + str(extra)) if (not cond and extra != '') else ''))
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


def serve():
    h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=os.path.join(ROOT, 'src'))
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT_HTTP), h).serve_forever()


def main():
    env = dict(os.environ, MT5_WS_PORT=str(PORT_WS))
    prov = subprocess.Popen([sys.executable, os.path.join(ROOT, 'provider', 'demo.py')],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env)
    if not wait_port(PORT_WS):
        print('provider did not start'); kill_proc(prov); return 1
    threading.Thread(target=serve, daemon=True).start()
    if not wait_port(PORT_HTTP):
        print('http did not start'); kill_proc(prov); return 1
    try:
        from playwright.sync_api import sync_playwright
        with sync_playwright() as pw:
            try:
                browser = pw.chromium.launch(headless=True)
            except Exception:
                browser = pw.chromium.launch(channel='chrome', headless=True)
            page = browser.new_page(viewport={'width': 1400, 'height': 900})
            errs = []
            page.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
            page.goto(f'http://127.0.0.1:{PORT_HTTP}/renderer/index.html?ws=127.0.0.1:{PORT_WS}')
            page.wait_for_selector('#login-screen', timeout=15000)
            page.click('#card-demo')
            page.click('#login-connect')
            page.wait_for_selector('#app:not(.hidden)', timeout=25000)
            settle(page, "() => window.__app && window.__app.App.panes.length && window.__app.App.panes[0].bars.length > 100", 60000)

            print('  -- open an indicator settings dialog --')
            page.evaluate("""() => {
              const A = window.__app, p = A.App.activePane;
              A.IndicatorsUI.add(p, 'ichimoku');
            }""")
            settle(page, "() => (window.__app.App.activePane.pineScripts || []).length > 0", 20000)
            # open through the documented entry: UI.openSettings(pane, rec)
            opened = page.evaluate("""async () => {
              const A = window.__app;
              const p = A.App.activePane;
              const rec = (A.IndicatorsUI.instances ? A.IndicatorsUI.instances(p) : null);
              try {
                if (A.UI && A.UI.openSettings && rec && rec.length) A.UI.openSettings(p, rec[rec.length - 1]);
                else {
                  const inst = (p.pineScripts || [])[(p.pineScripts || []).length - 1];
                  A.PineUI.openSettingsDialog(p, inst);
                }
              } catch (e) { return { error: String(e) }; }
              await new Promise((r) => setTimeout(r, 500));
              return { open: !!document.querySelector('.dialog-backdrop:not(.hidden)') };
            }""")
            check('the settings dialog opened', opened.get('open') is True, opened)
            settle(page, "() => !!document.querySelector('.dialog-backdrop:not(.hidden) .ind-tpl')", 8000)

            print('  -- B: exactly one reset button, and it is the template row one --')
            btns = page.evaluate("""() => {
              const dlg = document.querySelector('.dialog-backdrop:not(.hidden)');
              const visible = (b) => b && b.offsetParent !== null && !b.classList.contains('hidden');
              const all = [...(dlg ? dlg.querySelectorAll('button') : [])];
              const reset = all.filter((b) => /^defaults?$/i.test((b.textContent || '').trim()));
              return {
                resetVisible: reset.filter(visible).map((b) => b.textContent.trim()),
                hasSaveAs: all.some((b) => visible(b) && /save as/i.test(b.textContent || '')),
              };
            }""")
            check('Save as… is present', btns.get('hasSaveAs') is True, btns)
            check('exactly ONE visible reset button', len(btns.get('resetVisible') or []) == 1, btns)
            check('and it is labelled "Default" (not "Defaults")',
                  (btns.get('resetVisible') or [''])[0] == 'Default', btns)

            print('  -- A: Save as… opens the in-app prompt, not window.prompt --')
            save = page.evaluate("""async () => {
              const dlg = document.querySelector('.dialog-backdrop:not(.hidden)');
              const b = [...dlg.querySelectorAll('button')].find((x) => /save as/i.test(x.textContent || ''));
              b.click();
              await new Promise((r) => setTimeout(r, 300));
              const pdlg = document.querySelector('.u-prompt-dlg');
              return { promptShown: !!pdlg, input: !!document.querySelector('.u-prompt-input') };
            }""")
            check('clicking Save as… opens the prompt dialog', save.get('promptShown') is True, save)
            check('the prompt has a text input', save.get('input') is True, save)

            print('  -- typing a name and OK really saves a template --')
            saved = page.evaluate("""async () => {
              const inp = document.querySelector('.u-prompt-input');
              inp.value = 'Round357 test';
              document.querySelector('.u-prompt-ok').click();
              await new Promise((r) => setTimeout(r, 500));
              const A = window.__app;
              const inst = (A.App.activePane.pineScripts || []).slice(-1)[0];
              const type = inst && (inst.scriptId || inst.type);
              /* the store is the source of truth, and the facade does not expose
                 IndTemplates — read the same localStorage key the module writes */
              let all = {};
              try { all = JSON.parse(localStorage.getItem('mt5_ind_tpl') || '{}'); } catch (e) {}
              const list = (all[type] || []);
              const dlg = document.querySelector('.dialog-backdrop:not(.hidden)');
              return {
                type,
                names: list.map((t) => t.name),
                applyBtn: !!(dlg && [...dlg.querySelectorAll('button')].some((b) => /apply template/i.test(b.textContent || ''))),
              };
            }""")
            check('the template was saved', 'Round357 test' in (saved.get('names') or []), saved)
            check('Apply template appears now that one exists', saved.get('applyBtn') is True, saved)

            check('no "prompt() is not supported" console error', not any('prompt() is not supported' in e for e in errs), errs[:3])

            # leave no state behind for the next run
            page.evaluate("""() => {
              try { localStorage.removeItem('mt5_ind_tpl'); } catch (e) {}
              try { document.querySelectorAll('.dialog-backdrop').forEach((d) => d.classList.add('hidden')); } catch (e) {}
            }""")
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print('ROUND357 templates (live): %d FAILED — %s' % (len(FAILS), ', '.join(FAILS)))
        return 1
    print('ROUND357 templates (live): all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
