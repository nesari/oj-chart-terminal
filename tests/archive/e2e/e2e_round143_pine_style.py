#!/usr/bin/env python3
"""ROUND143 e2e — Pine Settings Style/Visibility tabs (TV parity).

Boots demo feed + renderer, adds Supertrend, then:
  [1] settings dialog has Inputs/Style/Visibility tabs; Style rows cover
      every plot+shape+fill; Visibility rows cover the TF ladder;
      Indicator Timeframe row present (Chart default).
  [2] real DOM path: Style tab -> first plot eye off -> Ok -> its pixels
      leave the canvas, zero page errors.
  [3] style funnel: uniform color override repaints (magenta pixels appear);
      precision:0 trims legend decimals; visTF off clears canvas+legend;
      restore brings everything back.
"""
import http.server, functools, os, socket, subprocess, sys, threading, time

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
PORT_HTTP, PORT_WS = 8953, 8881
FAILS = []

try:
    sys.stdout.reconfigure(encoding='utf-8')
except Exception:
    pass

def check(name, cond, extra=''):
    print(('  ✓ ' if cond else '  ✗ ') + name + ((' — ' + str(extra)) if (not cond and extra != '') else ''))
    if not cond:
        FAILS.append(name)

def wait_port(port, timeout=25):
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

SETUP_JS = """async () => {
  const A = window.__app;
  const pane = A.App.panes[0];
  const res = await fetch('assets/pine-samples/sample-Supertrend.pine');
  const rec = A.PineScriptsStore.create('E2E143', await res.text());
  const inst = A.PineUI.add(pane, rec.id);
  return inst.id;
}"""

TABS_JS = """() => {
  const A = window.__app;
  const pane = A.App.panes[0];
  const inst = pane.pineScripts[0];
  A.PineUI.openSettingsDialog(pane, inst);
  const tabs = [...document.querySelectorAll('.pine-tab')].map((t) => t.textContent);
  const styleRows = document.querySelectorAll('.pine-style-row').length;
  const visRows = document.querySelectorAll('.pine-vis .pine-inp').length;
  const tfRow = !!document.querySelector('.pine-tf-row');
  const defBtn = !!document.querySelector('.ind-tpl-open');
  /* ROUND359 (user report): the Defaults button belongs NEXT TO Remove, not on a
     line above the actions. Three facts, all from the real dialog: the row is a
     child of `.dlg-actions`, it sits directly after Remove, and the two are on
     the same visual line (same vertical centre within a couple of pixels). */
  const rowEl = document.querySelector('.ind-tpl');
  const actEl = document.querySelector('.ind-settings .dlg-actions');
  const remEl = document.querySelector('.ind-settings .ist-remove');
  const rowInActions = !!(rowEl && actEl && rowEl.parentElement === actEl);
  const rowAfterRemove = !!(rowEl && remEl && rowEl.previousElementSibling === remEl);
  let sameLine = false;
  if (rowEl && remEl) {
    const a = rowEl.getBoundingClientRect(), b = remEl.getBoundingClientRect();
    sameLine = Math.abs((a.top + a.height / 2) - (b.top + b.height / 2)) <= 8;
  }
  const initHidden = getComputedStyle(document.querySelector('.pine-style')).display === 'none'
    && getComputedStyle(document.querySelector('.pine-vis')).display === 'none';
  return { tabs, styleRows, visRows, tfRow, defBtn, rowInActions, rowAfterRemove, sameLine, initHidden };
}"""

EYE_OFF_JS = """() => {
  document.querySelector('.pine-tab[data-tab="style"]').click();
  const eyes = document.querySelectorAll('.pine-style-row .pine-eye-btn');
  const before = document.querySelectorAll('.pine-style-row').length;
  if (eyes.length) eyes[0].click();
  document.querySelector('.ist-ok').click();
  return before;
}"""

COLORED_JS = """() => {
  const pane = window.__app.App.panes[0];
  const pc = pane._pineCanvases;
  if (!pc || !pc.fg || !pc.fg.width) return -1;
  const img = pc.fg.getContext('2d').getImageData(0, 0, pc.fg.width, pc.fg.height).data;
  let n = 0;
  for (let i = 0; i < img.length; i += 16) {
    if (img[i+3] < 40) continue;
    if (Math.max(img[i], img[i+1], img[i+2]) - Math.min(img[i], img[i+1], img[i+2]) > 30) n++;
  }
  return n;
}"""

