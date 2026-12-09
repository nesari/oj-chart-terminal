#!/usr/bin/env python3
"""R357 — seconds timeframes must not freeze the app (live acceptance).

USER REPORT (real MT5 broker, XAUUSD S30):
    switching to a seconds timeframe takes about a minute, then the log fills
    with errors before the chart finally draws.

WHAT WAS WRONG
  Seconds bars are aggregated from RAW TICKS. The renderer asked for 2500 S30
  bars, and the provider turned that into ONE copy_ticks_range call covering
  21 hours of ticks. On a live broker that call downloads tick history inside
  the MetaTrader5 extension, which holds the GIL: the provider loop could not
  answer pings, the app's stall watchdog closed the socket ("provider stalled
  (no pong)"), `trade` timed out behind the single data worker, and the
  reconnect tracebacks are the "errors" in the report.

WHAT THIS SUITE PINS (through the real UI entry points)
  1. switching to S30 completes quickly and the pane really holds S30 bars,
  2. the REQUEST is capped to the provider's seconds budget (COUNT_FOR and
     SEC_TF_MAX_BARS agree — the drift is what re-creates a 21-hour window),
  3. the provider stays responsive during the switch: an M1 request issued
     while S30 is loading answers promptly,
  4. the bars are 30-second buckets in order, and nothing logs a stall.

Run: python tests/archive/e2e/e2e_round357_seconds_tf.py
"""
import functools
import http.server
import json
import os
import socket
import subprocess
import sys
import threading
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from e2e_teardown import kill_proc, settle, settle_boot

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9130')), int(os.environ.get('MT5_WS_PORT', '8980'))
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


def budget_table():
    """The provider's seconds cap, read from the source of truth."""
    path = os.path.join(ROOT, 'provider', 'mt5.py')
    with open(path, 'r', encoding='utf-8') as f:
        src = f.read()
    start = src.index('SEC_TF_MAX_BARS = {')
    body = src[start:src.index('}', start) + 1]
    body = body[body.index('{'):]
    return json.loads(body.replace("'", '"'))


