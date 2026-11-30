#!/usr/bin/env python3
"""R324 — the Performance-summary CSV (roadmap P5-01).

WHY THIS SUITE EXISTS
  The unit suite pins the shared row model. This drives the real panel with a real
  strategy, because the one failure that matters is "the panel and the export
  disagree":

    1. the summary table still renders its 27 rows (the refactor must not lose a
       row, and every cell must keep its class — the R194 suite already proved how
       easily that breaks);
    2. a SECOND download button exists BESIDE the trades one (not replacing it);
    3. the text it downloads has the SAME 27 metric labels as the panel, in the same
       order, with real numbers — captured from the blob the app would have saved.

Run: python tests/archive/e2e/e2e_round324_tester_summary_csv.py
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
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9101')), int(os.environ.get('MT5_WS_PORT', '8951'))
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


# two trades, one long one short, so both sides of the table are real
SRC = ('//@version=5\nstrategy("tst324", overlay=true)\n'
       'if bar_index == 100\n'
       '    strategy.entry("L", strategy.long)\n'
       'if bar_index == 150\n'
       '    strategy.close("L")\n'
       'if bar_index == 200\n'
       '    strategy.entry("S", strategy.short)\n'
       'if bar_index == 250\n'
       '    strategy.close("S")\n'
       'plot(strategy.position_size, title="p")\n')

ADD_JS = """async ({name, src}) => {
  const A = window.__app;
  const pane = A.App.panes[0];
  const rec = A.PineScriptsStore.create(name, src);
  const inst = A.PineUI.add(pane, rec.id);
  await A.PineUI.rebuild(pane, inst);
  await new Promise((r) => setTimeout(r, 4500));
  return { instId: inst.id };
}"""

READ_JS = """() => {
  const panel = [...document.querySelectorAll('#tst-perfsum .tst-prow[data-pk]')].map((r) => ({
    key: r.dataset.pk,
    label: (r.querySelector('.tst-pl') || {}).textContent || '',
    cells: [...r.querySelectorAll('.tst-pv')],
  }));
  /* the class contract that broke once: every value cell must carry tst-pv */
  const cellClasses = [];
  for (const row of panel) {
    for (const c of row.cells) cellClasses.push(c.className);
  }
  const tradeBtn = document.querySelector('#tst-trades .tst-csv');
  const sumBtn = document.getElementById('tst-csv-summary');
  return {
    n: panel.length,
    labels: panel.map((r) => r.label),
    keys: panel.map((r) => r.key),
    netCell: (panel.find((r) => r.key === 'net') || { cells: [] }).cells[0]
      ? panel.find((r) => r.key === 'net').cells[0].textContent : '',
    cellClasses,
    hasTradeBtn: !!tradeBtn,
    hasSumBtn: !!sumBtn,
    sumTitle: sumBtn ? sumBtn.title : '',
  };
}"""

CAPTURE_JS = """async () => {
  const A = window.__app;
  /* capture the download instead of letting the browser handle it */
  let captured = null, name = null;
  const realCreate = URL.createObjectURL;
  URL.createObjectURL = (blob) => { captured = blob; return 'blob:test'; };
  const realRevoke = URL.revokeObjectURL;
  URL.revokeObjectURL = () => {};
  const realCreateEl = document.createElement.bind(document);
  document.createElement = (tag) => {
    const el = realCreateEl(tag);
    if (tag === 'a') el.click = () => { name = el.download; };
    return el;
  };
  const btn = document.getElementById('tst-csv-summary');
  if (btn) btn.click();
  await new Promise((r) => setTimeout(r, 400));
  let text = null, bomBytes = null;
  if (captured && captured.text) text = await captured.text();
  /* Blob.text() decodes as UTF-8 and, per the Encoding spec, STRIPS the BOM — so a
     presence check must read the raw bytes, which is what a file on disk has. */
  if (captured && captured.arrayBuffer) {
    const buf = new Uint8Array(await captured.arrayBuffer());
    bomBytes = [buf[0], buf[1], buf[2]];
  }
  URL.createObjectURL = realCreate;
  URL.revokeObjectURL = realRevoke;
  document.createElement = realCreateEl;
  return { name, type: captured ? captured.type : null, text, bomBytes };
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
            page = browser.new_page(viewport={'width': 1560, 'height': 900})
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
            page.evaluate(ADD_JS, {'name': 'TST324', 'src': SRC})
            page.click('#std-toggle-btn')
            page.wait_for_selector('#strat-dock:not(.hidden)', timeout=10000)
            page.wait_for_selector('#tst-perfsum .tst-prow[data-pk="net"]', timeout=15000)
            page.wait_for_timeout(600)

            # ---------------- the panel is intact ----------------
            print('  -- the summary table survived the refactor --')
            d = page.evaluate(READ_JS)
            check('the table still has 27 rows', d['n'] == 27, d['n'])
            check('the row keys are the 27 shared keys',
                  len(set(d['keys'])) == 27, d['keys'][:5])
            check('the net row still shows money and a percent',
                  '%' in (d['netCell'] or ''), d['netCell'])
            # the class-name regression: a cell must be `tst-pv ...`, not `tst-pvtst-pos`
            bad = [c for c in (d['cellClasses'] or []) if 'tst-pv' not in (c or '').split()]
            check('every value cell carries tst-pv (the classes are space-joined)',
                  len(bad) == 0, bad[:4])

            # ---------------- the SECOND button ----------------
            print('  -- the summary export is a SECOND button, beside the trades one --')
            check('the trades export button is still there', d['hasTradeBtn'] is True, d)
            check('a summary export button exists', d['hasSumBtn'] is True, d)
            check('its tooltip names the summary',
                  'summary' in (d['sumTitle'] or '').lower(), d['sumTitle'])

            # ---------------- the file it writes ----------------
            print('  -- the file has the panel rows, with real numbers --')
            cap = page.evaluate(CAPTURE_JS)
            text = cap.get('text') or ''
            check('the click produced a blob', bool(text), cap.get('type'))
            check('it is typed text/csv', 'text/csv' in (cap.get('type') or ''), cap.get('type'))
            check('the file name is a summary csv',
                  (cap.get('name') or '').startswith('summary-') and (cap.get('name') or '').endswith('.csv'),
                  cap.get('name'))
            # the BOM is read from the RAW BYTES: Blob.text() strips it by spec
            check('the file begins with the UTF-8 BOM bytes',
                  cap.get('bomBytes') == [239, 187, 191], cap.get('bomBytes'))
            lines = (text or '').lstrip('\ufeff').split('\r\n')
            check('the header names All/Long/Short', lines[0] == 'Metric,All,Long,Short', lines[0])
            csv_labels = [l.split(',')[0] for l in lines[1:] if l]
            check('the CSV has 27 metric rows', len(csv_labels) == 27, len(csv_labels))
            check('the CSV labels are the PANEL labels, in order',
                  csv_labels == d['labels'], {'csv': csv_labels[:3], 'panel': d['labels'][:3]})
            net_line = next((l for l in lines if l.startswith('Net Profit')), '')
            check('the net row carries a plain number (no K abbreviation)',
                  bool(net_line) and 'K' not in net_line, net_line)
            # the long and short columns must be real, because the strategy has both
            check('the short column has a number for a two-sided strategy',
                  net_line.split(',')[3] not in ('', '—'), net_line)

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND324 tester summary CSV E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND324 tester summary CSV E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
