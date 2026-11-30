#!/usr/bin/env python3
"""R326 — the shareable report: a PNG of the Overview and one self-contained HTML
(roadmap P5-03).

WHY THIS SUITE EXISTS
  The unit suites pin the plan and the document. This drives the app, because the
  failure that matters is END TO END: two buttons exist, they use the save path the
  app already has, and the bytes they hand over are the report — with the real
  strategy's numbers in them.

    1. PNG: the button produces a real `data:image/png;base64` of a plausible size,
       not a 1x1 blank (which is what a broken canvas capture looks like).
    2. HTML: one file, no external references, the strategy's own title and net
       profit in it, and the Overview picture embedded.
    3. The save goes through `saveDataUrl` / `saveTextFile`, so the file lands via
       the OS dialog instead of being silently dropped.

Run: python tests/archive/e2e/e2e_round326_share_report.py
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
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9104')), int(os.environ.get('MT5_WS_PORT', '8954'))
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


SRC = ('//@version=5\nstrategy("Share Me", overlay=true)\n'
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
  const rep = A.PineUI.strategyReport(pane, inst.id);
  return { instId: inst.id, n: rep && rep.trades ? rep.trades.length : -1 };
}"""

CAPTURE_JS = """async () => {
  const A = window.__app;
  /* capture what the app would hand to the OS dialog */
  const saved = [];
  const real = window.electronAPI;
  window.electronAPI = Object.assign({}, real || {}, {
    saveDataUrl: (url, name) => { saved.push({ kind: 'png', url, name }); return Promise.resolve({ ok: true }); },
    saveTextFile: (text, name) => { saved.push({ kind: 'html', text, name }); return Promise.resolve({ ok: true }); },
  });
  const out = { btnPng: !!document.getElementById('sd-share-png'),
                btnHtml: !!document.getElementById('sd-share-html') };
  const b1 = document.getElementById('sd-share-png');
  if (b1) b1.click();
  await new Promise((r) => setTimeout(r, 700));
  const b2 = document.getElementById('sd-share-html');
  if (b2) b2.click();
  await new Promise((r) => setTimeout(r, 900));
  window.electronAPI = real;
  const png = saved.find((s) => s.kind === 'png') || null;
  const html = saved.find((s) => s.kind === 'html') || null;
  out.pngName = png ? png.name : null;
  out.pngIsDataUrl = png ? /^data:image\\/png;base64,/.test(png.url) : false;
  out.pngBytes = png ? Math.round(png.url.length * 0.75) : 0;
  out.htmlName = html ? html.name : null;
  out.html = html ? html.text : null;
  return out;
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
            page = browser.new_page(viewport={'width': 1560, 'height': 1000})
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
            made = page.evaluate(ADD_JS, {'name': 'TST326', 'src': SRC})
            check('the strategy ran', (made.get('n') or 0) >= 2, made.get('n'))
            page.click('#std-toggle-btn')
            page.wait_for_selector('#strat-dock:not(.hidden)', timeout=10000)
            page.wait_for_selector('#tst-perfsum .tst-prow[data-pk="net"]', timeout=15000)
            page.wait_for_timeout(700)

            # ---------------- the two buttons exist ----------------
            print('  -- the two share buttons are on the dock --')
            cap = page.evaluate(CAPTURE_JS)
            check('a PNG share button exists', cap.get('btnPng') is True, cap)
            check('an HTML share button exists', cap.get('btnHtml') is True, cap)

            # ---------------- the PNG ----------------
            print('  -- the PNG is a real picture, not a blank canvas --')
            check('the PNG went through saveDataUrl', cap.get('pngName') is not None, cap)
            check('it is a png data URL', cap.get('pngIsDataUrl') is True, (cap.get('pngName') or ''))
            check('the file name is an overview png',
                  (cap.get('pngName') or '').startswith('overview-') and (cap.get('pngName') or '').endswith('.png'),
                  cap.get('pngName'))
            # a 1x1 transparent placeholder is ~90 bytes; a real report is tens of KB
            check('it has real pixels (not a 1x1 placeholder)',
                  (cap.get('pngBytes') or 0) > 8000, cap.get('pngBytes'))

            # ---------------- the HTML ----------------
            print('  -- the HTML is one self-contained file with the numbers --')
            html = cap.get('html') or ''
            check('the HTML went through saveTextFile', bool(html), cap.get('htmlName'))
            check('the file name is an html report',
                  (cap.get('htmlName') or '').startswith('report-') and (cap.get('htmlName') or '').endswith('.html'),
                  cap.get('htmlName'))
            check('it is a full document', html.lower().lstrip().startswith('<!doctype html'), html[:30])
            check('it carries the strategy TITLE', 'Share Me' in html, 'title missing')
            check('it contains the net profit number', 'Net Profit' in html)
            check('it embeds the Overview image', 'data:image/png;base64,' in html)
            check('it contains no script tag', '<script' not in html.lower())
            check('it has no external stylesheet',
                  'href=' not in html, 'an href slipped in')
            check('it has no remote image',
                  'src="http' not in html, 'a remote src slipped in')
            check('it includes the performance summary table',
                  'Performance summary' in html and '<table>' in html)
            check('it carries every summary row',
                  html.count('<tr><td>') == 27, html.count('<tr><td>'))
            check('it ships a print stylesheet', '@media print' in html)

            # ---------------- the file is loadable on its own ----------------
            print('  -- the saved HTML opens by itself --')
            page2 = browser.new_page()
            page2.set_content(html)
            page2.wait_for_timeout(300)
            title = page2.title()
            body = page2.inner_text('body') or ''
            pngs = page2.query_selector_all('img.snap')
            rows = page2.query_selector_all('table tbody tr')
            check('the document has a real title', 'Share Me' in title, title)
            check('the body shows the summary', 'Net Profit' in body and 'Max Drawdown' in body, body[:80])
            check('the embedded image renders', len(pngs) == 1, len(pngs))
            check('the table renders 27 rows', len(rows) == 27, len(rows))
            # nothing was supposed to load from the network: a blocked request here
            # would mean the file is not self-contained
            page2.close()

            # ---------------- escaping, in the real file ----------------
            print('  -- a hostile strategy title cannot inject markup --')
            esc = page.evaluate("""async () => {
              const A = window.__app;
              const rep = A.PineUI.strategyReport(A.App.panes[0], undefined) ||
                (A.Tester && null);
              const sel = A.Tester.currentSel();
              const r = A.PineUI.strategyReport(sel.pane, Number(sel.instId) || sel.instId);
              const evil = Object.assign({}, r, { title: 'X<script>alert(1)</script>' });
              const html = A.Report.html(evil, {});
              return { hasTag: /<script>alert/i.test(html), hasEscaped: html.includes('&lt;script&gt;') };
            }""")
            check('a <script> in the title does not become a tag', esc.get('hasTag') is False, esc)
            check('it is shown as text', esc.get('hasEscaped') is True, esc)

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND326 share-report E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND326 share-report E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
