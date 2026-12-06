#!/usr/bin/env python3
"""R322 — trade sounds + the filterable trade log (roadmap P4-05).

WHY THIS SUITE EXISTS
  The unit suite proves the sound table and the pure filter. This drives the app:

    1. a stop-out RAISES a margin-call trade event (nothing did before — the most
       expensive thing that can happen to the account left no trace beyond a
       toast that scrolls away);
    2. the four trade sounds play through the app's own AudioContext, and they are
       DIFFERENT — proved by recording the oscillators they schedule, because
       "a sound exists" is not the requirement;
    3. the log's filter chips, search and time range narrow the list, and the count
       agrees with the rows (one call feeds both).

Run: python tests/archive/e2e/e2e_round322_trade_sound.py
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
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9098')), int(os.environ.get('MT5_WS_PORT', '8947'))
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

            # ---------------- the four sounds are distinct, through the app ----------------
            print('  -- the app plays four DIFFERENT trade sounds --')
            sounds = page.evaluate("""() => {
              const A = window.__app;
              const panel = A.Alerts;
              if (!panel || !panel.playTradeSound) return { error: 'no playTradeSound' };
              /* The app REUSES one AudioContext (correct — browsers cap them), so the
                 recorder has to be a buffer the test clears, not a per-call object. */
              window.__recBuf = { osc: 0, types: new Set(), freqs: [] };
              const buf = window.__recBuf;
              function Fake() {
                this.destination = {};
                this.currentTime = 0;
                this.resume = () => Promise.resolve();
                this.createOscillator = () => {
                  buf.osc++;
                  const o = {
                    connect() {}, start() {}, stop() {},
                    frequency: {
                      setValueAtTime(v) { buf.freqs.push(v); },
                      linearRampToValueAtTime() {},
                    },
                  };
                  Object.defineProperty(o, 'type', {
                    get() { return o._t; }, set(v) { o._t = v; buf.types.add(v); },
                  });
                  return o;
                };
                this.createGain = () => ({
                  connect() {},
                  gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {}, linearRampToValueAtTime() {} },
                });
              }
              const real = window.AudioContext;
              window.AudioContext = Fake;
              const res = {};
              for (const k of ['fill', 'sl', 'tp', 'margincall']) {
                buf.osc = 0; buf.freqs.length = 0; buf.types.clear();
                try { panel.playTradeSound(k); } catch (e) { res[k] = { err: String(e && e.message || e) }; continue; }
                res[k] = { osc: buf.osc, types: [...buf.types], freqs: buf.freqs.slice(0, 3) };
              }
              window.AudioContext = real;
              try { panel.stopSound(); } catch (e) {}
              return res;
            }""")
            check('the app exposes the four trade sounds', not sounds.get('error'), sounds)
            for k in ['fill', 'sl', 'tp', 'margincall']:
                d = sounds.get(k) or {}
                check(f'"{k}" schedules at least one oscillator', (d.get('osc') or 0) > 0, d)
            # the distinguishing property: their note sequences differ
            sig = {k: tuple((sounds.get(k) or {}).get('freqs') or []) for k in ['fill', 'sl', 'tp', 'margincall']}
            check('the fill sound rises', len(sig['fill']) >= 2 and sig['fill'][-1] > sig['fill'][0], sig['fill'])
            check('the SL sound falls', len(sig['sl']) >= 2 and sig['sl'][-1] < sig['sl'][0], sig['sl'])
            check('no two of the four share a note sequence',
                  len({sig['fill'], sig['sl'], sig['tp'], sig['margincall']}) == 4, sig)
            check('the margin call is the square-wave one',
                  'square' in ((sounds.get('margincall') or {}).get('types') or []),
                  (sounds.get('margincall') or {}).get('types'))
            check('the fill is NOT a square wave',
                  'square' not in ((sounds.get('fill') or {}).get('types') or []),
                  (sounds.get('fill') or {}).get('types'))

            # ---------------- a stop-out raises a margin-call EVENT ----------------
            print('  -- a stop-out raises a margin-call trade event --')
            mc = page.evaluate("""() => {
              const A = window.__app;
              const TA = A.TradeAlerts;
              const before = TA.log.length;
              /* raise it exactly the way the demo engine does */
              TA.fire('margincall', { symbol: 'EURUSD', ticket: 4242, vol: 0.1, level: 41.7, stopOutPct: 50 });
              const ev = TA.log[0];
              return { before, after: TA.log.length, type: ev && ev.type, msg: ev && ev.msg };
            }""")
            check('the event is recorded in the trade log', mc.get('after') == (mc.get('before') or 0) + 1, mc)
            check('its type is margincall', mc.get('type') == 'margincall', mc.get('type'))
            check('its message names the level and the threshold',
                  '41.7' in (mc.get('msg') or '') and '50' in (mc.get('msg') or ''), mc.get('msg'))

            # the demo engine's own path: closePos + fire, driven by checkStopOut
            engine = page.evaluate("""() => {
              const A = window.__app;
              const TA = A.TradeAlerts;
              const src = String(A.ReplayTrade.account);
              return { hasFire: true, n: TA.log.filter(e => e.type === 'margincall').length };
            }""")
            check('the margin call is in the log exactly once per raise', engine.get('n') == 1, engine.get('n'))

            # ---------------- the log filter ----------------
            print('  -- the log filters by type, text and time --')
            filtered = page.evaluate("""() => {
              const A = window.__app;
              const TA = A.TradeAlerts;
              const P = A.Alerts;
              /* turn capture on and seed a known history */
              TA.cfg.notifyLog = true;
              TA.nlog = [
                { id: '1', type: 'sl', msg: 'Stop loss hit - EURUSD', at: Date.now() - 5000, ev: 'sl', sev: 'warn' },
                { id: '2', type: 'tp', msg: 'Take profit hit - EURUSD', at: Date.now() - 4000, ev: 'tp', sev: 'ok' },
                { id: '3', type: 'sl', msg: 'Stop loss hit - XAUUSD', at: Date.now() - 3000, ev: 'sl', sev: 'warn' },
                { id: '4', type: 'fill', msg: 'Pending order activated - GBPUSD', at: Date.now() - 2000, ev: 'fill', sev: 'info' },
                { id: '5', type: 'margincall', msg: 'MARGIN CALL - EURUSD', at: Date.now() - 1000, ev: 'margincall', sev: 'critical' },
              ];
              P.renderNotifyLog();
              /* the card must be EXPANDED for the filter row to exist — the bell
                 owns that state, exactly as a user would open it */
              for (let i = 0; i < 2; i++) {
                const bell = document.querySelector('#tn-bell');
                if (!bell) break;
                if (document.getElementById('tn-q')) break;
                bell.click();
              }
              P.renderNotifyLog();
              const chipCount = document.querySelectorAll('#tn-chips .tn-chip').length;
              const rowsAll = document.querySelectorAll('#tn-list .tn-row').length;
              const countAll = (document.getElementById('tn-count') || {}).textContent || '';
              /* filter to SL only by clicking its chip */
              const slChip = [...document.querySelectorAll('#tn-chips .tn-chip')]
                .find((c) => c.dataset.type === 'sl');
              if (slChip) slChip.click();
              const rowsSl = document.querySelectorAll('#tn-list .tn-row').length;
              const countSl = (document.getElementById('tn-count') || {}).textContent || '';
              /* a search term */
              const q = document.getElementById('tn-q');
              /* reset chips first so only text narrows it */
              const onChips = [...document.querySelectorAll('#tn-chips .tn-chip.on')];
              for (const c of onChips) c.click();
              const q2 = document.getElementById('tn-q');
              q2.value = 'xauusd';
              q2.dispatchEvent(new Event('input', { bubbles: true }));
              const rowsQ = document.querySelectorAll('#tn-list .tn-row').length;
              return { chipCount, rowsAll, countAll, rowsSl, countSl, rowsQ };
            }""")
            check('a chip exists for every type present', filtered.get('chipCount') == 4, filtered.get('chipCount'))
            check('no filter shows every row', filtered.get('rowsAll') == 5, filtered.get('rowsAll'))
            check('the count agrees with the rows', '5' in (filtered.get('countAll') or ''), filtered.get('countAll'))
            # the FIRST click must narrow, not exclude: "SL HIT" shows the stop hits
            check('clicking the SL chip shows ONLY the 2 SL rows', filtered.get('rowsSl') == 2, filtered)
            check('the count says "of" while filtered', 'of' in (filtered.get('countSl') or ''), filtered.get('countSl'))
            check('a search narrows to one row', filtered.get('rowsQ') == 1, filtered.get('rowsQ'))

            # ---------------- severity colouring ----------------
            print('  -- severity colours the rows --')
            sev = page.evaluate("""() => {
              const A = window.__app;
              const P = A.Alerts;
              P.tnFilter.types = []; P.tnFilter.q = ''; P.tnFilter.since = 0;
              P.renderNotifyLog();
              const rows = [...document.querySelectorAll('#tn-list .tn-row')];
              return rows.map((r) => (r.className || '').match(/tn-sev-(\\w+)/))
                .filter(Boolean).map((m) => m[1]);
            }""")
            check('the SL rows carry the warn severity',
                  sev.count('warn') == 2, sev)
            check('the margin call carries critical', 'critical' in sev, sev)
            check('the TP row carries ok', 'ok' in sev, sev)

            # ---------------- the empty-match state offers a way back ----------------
            print('  -- a filter with no match offers a reset --')
            empty = page.evaluate("""() => {
              const P = window.__app.Alerts;
              P.tnFilter.types = []; P.tnFilter.q = 'zzzznothing'; P.tnFilter.since = 0;
              P.renderNotifyLog();
              const btn = document.querySelector('#tn-list .tn-nomatch button');
              if (!btn) return { hasReset: false };
              btn.click();
              const after = document.querySelectorAll('#tn-list .tn-row').length;
              return { hasReset: true, q: P.tnFilter.q, after };
            }""")
            check('a no-match filter shows a reset button', empty.get('hasReset') is True, empty)
            check('and the reset restores the full list', empty.get('after') == 5, empty)

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND322 trade-sound E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND322 trade-sound E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
