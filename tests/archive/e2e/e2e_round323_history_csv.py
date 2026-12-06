#!/usr/bin/env python3
"""R323 — history CSV export (roadmap P4-06).

WHY THIS SUITE EXISTS
  The unit suite proves the pairing and the quoting. This drives the app, because
  the two things that actually go wrong are integration ones:

    1. the export button exists on the HISTORY tab and produces a file from the
       REAL deal rows the demo engine returns (not from a fixture);
    2. a closed demo trade really produces ONE csv row, not the two half-rows the
       raw deal list has — the whole reason this module exists.

  The download is captured by stubbing URL.createObjectURL, so the suite reads the
  bytes the app would have written.

Run: python tests/archive/e2e/e2e_round323_history_csv.py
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
from e2e_teardown import kill_proc, settle, settle_boot, settle_quote

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9099')), int(os.environ.get('MT5_WS_PORT', '8948'))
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
            page = browser.new_page(viewport={'width': 1400, 'height': 900})
            errs = []
            page.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
            page.add_init_script("localStorage.clear()")
            page.goto(f'http://127.0.0.1:{PORT_HTTP}/renderer/index.html?ws=127.0.0.1:{PORT_WS}')
            page.wait_for_selector('#login-screen', timeout=15000)
            page.click('#card-demo')
            page.click('#login-connect')
            page.wait_for_selector('#app:not(.hidden)', timeout=25000)
            settle_boot(page)
            settle_quote(page)

            # ---------------- a real closed demo trade ----------------
            print('  -- a real closed demo trade produces ONE csv row --')
            made = page.evaluate("""async () => {
              const A = window.__app;
              const R = A.TradeRoute;
              if (R.mode !== 'demo') R.set('demo');
              const sym = A.App.activePane.symbol;
              const r = await R.sendOrder({ symbol: sym, orderType: 0, volume: 0.20 });
              /* ROUND354: poll for the position instead of sleeping 400ms — on a
                 loaded runner the fill lands after the sleep and the ticket is
                 missing, which is what made this suite fail in the full gate. */
              const deadline = Date.now() + 8000;
              let ps = [];
              while (Date.now() < deadline) {
                ps = R.positions() || [];
                if (ps.some((x) => x.ticket === (r && r.ticket))) break;
                await new Promise((rr) => setTimeout(rr, 50));
              }
              const p = ps.find((x) => x.ticket === (r && r.ticket)) || ps[ps.length - 1];
              if (!p) return { error: 'no position', r };
              await R.close(p.ticket, 0);
              /* and poll for BOTH deal legs, not for 1.2s */
              let deals = [];
              const ddl = Date.now() + 10000;
              while (Date.now() < ddl) {
                deals = (R.deals ? R.deals() : (A.ReplayTrade.deals() || []));
                if (deals.length >= 2) break;
                await new Promise((rr) => setTimeout(rr, 50));
              }
              const pairs = A.HistoryCsv.pairs(deals);
              return { sym, ticket: p.ticket, deals: deals.length, pairs: pairs.length,
                       row: pairs[0] ? { side: pairs[0].side, volume: pairs[0].volume,
                                         profit: pairs[0].profit, openPrice: pairs[0].openPrice,
                                         closePrice: pairs[0].closePrice } : null };
            }""")
            check('the demo trade closed', not made.get('error'), made)
            check('the deal stream has BOTH legs (in and out)',
                  (made.get('deals') or 0) >= 2, made.get('deals'))
            check('but the CSV has ONE row for the trade', made.get('pairs') == 1, made.get('pairs'))
            row = made.get('row') or {}
            check('the row is a BUY of 0.20', row.get('side') == 'buy' and row.get('volume') == '0.20', row)
            check('both prices are filled in',
                  bool(row.get('openPrice')) and bool(row.get('closePrice')), row)

            # ---------------- the CSV body ----------------
            print('  -- the exported text is Excel-ready --')
            csv = page.evaluate("""() => {
              const A = window.__app;
              const R = A.TradeRoute;
              const deals = R.deals ? R.deals() : A.ReplayTrade.deals();
              const built = A.HistoryCsv.build(deals, null, Date.now());
              return { text: built.text, name: built.name, rows: built.rows.length,
                       bom: built.text.charCodeAt(0) };
            }""")
            check('the file starts with a BOM', csv.get('bom') == 0xFEFF, csv.get('bom'))
            check('the header names the MT5 fields',
                  'Ticket,Symbol,Type,Volume' in (csv.get('text') or ''), (csv.get('text') or '')[:60])
            check('the header includes Swap and Commission',
                  'Swap' in (csv.get('text') or '') and 'Commission' in (csv.get('text') or ''))
            check('the name is a csv with the symbol',
                  (csv.get('name') or '').startswith('history-') and (csv.get('name') or '').endswith('.csv'),
                  csv.get('name'))
            check('the body is CRLF', '\r\n' in (csv.get('text') or ''))

            # ---------------- the button is on the History tab ----------------
            print('  -- the Export button lives on the History tab and downloads --')
            ui = page.evaluate("""async () => {
              const A = window.__app;
              A.RightPanel.showTab('trade');
              A.TradeDock.show(true);
              A.TradeDock._tab = 'history';
              A.TradeDock._render();
              await new Promise((r) => setTimeout(r, 700));
              const btn = document.getElementById('td-hist-csv');
              /* capture the download instead of letting the browser handle it */
              const realCreate = URL.createObjectURL;
              const realRevoke = URL.revokeObjectURL;
              let captured = null, capturedName = null;
              URL.createObjectURL = (blob) => { captured = blob; return 'blob:test'; };
              URL.revokeObjectURL = () => {};
              const realCreateEl = document.createElement.bind(document);
              document.createElement = (tag) => {
                const el = realCreateEl(tag);
                if (tag === 'a') {
                  const realClick = el.click.bind(el);
                  el.click = () => { capturedName = el.download; };
                }
                return el;
              };
              let clicked = false;
              if (btn) { btn.click(); clicked = true; }
              await new Promise((r) => setTimeout(r, 300));
              URL.createObjectURL = realCreate;
              URL.revokeObjectURL = realRevoke;
              document.createElement = realCreateEl;
              return { hasBtn: !!btn, label: btn ? btn.textContent : null, clicked,
                       captured: !!captured, name: capturedName,
                       blobType: captured ? captured.type : null };
            }""")
            check('the Export button exists on the History tab', ui.get('hasBtn') is True, ui)
            check('it is labelled CSV', (ui.get('label') or '').strip().upper() == 'CSV', ui.get('label'))
            check('clicking it builds a blob', ui.get('captured') is True, ui)
            check('the blob is typed text/csv', 'text/csv' in (ui.get('blobType') or ''), ui.get('blobType'))
            check('and the download is named .csv',
                  (ui.get('name') or '').endswith('.csv'), ui.get('name'))

            # ---------------- an EMPTY history says so instead of saving nothing ----------------
            print('  -- an empty history refuses rather than writing a header-only file --')
            empty = page.evaluate("""async () => {
              const A = window.__app;
              const d = A.TradeDock;
              const before = d._deals;
              d._deals = [];                       /* no closed trades */
              const rows = d._csvRows();
              let created = 0;
              const real = URL.createObjectURL;
              URL.createObjectURL = () => { created++; return 'blob:x'; };
              const btn = document.getElementById('td-hist-csv');
              /* re-render so the click handler sees the empty cache */
              d._renderHistory();
              const b2 = document.getElementById('td-hist-csv');
              if (b2) b2.click();
              await new Promise((r) => setTimeout(r, 200));
              URL.createObjectURL = real;
              d._deals = before;
              return { rows: rows.length, created };
            }""")
            check('an empty range yields no rows', empty.get('rows') == 0, empty)
            check('and no file is written', empty.get('created') == 0, empty)

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND323 history-csv E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND323 history-csv E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
