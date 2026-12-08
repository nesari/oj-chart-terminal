"""Measure how curved the Gann rail is, correct vs per-bar-slope.

Not a gate - a measurement. It prints the residual of a straight-line fit over a
40-bar window for both variants so the threshold comes from data.

Run: python scripts/checks/measure_gann_curve.py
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

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(HERE)), 'tests', 'archive', 'e2e'))
from e2e_teardown import kill_proc, settle

ROOT = os.path.dirname(os.path.dirname(HERE))
PORT_HTTP, PORT_WS = 9185, 8985

READ_JS = """async () => {
  const A = window.__app;
  const pane = A.App.activePane;
  const frames = (n) => new Promise((res) => { let k = 0; const s = () => (++k >= n ? res() : requestAnimationFrame(s)); requestAnimationFrame(s); });
  const settleInst = async (id) => {
    for (let k = 0; k < 300; k++) {
      const st = A.PineUI.debug(pane).find((s) => s.adapter && s.adapter.inst && s.adapter.inst.id === id);
      if (st && st.status !== 'loading') return st;
      await frames(2);
    }
    return null;
  };
  const rec = A.IndicatorsUI.add(pane, 'autogann');
  const inst = (pane.pineScripts || [])[(pane.pineScripts || []).length - 1];
  const st = inst ? await settleInst(inst.id) : null;
  await frames(30);
  const o = st && st.rt ? (st.rt.viewOut || st.rt.out) : null;
  if (!o) return { error: 'no out' };
  const res = {};
  for (const k of o.plotsOrder) {
    const p = o.plots.get(k);
    if (!p) continue;
    const vals = (p.values || []).filter((v) => v != null && typeof v === 'number' && isFinite(v));
    res[p.title] = vals.slice(-60);
  }
  A.IndicatorsUI.remove(pane, rec.id);
  return res;
}"""


def wait_port(port, timeout=30):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            with socket.create_connection(('127.0.0.1', port), 0.4):
                return True
        except OSError:
            time.sleep(0.2)
    return False


def serve():
    h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=os.path.join(ROOT, 'src'))
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT_HTTP), h).serve_forever()


def fan_signature(ys):
    """How many slope changes does the rail have per bar?

    A Gann rail is one straight line per fan, so between two pivots its step is
    CONSTANT: the number of slope changes equals the number of pivots in the
    window (0-3 over 60 bars). The per-bar-ATR bug recomputes the step every bar,
    so the step changes on EVERY bar.

    Counting slope changes needs no collinear-run search, no threshold on the
    step size, and no decision about where a fan starts — which is why three
    earlier attempts (last-two slope, least-squares, longest run) kept tripping
    over pivots. Steps are quantised to the tick, so a change smaller than half a
    tick is treated as noise.

    Returns {changes, bars, steps} or None.
    """
    n = len(ys)
    if n < 6:
        return None
    steps = [ys[i + 1] - ys[i] for i in range(n - 1)]
    # the tick is the spacing of the values themselves
    ticks = sorted(abs(s) for s in steps if abs(s) > 0)
    if not ticks:
        return None
    tick = ticks[0]
    changes = 0
    for i in range(1, len(steps)):
        if abs(steps[i] - steps[i - 1]) > tick * 0.5:
            changes += 1
    return {'changes': changes, 'bars': len(steps), 'steps': steps}


def main():
    env = dict(os.environ, MT5_WS_PORT=str(PORT_WS))
    prov = subprocess.Popen([sys.executable, os.path.join(ROOT, 'provider', 'demo.py')],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env)
    if not wait_port(PORT_WS):
        print('provider did not start'); kill_proc(prov); return 1
    threading.Thread(target=serve, daemon=True).start()
    if not wait_port(PORT_HTTP):
        print('http did not start'); kill_proc(prov); return 1
    try:
        from playwright.sync_api import sync_playwright
        with sync_playwright() as pw:
            try:
                browser = pw.chromium.launch(headless=True)
            except Exception:
                browser = pw.chromium.launch(channel='chrome', headless=True)
            page = browser.new_page(viewport={'width': 1500, 'height': 900})
            page.goto(f'http://127.0.0.1:{PORT_HTTP}/renderer/index.html?ws=127.0.0.1:{PORT_WS}')
            page.wait_for_selector('#login-screen', timeout=15000)
            page.click('#card-demo')
            page.click('#login-connect')
            page.wait_for_selector('#app:not(.hidden)', timeout=25000)
            settle(page, "() => window.__app && window.__app.App.panes.length && window.__app.App.panes[0].bars.length > 300", 60000)
            for i in range(3):
                data = page.evaluate(READ_JS)
                print('=== sample %d' % (i + 1))
                if data.get('error'):
                    print('  ' + data['error']); continue
                for title, ys in data.items():
                    if not isinstance(ys, list):
                        continue
                    r = fan_signature(ys)
                    if r is None:
                        print('  %-6s n=%2d  too short' % (title, len(ys)))
                    else:
                        print('  %-6s n=%2d slope_changes=%2d/%2d' % (
                            title, len(ys), r['changes'], r['bars']))
            browser.close()
    finally:
        kill_proc(prov)
    return 0


if __name__ == '__main__':
    sys.exit(main())
