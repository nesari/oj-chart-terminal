#!/usr/bin/env python3
"""R321 — OCO / bracket orders on a LIVE app (roadmap P4-04).

WHY THIS SUITE EXISTS
  The unit suite proves the state machine. This drives the running app, because
  the two failure modes that matter are integration ones:

    1. the OCO link is PERSISTED and swept from the ORDER LIST, so a bracket
       resolves even if the app was closed while the fill happened;
    2. the demo overlay must DRAW a pending order's SL/TP (it used not to), or
       the chart shows a bracket with no stops on it.

  The end-to-end proof is the real thing: place two opposite pending orders, link
  them, delete one leg through the order path (exactly what a fill does to the
  book), and assert the other leg is CANCELLED by the sweep — read from the order
  list, not from a toast.

Run: python tests/archive/e2e/e2e_round321_oco.py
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
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9097')), int(os.environ.get('MT5_WS_PORT', '8946'))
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

            # ---------------- place the bracket ----------------
            print('  -- a two-legged bracket on one symbol --')
            made = page.evaluate("""async () => {
              const A = window.__app;
              const R = A.TradeRoute;
              if (R.mode !== 'demo') R.set('demo');
              const sym = A.App.activePane.symbol;
              const q = R.quote(sym) || {};
              const bid = Number(q.bid) || 1.08;
              const buyPx = Number((bid + 0.0030).toFixed(5));
              const sellPx = Number((bid - 0.0030).toFixed(5));
              const r1 = await R.sendOrder({ symbol: sym, orderType: 4, volume: 0.10, pend: true,
                                             price: buyPx, sl: Number((buyPx - 0.0040).toFixed(5)),
                                             tp: Number((buyPx + 0.0080).toFixed(5)) });
              const r2 = await R.sendOrder({ symbol: sym, orderType: 5, volume: 0.10, pend: true,
                                             price: sellPx, sl: Number((sellPx + 0.0040).toFixed(5)),
                                             tp: Number((sellPx - 0.0080).toFixed(5)) });
              await new Promise((r) => setTimeout(r, 700));
              const ords = R.orders();
              return { r1, r2, n: ords.length, sym,
                       tickets: ords.map((o) => o.ticket),
                       sls: ords.map((o) => Number(o.sl)),
                       tps: ords.map((o) => Number(o.tp)) };
            }""")
            check('the buy stop was accepted', made.get('r1', {}).get('ok') is True, made.get('r1'))
            check('the sell stop was accepted', made.get('r2', {}).get('ok') is True, made.get('r2'))
            check('two pending orders are resting', made.get('n') == 2, made.get('n'))
            check('both carry an SL', all(v > 0 for v in made.get('sls') or []), made.get('sls'))
            check('both carry a TP', all(v > 0 for v in made.get('tps') or []), made.get('tps'))

            # ---------------- the demo chart draws the pending SL/TP ----------------
            print('  -- the demo overlay draws a pending order\'s SL and TP --')
            lines = page.evaluate("""async () => {
              const A = window.__app;
              const RT = A.ReplayTrade;
              RT.sync();
              await new Promise((r) => setTimeout(r, 700));
              const st = RT._map.get(A.App.activePane);
              if (!st) return { lines: [] };
              return { lines: st.lines.map((l) => ({ kind: l.kind, ticket: l.ticket })) };
            }""")
            kinds = [l.get('kind') for l in lines.get('lines') or []]
            check('the order price line is drawn', kinds.count('order') == 2, kinds)
            check('a pending SL is drawn (this did not exist before P4-04)', kinds.count('sl') == 2, kinds)
            check('a pending TP is drawn', kinds.count('tp') == 2, kinds)

            # ---------------- link them ----------------
            print('  -- linking the two legs --')
            linked = page.evaluate("""() => {
              const A = window.__app;
              const O = A.ocoApi;
              const R = A.TradeRoute;
              const ords = R.orders();
              const res = O.link(ords, ords[0].ticket, ords[1].ticket);
              const g = O.load().groups;
              return { res, groups: g.length, legs: g.length ? g[0].legs : [],
                       partner: O.partnerOf(null, ords[0].ticket) };
            }""")
            check('the link is accepted', linked.get('res', {}).get('ok') is True, linked.get('res'))
            check('one group is persisted', linked.get('groups') == 1, linked.get('groups'))
            check('partnerOf resolves the other leg',
                  linked.get('partner') == sorted(made.get('tickets'))[1], linked.get('partner'))

            # ---------------- the same link is refused the second time ----------------
            twice = page.evaluate("""() => {
              const A = window.__app;
              const R = A.TradeRoute;
              const ords = R.orders();
              return A.ocoApi.link(ords, ords[0].ticket, ords[1].ticket);
            }""")
            check('linking the same pair twice is refused', twice.get('ok') is False, twice)

            # ---------------- the Orders grid shows the link ----------------
            print('  -- the Orders grid marks the linked rows --')
            grid = page.evaluate("""async () => {
              const A = window.__app;
              A.RightPanel.showTab('trade');
              const d = A.TradeDock;
              d._tab = 'orders';
              d._render();
              await new Promise((r) => setTimeout(r, 400));
              const host = document.getElementById('tr-orders') || document.querySelector('[data-tab="orders"]');
              const chips = document.querySelectorAll('#trade-dock .td-oco');
              return { chips: chips.length, titles: [...chips].map((c) => c.title) };
            }""")
            check('both linked rows carry an OCO chip', grid.get('chips') == 2, grid)

            # ---------------- THE ACTUATOR: one leg dies, the other is cancelled ----------------
            print('  -- one leg disappears (what a fill does to the book) --')
            swept = page.evaluate("""async () => {
              const A = window.__app;
              const R = A.TradeRoute;
              const O = A.ocoApi;
              /* Collect toast TEXT as it appears: the toast auto-removes after
                 2.6s, so reading the DOM later is a race (it is what made this
                 suite pass alone and fail inside the 18-suite gate, where the
                 panels job starts a second after the curated one). A MutationObserver
                 records every toast the moment it is inserted. */
              const seen = [];
              const box = document.getElementById('toasts');
              const obs = box ? new MutationObserver((muts) => {
                for (const m of muts) for (const n of m.addedNodes) {
                  if (n && n.textContent) seen.push(n.textContent);
                }
              }) : null;
              if (obs) obs.observe(box, { childList: true });
              const before = R.orders().map((o) => o.ticket);
              /* delete one leg through the ORDER PATH — exactly how a fill removes
                 it from the book. The OCO must not be told; the app's own 600ms
                 sweep must notice on its own. */
              await R.cancel(before[0]);
              await new Promise((r) => setTimeout(r, 2500));   // several sweep passes
              const after = R.orders().map((o) => o.ticket);
              if (obs) obs.disconnect();
              return { before, after, toasts: seen, groups: O.load().groups.length };
            }""")
            check('one leg was removed', len(swept.get('before') or []) - len(swept.get('after') or []) >= 1,
                  swept.get('before'))
            check('no order is left resting — the survivor was cancelled by the sweep',
                  swept.get('after') == [], swept.get('after'))
            check('the user was told which leg went',
                  any('OCO' in (t or '') for t in (swept.get('toasts') or [])),
                  swept.get('toasts'))
            check('the spent group is dropped', swept.get('groups') == 0, swept.get('groups'))

            # a second sweep resolves the group fully (the cancel echo arrives)
            page.wait_for_timeout(1200)
            page.evaluate("() => window.__app.OcoView.sweep()")
            page.wait_for_timeout(400)
            left = page.evaluate("() => window.__app.ocoApi.load().groups.length")
            check('the group is retired after both legs are gone', left == 0, left)

            # ---------------- release, for the manual path ----------------
            print('  -- releasing a link by hand leaves the orders alone --')
            rel = page.evaluate("""async () => {
              const A = window.__app;
              const R = A.TradeRoute;
              const O = A.ocoApi;
              const V = A.OcoView;
              const sym = A.App.activePane.symbol;
              const q = R.quote(sym) || {};
              const bid = Number(q.bid) || 1.08;
              const a = Number((bid + 0.0040).toFixed(5));
              const b = Number((bid - 0.0040).toFixed(5));
              await R.sendOrder({ symbol: sym, orderType: 4, volume: 0.10, pend: true, price: a });
              await R.sendOrder({ symbol: sym, orderType: 5, volume: 0.10, pend: true, price: b });
              await new Promise((r) => setTimeout(r, 600));
              const ords = R.orders();
              O.link(ords, ords[0].ticket, ords[1].ticket);
              const relOk = V.release(ords[0].ticket);
              const after = R.orders().length;
              const res = V.sweep();     /* must cancel NOTHING now */
              await new Promise((r) => setTimeout(r, 400));
              return { relOk, after, groups: O.load().groups.length,
                       cancelled: res ? res.cancelled : ['no-res'] };
            }""")
            check('release succeeds', rel.get('relOk') is True, rel)
            check('no group remains', rel.get('groups') == 0, rel.get('groups'))
            check('both orders are still resting', rel.get('after') == 2, rel.get('after'))
            check('and the sweep cancels nothing after a release', rel.get('cancelled') == [], rel.get('cancelled'))

            # ---------------- the picker refuses what cannot work ----------------
            print('  -- the link picker explains every refusal --')
            picker = page.evaluate("""() => {
              const A = window.__app;
              const R = A.TradeRoute;
              const ords = R.orders();
              const rows = A.OcoView.candidates(ords[0].ticket);
              return rows.map((r) => ({ t: r.order.ticket, why: r.why }));
            }""")
            check('the only neighbour is the opposite leg and it is eligible',
                  len(picker) == 1 and picker[0]['why'] == '', picker)

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND321 oco E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND321 oco E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
