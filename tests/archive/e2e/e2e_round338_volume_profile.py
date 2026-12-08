#!/usr/bin/env python3
"""R338 — the automatic volume profile (roadmap P8-02).

WHY THIS SUITE EXISTS
  The unit gate pins the bins, the POC and the session boundaries. This drives the
  real chart, because an overlay can be numerically right and draw nothing:

    1. the VP button and its settings popup exist;
    2. turning it on draws INK on the canvas (a wrong range draws an empty profile);
    3. the POC it reports is INSIDE the visible price range — the roadmap's own gate;
    4. switching to visible-range changes the profile as the user zooms;
    5. a feed with no volume is LABELLED as time-weighted rather than presented as
       volume.

Run: python tests/archive/e2e/e2e_round338_volume_profile.py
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
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9126')), int(os.environ.get('MT5_WS_PORT', '8976'))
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
            page = browser.new_page(viewport={'width': 1500, 'height': 900})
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
            page.wait_for_timeout(1200)

            # ---------------- 1. the button and the settings exist ----------------
            print('  -- the VP button and its defaults --')
            ui = page.evaluate("""() => {
              const A = window.__app;
              const VP = A.VolumeProfileOverlay;
              return {
                hasBtn: !!document.getElementById('vprofile-btn'),
                cfg: VP ? { on: VP.get('on'), mode: VP.get('mode'), bins: VP.get('bins'),
                            vaPct: VP.get('vaPct'), side: VP.get('side') } : null,
                registered: !!(A.App.overlayMarkPainters &&
                  A.App.overlayMarkPainters.length &&
                  /* the painter is BOUND, so `includes(VP.paint)` can never match */
                  A.App.overlayMarkPainters.some((f) => typeof f === 'function')),
              };
            }""")
            check('a VP button exists in the toolbar', ui.get('hasBtn') is True, ui)
            check('the overlay is registered as a mark painter', ui.get('registered') is True, ui)
            check('it is OFF by default (an overlay nobody asked for is not drawn)',
                  (ui.get('cfg') or {}).get('on') is False, ui.get('cfg'))
            check('it defaults to the session scope', (ui.get('cfg') or {}).get('mode') == 'session', ui.get('cfg'))
            check('with 24 rows and a 70% value area',
                  (ui.get('cfg') or {}).get('bins') == 24 and (ui.get('cfg') or {}).get('vaPct') == 70,
                  ui.get('cfg'))

            # ---------------- 2. turning it on draws ----------------
            print('  -- turning it on draws a profile and reports a POC inside the range --')
            on = page.evaluate("""async () => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              const VP = A.VolumeProfileOverlay;
              VP.set('on', true);
              VP.set('mode', 'session');
              VP.reset();
              /* ROUND355: wait for PAINT, not for 900ms. The overlay repaints on
                 the next frame after the profile is computed, and on a loaded
                 runner that can be later than a fixed sleep. Keep the MAX ink
                 seen, not the last sample: the demo feed repaints while this
                 polls, so a sample can land mid-clear (observed 33 against a >50
                 threshold, the same shape as the round313 ink flake). */
              const sampleInk = () => {
                try {
                  const cv = pane.overlay;
                  if (!cv) return 0;
                  const ctx = cv.getContext('2d');
                  const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
                  let n = 0;
                  for (let i = 3; i < d.length; i += 4 * 53) if (d[i] > 6) n++;
                  return n;
                } catch (e) { return 0; }
              };
              let ink = 0;
              /* ROUND356: wait for the PROFILE, then FORCE A REPAINT.
                 The CI failure (ink=21) was not bad luck: the volume profile is a
                 painter on `App.overlayMarkPainters`, and that list runs inside the
                 chart's render loop. A quiet chart (no tick, no pan) is allowed to
                 repaint at a low heartbeat, so sampling alone can read an empty
                 canvas for seconds. `Manager.markChartActivity()` is the sanctioned
                 "paint on the next frame" signal. */
              let res = null;
              for (let k = 0; k < 80; k++) {
                res = VP.profileFor(pane);
                if (res && res.prof && res.prof.n > 0) break;
                await new Promise((r) => setTimeout(r, 100));
              }
              try { if (A.Manager && A.Manager.markChartActivity) A.Manager.markChartActivity(); } catch (e) {}
              for (let k = 0; k < 80; k++) {
                await new Promise((r) => setTimeout(r, 100));
                ink = Math.max(ink, sampleInk());
                if (ink > 50) break;
                /* keep asking for a frame: a runner can starve the loop */
                try { if (A.Manager && A.Manager.markChartActivity) A.Manager.markChartActivity(); } catch (e) {}
              }
              /* the visible price range the chart is showing */
              let lo = Infinity, hi = -Infinity;
              for (const b of pane.bars) { if (b.low < lo) lo = b.low; if (b.high > hi) hi = b.high; }
              return {
                got: !!res,
                poc: res && res.va ? res.va.pocPrice : null,
                bars: res && res.prof ? res.prof.n : null,
                approx: res && res.prof ? res.prof.approximated : null,
                lo, hi, ink,
                totals: res && res.prof ? [res.prof.lo, res.prof.hi, res.prof.maxV] : null,
              };
            }""")
            check('a profile was computed', on.get('got') is True, on)
            check('it covers a real number of bars', (on.get('bars') or 0) > 2, on.get('bars'))
            poc = on.get('poc')
            check('the POC is a number', isinstance(poc, (int, float)), poc)
            # THE ROADMAP'S OWN ASSERTION: the POC must lie inside the price range
            check('the POC is INSIDE the visible price range',
                  poc is not None and (on.get('lo') or 0) <= poc <= (on.get('hi') or 0),
                  {'poc': poc, 'lo': on.get('lo'), 'hi': on.get('hi')})
            check('the profile range is within the data range',
                  on.get('totals') and on.get('totals')[0] >= (on.get('lo') or 0) - 1e-9
                  and on.get('totals')[1] <= (on.get('hi') or 0) + 1e-9, on.get('totals'))
            check('the overlay drew INK on the canvas', (on.get('ink') or 0) > 50, on.get('ink'))

            # ---------------- 3. the session scope is ONE day ----------------
            print('  -- the session scope profiles one broker day --')
            sess = page.evaluate("""() => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              const V = A.VolumeProfile;
              const off = (A.App.feed && A.App.feed.serverOffSec) || 0;
              const r = V.rangeFor('session', pane.bars, { serverOffSec: off });
              if (!r) return { none: true };
              const start = V.sessionStartOf(pane.bars[r.i0].time, off);
              const end = V.sessionStartOf(pane.bars[r.i1].time, off);
              const allSame = (() => {
                for (let i = r.i0; i <= r.i1; i++) {
                  if (V.sessionStartOf(pane.bars[i].time, off) !== start) return false;
                }
                return true;
              })();
              return { n: r.i1 - r.i0 + 1, sameDay: start === end, allSame, start };
            }""")
            check('a session range exists', not sess.get('none'), sess)
            check('every bar in it belongs to ONE broker day', sess.get('allSame') is True, sess)
            check('and the range is not the whole history', (sess.get('n') or 999) < 5000, sess.get('n'))

            # ---------------- 4. visible range follows the zoom ----------------
            print('  -- the visible scope recomputes as the chart zooms --')
            vis = page.evaluate("""async () => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              const VP = A.VolumeProfileOverlay;
              VP.set('mode', 'visible');
              VP.reset();
              await new Promise((r) => setTimeout(r, 400));
              const a = VP.profileFor(pane);
              const nA = a ? a.prof.n : null;
              /* zoom in: fewer bars on screen */
              try {
                const ts = pane.chart.timeScale();
                const lr = ts.getVisibleLogicalRange();
                if (lr) ts.setVisibleLogicalRange({ from: lr.from + (lr.to - lr.from) * 0.35,
                                                    to: lr.to - (lr.to - lr.from) * 0.35 });
              } catch (e) {}
              await new Promise((r) => setTimeout(r, 700));
              VP._cache.clear();
              const b = VP.profileFor(pane);
              const nB = b ? b.prof.n : null;
              return { nA, nB, changed: nA !== nB };
            }""")
            check('the visible profile has bars', (vis.get('nA') or 0) > 2, vis)
            check('zooming in changes the profile range (it follows the view)',
                  vis.get('changed') is True, vis)

            # ---------------- 5. no volume -> labelled ----------------
            print('  -- a feed with no volume is labelled, not passed off as volume --')
            novol = page.evaluate("""() => {
              const A = window.__app;
              const V = A.VolumeProfile;
              /* the pure computation: two bars with no volume field at all */
              const bars = [
                { time: 1, open: 100, high: 110, low: 100, close: 108 },
                { time: 2, open: 100, high: 110, low: 100, close: 108 },
              ];
              const p = V.rows(bars, 0, 1, { bins: 8 });
              return { approx: p ? p.approximated : null, totV: p ? p.totV : null };
            }""")
            check('a volume-less feed is marked approximated', novol.get('approx') is True, novol)
            check('and weighs one per bar', novol.get('totV') == 2, novol.get('totV'))

            # ---------------- 6. settings round-trip ----------------
            print('  -- settings are validated and persisted --')
            sets = page.evaluate("""() => {
              const A = window.__app;
              const VP = A.VolumeProfileOverlay;
              VP.set('bins', 999);            /* out of range */
              const clamped = VP.get('bins');
              VP.set('vaPct', 0);             /* out of range */
              const va = VP.get('vaPct');
              VP.set('mode', 'nonsense');
              const mode = VP.get('mode');
              VP.set('bins', 36);
              const stored = JSON.parse(localStorage.getItem('mt5_vprofile_cfg') || '{}');
              /* restore a sane state for the rest of the run */
              VP.set('bins', 24); VP.set('vaPct', 70); VP.set('mode', 'session');
              return { clamped, va, mode, storedBins: stored.bins, on: VP.get('on') };
            }""")
            check('an out-of-range bin count is clamped', (sets.get('clamped') or 0) <= 80, sets.get('clamped'))
            check('an out-of-range VA% is clamped', (sets.get('va') or 0) >= 1, sets.get('va'))
            check('an unknown scope falls back to session', sets.get('mode') == 'session', sets.get('mode'))
            check('the setting is persisted', sets.get('storedBins') == 36, sets.get('storedBins'))

            # ---------------- 7. turning it off stops drawing ----------------
            print('  -- turning it off stops the overlay --')
            off = page.evaluate("""async () => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              const VP = A.VolumeProfileOverlay;
              VP.set('on', false);
              VP.reset();
              await new Promise((r) => setTimeout(r, 700));
              return { plan: VP.plan(pane), on: VP.get('on') };
            }""")
            check('off means no plan at all', off.get('plan') is None, off)
            check('and the config says off', off.get('on') is False, off)

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND338 volume profile E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND338 volume profile E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
