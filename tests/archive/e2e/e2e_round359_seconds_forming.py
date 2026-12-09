#!/usr/bin/env python3
"""R359 — seconds-timeframe candles must keep FORMING, not just tick.

USER REPORT (real broker, v1.9.286, S5 on XAUUSD):
  "the candles don't draw, only the price line moves", and the diagnostics log
  held `AttributeError: 'MT5Broker' object has no attribute '_tick_bars_span'`
  plus `axis-guard: legend/live tick divergence - reloading history` every 3s.

WHAT WAS WRONG
  ROUND357 renamed the tick builder to `_tick_bars_window` and missed one call
  site inside `fetch_range`. Every seconds-timeframe `fetch_range` therefore
  raised, was caught, and returned []. The initial history load uses
  `tick_bars`, which was fine — so the chart BOOTED with bars. But the rebuild
  of the FORMING bar goes through `fetch_range`, which returned nothing, so the
  last candle never updated while ticks kept moving the price line. axis-guard
  then saw legend(last history close) vs live tick diverge forever.

WHY A UNIT TEST IS NOT ENOUGH
  The unit test can only spot the NAME. The user's symptom is BEHAVIOURAL: a new
  bar must appear as time passes. This suite runs the real app on the demo
  provider, waits for S5, changes the forming bar's OHLC and requires the newest
  candle to follow the live price instead of staying frozen.

Run: python tests/archive/e2e/e2e_round359_seconds_forming.py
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
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from e2e_teardown import kill_proc, settle, settle_boot

PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9091')), int(os.environ.get('MT5_WS_PORT', '8945'))
FAILS = []


def check(name, cond, extra=''):
    print(('  ok  ' if cond else '  FAIL ') + name + (('  ' + str(extra)) if (not cond and extra != '') else ''))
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


# Switch the active pane to a seconds timeframe and return what it ended up with.
SWITCH_JS = """async (tf) => {
  const A = window.__app;
  const pane = A.App.activePane;
  A.Manager.setTf(pane, tf);
  const frames = (n) => new Promise((res) => { let k = 0; const s = () => (++k >= n ? res() : requestAnimationFrame(s)); requestAnimationFrame(s); });
  await frames(30);
  return { tf: pane.tf, bars: (pane.bars || []).length };
}"""

# The evidence the log held: the provider raised AttributeError and something
# logged the divergence. Both are symptoms of fetch_range answering nothing.
LOG_JS = """() => {
  const A = window.__app;
  const out = { errors: [], warns: [] };
  const entries = (A.Log && A.Log.entries) ? A.Log.entries() : [];
  for (const e of entries) {
    const msg = String((e && e.message) || '');
    if ((e.level === 'error') && /AttributeError|_tick_bars_span|Traceback/.test(msg)) out.errors.push(msg);
    if (/axis-guard: legend\\/live tick divergence/.test(msg)) out.warns.push(msg);
  }
  return out;
}"""

# The forming bar must move with the live price. A frozen tail keeps its old
# close; a working tail follows. We measure the tail close twice, with a pause,
# and require that it CHANGED (the demo provider ticks continuously).
TAIL_JS = """() => {
  const A = window.__app;
  const pane = A.App.activePane;
  const bars = pane.bars || [];
  if (!bars.length) return { error: 'no bars', tf: pane.tf };
  const b = bars[bars.length - 1];
  return {
    tf: pane.tf,
    n: bars.length,
    time: b.time,
    close: b.close,
    high: b.high,
    low: b.low,
    lastTick: (A.Manager.tickPx && A.Manager.tickPx[pane.symbol]) || null,
  };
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
            page = browser.new_page(viewport={'width': 1500, 'height': 900})
            page.add_init_script(
                "if (!sessionStorage.getItem('r359')) { localStorage.clear(); sessionStorage.setItem('r359','1'); }")
            errs = []
            page.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
            page.goto(f'http://127.0.0.1:{PORT_HTTP}/renderer/index.html?ws=127.0.0.1:{PORT_WS}')
            page.wait_for_selector('#login-screen', timeout=15000)
            page.click('#card-demo')
            page.click('#login-connect')
            page.wait_for_selector('#app:not(.hidden)', timeout=25000)
            settle_boot(page)

            print('  -- switch to S5 and let it load --')
            sw = page.evaluate(SWITCH_JS, 'S5')
            check('the pane switched to S5', sw.get('tf') == 'S5', sw)
            settle(page, "() => (window.__app.App.activePane.bars || []).length > 100", 60000)
            first = page.evaluate(TAIL_JS)
            check('S5 has bars (the boot path still works)', (first.get('n') or 0) > 100, first)
            check('the newest bar is bucket-aligned to 5s',
                  first.get('time') is not None and int(first['time']) % 5 == 0, first.get('time'))

            # ---------------- the reported symptom -------------------------
            # ROUND359: the user's tail was STALE — `bars_req` had answered the
            # same frozen S5 page (firstTime/lastTime identical for two minutes),
            # so EVERY tick took the "huge gap -> reload" branch in onTick. That
            # reload goes through `fetch_range`, and the missed rename made it
            # answer []: the reload did nothing, the last candle never moved, and
            # axis-guard logged a divergence every 3s. On a fresh tail ticks
            # build bars directly (onTick's happy path), which is why the candle
            # looks fine right after a load and dies later — so this section
            # reproduces the STALE tail, not just the fresh one.
            print('  -- a STALE tail must still heal (the reported freeze) --')
            stale = page.evaluate("""async () => {
              const A = window.__app;
              const pane = A.App.activePane;
              const bars = pane.bars || [];
              if (bars.length < 10) return { error: 'no bars' };
              /* Roll the whole series back so the last bar is far behind the
                 live clock — exactly the state the user's cache was in. Keep the
                 OHLC identical so a frozen chart is unambiguous. */
              const last = bars[bars.length - 1];
              const shift = 30 * 60;               // 30 minutes into the past
              const shifted = bars.map((b) => ({
                time: b.time - shift, open: b.open, high: b.high,
                low: b.low, close: b.close, volume: b.volume,
              }));
              pane.bars = shifted;
              pane.barTimes = shifted.map((b) => b.time);
              try { pane.series.setData(shifted); } catch (e) {}
              A.Manager.markChartActivity && A.Manager.markChartActivity();
              return { before: last.time, tail: shifted[shifted.length - 1].time,
                       close: shifted[shifted.length - 1].close };
            }""")
            check('the tail was rolled 30 minutes into the past', stale.get('tail') is not None, stale)

            healed = page.evaluate("""async () => {
              const A = window.__app;
              const pane = A.App.activePane;
              const t0 = Date.now();
              const start = pane.bars[pane.bars.length - 1]['time'];
              /* Drive the documented heal path rather than waiting on the 30s
                 stale-reload throttle: loadBars -> feed.bars -> provider
                 fetch_range. On the broken build that last link raised and
                 answered [], so the stale page was returned verbatim and the
                 tail never moved. */
              let reload = 'ok';
              try { await Promise.resolve(A.Manager.loadBars(pane)); } catch (e) { reload = String(e); }
              while (Date.now() - t0 < 15000) {
                await new Promise((r) => setTimeout(r, 250));
                const bs = pane.bars || [];
                const tail = bs[bs.length - 1];
                if (tail && tail.time !== start) {
                  return { healed: true, ms: Date.now() - t0, startedAt: start, tail: tail.time, reload };
                }
              }
              const bs = pane.bars || [];
              return { healed: false, startedAt: start, tail: (bs[bs.length - 1] || {}).time, reload };
            }""")
            check('reloading a STALE seconds chart really heals it',
                  healed.get('healed') is True, healed)

            logs_stale = page.evaluate(LOG_JS)
            check('the heal produced no AttributeError / traceback',
                  len(logs_stale.get('errors') or []) == 0, (logs_stale.get('errors') or [])[:3])
            # The ORDER matters: on the broken build axis-guard fires every 3s
            # forever and never heals. A bounded number of warns while healing is
            # legitimate; an endless stream is the bug.
            check('axis-guard did not loop "reloading history" while stuck',
                  len(logs_stale.get('warns') or []) <= 4, (logs_stale.get('warns') or [])[:4])

            moved = page.evaluate("""async () => {
              const A = window.__app;
              const pane = A.App.activePane;
              const snap = () => {
                const bs = pane.bars || [];
                const b = bs[bs.length - 1] || null;
                return b ? { time: b.time, close: b.close, high: b.high, low: b.low } : null;
              };
              const a = snap();
              const t0 = Date.now();
              // 8s: more than one S5 bucket, so a working chart must either
              // update this bar's OHLC or open a new one.
              while (Date.now() - t0 < 8000) {
                await new Promise((r) => setTimeout(r, 250));
                const b = snap();
                if (b && a && (b.time !== a.time || b.close !== a.close ||
                               b.high !== a.high || b.low !== a.low)) {
                  return { changed: true, why: b.time !== a.time ? 'new bar' : 'ohlc moved', before: a, after: b };
                }
              }
              return { changed: false, before: a, after: snap() };
            }""")
            check('the newest candle updates (new bar or new OHLC) within 8s',
                  moved.get('changed') is True, moved)

            # A frozen feed would also fail the check above, so pin that the tick
            # really is moving: a "no change" must not be excused as a quiet market.
            ticked = page.evaluate("""async () => {
              const A = window.__app;
              const pane = A.App.activePane;
              const sym = pane.symbol;
              const read = () => (A.Manager.tickPx && A.Manager.tickPx[sym]) || null;
              const a = read();
              await new Promise((r) => setTimeout(r, 2000));
              const b = read();
              return { a, b, moved: a != null && b != null && a !== b };
            }""")
            check('the live price really is ticking (so the check above could fail)',
                  ticked.get('moved') is True, ticked)

            # ---------------- the log evidence ------------------------------
            print('  -- no AttributeError and no endless divergence warn --')
            logs = page.evaluate(LOG_JS)
            check('the provider logged no AttributeError / traceback',
                  len(logs.get('errors') or []) == 0, (logs.get('errors') or [])[:3])
            check('axis-guard did not spam "reloading history"',
                  len(logs.get('warns') or []) <= 1, (logs.get('warns') or [])[:3])

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND359 seconds forming E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND359 seconds forming E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