MAGENTA_SET_JS = """() => {
  const A = window.__app;
  const pane = A.App.panes[0];
  const inst = pane.pineScripts[0];
  const st = A.PineUI.debug(pane)[0];
  const key = st && st.rt ? st.rt.out.plotsOrder[0] : null;
  if (!key) return null;
  inst.style = Object.assign({}, inst.style, { plots: Object.assign({}, (inst.style||{}).plots, { [key]: { color: '#FF00FF' } }) });
  return key;
}"""

MAGENTA_GO_JS = """() => {
  const A = window.__app;
  const pane = A.App.panes[0];
  A.Manager.recomputePine(pane);
  const pc = pane._pineCanvases;
  const img = pc.fg.getContext('2d').getImageData(0, 0, pc.fg.width, pc.fg.height).data;
  let n = 0;
  for (let i = 0; i < img.length; i += 4) {
    if (img[i+3] > 120 && img[i] > 150 && img[i+1] < 110 && img[i+2] > 150) n++;
  }
  return n;
}"""

VISTF_OFF_JS = """() => {
  const A = window.__app;
  const pane = A.App.panes[0];
  pane.pineScripts[0].visTF = { [pane.tf]: false };
}"""

VISTF_ON_JS = """() => {
  const A = window.__app;
  const pane = A.App.panes[0];
  pane.pineScripts[0].visTF = null;
}"""

FG_ALPHA_JS = """() => {
  const pane = window.__app.App.panes[0];
  const pc = pane._pineCanvases;
  const img = pc.fg.getContext('2d').getImageData(0, 0, pc.fg.width, pc.fg.height).data;
  let n = 0;
  for (let i = 3; i < img.length; i += 16) if (img[i] > 10) n++;
  return n;
}"""

PREC_JS = """() => {
  const A = window.__app;
  const pane = A.App.panes[0];
  const inst = pane.pineScripts[0];
  inst.style = Object.assign({}, inst.style, { precision: 0 });
  A.Manager.recomputePine(pane);
  const st = A.PineUI.debug(pane)[0];
  const leg = st && st.adapter && st.adapter.legEl ? st.adapter.legEl.textContent : null;
  inst.style = Object.assign({}, inst.style, { precision: 'default' });
  A.Manager.recomputePine(pane);
  return leg;
}"""

RESET_JS = """() => {
  const A = window.__app;
  const pane = A.App.panes[0];
  const inst = pane.pineScripts[0];
  A.PineUI.openSettingsDialog(pane, inst);
  const q = (s) => document.querySelector(s);
  const qa = (s) => [...document.querySelectorAll(s)];
  const findInp = (txt) => qa('.pine-inputs .pine-inp').find((r) => ((r.querySelector('span') || {}).textContent || '') === txt);
  // mutate three tabs: ATR -> 99, first vis box off, first style eye off
  const atrInp = findInp('ATR Period').querySelector('input');
  atrInp.value = '99';
  atrInp.dispatchEvent(new Event('change', { bubbles: true }));
  const visBox = q('.pine-vis input[type=checkbox]');
  visBox.checked = false;
  visBox.dispatchEvent(new Event('change', { bubbles: true }));
  q('.pine-style-row .pine-eye-btn').click();
  // Templates -> Defaults menu -> Reset (ROUND358: one menu holds every verb)
  q('.ind-tpl-open').click();
  q('.ind-tpl-reset').click();
  // read back with fresh queries (Reset re-rendered every body)
  const atrAfter = findInp('ATR Period').querySelector('input').value;
  const visAfter = q('.pine-vis input[type=checkbox]').checked;
  const eyeOff = q('.pine-style-row .pine-eye-btn').classList.contains('off');
  const tfAfter = q('.pine-tf-row select').value;
  q('.ist-ok').click();
  return { atrAfter, visAfter, eyeOff, tfAfter };
}"""

RESET_ASSERT_JS = """() => {
  const A = window.__app;
  const pane = A.App.panes[0];
  const inst = pane.pineScripts[0];
  const st = A.PineUI.debug(pane)[0];
  const atrDef = (st.inputDefs || []).find((d) => d.title === 'ATR Period');
  return {
    atrInput: atrDef ? inst.inputs[atrDef.id] : 'NO-DEF',
    visTF: inst.visTF,
    stylePlots: inst.style ? inst.style.plots : 'NO-STYLE',
    tf: inst.timeframe,
  };
}"""

