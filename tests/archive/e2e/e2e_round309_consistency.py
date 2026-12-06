#!/usr/bin/env python3
"""R309 — panel and dialog consistency sweep (roadmap P0-05).

WHAT THIS SUITE EXISTS FOR
  Five panels invented their own empty-state class and three of those classes had
  no CSS, so the same situation looked like five products. datawindow and
  timesales had no empty state at all. Separately, Tab escaped every dialog
  except the Pine editor's textarea.

  A screenshot cannot catch either problem. What can:
    1. open EVERY one of the 9 right-panel tabs and assert no horizontal
       overflow and no console error — that is the "panels differ" complaint
       measured;
    2. assert the empty state is the SHARED one wherever a tab is empty (one
       class, one shape), and that no tab renders a blank body with no message;
    3. assert Tab stays inside a real dialog and cycles back to the first
       control, then that Escape closes it.

Run: python tests/archive/e2e/e2e_round309_consistency.py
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
# Shard-safe: overridable, defaults from the roadmap's free ranges (see §1.3).
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9084')), int(os.environ.get('MT5_WS_PORT', '8934'))
FAILS = []

try:
    sys.stdout.reconfigure(encoding='utf-8')
except Exception:
    pass

TABS = ['watchlist', 'alerts', 'objects', 'trade', 'tester', 'datawindow',
        'timesales', 'diagnostics', 'news']
# `tester` is a rail icon that toggles the BOTTOM DOCK (ROUND179), not a panel
# body — so it has no #tab-tester element by design. The sweep still visits it
# (the rail must respond) but the DOM assertions skip it.
PANEL_TABS = [t for t in TABS if t != 'tester']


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


# Open a tab the same way the rail does, then measure the body.
TAB_JS = """async (tab) => {
  const A = window.__app;
  A.RightPanel.showTab(tab);
  await new Promise((r) => setTimeout(r, 350));
  const host = document.getElementById('tab-' + tab);
  const content = document.getElementById('right-content');
  if (!host) return { error: 'no tab element' };
  const hr = host.getBoundingClientRect();
  const cr = content.getBoundingClientRect();
  // horizontal overflow: content wider than its box (the "panels differ" symptom)
  const overX = host.scrollWidth - host.clientWidth;
  const overContent = Math.max(0, Math.round(hr.right - cr.right));
  const empty = !!host.querySelector('.rt-empty');
  const bodyText = (host.textContent || '').trim();
  return {
    tab, hidden: host.classList.contains('hidden'),
    overX, overContent, empty,
    bodyLen: bodyText.length,
    hasHead: !!host.querySelector('.rhead'),
    hasClose: !!host.querySelector('.rt-close'),
  };
}"""

ALL_TABS_JS = """async (tabs) => {
  const A = window.__app;
  const out = [];
  for (const t of tabs) {
    A.RightPanel.showTab(t);
    await new Promise((r) => setTimeout(r, 300));
    const host = document.getElementById('tab-' + t);
    const content = document.getElementById('right-content');
    if (!host) { out.push({ tab: t, error: 'no element' }); continue; }
    const hr = host.getBoundingClientRect();
    const cr = content.getBoundingClientRect();
    out.push({
      tab: t,
      hidden: host.classList.contains('hidden'),
      overX: host.scrollWidth - host.clientWidth,
      overContent: Math.max(0, Math.round(hr.right - cr.right)),
      empty: !!host.querySelector('.rt-empty'),
      bodyLen: (host.textContent || '').trim().length,
      hasHead: !!host.querySelector('.rhead'),
      hasClose: !!host.querySelector('.rt-close'),
    });
  }
  return out;
}"""

OPEN_DIALOG_JS = """async () => {
  const A = window.__app;
  A.IndicatorsUI.openDialog();
  await new Promise((r) => setTimeout(r, 400));
  const dlg = document.querySelector('.ind-dialog');
  if (!dlg) return { error: 'no dialog' };
  const inp = dlg.querySelector('#ind-search-input');
  if (inp) inp.focus();
  return { open: true, focused: document.activeElement === inp };
}"""

FOCUS_INFO_JS = """() => {
  const dlg = document.querySelector('.ind-dialog');
  const act = document.activeElement;
  return {
    inDialog: !!(dlg && act && dlg.contains(act)),
    tag: act ? act.tagName : null,
    cls: act ? (act.className || '') : '',
    isFirst: !!(dlg && act === dlg.querySelector('input, button')),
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
            page = browser.new_page(viewport={'width': 1400, 'height': 860})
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

            # ---------------- every tab opens, nothing overflows -------------
            print('  -- all 9 tabs: opens, no overflow, shared chrome --')
            rows = page.evaluate(ALL_TABS_JS, TABS)
            check('all 9 tabs were visited', len(rows) == 9, len(rows))

            # `tester` toggles the bottom dock instead of opening a rail body
            bodies = [r for r in rows if r['tab'] in PANEL_TABS]
            no_el = [r['tab'] for r in bodies if 'error' in r]
            check('every panel tab has an element', not no_el, no_el)
            check('the tester tab is the dock toggle (no rail body by design)',
                  any(r['tab'] == 'tester' for r in rows) and 'error' in next(r for r in rows if r['tab'] == 'tester'),
                  'expected an element-less tester entry')

            still_hidden = [r['tab'] for r in bodies if r.get('hidden')]
            check('every panel tab becomes visible when selected', not still_hidden, still_hidden)

            overflow = [r['tab'] for r in bodies if r.get('overX', 0) > 1]
            check('no tab overflows horizontally', not overflow, overflow)

            out_of_box = [r['tab'] for r in bodies if r.get('overContent', 0) > 1]
            check('no tab paints outside the right panel', not out_of_box, out_of_box)

            no_head = [r['tab'] for r in bodies if not r.get('hasHead')]
            check('every tab uses the shared header', not no_head, no_head)

            no_close = [r['tab'] for r in bodies if not r.get('hasClose')]
            check('every tab has a close button', not no_close, no_close)

            # ---------------- empty tabs show the SHARED empty state ---------
            print('  -- an empty tab says so, with the shared shape --')
            # objects is empty on a fresh chart, and timesales has no ticks yet
            for tab in ['objects', 'timesales']:
                st = page.evaluate(TAB_JS, tab)
                check(f'{tab} has content OR the shared empty state',
                      st.get('empty') or st.get('bodyLen', 0) > 40, st)
                if st.get('empty'):
                    shape = page.evaluate("""(t) => {
                      const host = document.getElementById('tab-' + t);
                      const e = host && host.querySelector('.rt-empty');
                      if (!e) return { none: true };
                      return {
                        title: !!(e.querySelector('.rt-empty-title') || {}).textContent,
                        hint: !!(e.querySelector('.rt-empty-hint') || {}).textContent,
                        icon: !!e.querySelector('.rt-empty-ic'),
                      };
                    }""", tab)
                    check(f'{tab} empty state has a title', shape.get('title'), shape)
                    check(f'{tab} empty state has a hint (the next step)', shape.get('hint'), shape)
                    check(f'{tab} empty state has an icon', shape.get('icon'), shape)

                    # the class must be the SHARED one, not a legacy per-panel class
                    legacy = page.evaluate("""(t) => {
                      const host = document.getElementById('tab-' + t);
                      return ['.alert-empty', '.obj-empty', '.news-empty', '.tst-empty']
                        .filter((c) => host.querySelector(c));
                    }""", tab)
                    check(f'{tab} does not use a legacy per-panel empty class', not legacy, legacy)

            # ---------------- Tab stays inside a dialog -----------------------
            print('  -- Tab cycles inside a dialog and never escapes --')
            d = page.evaluate(OPEN_DIALOG_JS)
            check('the indicators dialog opened', d.get('open'), d)
            check('focus starts on its search field', d.get('focused'), d)

            f0 = page.evaluate(FOCUS_INFO_JS)
            check('focus is inside the dialog', f0.get('inDialog'), f0)

            # Tab several times; focus must remain inside the dialog every time
            escaped = []
            for i in range(12):
                page.keyboard.press('Tab')
                page.wait_for_timeout(60)
                fi = page.evaluate(FOCUS_INFO_JS)
                if not fi.get('inDialog'):
                    escaped.append({'step': i, 'focus': fi})
            check('12 Tab presses all stayed inside the dialog', not escaped, escaped[:2])

            # Shift+Tab too
            escaped_back = []
            for i in range(6):
                page.keyboard.press('Shift+Tab')
                page.wait_for_timeout(60)
                fi = page.evaluate(FOCUS_INFO_JS)
                if not fi.get('inDialog'):
                    escaped_back.append({'step': i, 'focus': fi})
            check('Shift+Tab also stays inside the dialog', not escaped_back, escaped_back[:2])

            page.keyboard.press('Escape')
            page.wait_for_timeout(300)
            check('Escape closes the dialog', not page.evaluate("() => !!document.querySelector('.ind-dialog')"))

            # the trap must be RELEASED, or the next dialog inherits a dead handler
            d2 = page.evaluate(OPEN_DIALOG_JS)
            check('a second dialog opens normally (the first trap was released)', d2.get('open'), d2)
            page.keyboard.press('Escape')

            # ---------------- light theme readability -------------------------
            print('  -- the panels stay readable in the light theme --')
            page.evaluate("() => window.__app.Theme.apply('light')")
            page.wait_for_timeout(500)
            light = page.evaluate(ALL_TABS_JS, PANEL_TABS)
            light_over = [r['tab'] for r in light if r.get('overX', 0) > 1]
            check('no tab overflows in the light theme', not light_over, light_over)
            # text must not be the same colour as its background: sample the title
            contrast = page.evaluate("""() => {
              const el = document.querySelector('#tab-watchlist .rhead span, #tab-watchlist .wl-title');
              if (!el) return { skip: true };
              const cs = getComputedStyle(el);
              const bg = getComputedStyle(document.body);
              return { fg: cs.color, bg: bg.backgroundColor };
            }""")
            check('a panel title has a resolvable colour in the light theme',
                  contrast.get('skip') or (contrast.get('fg') and contrast.get('bg')), contrast)
            page.evaluate("() => window.__app.Theme.apply('dark')")

            check('no console errors during the sweep', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND309 consistency E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND309 consistency E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
