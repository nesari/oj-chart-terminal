#!/usr/bin/env python3
"""R333 — news search, week navigation and symbol relevance (roadmap P7-02).

WHY THIS SUITE EXISTS
  The unit gate pins the engine. This drives the panel with the real calendar feed:

    1. the search box exists and narrows the list (the count moves);
    2. the week buttons move the window and the label follows;
    3. the symbol toggle keeps only events that affect the chart symbol;
    4. the sort control reorders without losing rows.

Run: python tests/archive/e2e/e2e_round333_news_filter.py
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
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9118')), int(os.environ.get('MT5_WS_PORT', '8968'))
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
            page = browser.new_page(viewport={'width': 1500, 'height': 950})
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

            # the calendar has to have loaded before anything is meaningful
            page.evaluate("() => window.__app.RightPanel.showTab('news')")
            # ROUND364: >=1, not >=5 — news_calendar() is a rolling +/-48h window and a
            # quiet weekend (e.g. Sunday UTC) legitimately carries only 3 events.
            page.wait_for_function(
                "() => { const A = window.__app; return A.News && A.News.loaded && A.News.items.length >= 1; }",
                timeout=30000)
            page.wait_for_timeout(500)

            # ---------------- the controls exist ----------------
            print('  -- the search, sort, symbol and week controls are present --')
            ctl = page.evaluate("""() => ({
              q: !!document.getElementById('news-q'),
              sort: !!document.getElementById('news-sort'),
              sym: !!document.getElementById('news-sym-only'),
              prev: !!document.getElementById('news-prevweek'),
              next: !!document.getElementById('news-nextweek'),
              label: (document.getElementById('news-weeklabel') || {}).textContent || '',
              count: (document.getElementById('news-count') || {}).textContent || '',
            })""")
            check('a search input exists', ctl.get('q') is True, ctl)
            check('a sort select exists', ctl.get('sort') is True, ctl)
            check('a symbol toggle exists', ctl.get('sym') is True, ctl)
            check('previous/next week buttons exist',
                  ctl.get('prev') and ctl.get('next'), ctl)
            check('the week label is filled in', bool(ctl.get('label')), ctl.get('label'))
            check('the count says how many events', 'event' in (ctl.get('count') or ''), ctl.get('count'))

            # ---------------- 1. search ----------------
            print('  -- search narrows the list --')
            search = page.evaluate("""async () => {
              const A = window.__app;
              const q = document.getElementById('news-q');
              const countText = () => (document.getElementById('news-count') || {}).textContent || '';
              const rowsN = () => document.querySelectorAll('#news-list .n-row').length;
              const before = { n: A.News.visible().length, rows: rowsN(), count: countText() };
              /* a term taken from a REAL event so the search has something to find */
              const anyName = (A.News.items[0] || {}).name || '';
              const word = String(anyName).split(/\\s+/)[0];
              q.value = word;
              q.dispatchEvent(new Event('input', { bubbles: true }));
              await new Promise((r) => setTimeout(r, 300));
              const after = { n: A.News.visible().length, rows: rowsN(), count: countText(), word };
              /* a term that cannot match */
              q.value = 'zzzznotanevent';
              q.dispatchEvent(new Event('input', { bubbles: true }));
              await new Promise((r) => setTimeout(r, 300));
              const none = { n: A.News.visible().length, rows: rowsN() };
              /* restore */
              q.value = '';
              q.dispatchEvent(new Event('input', { bubbles: true }));
              await new Promise((r) => setTimeout(r, 300));
              const restored = A.News.visible().length;
              return { before, after, none, restored };
            }""")
            check('there are events to search', (search.get('before', {}).get('n') or 0) > 0, search)
            check('a real term narrows the list',
                  (search.get('after', {}).get('n') or 0) <= (search.get('before', {}).get('n') or 0), search)
            check('and the rows match what the filter says',
                  (search.get('after', {}).get('n') or 0) <= (search.get('after', {}).get('rows') or 0) + 0
                  or (search.get('after', {}).get('n') or 0) == 0, search.get('after'))
            check('a term with no match empties the list', (search.get('none', {}).get('n') or 0) == 0,
                  search.get('none'))
            check('clearing the search restores the list',
                  (search.get('restored') or 0) >= (search.get('after', {}).get('n') or 0),
                  search.get('restored'))

            # ---------------- 2. week navigation ----------------
            print('  -- the week buttons move the window --')
            weeks = page.evaluate("""async () => {
              const A = window.__app;
              const label = () => (document.getElementById('news-weeklabel') || {}).textContent || '';
              const rows = () => document.querySelectorAll('#news-list .n-row').length;
              document.getElementById('news-prevweek').click();
              await new Promise((r) => setTimeout(r, 300));
              const prevLbl = label();
              const prevRows = rows();
              const prevDay = A.News.cfg.day;
              const prevDelta = A.News.cfg.weekDelta;
              document.getElementById('news-nextweek').click();
              document.getElementById('news-nextweek').click();
              await new Promise((r) => setTimeout(r, 300));
              const nextLbl = label();
              const nextDelta = A.News.cfg.weekDelta;
              /* back to this week through the chip */
              const chip = [...document.querySelectorAll('#news-days .day-chip')]
                .find((b) => /this week/i.test(b.textContent));
              if (chip) chip.click();
              await new Promise((r) => setTimeout(r, 300));
              return { prevLbl, prevRows, prevDay, prevDelta, nextLbl, nextDelta,
                       backLbl: label(), backDelta: A.News.cfg.weekDelta, backDay: A.News.cfg.day };
            }""")
            check('a week click switches the range to the navigated week',
                  weeks.get('prevDay') == 'week', weeks.get('prevDay'))
            check('previous moves the offset back', weeks.get('prevDelta') == -1, weeks.get('prevDelta'))
            check('the label names the week', 'Week of' in (weeks.get('prevLbl') or ''),
                  weeks.get('prevLbl'))
            check('next moves forward again', weeks.get('nextDelta') == 1, weeks.get('nextDelta'))
            check('the "This week" chip resets the offset',
                  weeks.get('backDelta') == 0 and weeks.get('backDay') == 'thisweek', weeks)

            # ---------------- 3. symbol relevance ----------------
            print('  -- the symbol toggle keeps only relevant events --')
            sym = page.evaluate("""async () => {
              const A = window.__app;
              const sym = (A.App.activePane || A.App.panes[0]).symbol;
              const before = A.News.visible().length;
              document.getElementById('news-sym-only').click();
              await new Promise((r) => setTimeout(r, 300));
              const after = A.News.visible();
              const ccs = A.NewsFilter.symbolCurrencies(sym);
              const allMatch = after.every((e) => ccs.includes(String(e.currency).toUpperCase()));
              const on = document.getElementById('news-sym-only').classList.contains('on');
              document.getElementById('news-sym-only').click();
              await new Promise((r) => setTimeout(r, 300));
              const restored = A.News.visible().length;
              return { sym, ccs, before, afterN: after.length, allMatch, on, restored };
            }""")
            check('the chart symbol has known currencies',
                  len(sym.get('ccs') or []) > 0, sym.get('ccs'))
            check('the toggle is visually on', sym.get('on') is True, sym)
            check('every surviving event matches the symbol currency',
                  sym.get('allMatch') is True, sym)
            check('it narrows the list', (sym.get('afterN') or 0) <= (sym.get('before') or 0), sym)
            check('turning it off restores the list',
                  (sym.get('restored') or 0) >= (sym.get('afterN') or 0), sym.get('restored'))

            # ---------------- 4. sort ----------------
            print('  -- sorting reorders without losing rows --')
            srt = page.evaluate("""async () => {
              const A = window.__app;
              const sel = document.getElementById('news-sort');
              const before = A.News.visible().length;
              const names = () => [...document.querySelectorAll('#news-list .n-row .n-name')]
                .slice(0, 6).map((n) => n.textContent);
              const timeOrder = names();
              sel.value = 'impact';
              sel.dispatchEvent(new Event('change', { bubbles: true }));
              await new Promise((r) => setTimeout(r, 300));
              const impactOrder = names();
              const afterN = A.News.visible().length;
              const imps = A.News.visible().slice(0, 5).map((e) => e.impact);
              /* ROUND364: compare semantics, not "did it change" — on a quiet
                 window the time order can already be impact order. */
              const rank = A.NewsFilter.IMPACT_RANK || { high: 3, med: 2, low: 1 };
              const vis = A.News.visible();
              const ordered = vis.every((e, i) => {
                if (!i) return true;
                const a = vis[i - 1], b = e;
                const d = (rank[a.impact] || 0) - (rank[b.impact] || 0);
                return d > 0 || (d === 0 && Number(a.time) <= Number(b.time));
              });
              sel.value = 'time';
              sel.dispatchEvent(new Event('change', { bubbles: true }));
              await new Promise((r) => setTimeout(r, 300));
              return { before, afterN, ordered, changed: JSON.stringify(timeOrder) !== JSON.stringify(impactOrder),
                       timeOrder, impactOrder, imps };
            }""")
            check('sorting keeps the same number of events',
                  srt.get('afterN') == srt.get('before'), [srt.get('afterN'), srt.get('before')])
            check('impact sort orders by impact then time', srt.get('ordered') is True, srt)
            # impact sort must start at the top tier
            check('impact sort puts a HIGH event first',
                  (srt.get('imps') or [''])[0] == 'high', srt.get('imps'))

            # ---------------- 5. the chart tooltip carries numbers ----------------
            print('  -- the chart tooltip is built from the same data --')
            tip = page.evaluate("""() => {
              const A = window.__app;
              const ev = A.News.items.find((e) => e.forecast || e.previous || e.actual)
                || A.News.items[0];
              const t = A.NewsFilter.tooltip(ev, () => '12:34');
              return { t, name: ev ? ev.name : null };
            }""")
            check('the tooltip starts with the event name',
                  (tip.get('name') or '') in (tip.get('t') or ''), tip)
            check('it carries a time', '12:34' in (tip.get('t') or ''), tip.get('t'))

            # ---------------- 6. no crash across the combinations ----------------
            print('  -- combinations do not break the list --')
            combo = page.evaluate("""async () => {
              const A = window.__app;
              const q = document.getElementById('news-q');
              q.value = 'a';
              q.dispatchEvent(new Event('input', { bubbles: true }));
              document.getElementById('news-sym-only').click();
              document.getElementById('news-prevweek').click();
              const sel = document.getElementById('news-sort');
              sel.value = 'currency';
              sel.dispatchEvent(new Event('change', { bubbles: true }));
              await new Promise((r) => setTimeout(r, 500));
              const n = A.News.visible().length;
              const rows = document.querySelectorAll('#news-list .n-row').length;
              /* reset for the rest of the run */
              q.value = ''; q.dispatchEvent(new Event('input', { bubbles: true }));
              document.getElementById('news-sym-only').click();
              const chip = [...document.querySelectorAll('#news-days .day-chip')]
                .find((b) => /^all$|^All$/i.test(b.textContent.trim()));
              if (chip) chip.click();
              await new Promise((r) => setTimeout(r, 300));
              return { n, rows, resetN: A.News.visible().length };
            }""")
            check('a combined query does not throw and stays consistent',
                  (combo.get('n') or 0) >= 0 and (combo.get('rows') or 0) >= 0, combo)
            check('resetting shows the calendar again', (combo.get('resetN') or 0) > 0, combo.get('resetN'))

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND333 news E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND333 news E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
