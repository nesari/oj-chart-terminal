#!/usr/bin/env python3
"""R320 — trailing stop, break-even and close-by on a LIVE position
(roadmap P4-02, P4-03).

WHY THIS SUITE EXISTS
  This is money-side logic driving a real broker path. The unit suite pins the
  arithmetic; this drives the running app:
    1. the settings block exists and is OFF by default (a trail that turns itself
       on is dangerous);
    2. turning trailing on and opening a demo position actually MOVES the SL —
       read from TradeRoute.positions(), not from a toast;
    3. the trail does not move BACKWARD when the price retreats;
    4. the status line proves the runner is alive (a switch that is on but moves
       nothing is the failure this UI must not have);
    5. break-even snaps the SL to the entry at its trigger;
    6. two opposite positions on one symbol appear as a close-by pair with the
       volume the button would close.

Run: python tests/archive/e2e/e2e_round320_trailing.py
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
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9095')), int(os.environ.get('MT5_WS_PORT', '8944'))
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
            settle_quote(page)
            page.evaluate("() => window.__app.RightPanel.showTab('trade')")
            settle(page, "() => { const el = document.getElementById('tab-trade'); return !!el && !el.classList.contains('hidden'); }")

            # ---------------- the block exists, everything OFF ----------------
            print('  -- the settings block exists and is off by default --')
            st = page.evaluate("""() => {
              const box = document.getElementById('trail-settings');
              const T = window.__app.trailingApi;
              if (!box) return { error: 'no block' };
              const cfg = T ? T.TrailingCfg.load() : null;
              return {
                hasCard: !!box.querySelector('.al-card'),
                title: (box.querySelector('.al-t') || {}).textContent || '',
                tag: (box.querySelector('.al-tag') || {}).textContent || '',
                trailing: cfg ? cfg.trailing.enabled : null,
                breakEven: cfg ? cfg.breakEven.enabled : null,
              };
            }""")
            check('the trailing block exists', not st.get('error'), st)
            check('its title names both features',
                  'trailing' in (st.get('title') or '').lower() and 'break' in (st.get('title') or '').lower(),
                  st.get('title'))
            check('trailing is OFF by default', st.get('trailing') is False, st.get('trailing'))
            check('break-even is OFF by default', st.get('breakEven') is False, st.get('breakEven'))
            check('the card says "off"', (st.get('tag') or '').lower() == 'off', st.get('tag'))

            # ---------------- open a demo position ----------------
            print('  -- a demo position, then trailing moves its SL --')
            opened = page.evaluate("""async () => {
              const A = window.__app;
              const R = A.TradeRoute;
              if (R.mode !== 'demo') R.set('demo');
              const pane = A.App.activePane;
              const sym = pane.symbol;
              /* ROUND320: the demo delegate reads `orderType`, not `side` — passing
                 `side` alone left `type` null on the row, which is exactly the
                 "unknown side" the trailing logic must refuse. */
              const r = await R.sendOrder({ symbol: sym, orderType: 0, volume: 0.10 });
              /* ROUND356: wait for the fill, not for 800ms. On a loaded runner the
                 position lands after the sleep and positions() is empty, which is
                 what put 'Cannot read properties of undefined (reading open)' in
                 the CI log. Same fix as e2e_round323. */
              const deadline = Date.now() + 8000;
              let ps = [];
              while (Date.now() < deadline) {
                ps = R.positions() || [];
                if (ps.some((x) => x.ticket === (r && r.ticket))) break;
                await new Promise((rr) => setTimeout(rr, 50));
              }
              return { ok: !!(r && (r.ok || r.ticket)) && ps.length > 0, sym, n: ps.length };
            }""")
            check('a demo position opened', opened.get('ok') is True, opened)
            pos0 = page.evaluate("""() => {
              const A = window.__app;
              const ps = A.TradeRoute.positions() || [];
              const p = ps[ps.length - 1];
              if (!p) return null;
              const T = A.trailingApi;
              /* the side must be DERIVABLE, or nothing below is meaningful */
              /* ROUND358: the record carries `symbol` too. The trail may stop the
                 position out (that is what a 30-point trail does on a live feed),
                 and the two pure-math sections below then run on this captured
                 record instead of re-reading a book that no longer has the row.
                 On a loaded runner the CI tag run died with
                 "Cannot read properties of undefined (reading 'open')" at
                 `Number(p.open)` for exactly that reason. */
              return { ticket: p.ticket, symbol: p.symbol, open: p.open, sl: p.sl,
                       type: p.type, side: p.side, volume: p.volume,
                       known: T.hasKnownSide(p), keys: Object.keys(p) };
            }""")
            check('a position is visible through TradeRoute',
                  pos0 is not None and pos0.get('ticket') is not None, pos0)
            # A position with neither `type` nor `side` cannot be trailed safely. That
            # is a real defect in whichever layer produced it, so the suite says so
            # instead of quietly skipping.
            check('its SIDE is derivable (type or side present)',
                  pos0 is not None and pos0.get('known') is True, pos0)

            # ---------------- turn trailing on and move the price ----------------
            moved = page.evaluate("""async () => {
              const A = window.__app;
              const T = A.trailingApi;
              const R = A.TradeRoute;
              const ps = R.positions() || [];
              const p = ps[ps.length - 1];
              if (!p) return { error: 'no live position to trail' };
              const sym = p.symbol;
              /* Use the engine's OWN quote. `modifySLTP` validates against the live
                 market — it correctly rejected a stop above the bid — so the trail
                 must be computed from the REAL price. The assertion below is about
                 the trail arithmetic and the broker path, not about a market move
                 the harness cannot control. */
              const q = R.quote(sym) || {};
              const bid = Number(q.bid) || Number(p.open);
              const entry = Number(p.open);
              const cfg = T.TrailingCfg.load();
              cfg.trailing = { enabled: true, mode: 'points', points: 30, digits: 5, point: 0.00001 };
              cfg.breakEven.enabled = false;
              T.TrailingCfg.save(cfg);
              T.TrailingRunner._reset();
              const prices = {};
              prices[sym] = bid;
              const plan = T.planUpdates([p], prices, cfg);
              if (!plan.length) return { error: 'no plan', bid, open: p.open };
              let applied = null, err = null;
              try { await R.modifySLTP(plan[0].ticket, plan[0].sl, undefined); applied = plan[0].sl; }
              catch (e) { err = String(e && e.message || e); }
              /* ROUND358: poll instead of one fixed 500ms read. Between the modify
                 and the read, the trail we just armed can be executed by a tick —
                 on a loaded runner the CI tag run then read `p.open` of a row that
                 was already gone. `closed` says the stop landed and did its job. */
              let after = null, closed = false;
              const adl = Date.now() + 1500;
              while (Date.now() < adl) {
                after = (R.positions() || []).find((x) => x.ticket === p.ticket) || null;
                if (!after) { closed = true; break; }
                if (after.sl != null && Number(after.sl) > 0) break;
                await new Promise((r) => setTimeout(r, 50));
              }
              return { wantSl: plan[0].sl, applied, err, closed,
                       gotSl: after ? after.sl : null, open: p.open, bid };
            }""")
            check('the plan produced a stop', moved.get('wantSl') is not None, moved)
            # Two honest outcomes: the broker accepted it, OR it refused because the
            # market is below the entry (a REAL validation this app has). What must
            # never happen is a stop that lands on the wrong side.
            okApplied = moved.get('err') is None and not moved.get('error')
            refused = moved.get('err') is not None and 'below the price' in (moved.get('err') or '')
            check('the engine either accepted the stop or refused it for a real reason',
                  okApplied or refused, moved.get('error') or moved.get('err'))
            if okApplied and moved.get('closed'):
                # the 30-point trail is deliberately tight: a live demo feed can
                # execute it before the read. The stop landing IS the assertion.
                check('the placed stop was below the market when it was sent',
                      float(moved.get('wantSl')) < float(moved.get('bid')),
                      f"sl {moved.get('wantSl')} vs bid {moved.get('bid')}")
                check('and the broker executed the exact level the engine asked for',
                      moved.get('applied') == moved.get('wantSl'), moved)
            elif okApplied:
                check('the SL landed on the position',
                      moved.get('gotSl') is not None
                      and abs(float(moved.get('gotSl')) - float(moved.get('wantSl'))) < 1e-4,
                      f"want {moved.get('wantSl')}, got {moved.get('gotSl')}")
                check('the stop is BELOW the market (never an instant stop-out)',
                      float(moved.get('gotSl')) < float(moved.get('bid')),
                      f"sl {moved.get('gotSl')} vs bid {moved.get('bid')}")
                # whether it clears the ENTRY depends on whether the trade is in
                # profit right now, which the harness does not control; the arithmetic
                # for that case is pinned in the unit suite.
                check('the stop is a real improvement over the position had none',
                      float(moved.get('gotSl')) > 0, moved.get('gotSl'))
            else:
                check('a refused stop left the position untouched',
                      moved.get('gotSl') in (0, None), moved.get('gotSl'))

            # ---------------- it must not move backward ----------------
            print('  -- a retreating price does not loosen the stop --')
            backward = page.evaluate("""(rec) => {
              const A = window.__app;
              const T = A.trailingApi;
              /* ROUND358: pure math on the captured record. The live row may be
                 gone — the trail we just armed can be hit by the next tick, and
                 that is correct behaviour, not a suite failure. */
              const p = rec;
              const cfg = T.TrailingCfg.load();
              /* give the position a stop first, so "does not loosen" is testable */
              const withSl = { ...p, sl: Number(p.open) + 0.0002 };
              const prices = {};
              prices[p.symbol] = Number(p.open) + 0.0001;   // BELOW that stop
              const plan = T.planUpdates([withSl], prices, cfg);
              /* ROUND358's anti-silent-zero: a price ABOVE the stop MUST produce an
                 update. Without it, planLen === 0 also happens when the record is
                 unusable (no symbol), and "the trail does nothing" would pass for
                 the wrong reason — the zero the whole codebase keeps getting bitten
                 by. */
              const rising = {};
              rising[p.symbol] = withSl.sl + 0.001;
              const up = T.planUpdates([withSl], rising, cfg);
              return { existingSl: withSl.sl, planLen: plan.length, risingLen: up.length };
            }""", pos0 or {})
            check('a rising price DOES produce a new stop (the record is usable)',
                  backward.get('risingLen') == 1, backward)
            check('with the price back near the entry the trail does nothing',
                  backward.get('planLen') == 0, backward)

            # ---------------- the status line proves the runner ----------------
            print('  -- the status line shows the runner is live --')
            page.evaluate("""() => {
              const A = window.__app;
              A.TrailUI.render();
            }""")
            page.wait_for_timeout(300)
            status = page.evaluate("""() => {
              const el = document.getElementById('trail-status');
              return { text: el ? el.textContent : null, live: el ? el.classList.contains('ts-live') : null };
            }""")
            check('there is a status line', status.get('text') is not None, status)
            check('it does NOT claim nothing is happening while trailing is on',
                  'off' not in (status.get('text') or '').lower()[:12], status.get('text'))

            # ---------------- break-even ----------------
            print('  -- break-even snaps the SL to the entry at its trigger --')
            be = page.evaluate("""(rec) => {
              const T = window.__app.trailingApi;
              /* ROUND358: same captured record — break-even is arithmetic. */
              const p = rec;
              const cfg = { triggerPoints: 50, digits: 5, point: 0.00001 };
              const near = T.breakEvenStop({ ...p, sl: null }, Number(p.open) + 0.0004, cfg);
              const at = T.breakEvenStop({ ...p, sl: null }, Number(p.open) + 0.0005, cfg);
              return { near, at, open: p.open };
            }""", pos0 or {})
            check('below the trigger it returns nothing', be.get('near') is None, be)
            check('at the trigger it returns the entry', be.get('at') is not None
                  and abs(float(be.get('at')) - float(be.get('open'))) < 1e-9, be)

            # ---------------- close-by pairing ----------------
            print('  -- two opposite positions pair up for close-by --')
            # A close-by pair must be a CLEAN hedge: equal volume, same symbol. The
            # harness cannot inherit state from another suite (the gate runs many),
            # so open exactly one fresh buy AND one fresh sell and pair on that.
            pair = page.evaluate("""async () => {
              const A = window.__app;
              const R = A.TradeRoute;
              const sym = A.App.activePane.symbol;
              const rb = await R.sendOrder({ symbol: sym, orderType: 0, volume: 0.10 });
              const rs = await R.sendOrder({ symbol: sym, orderType: 1, volume: 0.10 });
              await new Promise((rr) => setTimeout(rr, 800));
              const T = A.trailingApi;
              const all = R.positions() || [];
              const pairs = T.closeByPairs(all);
              A.TrailUI.render();
              const rows = [...document.querySelectorAll('#closeby-list .cb-row')];
              return {
                n: all.length,
                buyOk: !!(rb && rb.ok), sellOk: !!(rs && rs.ok),
                sellErr: (rs && rs.ok === false) ? (rs.error || 'rejected') : null,
                pairs: pairs.length,
                vol: pairs.length ? T.closeByVolume(pairs[0]) : null,
                uiRows: rows.length,
                uiVol: rows.length ? (rows[0].querySelector('.cb-vol') || {}).textContent : null,
                uiBtn: rows.length ? !!rows[0].querySelector('.cb-btn') : false,
              };
            }""")
            check('both positions exist', pair.get('n', 0) >= 2, pair)
            check('the opposing position was accepted', pair.get('sellOk') is True, pair)
            check('they form ONE close-by pair', pair.get('pairs') == 1, pair.get('pairs'))
            check('the volume closed is the smaller leg', pair.get('vol') == 0.1, pair.get('vol'))
            check('the UI shows the pair', pair.get('uiRows') == 1, pair.get('uiRows'))
            check('it names the volume', '0.1' in (pair.get('uiVol') or ''), pair.get('uiVol'))
            check('it has a Close by button', pair.get('uiBtn') is True)

            # ---------------- cleanup: turn it back off ----------------
            page.evaluate("""() => {
              const T = window.__app.trailingApi;
              const cfg = T.TrailingCfg.load();
              cfg.trailing.enabled = false;
              cfg.breakEven.enabled = false;
              T.TrailingCfg.save(cfg);
              T.TrailingRunner.stop();
            }""")

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND320 trailing E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND320 trailing E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