MTF_JS = """() => {
  const A = window.__app;
  const pane = A.App.panes[0];
  const inst = pane.pineScripts[0];
  inst.style = {};
  inst.timeframe = 'H1';
  A.Manager.recomputePine(pane);
  return true;
}"""

MTF_PROBE_JS = """() => {
  const A = window.__app;
  const pane = A.App.panes[0];
  const st = A.PineUI.debug(pane)[0];
  if (!st || !st.rt) return { err: 'no rt' };
  const rt = st.rt;
  const out = rt.viewOut || rt.out; // ROUND144b: rendered (chart-frame) output
  const key = out.plotsOrder[0];
  const p = out.plots.get(key);
  const n = pane.bars.length;
  let changes = 0, last = null, shapeHits = 0;
  for (let i = 0; i < n; i++) {
    const v = p.values[i];
    if (v != null && isFinite(v) && (last == null || Math.abs(v - last) > 1e-9)) { changes++; last = v; }
  }
  for (const [, sh] of out.shapes) {
    for (let i = 0; i < n; i++) if (sh.ys[i] != null) shapeHits++;
  }
  const pc = pane._pineCanvases;
  const img = pc.fg.getContext('2d').getImageData(0, 0, pc.fg.width, pc.fg.height).data;
  let px = 0;
  for (let i = 0; i < img.length; i += 16) {
    if (img[i+3] < 40) continue;
    if (Math.max(img[i], img[i+1], img[i+2]) - Math.min(img[i], img[i+1], img[i+2]) > 30) px++;
  }
  return { tfSec: rt.env.tfSec, n, plotLen: p.values.length, changes, shapeHits, px };
}"""

LOC_UI_JS = """() => {
  const A = window.__app;
  const pane = A.App.panes[0];
  const inst = pane.pineScripts[0];
  A.PineUI.openSettingsDialog(pane, inst);
  document.querySelector('.pine-tab[data-tab="style"]').click();
  const rows = [...document.querySelectorAll('.pine-style-row')];
  // location selects exist only on plotshape/plotchar rows (not arrows)
  const locSels = rows.map((r) => r.querySelectorAll('select.pine-style-sel'))
    .map((ss) => [...ss]).flat().filter((s) => ['absolute','abovebar','belowbar','top','bottom'].includes(s.value));
  const out = { rows: rows.length, locSels: locSels.length };
  if (locSels.length) {
    locSels[0].value = 'top';
    locSels[0].dispatchEvent(new Event('change', { bubbles: true }));
  }
  document.querySelector('.ist-ok').click();
  const st = A.PineUI.debug(pane)[0];
  let locSet = 0;
  if (st && st.rt) {
    for (const [key, sh] of st.rt.out.shapes) {
      const ov = inst.style && inst.style.shapes && inst.style.shapes[key];
      if (ov && ov.loc === 'top') locSet++;
    }
  }
  out.locSet = locSet;
  return out;
}"""

TOPSTRIP_JS = """() => {
  const pane = window.__app.App.panes[0];
  const pc = pane._pineCanvases;
  const h = Math.floor(pc.fg.height * 0.08);
  const img = pc.fg.getContext('2d').getImageData(0, 0, pc.fg.width, h).data;
  let n = 0;
  for (let i = 0; i < img.length; i += 4) if (img[i+3] > 40) n++;
  return n;
}"""

# ---------------------------------------------------------------- ROUND361 --
# polyline + linefill live paint (roadmap E, the last uncovered layer).
# A closed curved polyline (red stroke, 60% purple fill) sits just above a
# linefill (green, 20% transparent) between two orange script lines, on the
# last ~14 bars. Both shapes hug `close` (within 0.35%), so they stay inside
# the visible pane at every zoom the test reaches.
OBJ_SRC = '''//@version=5
indicator("E2E361", overlay=true)
if barstate.islast
    p1 = chart.point.from_index(bar_index - 14, close * 1.0006)
    p2 = chart.point.from_index(bar_index - 10, close * 1.0018)
    p3 = chart.point.from_index(bar_index - 6, close * 1.0004)
    polyline.new(array.from(p1, p2, p3), curved = true, closed = true, line_color = color.new(color.red, 0), fill_color = color.new(color.purple, 60), line_width = 2)
    a = line.new(bar_index - 14, close * 0.9984, bar_index - 6, close * 0.9984, color = color.new(color.orange, 0))
    b = line.new(bar_index - 14, close * 0.9968, bar_index - 6, close * 0.9968, color = color.new(color.orange, 0))
    linefill.new(a, b, color.new(color.green, 20))
'''

