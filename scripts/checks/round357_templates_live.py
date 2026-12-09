"""Live acceptance for ROUND358 — the indicator Defaults menu.

ROUND357 fixed the duplicate reset buttons and the window.prompt() call. The user
then reported the follow-up:
  A. the "Defaults" menu opened in the TOP-LEFT CORNER of the screen instead of at
     its button (it was measured from a `display:none` button, so rect = 0,0);
  B. Save-as / rename / delete should live in that same menu, with no extra popup.

This script drives the real dialog in a real browser and checks both, plus the
single-reset-control invariant from ROUND357.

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
    # The dialog's button label carries a glyph (U+25BE); a Windows console is
    # cp1252 and would raise mid-run, hiding the real result.
    msg = ('  ok  ' if cond else '  FAIL ') + name + (('  ' + str(extra)) if (not cond and extra != '') else '')
    print(msg.encode('ascii', 'backslashreplace').decode('ascii'))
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

            print('  -- A: one Defaults control, and the menu anchors to it --')
            btns = page.evaluate("""() => {
              const dlg = document.querySelector('.dialog-backdrop:not(.hidden)');
              if (!dlg) return { error: 'no dialog' };
              const visible = (b) => b && b.offsetParent !== null && !b.classList.contains('hidden');
              const all = [...dlg.querySelectorAll('button')];
              const reset = all.filter((b) => /^defaults/i.test((b.textContent || '').trim()));
              const btn = dlg.querySelector('.ind-tpl-open');
              if (!btn) return { error: 'no menu button' };
              btn.click();
              const menu = dlg.querySelector('.ind-tpl-menu');
              if (!menu) return { error: 'no menu' };
              const br = btn.getBoundingClientRect();
              const mr = menu.getBoundingClientRect();
              return {
                resetVisible: reset.filter(visible).map((b) => b.textContent.trim()),
                bareDefaults: !!dlg.querySelector('.ist-defaults'),
                open: !menu.classList.contains('hidden') && getComputedStyle(menu).display !== 'none',
                atCorner: mr.left <= 2 && mr.top <= 2,
                dx: Math.abs(mr.left - br.left),
                dy: Math.abs((mr.top + mr.height) - br.top),
              };
            }""")
            check('no bare Defaults button is rendered', btns.get('bareDefaults') is False, btns)
            check('exactly ONE visible Defaults control', len(btns.get('resetVisible') or []) == 1, btns)
            check('the menu really opened', btns.get('open') is True, btns)
            check('the menu is NOT in the screen corner', btns.get('atCorner') is False, btns)
            check('its rect is anchored to the button',
                  btns.get('dx') is not None and btns.get('dy') is not None and
                  abs(btns['dx']) <= 24 and abs(btns['dy']) <= 24, btns)

            print('  -- A: Save-as names inline, with no extra dialog --')
            form = page.evaluate("""() => {
              const dlg = document.querySelector('.dialog-backdrop:not(.hidden)');
              const m = dlg.querySelector('.ind-tpl-menu');
              if (m.classList.contains('hidden')) dlg.querySelector('.ind-tpl-open').click();
              const s = dlg.querySelector('.ind-tpl-save');
              if (s) s.click();
              const f = dlg.querySelector('.ind-tpl-form');
              return {
                formOpen: !!f && !f.classList.contains('hidden'),
                hasInput: !!(f && f.querySelector('.ind-tpl-input')),
                dialogs: document.querySelectorAll('#popup-layer .dialog').length,
                promptLayer: !!document.querySelector('.u-prompt-dlg'),
              };
            }""")
            check('the inline name field opened', form.get('formOpen') is True and form.get('hasInput') is True, form)
            check('no extra dialog opened', form.get('dialogs') == 1, form)
            check('no prompt layer was used', form.get('promptLayer') is False, form)

            print('  -- typing a name really saves a template --')
            saved = page.evaluate("""async () => {
              const dlg = document.querySelector('.dialog-backdrop:not(.hidden)');
              const inp = dlg.querySelector('.ind-tpl-input');
              inp.value = 'Round358 test';
              dlg.querySelector('.ind-tpl-form-ok').click();
              await new Promise((r) => setTimeout(r, 300));
              const A = window.__app;
              const inst = (A.App.activePane.pineScripts || []).slice(-1)[0];
              const type = inst && (inst.scriptId || inst.type);
              /* the store is the source of truth, and the facade does not expose
                 IndTemplates — read the same localStorage key the module writes */
              let all = {};
              try { all = JSON.parse(localStorage.getItem('mt5_ind_tpl') || '{}'); } catch (e) {}
              return {
                type,
                names: (all[type] || []).map((t) => t.name),
                settingsAlive: !!document.querySelector('.ind-settings'),
                picks: dlg.querySelectorAll('.ind-tpl-pick').length,
                dialogs: document.querySelectorAll('#popup-layer .dialog').length,
              };
            }""")
            check('the template was saved', 'Round358 test' in (saved.get('names') or []), saved)
            check('it appears in the same menu', (saved.get('picks') or 0) >= 1, saved)
            check('the settings dialog survived the save', saved.get('settingsAlive') is True, saved)
            check('still no extra dialog', saved.get('dialogs') == 1, saved)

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
        print('ROUND358 templates (live): %d FAILED — %s' % (len(FAILS), ', '.join(FAILS)))
        return 1
    print('ROUND358 templates (live): all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
