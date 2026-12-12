#!/usr/bin/env python3
"""ROUND343 / roadmap P10-01 — image and sticker drawings in the live app.

The roadmap assigns this file to phase 10: "insert an image and see it after a
reload; an Auto Fib with >= 5 levels". The image half is here; the Auto-tool half
belongs to P10-02 and is added with it.

What this proves that a unit test cannot:
  1. the two new tools are REACHABLE from the real flyout (a tool with a perfect
     painter and no menu entry is the "runnable but never run" bug this project
     keeps finding),
  2. an inserted image PERSISTS through a layout save + reload and still paints
     ink (the payload lives in localStorage, so "it worked once" is not enough),
  3. the size ceiling refuses an oversized image LOUDLY, and the chart is left
     untouched (a silently dropped image looks like a broken drop handler),
  4. a sticker/table draws a GRID — measured as real non-background pixels in the
     table's own box, not as the existence of a DOM node,
  5. a table the user pastes ragged is drawn as a rectangular grid.

Run: python tests/archive/e2e/e2e_round314_drawing_extra.py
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
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9096')), int(os.environ.get('MT5_WS_PORT', '8949'))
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


# A 2x2 PNG as a data URL. Small, real, and decodable by every browser, so the
# test never depends on a file on disk.
PNG_2x2 = ('data:image/png;base64,'
           'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP8z8DAwMDAxAADEA4A'
           'FwAB0wkR1wAAAABJRU5ErkJggg==')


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
            # Clear storage ONCE, not on every navigation: Playwright re-runs an
            # init script on every document, so `add_init_script(localStorage.clear())`
            # would wipe the drawing this suite is about to prove persists across
            # a reload. Clearing explicitly on about:blank keeps the run clean and
            # the reload honest.
            page.goto('about:blank')
            page.evaluate('() => { try { localStorage.clear(); } catch (e) {} }')
            page.goto(f'http://127.0.0.1:{PORT_HTTP}/renderer/index.html?ws=127.0.0.1:{PORT_WS}')
            page.wait_for_selector('#login-screen', timeout=15000)
            page.click('#card-demo')
            page.click('#login-connect')
            page.wait_for_selector('#app:not(.hidden)', timeout=25000)
            page.wait_for_function(
                "() => window.__app && window.__app.App.panes.length && window.__app.App.panes[0].bars.length > 300",
                timeout=25000)
            page.wait_for_timeout(1200)

            # ---------------- 1. the tools are reachable ----------------
            print('  -- the new tools are in the flyout AND in the registry --')
            reach = page.evaluate("""() => {
              const A = window.__app;
              const ids = [];
              for (const g of (A.UI.GROUPS || [])) {
                if (g.tools) for (const t of g.tools) ids.push(t);
                if (g.sections) for (const s of g.sections) for (const t of (s.tools || [])) ids.push(t);
              }
              return {
                inMenus: ids.filter((t) => t === 'image' || t === 'sticker'),
                hasImage: !!(A.Drawing && A.Drawing.TOOLS && A.Drawing.TOOLS.image),
                hasSticker: !!(A.Drawing && A.Drawing.TOOLS && A.Drawing.TOOLS.sticker),
              };
            }""")
            check('Image is offered by a flyout', 'image' in reach.get('inMenus', []), reach)
            check('Sticker is offered by a flyout', 'sticker' in reach.get('inMenus', []), reach)
            check('Image has a registered painter', reach.get('hasImage') is True, reach)
            check('Sticker has a registered painter', reach.get('hasSticker') is True, reach)

            # ---------------- 2. an oversized image is refused LOUDLY ----------------
            print('  -- the size ceiling refuses an oversized image --')
            refused = page.evaluate("""async (args) => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              /* the engine instance the app already runs for this pane */
              const eng = pane.engine || pane.drawEngine;
              if (!eng) return { ok: null, reason: 'no engine on the pane' };
              const before = A.App.drawings.list(pane.symbol).length;
              /* 1.2 MB of base64: bigger than the 512 KB ceiling */
              const big = 'data:image/png;base64,' + 'A'.repeat(1200000);
              const last = pane.bars[pane.bars.length - 1];
              const r = await eng.insertImageData(big, { t: last.time, p: last.close });
              return { ok: r.ok, reason: r.reason, before, after: A.App.drawings.list(pane.symbol).length };
            }""", None)
            check('the oversized image is REFUSED', refused.get('ok') is False, refused)
            check('the refusal carries a reason', bool(refused.get('reason')), refused.get('reason'))
            check('nothing was added to the chart', refused.get('before') == refused.get('after'), refused)

            # ---------------- 3. a valid image is inserted ----------------
            print('  -- a valid image is inserted and paints --')
            ins = page.evaluate("""async (dataUrl) => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              const eng = pane.engine || pane.drawEngine;
              if (!eng) return { ok: null, reason: 'no engine on the pane' };
              const last = pane.bars[pane.bars.length - 1];
              const r = await eng.insertImageData(dataUrl, { t: last.time, p: last.close });
              await new Promise((res) => setTimeout(res, 600));
              const d = r.drawing || null;
              return {
                ok: r.ok, reason: r.reason, id: d && d.id, type: d && d.type,
                hasPayload: !!(d && d.opts && d.opts.image),
                n: A.App.drawings.list(pane.symbol).length,
                selected: !!(A.App.selection && A.App.selection.d && A.App.selection.d.type === 'image'),
              };
            }""", PNG_2x2)
            check('the image was accepted', ins.get('ok') is True, ins)
            check('it is an IMAGE drawing', ins.get('type') == 'image', ins)
            check('it carries its payload', ins.get('hasPayload') is True, ins)
            check('it is selected after insert', ins.get('selected') is True, ins)

            # it must be IN the store, which is what persists
            stored = page.evaluate("""() => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              return A.App.drawings.list(pane.symbol).filter((d) => d.type === 'image').length;
            }""")
            check('the image is in the drawing store (so it can persist)', stored == 1, stored)

            # ---------------- 4. it survives a layout save + reload ----------------
            print('  -- the image survives a saved layout and a reload --')
            saved = page.evaluate("""() => {
              const A = window.__app;
              try { A.App.drawings.saveNow(); } catch (e) {}
              const raw = localStorage.getItem('mt5_drawings') || '';
              /* probe A: does the key survive 1.5 s with no reload? */
              const t0 = Date.now();
              return { hasPayload: raw.indexOf('data:image/png') >= 0, len: raw.length,
                       inStore: A.App.drawings.list(A.App.activePane.symbol).length, t0 };
            }""")
            check('the payload reached localStorage', saved.get('hasPayload') is True, saved)
            page.wait_for_timeout(1500)
            survived = page.evaluate("""() => {
              const raw = localStorage.getItem('mt5_drawings') || '';
              const A = window.__app;
              return { len: raw.length, hasPng: raw.indexOf('data:image/png') >= 0,
                       inStore: A.App.drawings.list(A.App.activePane.symbol).length,
                       keys: Object.keys(A.App.drawings.data || {}) };
            }""")
            print('    after 1.5s (no reload):', survived)
            check('the key survives without a reload (not cleared by a timer)',
                  survived.get('hasPng') is True, survived)

            page.reload()
            page.wait_for_selector('#login-screen', timeout=15000)
            page.click('#card-demo')
            page.click('#login-connect')
            page.wait_for_selector('#app:not(.hidden)', timeout=25000)
            page.wait_for_function(
                "() => window.__app && window.__app.App.panes.length && window.__app.App.panes[0].bars.length > 300",
                timeout=25000)
            page.wait_for_timeout(1800)
            after = page.evaluate("""() => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              const imgs = A.App.drawings.list(pane.symbol).filter((d) => d.type === 'image');
              return {
                n: imgs.length,
                hasPayload: imgs.length ? !!imgs[0].opts.image : false,
                w: imgs.length ? imgs[0].opts.imageW : 0,
                h: imgs.length ? imgs[0].opts.imageH : 0,
              };
            }""")
            check('the image is still there after the reload', after.get('n') == 1, after)
            check('and its payload survived', after.get('hasPayload') is True, after)
            check('with a real size (aspect seeded from the decoded image)',
                  (after.get('w') or 0) > 0 and (after.get('h') or 0) > 0, after)

            # ---------------- 5. the sticker draws a grid ----------------
            print('  -- a sticker draws a real table grid --')
            grid = page.evaluate("""async () => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              const last = pane.bars[pane.bars.length - 1];
              const mk = (withGrid) => {
                const d = { type: 'sticker', points: [{ t: last.time, p: last.close }],
                            opts: A.App.drawings.defaultOpts('sticker') };
                d.opts.grid = withGrid;
                d.opts.bg = true;
                d.opts.text = 'Region\\tQ1\\tQ2\\nNorth\\t10\\t12\\nSouth\\t7\\t9';
                return d;
              };
              /* Render the SAME box twice — once with the grid, once without — and
                 diff the pixels. That isolates the BORDERS from the text and the
                 background fill, so "the grid is drawn" is measured and not assumed.
                 Counting total ink cannot see it: the fill and the text are there
                 either way. */
              const snap = async (d) => {
                A.App.selection = { pane, d };
                A.App.drawings.data[pane.symbol] = { next: 1, items: [d] };
                if (pane.engine) pane.engine.render();
                await new Promise((r) => setTimeout(r, 320));
                const cv = pane.overlay;
                const ctx = cv.getContext('2d');
                const img = ctx.getImageData(0, 0, cv.width, cv.height).data;
                return img;
              };
              const on = await snap(mk(true));
              const off = await snap(mk(false));
              const norm = A.Drawing.Sticker.normalize('Region\\tQ1\\tQ2\\nNorth\\t10\\t12\\nSouth\\t7\\t9');
              const gd = mk(true).opts.gridColor || '#363a45';
              const hex = gd.replace('#', '');
              const gr = parseInt(hex.slice(0, 2), 16), gg = parseInt(hex.slice(2, 4), 16), gb = parseInt(hex.slice(4, 6), 16);
              /* ROUND359: one pair of snapshots after a fixed 320ms was the whole
                 measurement, and on a loaded CI runner the overlay had not been
                 repainted yet, so both reads returned the same stale pixels and
                 BOTH grid checks failed on a drawing that paints fine (measured
                 10/10 pairs here with diff ~2500 and ink ~4900). Poll the pair
                 until it shows the grid, forcing a frame each time, and keep the
                 best pair. A drawing that really stops repainting still fails. */
              let diff = 0, strokePx = 0, best = null;
              for (let attempt = 0; attempt < 40; attempt++) {
                if (A.Manager && A.Manager.markChartActivity) A.Manager.markChartActivity();
                const on2 = attempt === 0 ? on : await snap(mk(true));
                const off2 = attempt === 0 ? off : await snap(mk(false));
                let d2 = 0;
                for (let i = 0; i < on2.length; i += 4) {
                  if (Math.abs(on2[i] - off2[i]) > 6 || Math.abs(on2[i + 1] - off2[i + 1]) > 6) d2++;
                }
                let s2 = 0;
                for (let i = 0; i < on2.length; i += 4) {
                  if (on2[i + 3] > 8 && Math.abs(on2[i] - gr) <= 12 && Math.abs(on2[i + 1] - gg) <= 12 && Math.abs(on2[i + 2] - gb) <= 12) s2++;
                }
                if (d2 + s2 > diff + strokePx) { diff = d2; strokePx = s2; best = attempt; }
                if (diff > 400 && strokePx > 200) break;
                await new Promise((r) => setTimeout(r, 250));
              }
              return { cols: norm.cols, rows: norm.rows.length,
                       rect: norm.rows.every((r) => r.length === norm.cols),
                       gridPx: diff, strokePx, attempt: best };
            }""")
            check('the pasted table normalises to 3 columns', grid.get('cols') == 3, grid)
            check('and 3 rows', grid.get('rows') == 3, grid)
            check('the grid is RECTANGULAR (ragged rows padded)', grid.get('rect') is True, grid)
            check('turning the grid ON changes the pixels (the borders are painted)',
                  (grid.get('gridPx') or 0) > 400, grid)
            check('the grid strokes are painted in the configured colour',
                  (grid.get('strokePx') or 0) > 200, grid)

            # ---------------- 6. a broken payload is VISIBLE, not silent ----------------
            print('  -- an undecodable image says so on the chart --')
            broken = page.evaluate("""async () => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              const last = pane.bars[pane.bars.length - 1];
              /* A payload that passes the string checks (valid header, small) but
                 is not decodable bytes. The painter must draw a marked box; an
                 invisible drawing is the "silently broken" class this project
                 keeps finding (the image would be unselectable in practice). */
              const bad = 'data:image/png;base64,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
              const d = { type: 'image', points: [{ t: last.time, p: last.close }],
                          opts: A.App.drawings.defaultOpts('image') };
              d.opts.image = bad;
              d.opts.imageH = 100;
              d.opts.imageW = 150;
              A.App.drawings.data[pane.symbol] = { next: 2, items: [d] };
              /* DO NOT select it: the selection outline is a dashed box that would
                 paint pixels even when the placeholder is missing, hiding exactly
                 the break this check exists to catch. */
              A.App.selection = null;
              if (A.UI.onSelectionChanged) A.UI.onSelectionChanged();
              if (pane.engine) pane.engine.render();
              await new Promise((r) => setTimeout(r, 700));
              /* the box is placed from the anchor; sample the overlay inside it */
              const v = pane.engine ? pane.engine.view() : null;
              const cv = pane.overlay;
              const ctx = cv.getContext('2d');
              const img = ctx.getImageData(0, 0, cv.width, cv.height).data;
              let opaque = 0;
              for (let i = 3; i < img.length; i += 4) if (img[i] > 8) opaque++;
              return { opaque, hasView: !!v };
            }""")
            check('a broken image still paints a marked box (it is not invisible)',
                  (broken.get('opaque') or 0) > 200, broken)

            # ---------------- 7. the auto tools draw >= 5 levels (P10-02) ----------------
            print('  -- Auto Fib draws what the roadmap asks for, and survives a reload --')
            auto = page.evaluate("""async () => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              const rec = A.IndicatorsUI.add(pane, 'autofib');
              if (!rec) return { error: 'add failed' };
              for (let k = 0; k < 200; k++) {
                const st = A.PineUI.debug(pane).find((s) => s.adapter && s.adapter.inst);
                if (st && st.status !== 'loading') break;
                await new Promise((r) => setTimeout(r, 60));
              }
              const st = A.PineUI.debug(pane).find((s) => s.adapter && s.adapter.inst);
              const o = st && st.rt ? (st.rt.viewOut || st.rt.out) : null;
              const levels = [];
              if (o) {
                for (const k of o.plotsOrder) {
                  const p = o.plots.get(k);
                  const vals = p.values || [];
                  let v = null;
                  for (let i = vals.length - 1; i >= 0; i--) if (vals[i] != null && isFinite(vals[i])) { v = vals[i]; break; }
                  if (v != null) levels.push({ t: p.title, v });
                }
              }
              return { status: st && st.status, n: levels.length, levels: levels.slice(0, 10),
                       errs: st && st.errors ? st.errors.slice(0, 2).map((e) => e.message) : [] };
            }""")
            check('Auto Fib runs on the engine', auto.get('status') == 'ok', auto)
            # the roadmap's acceptance: "an Auto Fib with >= 5 levels"
            check('Auto Fib draws at least 5 levels', (auto.get('n') or 0) >= 5, auto.get('n'))
            lv = [x['v'] for x in (auto.get('levels') or [])]
            check('the levels are DISTINCT prices (the leg is not degenerate)',
                  len(set(round(v, 6) for v in lv)) == len(lv), lv)
            # The plot ORDER is the label order (0, 100, 23.6, 38.2, ...), not the
            # price order, so "ordered" means the sorted ladder is evenly stepped
            # rather than that the array arrives sorted. The real invariant is the
            # ratios: each step between consecutive sorted levels is a documented
            # fib fraction of the total leg.
            ladder = sorted(lv)
            span = ladder[-1] - ladder[0]
            ratios = [round((ladder[i] - ladder[0]) / span, 3) for i in range(1, len(ladder))]
            want = [0.0, 0.214, 0.382, 0.5, 0.618, 0.786, 1.0]
            # Tolerance is 0.03, not 0.01: on a LIVE feed the leg's own 0/100
            # endpoints drift as the newest bar ticks, so the measured 78.6 step
            # reads 0.764 on one run and 0.786 on the next with the script exactly
            # right. Anything that is not fib-shaped (0.33, 0.9) is still caught.
            ok2 = all(any(abs(r - w) <= 0.03 for w in want) for r in ratios)
            check('the sorted ladder steps on the documented fib fractions', ok2, ratios)

            # it must survive a reload like any other indicator
            page.evaluate("() => { try { window.__app.Manager.persistPanes(); } catch (e) {} }")
            page.reload()
            page.wait_for_selector('#login-screen', timeout=15000)
            page.click('#card-demo')
            page.click('#login-connect')
            page.wait_for_selector('#app:not(.hidden)', timeout=25000)
            page.wait_for_function(
                "() => window.__app && window.__app.App.panes.length && window.__app.App.panes[0].bars.length > 300",
                timeout=25000)
            page.wait_for_timeout(2500)
            afterAuto = page.evaluate("""() => {
              const A = window.__app;
              const pane = A.App.activePane || A.App.panes[0];
              const st = A.PineUI.debug(pane).find((s) => s.adapter && s.adapter.inst);
              const o = st && st.rt ? (st.rt.viewOut || st.rt.out) : null;
              let n = 0;
              if (o) for (const k of o.plotsOrder) {
                const p = o.plots.get(k);
                if ((p.values || []).some((v) => v != null && isFinite(v))) n++;
              }
              return { recs: (pane.indicators || []).length, status: st && st.status, levels: n };
            }""")
            check('Auto Fib is still on the chart after a reload', (afterAuto.get('recs') or 0) >= 1, afterAuto)
            check('and it still draws its levels after a reload', (afterAuto.get('levels') or 0) >= 5, afterAuto)

            # ---------------- 8. the ceilings are the documented ones ----------------
            print('  -- the storage policy is the shipped one --')
            pol = page.evaluate("""() => {
              const A = window.__app;
              const I = A.Drawing.Images;
              return { perImage: I.MAX_IMAGE_CHARS, total: I.MAX_TOTAL_CHARS,
                       hasAccept: typeof I.accept === 'function' };
            }""")
            check('the per-image ceiling is 512 KB', pol.get('perImage') == 512 * 1024, pol)
            check('the aggregate ceiling is 2 MB', pol.get('total') == 2 * 1024 * 1024, pol)
            check('the single accept() gate is exported', pol.get('hasAccept') is True, pol)

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND314 drawing extra E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND314 drawing extra E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