OBJ_ADD_JS = """async (src) => {
  const A = window.__app;
  const pane = A.App.panes[0];
  /* start from an empty overlay: the Supertrend above paints green/red lines
     of its own and would make a colour census ambiguous */
  for (const inst of [...pane.pineScripts]) A.PineUI.remove(pane, inst.id);
  const rec = A.PineScriptsStore.create('E2E361', src);
  const inst = A.PineUI.add(pane, rec.id);
  await A.PineUI.rebuild(pane, inst);
  return inst.id;
}"""

OBJ_CENSUS_JS = """(instId) => {
  const A = window.__app;
  const pane = A.App.panes[0];
  const pc = pane._pineCanvases;
  if (!pc || !pc.fg || !pc.fg.width) return { n: {}, clus: {}, any: 0 };
  const W = pc.fg.width, H = pc.fg.height;
  const d = pc.fg.getContext('2d').getImageData(0, 0, W, H).data;
  /* Engine palette (types.js NAMED_COLORS): red #f23645, purple #9c27b0,
     green #4caf50, orange #ff9800. A fill keeps its stroke's rgb and only
     changes alpha, so every layer has its own channel signature: one layer's
     ink can never stand in for another's. */
  const n = { red: 0, purple: 0, green: 0, orange: 0, any: 0 };
  const rows = { red: new Set(), purple: new Set(), green: new Set(), orange: new Set() };
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 8) continue;
    n.any++;
    const r = d[i], g = d[i + 1], b = d[i + 2];
    const y = ((i / 4) / W) | 0;
    if (r > 200 && g < 120 && b < 120) { n.red++; rows.red.add(y); }
    else if (r > 120 && b > 140 && g < 90) { n.purple++; rows.purple.add(y); }
    else if (g > 140 && r < 120 && b < 120) { n.green++; rows.green.add(y); }
    /* orange lines can sit ON the green band at their AA edge; the blend
       (r165,g163,b40) must still count, so this family is deliberately wide
       where no other layer of this script can reach (red g<120, green r<120,
       purple b>140 are all excluded). */
    else if (r > 150 && g > 110 && b < 70) { n.orange++; rows.orange.add(y); }
  }
  /* contiguous row bands (a stroke is 1-3 rows). The two constituent lines
     must show up as exactly two; the band's edges must MEET them. Measured
     from pixels rather than from prices, so the check holds at any zoom. */
  const clus = (s) => {
    const ys = [...s].sort((a, b) => a - b), out = [];
    for (const y of ys) {
      const last = out[out.length - 1];
      if (last && y - last[1] <= 3) last[1] = y; else out.push([y, y]);
    }
    return out;
  };
  const c = { n, any: n.any, cw: W, ch: H,
              orange: clus(rows.orange), green: clus(rows.green),
              red: clus(rows.red), purple: clus(rows.purple) };
  const st = A.PineUI.debug(pane).find((s) => s.adapter && s.adapter.inst && s.adapter.inst.id === instId);
  c.polys = st && st.rt ? st.rt.store.polyline.size : -1;
  c.fills = st && st.rt ? st.rt.store.linefill.size : -1;
  c.status = st ? st.status : 'no-st';
  c.errors = (st && st.errors) || [];
  return c;
}"""

# the REAL Style-tab path: the checkbox row is found by its label text
OBJ_TOGGLE_JS = """({ label, key, on }) => {
  const A = window.__app;
  const pane = A.App.panes[0];
  const inst = pane.pineScripts[pane.pineScripts.length - 1];
  A.PineUI.openSettingsDialog(pane, inst);
  document.querySelector('.pine-tab[data-tab="style"]').click();
  const rows = [...document.querySelectorAll('.pine-inp.pine-check')];
  const row = rows.find((r) => ((r.querySelector('span') || {}).textContent || '').trim() === label);
  if (!row) return { err: 'no row', rows: rows.map((r) => (r.querySelector('span') || {}).textContent) };
  const inp = row.querySelector('input');
  inp.checked = on;
  inp.dispatchEvent(new Event('change', { bubbles: true }));
  document.querySelector('.ist-ok').click();
  return { ok: true, saved: (inst.style && inst.style.objects) ? inst.style.objects[key] : 'none' };
}"""