# Record every bars request the renderer makes, and resolve each one, so the
# suite can assert what the CLIENT asked for instead of guessing.
HOOK_JS = """() => {
  const F = window.__app.App.feed;
  if (F.__r357) return true;
  const prev = F.bars.bind(F);
  const log = [];
  F.__r357 = log;
  F.bars = function (sym, tf, count, to) {
    const rec = { tf, count, at: Date.now() };
    log.push(rec);
    PENDING.push(rec);
    const p = prev(sym, tf, count, to);
    return p.then((r) => { rec.bars = (r && r.bars || []).length; rec.ms = Date.now() - rec.at; rec.ok = true; return r; },
      (e) => { rec.ms = Date.now() - rec.at; rec.ok = false; rec.err = String(e); throw e; });
  };
  var PENDING = F.__pending = [];
  return true;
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
            page = browser.new_page(viewport={'width': 1400, 'height': 900})
            page.add_init_script(
                "if (!sessionStorage.getItem('r357s')) { localStorage.clear(); sessionStorage.setItem('r357s','1'); }")
            errs = []
            page.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
            page.goto(f'http://127.0.0.1:{PORT_HTTP}/renderer/index.html?ws=127.0.0.1:{PORT_WS}')
            page.wait_for_selector('#login-screen', timeout=15000)
            page.click('#card-demo')
            page.click('#login-connect')
            page.wait_for_selector('#app:not(.hidden)', timeout=25000)
            settle(page, "() => window.__app && window.__app.App.panes.length && window.__app.App.panes[0].bars.length > 100", 60000)
            settle_boot(page)

            print('  -- the client and the provider agree on the seconds budget --')
            caps = budget_table()
            client = page.evaluate("() => Object.assign({}, window.__app.App.COUNT_FOR)")
            for tf in ('S1', 'S5', 'S15', 'S30'):
                check(f'{tf}: the request is capped at the provider budget',
                      client.get(tf) == caps.get(tf), {'client': client.get(tf), 'provider': caps.get(tf)})

            page.evaluate(HOOK_JS)

            print('  -- switching to S30 --')
            res = page.evaluate("""async () => {
              const A = window.__app;
              const pane = A.App.activePane;
              const before = pane.tf;
              const t0 = performance.now();
              A.Manager.setTf(pane, 'S30');
              /* an unrelated data request during the switch: if the provider
                 (or the renderer) is blocked, this cannot answer */
              const side = A.App.feed.bars('EURUSD', 'M1', 5);
              const sideOk = await Promise.race([
                side.then(() => true).catch(() => false),
                new Promise((r) => setTimeout(() => r(false), 8000)),
              ]);
              const deadline = performance.now() + 20000;
              while (performance.now() < deadline) {
                if (pane.tf === 'S30' && pane.bars.length > 100) break;
                await new Promise((r) => setTimeout(r, 100));
              }
              return {
                before, tf: pane.tf, bars: pane.bars.length,
                ms: Math.round(performance.now() - t0),
                sideOk,
                reqs: (A.App.feed.__r357 || []).slice(),
              };
            }""")
            check('the pane is on S30', res.get('tf') == 'S30', res.get('tf'))
            print('      (switch took %sms, %s bars)' % (res.get('ms'), res.get('bars')))
            check('S30 has bars', (res.get('bars') or 0) > 100, res.get('bars'))
            check('and it happened quickly (a frozen provider takes ~60s)', (res.get('ms') or 1e9) < 20000, res.get('ms'))
            check('an unrelated M1 request answered during the switch', res.get('sideOk') is True, res.get('sideOk'))

            req = next((r for r in res.get('reqs') or [] if r.get('tf') == 'S30'), None)
            check('an S30 request was made', req is not None, res.get('reqs'))
            if req:
                check('it asked for at most the provider budget',
                      (req.get('count') or 0) <= caps.get('S30', 0), req)

            print('  -- the bars are real 30-second buckets --')
            shape = page.evaluate("""() => {
              const p = window.__app.App.activePane;
              const t = p.bars.map((b) => b.time);
              let gaps = 0;
              for (let i = 1; i < t.length; i++) if (t[i] - t[i - 1] !== 30) gaps++;
              return { n: t.length, gaps, first: t[0], last: t[t.length - 1],
                       aligned: t.every((x) => x % 30 === 0),
                       sorted: t.every((x, i) => i === 0 || x > t[i - 1]) };
            }""")
            check('every bar is aligned to a 30s bucket', shape.get('aligned') is True, shape)
            check('the series is strictly increasing', shape.get('sorted') is True, shape)
            check('consecutive bars are 30s apart (no gaps in a demo feed)',
                  (shape.get('gaps') or 0) == 0, shape)

            print('  -- nothing reported a stall --')
            bad = [e for e in errs if 'stalled' in e.lower() or 'prompt()' in e.lower()]
            check('no stall / prompt errors in the console', not bad, bad[:3])
            log = page.evaluate("""() => {
              const L = window.__app.Log;
              if (!L || !L.entries) return [];
              return L.entries({ search: 'stalled' }).map((e) => e.msg);
            }""")
            check('the app log has no "provider stalled" line',
                  not any('stalled' in str(x).lower() for x in (log or [])), log)

            print('  -- and switching back to M15 still works --')
            back = page.evaluate("""async () => {
              const A = window.__app;
              const pane = A.App.activePane;
              A.Manager.setTf(pane, 'M15');
              const deadline = performance.now() + 20000;
              while (performance.now() < deadline) {
                if (pane.tf === 'M15' && pane.bars.length > 100) break;
                await new Promise((r) => setTimeout(r, 100));
              }
              return { tf: pane.tf, bars: pane.bars.length };
            }""")
            check('M15 renders again after the seconds timeframe', back.get('tf') == 'M15' and (back.get('bars') or 0) > 100, back)

            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND357 seconds E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND357 seconds E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
