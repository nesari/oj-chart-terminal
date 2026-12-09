#!/usr/bin/env python3
"""R308 — indicator settings templates (roadmap P0-04).

WHAT THIS SUITE EXISTS FOR
  Drawings had templates; indicators did not. A user who tuned RSI to length 21
  with a purple line retyped it into every new instance. TradingView's model is a
  per-TYPE preset with three verbs in the settings dialog.

  The unit suite covers the store. This suite covers the thing a user meets:
    1. the row appears in the real settings dialog with Save / Default,
    2. "Apply template" does NOT exist until the type has one (an always-empty
       menu is a dead control, and dead controls are this project's most
       expensive class of bug),
    3. saving then applying really changes the ENGINE input on a NEW instance —
       read from the Pine state, not from a toast,
    4. a template is per type: an SMA template must not appear on an RSI.

Run: python tests/archive/e2e/e2e_round308_ind_templates.py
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
# Shard-safe: overridable, defaults from the roadmap's free ranges (see §1.3).
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9083')), int(os.environ.get('MT5_WS_PORT', '8933'))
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


# Add an indicator and open its settings dialog through the real entry points.
ADD_JS = """async (kind) => {
  const A = window.__app;
  const pane = A.App.activePane;
  const rec = A.IndicatorsUI.add(pane, kind);
  const frames = (n) => new Promise((res) => { let k = 0; const s = () => (++k >= n ? res() : requestAnimationFrame(s)); requestAnimationFrame(s); });
  await frames(40);
  return { id: rec && rec.id, type: kind };
}"""

OPEN_SETTINGS_JS = """async (instId) => {
  const A = window.__app;
  const pane = A.App.activePane;
  const frames = (n) => new Promise((res) => { let k = 0; const s = () => (++k >= n ? res() : requestAnimationFrame(s)); requestAnimationFrame(s); });
  const rec = (pane.indicators || []).find((r) => String(r.id) === String(instId));
  if (!rec) return { error: 'no record' };
  A.IndicatorsUI.openSettings(pane, rec);
  await frames(20);
  const dlg = document.querySelector('.ind-settings');
  if (!dlg) return { error: 'no dialog' };
  return {
    ok: true,
    hasTplRow: !!dlg.querySelector('.ind-tpl'),
    hasSave: !!dlg.querySelector('.ind-tpl-save'),
    hasDefault: !!dlg.querySelector('.ind-tpl-default'),
    hasApply: !!dlg.querySelector('.ind-tpl-apply'),
    title: (dlg.querySelector('h3') || {}).textContent || '',
  };
}"""

CLOSE_JS = """() => {
  const x = document.querySelector('.ind-settings .dlg-x');
  if (x) x.click();
  return !document.querySelector('.ind-settings');
}"""

# Read the ENGINE input length of a given indicator instance — the only honest
# proof that "apply template" reached the thing that draws.
#
# `ADD_JS` returns the legacy record id; the ENGINE keys instances by its own id.
# `IndicatorsUI` maps one to the other via the record, so the suite resolves the
# instance the same way the app does instead of assuming the ids match (they do
# not, and assuming they did is why the first run reported "no instance").
LENGTH_JS = """(instId) => {
  const A = window.__app;
  const pane = A.App.activePane;
  const rec = (pane.indicators || []).find((r) => String(r.id) === String(instId));
  const insts = pane.pineScripts || [];
  let inst = null;
  if (rec && rec.instId != null) inst = insts.find((i) => String(i.id) === String(rec.instId));
  if (!inst) inst = insts[insts.length - 1];
  if (!inst) return { error: 'no instance', ids: insts.map((i) => i.id) };
  const inputs = inst.inputs || {};
  return { inputs, length: inputs.length, instId: inst.id, total: insts.length };
}"""

STORE_JS = """() => {
  try { return JSON.parse(localStorage.getItem('mt5_ind_tpl') || '{}'); } catch (e) { return { err: String(e) }; }
}"""

TYPES_JS = """() => window.__app.Command ? true : true"""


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
            page = browser.new_page(viewport={'width': 1500, 'height': 900})
            page.add_init_script(
                "if (!sessionStorage.getItem('r308')) { localStorage.clear(); sessionStorage.setItem('r308','1'); }")
            errs = []
            page.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
            page.goto(f'http://127.0.0.1:{PORT_HTTP}/renderer/index.html?ws=127.0.0.1:{PORT_WS}')
            page.wait_for_selector('#login-screen', timeout=15000)
            page.click('#card-demo')
            page.click('#login-connect')
            page.wait_for_selector('#app:not(.hidden)', timeout=25000)
            for _ in range(250):
                if page.evaluate("window.__app && window.__app.App.panes[0] && window.__app.App.panes[0].bars.length > 200"):
                    break
                time.sleep(0.2)
            settle_boot(page)

            # ---------------- the row exists in the real dialog ---------------
            print('  -- the template row is in the settings dialog --')
            rsi = page.evaluate(ADD_JS, 'rsi')
            check('an RSI instance was added', bool(rsi.get('id')), rsi)
            rsi_id = rsi.get('id')

            st = page.evaluate(OPEN_SETTINGS_JS, rsi_id)
            check('the settings dialog opened', st.get('ok'), st)
            check('it carries the template row', st.get('hasTplRow'))
            check('Save as… is present', st.get('hasSave'))
            check('Default is present', st.get('hasDefault'))
            check('Apply template is ABSENT before any template exists (no dead menu)',
                  not st.get('hasApply'), st.get('hasApply'))

            # ROUND357: the dialog used to show TWO reset controls — the template
            # row's "Default" and the action bar's "Defaults" — which the user read
            # as a duplicate feature. Exactly one may be visible now.
            resets = page.evaluate("""() => {
              const dlg = document.querySelector('.ind-settings');
              const vis = (b) => b && b.offsetParent !== null && !b.classList.contains('hidden');
              return [...dlg.querySelectorAll('button')]
                .filter((b) => /^defaults?$/i.test((b.textContent || '').trim()))
                .filter(vis).map((b) => b.textContent.trim());
            }""")
            check('exactly ONE visible reset button', len(resets) == 1, resets)
            check('and it is labelled "Default" (singular)', resets == ['Default'], resets)

            # ---------------- save a template through the UI -------------------
            print('  -- saving a template through the UI --')
            # Change an input FIRST, otherwise the template captures the default
            # and "apply" would be indistinguishable from "do nothing" — a test
            # that cannot fail is not a test.
            changed = page.evaluate("""() => {
              const inp = [...document.querySelectorAll('.ind-settings .pine-inputs input')]
                .find((i) => i.type === 'number' || i.type === 'text');
              if (!inp) return { error: 'no numeric input' };
              inp.value = '21';
              inp.dispatchEvent(new Event('input', { bubbles: true }));
              inp.dispatchEvent(new Event('change', { bubbles: true }));
              return { value: inp.value };
            }""")
            check('an input was changed to 21 before saving', changed.get('value') == '21', changed)

            # ROUND357: "Save as…" used to call window.prompt(), which Electron
            # does not implement — it returned null and logged "prompt() is not
            # supported", so the button did nothing. It now opens the app's own
            # prompt dialog. This suite therefore DRIVES THAT DIALOG; stubbing
            # window.prompt here would test a code path the product no longer has.
            page.evaluate("""() => {
              const b = document.querySelector('.ind-tpl-save');
              if (b) b.click();
            }""")
            settle(page, "() => !!document.querySelector('.u-prompt-dlg')", 8000)
            prompt_ok = page.evaluate("""() => {
              const p = document.querySelector('.u-prompt-dlg');
              if (!p) return { open: false };
              const inp = p.querySelector('.u-prompt-input');
              if (!inp) return { open: true, input: false };
              inp.value = 'My RSI';
              p.querySelector('.u-prompt-ok').click();
              return {
                open: true, input: true,
                settingsAlive: !!document.querySelector('.ind-settings'),
              };
            }""")
            check('Save as… opens the in-app prompt dialog (not window.prompt)', prompt_ok.get('open'), prompt_ok)
            check('the prompt has a text input', prompt_ok.get('input'), prompt_ok)
            check('the settings dialog SURVIVES the prompt (prompt stacks, does not wipe the layer)',
                  prompt_ok.get('settingsAlive'), prompt_ok)
            settle(page, "() => !document.querySelector('.u-prompt-dlg')", 8000)
            store = page.evaluate(STORE_JS)
            ok_saved = any(any(t.get('name') == 'My RSI' for t in v) for v in store.values())
            check('the template landed in mt5_ind_tpl under the script-id type', ok_saved, list(store.keys()))
            entry = next(iter(store.values()))[0] if store else {}
            check('it captured an inputs object', isinstance(entry.get('inputs'), dict), entry.get('inputs'))
            captured = next((v for v in (entry.get('inputs') or {}).values() if isinstance(v, (int, float))), None)
            check('the captured value is the EDITED one (21), not the default', captured == 21, entry.get('inputs'))

            # the Apply menu exists now, WITHOUT reopening the dialog
            page.wait_for_timeout(200)
            check('Apply template appears as soon as a template exists',
                  page.evaluate("() => !!document.querySelector('.ind-settings .ind-tpl-apply')"))

            page.evaluate(CLOSE_JS)

            # ---------------- a NEW instance starts from defaults ---------------
            print('  -- a new instance does not inherit, until you apply --')
            rsi2 = page.evaluate(ADD_JS, 'rsi')
            rsi2_id = rsi2.get('id')
            check('the second RSI exists', bool(rsi2_id), rsi2)

            # `inst.inputs` stays empty until the dialog's Ok commits — that is
            # by design (the dialog owns the working values). So read the control
            # the user actually sees: the first numeric input in ITS dialog.
            st2 = page.evaluate(OPEN_SETTINGS_JS, rsi2_id)
            check('the second dialog opened', st2.get('ok'), st2)
            default_val = page.evaluate("""() => {
              const inp = [...document.querySelectorAll('.ind-settings .pine-inputs input')]
                .find((i) => i.type === 'number');
              return inp ? inp.value : null;
            }""")
            check('its dialog shows the script default (14)', default_val == '14', default_val)

            # ---------------- apply the template to that instance ---------------
            print('  -- applying the template changes the engine input --')
            # (the dialog is already open from the default check above)
            check('Apply is available on the second instance', st2.get('hasApply'))

            # drive the real menu: click Apply, then the entry
            applied = page.evaluate("""async () => {
              const ab = document.querySelector('.ind-settings .ind-tpl-apply-btn');
              if (!ab) return { error: 'no apply button' };
              ab.click();
              await new Promise((r) => setTimeout(r, 200));
              const picks = [...document.querySelectorAll('.ind-tpl-menu .ind-tpl-pick')];
              if (!picks.length) return { error: 'menu empty' };
              picks[0].click();
              await new Promise((r) => setTimeout(r, 300));
              const rows = [...document.querySelectorAll('.ind-settings .pine-inputs input')];
              return { picks: picks.length, firstValue: rows[0] ? rows[0].value : null };
            }""")
            check('the template menu listed at least one entry', applied.get('picks', 0) >= 1, applied)

            # Now press Ok so the dialog's state reaches the engine
            page.evaluate("""() => {
              const ok = document.querySelector('.ind-settings .ist-ok');
              if (ok) ok.click();
            }""")
            page.wait_for_timeout(800)
            after = page.evaluate(LENGTH_JS, rsi2_id)
            after_first = next((v for v in (after.get('inputs') or {}).values() if isinstance(v, (int, float))), None)
            check('the engine input changed after Apply + Ok',
                  not after.get('error') and after_first == 21, after.get('inputs'))

            # ---------------- per type, not per instance ------------------------
            print('  -- templates are per TYPE --')
            sma = page.evaluate(ADD_JS, 'sma')
            sma_st = page.evaluate(OPEN_SETTINGS_JS, sma.get('id'))
            check('an SMA instance opens its own dialog', sma_st.get('ok'), sma_st)
            check('the RSI template does NOT leak into SMA (no Apply for a fresh type)',
                  not sma_st.get('hasApply'), sma_st.get('hasApply'))
            check('but Save is still offered', sma_st.get('hasSave'))
            page.evaluate(CLOSE_JS)

            store2 = page.evaluate(STORE_JS)
            check('storage kept the type keys separate (only the RSI type has a template)',
                  len(store2) == 1 and 'builtin:rsi' in store2, list(store2.keys()))

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND308 templates E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND308 templates E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