OBJ_REMOVE_JS = """(instId) => {
  const A = window.__app;
  const pane = A.App.panes[0];
  A.PineUI.remove(pane, instId);
  return pane.pineScripts.length;
}"""

def main():
    threading.Thread(target=serve_http, daemon=True).start()
    env = dict(os.environ, MT5_WS_PORT=str(PORT_WS))
    prov = subprocess.Popen([sys.executable, os.path.join(ROOT, 'provider', 'demo.py')],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env)
    if not (wait_port(PORT_HTTP) and wait_port(PORT_WS)):
        print('http/provider did not come up'); prov.terminate(); return 1
    try:
        from playwright.sync_api import sync_playwright
        with sync_playwright() as p:
            try:
                browser = p.chromium.launch(args=['--no-sandbox', '--disable-dev-shm-usage'])
            except Exception:
                browser = p.chromium.launch(channel='chrome', args=['--no-sandbox', '--disable-dev-shm-usage'])
            page = browser.new_page(viewport={'width': 1560, 'height': 900})
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.goto(f'http://127.0.0.1:{PORT_HTTP}/renderer/index.html?ws=127.0.0.1:{PORT_WS}')
            page.wait_for_timeout(900)
            page.click('#login-connect')
            page.wait_for_selector('#app:not(.hidden)', timeout=20000)
            page.wait_for_function("() => window.__app && window.__app.App.panes.length && window.__app.App.panes[0].bars.length > 100", timeout=25000)
            page.evaluate(SETUP_JS)
            # ROUND359: condition-based, like every other canvas probe here. A
            # fixed 4s could read the canvas before the first Pine paint; the
            # measurement below is what the rest of the suite compares against,
            # so a low baseline poisoned two later checks.
            c0 = -1
            deadline_paint = time.time() + 20
            while time.time() < deadline_paint:
                c0 = max(c0, page.evaluate(COLORED_JS))
                if c0 > 10000:
                    break
                page.evaluate("() => { if (window.__app.Manager.markChartActivity) window.__app.Manager.markChartActivity(); }")
                page.wait_for_timeout(250)
            check('supertrend paints', c0 > 10000, c0)
            t = page.evaluate(TABS_JS)
            check('three tabs', t['tabs'] == ['Inputs', 'Style', 'Visibility'], t['tabs'])
            check('style rows cover plots+shapes+fills', t['styleRows'] >= 7, t['styleRows'])
            check('visibility rows cover TF ladder', t['visRows'] >= 15, t['visRows'])
            check('timeframe row present', t['tfRow'] is True, t['tfRow'])
            check('the Defaults menu button is in the dialog', t['defBtn'] is True, t['defBtn'])
            check('the template row lives INSIDE the action bar', t['rowInActions'] is True,
                  t['rowInActions'])
            check('it sits immediately after Remove', t['rowAfterRemove'] is True,
                  t['rowAfterRemove'])
            check('and on the same line as Remove', t['sameLine'] is True, t['sameLine'])
            check('style/vis bodies hidden on open (CSP-safe)', t['initHidden'] is True, t['initHidden'])
            nrows = page.evaluate(EYE_OFF_JS)
            # ROUND359: one read after 2.5s — measured 14735 -> 13994 (95% kept)
            # on a run where the hide had not repainted yet, i.e. a failure that
            # says nothing about the product. Poll for the DROP and keep the
            # lowest reading (hiding a plot only removes ink).
            c1 = c0
            deadline_hide = time.time() + 15
            while time.time() < deadline_hide:
                c1 = min(c1, page.evaluate(COLORED_JS))
                if c1 < c0 * 0.9:
                    break
                page.evaluate("() => { if (window.__app.Manager.markChartActivity) window.__app.Manager.markChartActivity(); }")
                page.wait_for_timeout(250)
            check('dialog eye-off removes a plot', c1 < c0 * 0.9, f'{c0} -> {c1} (rows {nrows})')
            mg = page.evaluate(MAGENTA_SET_JS)
            # stale guard: recomputePine skips fresh states, so outlive the
            # 1500ms freshness window before forcing the styled re-run
            page.wait_for_timeout(1800)
            page.evaluate(MAGENTA_GO_JS)
            page.wait_for_timeout(4000)
            mg = page.evaluate(MAGENTA_GO_JS)
            page.wait_for_timeout(500)
            check('color override repaints', mg is not None and mg > 50, mg)
            page.evaluate(VISTF_OFF_JS)
            page.wait_for_timeout(900)
            vt_off = page.evaluate(FG_ALPHA_JS)
            page.evaluate(VISTF_ON_JS)
            page.wait_for_timeout(900)
            vt_on = page.evaluate(FG_ALPHA_JS)
            vt = {'off': vt_off, 'on': vt_on}
            check('tf-visibility off clears canvas', vt['off'] < 500, vt)
            check('tf-visibility restore repaints', vt['on'] > 10000, vt)
            leg = page.evaluate(PREC_JS)
            page.wait_for_timeout(1500)
            check('precision:0 trims legend decimals', leg is not None and '.' not in (leg or ''), repr(leg))
            top0 = page.evaluate(TOPSTRIP_JS)
            loc = page.evaluate(LOC_UI_JS)
            # ROUND359: a single read after a fixed 4s. On a loaded runner the
            # overlay can still be the pre-change frame, so both markers and the
            # baseline read the same thing and the check fails on a correct
            # repaint. Poll for the move, forcing a frame, and keep the BEST
            # sample (ink only grows when the markers really moved up).
            top1 = top0
            deadline_top = time.time() + 15
            while time.time() < deadline_top:
                page.evaluate("() => { if (window.__app.Manager.markChartActivity) window.__app.Manager.markChartActivity(); }")
                page.wait_for_timeout(250)
                top1 = max(top1, page.evaluate(TOPSTRIP_JS))
                if top1 > top0 + 100:
                    break
            check('location selects on shape rows', loc['locSels'] >= 2, loc)
            check('dialog location persists to inst.style', loc['locSet'] >= 1, loc)
            check('loc=top moves markers to the top strip', top1 > top0 + 100, {'top0': top0, 'top1': top1})
            page.evaluate(MTF_JS)
            page.wait_for_timeout(5000)
            mt = page.evaluate(MTF_PROBE_JS)
            check('mtf runs in HTF frame', mt.get('tfSec') == 3600, mt)
            check('mtf output remapped to chart length', mt.get('plotLen') == mt.get('n'), mt)
            check('mtf plot steps per bucket (not per bar)', mt.get('changes', 999999) < mt.get('n', 0) / 10, mt)
            check('mtf paints on canvas', mt.get('px', 0) > 5000, mt)

            # ---------------- ROUND361: polyline + linefill, live ----------------
            # Roadmap E's last uncovered layer. The painters existed since
            # ROUND136/141 and the Style toggles since ROUND280, but no gate
            # ever proved that a script's shape reaches the canvas, that each
            # master toggle hides ITS layer only, or that removing the script
            # takes the ink with it. Colour families are separated by channel
            # balance, so "the fill is there" cannot be satisfied by the stroke.
            print('  -- polyline/linefill: paint, per-layer toggles, removal --')
            obj_id = page.evaluate(OBJ_ADD_JS, OBJ_SRC)

            def obj_poll(want, budget=20):
                last = None
                t_end = time.time() + budget
                while time.time() < t_end:
                    page.evaluate("() => { if (window.__app.Manager.markChartActivity) window.__app.Manager.markChartActivity(); }")
                    last = page.evaluate(OBJ_CENSUS_JS, obj_id)
                    if want(last):
                        return last
                    page.wait_for_timeout(250)
                return last

            c = obj_poll(lambda v: v.get('n', {}).get('red', 0) > 100 and v.get('n', {}).get('green', 0) > 300
                         and v.get('n', {}).get('purple', 0) > 300 and len(v.get('orange') or []) == 2)
            ink = c.get('n') or {}
            check('the script builds a polyline and a linefill',
                  c.get('polys', 0) >= 1 and c.get('fills', 0) >= 1,
                  {'polys': c.get('polys'), 'fills': c.get('fills')})
            check('the script runs clean (no engine errors)',
                  c.get('status') == 'ok' and not c.get('errors'), c.get('errors'))
            check('the polyline strokes on the canvas (red ink)',
                  ink.get('red', 0) > 200, ink)
            check('its closed fill covers the inside (purple ink, not the stroke)',
                  ink.get('purple', 0) > 400, ink)
            check('the linefill paints a band (green ink)', ink.get('green', 0) > 400, ink)

            orange = c.get('orange') or []
            check('both constituent lines are painted (two orange strokes)',
                  len(orange) == 2 and orange[1][0] - orange[0][1] > 10, orange)

            gcl = (c.get('green') or [[-1, -1]])[0]
            check('the band fills exactly between its two lines (rows measured, not assumed)',
                  len(orange) == 2 and len(c.get('green') or []) == 1
                  and abs(gcl[0] - orange[0][1]) <= 3 and abs(gcl[1] - orange[1][0]) <= 3,
                  {'band': gcl, 'lines': orange})

            rcl = (c.get('red') or [[-1, -1]])[0]
            pcl = (c.get('purple') or [[-1, -1]])[0]
            check('the polyline fill stays inside its own stroke (a closed shape, no leak)',
                  rcl[0] >= 0 and pcl[0] >= 0 and rcl[0] <= pcl[0] and pcl[1] <= rcl[1],
                  {'stroke': rcl, 'fill': pcl})

            tog = page.evaluate(OBJ_TOGGLE_JS, {'label': 'Polylines', 'key': 'polylines', 'on': False})
            c_off = obj_poll(lambda v: v.get('n', {}).get('red', 0) == 0 and v.get('n', {}).get('purple', 0) == 0
                             and v.get('n', {}).get('green', 0) > 300)
            off = c_off.get('n') or {}
            check('unchecking Polylines hides the polyline AND its fill',
                  off.get('red', -1) == 0 and off.get('purple', -1) == 0, off)
            check('...while the linefill layer keeps painting', off.get('green', 0) > 300, off)
            check('the toggle persisted as objects.polylines = false',
                  tog.get('ok') is True and tog.get('saved') is False, tog)

            page.evaluate(OBJ_TOGGLE_JS, {'label': 'Polylines', 'key': 'polylines', 'on': True})
            c_on = obj_poll(lambda v: v.get('n', {}).get('red', 0) > 100 and v.get('n', {}).get('purple', 0) > 100)
            on = c_on.get('n') or {}
            check('re-checking Polylines brings both back',
                  on.get('red', 0) > 100 and on.get('purple', 0) > 100, on)

            tog2 = page.evaluate(OBJ_TOGGLE_JS, {'label': 'Line fills', 'key': 'linefills', 'on': False})
            c_nf = obj_poll(lambda v: v.get('n', {}).get('green', 0) == 0 and v.get('n', {}).get('red', 0) > 100)
            nf = c_nf.get('n') or {}
            check('unchecking Line fills removes only the band (green gone, polyline kept)',
                  nf.get('green', -1) == 0 and nf.get('red', 0) > 100, nf)
            check('the toggle persisted as objects.linefills = false',
                  tog2.get('ok') is True and tog2.get('saved') is False, tog2)

            page.evaluate(OBJ_TOGGLE_JS, {'label': 'Line fills', 'key': 'linefills', 'on': True})
            c_bf = obj_poll(lambda v: v.get('n', {}).get('green', 0) > 300)
            check('re-checking Line fills repaints the band', (c_bf.get('n') or {}).get('green', 0) > 300,
                  c_bf.get('n'))

            left = page.evaluate(OBJ_REMOVE_JS, obj_id)
            c_gone = obj_poll(lambda v: v.get('any', 0) == 0, 15)
            check('removing the script leaves no orphan ink', c_gone.get('any', 0) == 0 and left == 0,
                  {'left': left, 'ink': c_gone.get('any')})

            check('zero page errors', len(errors) == 0, errors[:3])
            browser.close()
    finally:
        prov.terminate()
    print('ROUND143: %d failed' % len(FAILS) if FAILS else 'ROUND143: all green')
    return 1 if FAILS else 0

if __name__ == '__main__':
    sys.exit(main())
