#!/usr/bin/env python3
"""R317 — the multi-condition alert editor (roadmap P3-02).

WHY THIS SUITE EXISTS
  The engine has supported AND/OR since R315, but the dialog only ever created ONE
  condition — a feature the user could not reach. The unit suite pins the editor's
  logic; this one proves the DIALOG:

    1. opening the alert dialog yields one condition row with the fields a level
       condition needs;
    2. switching that row to a channel condition reveals the low bound AND
       relabels the first field "High";
    3. "+ Add condition" adds a row, and each row shows only its own fields;
    4. creating with two rows stores BOTH and the match mode — read from
       App.alerts, not from a toast;
    5. an invalid row is refused with a sentence and nothing is created;
    6. the last row cannot be removed.

Run: python tests/archive/e2e/e2e_round317_alert_editor.py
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
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9092')), int(os.environ.get('MT5_WS_PORT', '8941'))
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


OPEN_JS = """() => {
  const A = window.__app;
  A.Toolbar.openAlertDialog(A.App.activePane.symbol, 1.23456);
  const dlg = document.querySelector('.al-editor');
  if (!dlg) return { error: 'no dialog' };
  const rows = [...dlg.querySelectorAll('.ae-row')];
  return {
    rows: rows.length,
    conds: rows.map((r) => r.querySelector('.ae-cond').value),
    priceRows: rows.map((r) => !r.querySelector('.ae-f-price').classList.contains('hidden')),
    loRows: rows.map((r) => !r.querySelector('.ae-f-lo').classList.contains('hidden')),
    pctRows: rows.map((r) => !r.querySelector('.ae-f-pct').classList.contains('hidden')),
    hasAdd: !!dlg.querySelector('.ae-addbtn'),
    hasMatch: dlg.querySelectorAll('input[name="ae-op"]').length,
    msg: !!dlg.querySelector('#ae-message'),
    prefill: (rows[0] && rows[0].querySelector('.ae-price').value) || '',
  };
}"""

CLOSE_JS = """() => {
  const x = document.querySelector('.al-editor .dlg-x');
  if (x) x.click();
  return !document.querySelector('.al-editor');
}"""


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
                if page.evaluate("window.__app && window.__app.App.panes[0] && window.__app.App.panes[0].bars.length > 200"):
                    break
                time.sleep(0.2)
            settle_boot(page)

            # ---------------- the dialog opens with one row ----------------
            print('  -- the dialog opens with one condition row --')
            st = page.evaluate(OPEN_JS)
            check('the editor dialog opened', not st.get('error'), st)
            check('it has exactly one row to start', st.get('rows') == 1, st.get('rows'))
            check('the row is a level condition', st.get('priceRows') == [True], st.get('priceRows'))
            check('with no channel bound', st.get('loRows') == [False], st.get('loRows'))
            check('and no percent field', st.get('pctRows') == [False], st.get('pctRows'))
            check('the price is prefilled from the preset', st.get('prefill') == '1.23456', st.get('prefill'))
            check('there is an Add condition button', st.get('hasAdd') is True)
            check('there are two match modes (All / Any)', st.get('hasMatch') == 2, st.get('hasMatch'))
            check('there is a message field', st.get('msg') is True)

            # ---------------- switching the row to a channel ----------------
            print('  -- a channel row reveals the bound and relabels "Price" -> "High" --')
            ch = page.evaluate("""() => {
              const dlg = document.querySelector('.al-editor');
              const row = dlg.querySelector('.ae-row');
              const sel = row.querySelector('.ae-cond');
              sel.value = 'enter_ch';
              sel.dispatchEvent(new Event('change', { bubbles: true }));
              const lbl = row.querySelector('.ae-f-price > span');
              return {
                loVisible: !row.querySelector('.ae-f-lo').classList.contains('hidden'),
                label: lbl ? lbl.textContent : null,
              };
            }""")
            check('the lower bound appeared', ch.get('loVisible') is True, ch)
            check('the first bound is labelled "High" (it IS the upper bound)',
                  ch.get('label') == 'High', ch.get('label'))

            # ---------------- adding a second row ----------------
            print('  -- adding a second condition --')
            add = page.evaluate("""() => {
              const dlg = document.querySelector('.al-editor');
              dlg.querySelector('.ae-addbtn').click();
              const rows = [...dlg.querySelectorAll('.ae-row')];
              return {
                n: rows.length,
                nums: rows.map((r) => r.querySelector('.ae-num').textContent),
                secondPrice: (rows[1].querySelector('.ae-price') || {}).value,
              };
            }""")
            check('a second row was added', add.get('n') == 2, add)
            check('the rows are numbered', add.get('nums') == ['Condition 1', 'Condition 2'], add.get('nums'))
            check('the new row is prefilled with the same price (what the user is looking at)',
                  add.get('secondPrice') == '1.23456', add.get('secondPrice'))

            # make row 1 a valid level, row 2 a valid level
            page.evaluate("""() => {
              const dlg = document.querySelector('.al-editor');
              const rows = [...dlg.querySelectorAll('.ae-row')];
              const set = (row, sel, val) => { const el = row.querySelector(sel); el.value = val; el.dispatchEvent(new Event('input', { bubbles: true })); };
              rows[0].querySelector('.ae-cond').value = 'greater';
              rows[0].querySelector('.ae-cond').dispatchEvent(new Event('change', { bubbles: true }));
              set(rows[0], '.ae-price', '1.20000');
              rows[1].querySelector('.ae-cond').value = 'less';
              rows[1].querySelector('.ae-cond').dispatchEvent(new Event('change', { bubbles: true }));
              set(rows[1], '.ae-price', '1.30000');
              const anyOr = dlg.querySelector('input[name="ae-op"][value="or"]');
              anyOr.checked = true;
            }""")
            page.wait_for_timeout(200)

            # ---------------- create: both conditions stored ----------------
            print('  -- creating stores BOTH conditions and the match mode --')
            created = page.evaluate("""() => {
              const A = window.__app;
              A.Alerts.list.length = 0;
              const dlg = document.querySelector('.al-editor');
              dlg.querySelector('#al-create').click();
              const a = A.Alerts.list[0];
              if (!a) return { error: 'nothing created' };
              return {
                n: A.Alerts.list.length,
                cond: a.cond,
                op: a.op,
                conditions: a.conditions || null,
                closed: !document.querySelector('.al-editor'),
              };
            }""")
            check('exactly one alert was created', created.get('n') == 1, created)
            check('it closed the dialog', created.get('closed') is True, created)
            check('it stored the condition LIST (not just the first)', created.get('conditions') is not None,
                  created.get('conditions'))
            conds = created.get('conditions') or []
            check('two conditions were stored', len(conds) == 2, len(conds))
            ids = [c.get('id') for c in conds]
            check('the first is "greater"', ids and ids[0] == 'greater', ids)
            check('the second is "less"', len(ids) > 1 and ids[1] == 'less', ids)
            check('the match mode is ANY (or)', created.get('op') == 'or', created.get('op'))
            vals = [c.get('value') for c in conds]
            check('each condition kept its own price', vals == [1.2, 1.3], vals)

            # ---------------- an invalid row is refused ----------------
            print('  -- an invalid row is refused with a sentence --')
            bad = page.evaluate("""() => {
              const A = window.__app;
              A.Alerts.list.length = 0;
              A.Toolbar.openAlertDialog(A.App.activePane.symbol, 1.2);
              const dlg = document.querySelector('.al-editor');
              const rows = [...dlg.querySelectorAll('.ae-row')];
              dlg.querySelector('.ae-addbtn').click();
              const rows2 = [...dlg.querySelectorAll('.ae-row')];
              rows2[0].querySelector('.ae-price').value = '1.2';
              rows2[1].querySelector('.ae-price').value = '';
              dlg.querySelector('#al-create').click();
              const note = dlg.querySelector('.ae-note');
              return {
                stillOpen: !!document.querySelector('.al-editor'),
                created: A.Alerts.list.length,
                error: note ? note.textContent : null,
                isErr: note ? note.classList.contains('ae-err') : false,
              };
            }""")
            check('the dialog stayed open', bad.get('stillOpen') is True, bad)
            check('nothing was created', bad.get('created') == 0, bad.get('created'))
            check('an error is shown', bad.get('isErr') is True, bad)
            # The second row starts at the dialog default (Crossing Up), so the
            # message names THAT condition. The check's job is that the message
            # names a condition at all and says what is missing — not that it
            # guesses which row the author had in mind.
            check('the message names a condition and what is missing',
                  ('price' in (bad.get('error') or '').lower())
                  and any(k in (bad.get('error') or '') for k in
                          ['Crossing Up', 'Crossing Down', 'Greater Than', 'Less Than', 'Inside', 'Outside']),
                  bad.get('error'))

            # ---------------- the last row cannot be removed ----------------
            print('  -- the last row cannot be removed --')
            last = page.evaluate("""() => {
              const dlg = document.querySelector('.al-editor');
              dlg.querySelector('.dlg-x').click();
              return !document.querySelector('.al-editor');
            }""")
            check('the dialog closed', last is True)
            one = page.evaluate("""() => {
              const A = window.__app;
              A.Toolbar.openAlertDialog(A.App.activePane.symbol, 1.2);
              const dlg = document.querySelector('.al-editor');
              const del = dlg.querySelector('.ae-row .ae-del');
              del.click();
              return {
                rows: dlg.querySelectorAll('.ae-row').length,
                disabled: del.classList.contains('disabled'),
              };
            }""")
            check('with one row the delete is marked unavailable', one.get('disabled') is True, one)
            check('and the row survives the click', one.get('rows') == 1, one.get('rows'))
            page.evaluate(CLOSE_JS)

            # ---------------- the placeholders ----------------
            print('  -- the message field offers placeholders --')
            ph = page.evaluate("""() => {
              const A = window.__app;
              A.Toolbar.openAlertDialog(A.App.activePane.symbol, 1.2);
              const dlg = document.querySelector('.al-editor');
              const chips = [...dlg.querySelectorAll('.ae-var')];
              const inp = dlg.querySelector('#ae-message');
              inp.value = 'x ';
              inp.focus();
              inp.setSelectionRange(2, 2);
              const tk = chips.find((c) => c.dataset.k === 'ticker');
              if (tk) tk.click();
              return { chips: chips.length, value: inp.value };
            }""")
            check('every placeholder has a chip', ph.get('chips', 0) >= 5, ph.get('chips'))
            check('a chip inserts its placeholder at the caret',
                  ph.get('value') == 'x {{ticker}}', ph.get('value'))
            page.evaluate(CLOSE_JS)

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND317 editor E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND317 editor E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
