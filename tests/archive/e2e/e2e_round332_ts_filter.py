#!/usr/bin/env python3
"""R332 — Time & Sales filters, pause, CSV (roadmap P7-01).

WHY THIS SUITE EXISTS
  The unit gate pins the classification and the filter maths. This drives the real
  panel against the live demo feed, because the failures that matter are visible:

    1. the rows are a GRID (one line per tick) — they shipped with no CSS at all and
       stacked five lines per tick, which nobody noticed;
    2. a volume filter hides small ticks and the header says how many remain;
    3. a filter that hides EVERYTHING says so instead of showing a blank "dead" list;
    4. pause stops COLLECTING, not just painting — resuming must not dump a burst;
    5. CSV exports the visible rows.

Run: python tests/archive/e2e/e2e_round332_ts_filter.py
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
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9116')), int(os.environ.get('MT5_WS_PORT', '8966'))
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
            page = browser.new_page(viewport={'width': 1400, 'height': 900})
            errs = []
            page.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
            page.add_init_script("localStorage.clear()")
            page.goto(f'http://127.0.0.1:{PORT_HTTP}/renderer/index.html?ws=127.0.0.1:{PORT_WS}')
            page.wait_for_selector('#login-screen', timeout=15000)
            page.click('#card-demo')
            page.click('#login-connect')
            page.wait_for_selector('#app:not(.hidden)', timeout=30000)
            page.wait_for_function(
                "() => window.__app && window.__app.App.panes.length && window.__app.App.panes[0].bars.length > 300",
                timeout=30000)
            page.evaluate("() => window.__app.RightPanel.showTab('timesales')")
            page.wait_for_timeout(3000)

            # ---------------- 1. THE GRID ----------------
            print('  -- the rows are a real grid, one line per tick --')
            grid = page.evaluate("""() => {
              const rows = [...document.querySelectorAll('#ts-list .ts-row')];
              const cols = document.querySelector('.ts-cols');
              const r = rows[0];
              if (!r) return { error: 'no rows' };
              const cs = getComputedStyle(r);
              const cells = [...r.children];
              return {
                n: rows.length,
                display: cs.display,
                height: Math.round(r.getBoundingClientRect().height),
                cells: cells.length,
                cellX: cells.map((c) => Math.round(c.getBoundingClientRect().left)),
                cellsInline: cells.every((c) => Math.abs(c.getBoundingClientRect().top - r.getBoundingClientRect().top) < 10),
                colsDisplay: cols ? getComputedStyle(cols).display : null,
                colsCells: cols ? cols.children.length : 0,
              };
            }""")
            check('the list has rows', not grid.get('error'), grid)
            check('each row is a GRID (this shipped as `block` and stacked 5 lines)',
                  grid.get('display') == 'grid', grid.get('display'))
            check('a row is ONE line tall', (grid.get('height') or 99) <= 24, grid.get('height'))
            check('the five cells sit on the same line', grid.get('cellsInline') is True, grid)
            check('the cells spread across the width',
                  len(set(grid.get('cellX') or [])) == 5, grid.get('cellX'))
            check('the header is a matching grid with five columns',
                  grid.get('colsDisplay') == 'grid' and grid.get('colsCells') == 5, grid)

            # ---------------- 2. the controls exist ----------------
            print('  -- the filter, pause and CSV controls are present --')
            ctl = page.evaluate("""() => ({
              min: !!document.querySelector('.ts-min-inp'),
              pause: !!document.querySelector('.ts-pause'),
              csv: !!document.querySelector('.ts-csv'),
              sum: !!document.querySelector('.ts-sum'),
              sumText: (document.querySelector('.ts-sum') || {}).textContent || '',
            })""")
            check('a min-volume input exists', ctl.get('min') is True, ctl)
            check('a pause button exists', ctl.get('pause') is True, ctl)
            check('a CSV button exists', ctl.get('csv') is True, ctl)
            check('a summary line exists', ctl.get('sum') is True, ctl)
            check('the summary reports the window', 'ticks' in (ctl.get('sumText') or ''), ctl.get('sumText'))

            # ---------------- 3. the volume filter ----------------
            print('  -- the volume filter narrows the tape --')
            filt = page.evaluate("""async () => {
              const A = window.__app;
              const TS = A.TimeSales;
              const buf = TS.buffer();
              const maxVol = buf.reduce((m, t) => Math.max(m, Number(t.volume) || 0), 0);
              /* how many BUFFER ticks clear the mid threshold — the honest baseline,
                 because the visible list is capped at 80 rows and may already be full */
              const mid = Math.max(1, Math.round(maxVol / 4));
              const qualifying = buf.filter((t) => Number(t.volume) >= mid).length;
              const before = TS.visibleRows().length;
              const beforeBuf = buf.length;
              /* filter above the largest volume SEEN SO FAR -> nothing passes. The
                 live feed keeps appending, so the threshold is taken from the buffer
                 AFTER the filter is applied as well; a baseline read 400ms earlier
                 can be lower than a tick that arrived in between, and then the
                 "nothing passes" filter legitimately passes one row. */
              TS.setMinVol(maxVol + 1);
              await new Promise((r) => setTimeout(r, 400));
              const nowMax = TS.buffer().reduce((m, t) => Math.max(m, Number(t.volume) || 0), 0);
              if (nowMax > maxVol) {
                /* a bigger tick landed: raise the bar above it and re-read */
                TS.setMinVol(nowMax + 1);
                await new Promise((r) => setTimeout(r, 400));
              }
              const emptyRows = document.querySelectorAll('#ts-list .ts-row').length;
              const filtered = !!document.querySelector('.ts-filtered');
              const clear = !!document.querySelector('.ts-filtered button');
              /* a filter that keeps only the big ones. `qualifying` is recomputed
                 AFTER the filter is applied: the live feed keeps appending, so a
                 baseline taken before the filter can be 3 ticks stale and make the
                 counts disagree for a reason that has nothing to do with the code. */
              TS.setMinVol(mid);
              await new Promise((r) => setTimeout(r, 400));
              const after = TS.visibleRows();
              const qualifyNow = TS.buffer().filter((t) => Number(t.volume) >= mid).length;
              const allPass = after.every((t) => Number(t.volume) >= mid);
              TS.setMinVol(0);
              await new Promise((r) => setTimeout(r, 300));
              const restored = TS.visibleRows().length;
              return { before, beforeBuf, maxVol, mid, qualifying: qualifyNow,
                       emptyRows, filtered, clear, afterN: after.length, allPass, restored };
            }""")
            check('the tape has ticks to filter', (filt.get('beforeBuf') or 0) > 5, filt.get('beforeBuf'))
            check('a filter above every tick leaves NO rows', filt.get('emptyRows') == 0, filt.get('emptyRows'))
            check('and says so instead of going blank', filt.get('filtered') is True, filt)
            check('with a way to clear it', filt.get('clear') is True, filt)
            check('a mid filter keeps only ticks at or above it', filt.get('allPass') is True, filt)
            # the visible list cannot be LONGER than the qualifying set; it may be
            # shorter by the ticks that arrived between the two reads, so assert the
            # direction that actually means "the filter is applied"
            check('the visible list holds only qualifying ticks',
                  (filt.get('afterN') or 0) <= (filt.get('qualifying') or 0) + 3,
                  [filt.get('afterN'), filt.get('qualifying')])
            check('clearing the filter restores the tape',
                  (filt.get('restored') or 0) >= (filt.get('before') or 0), filt.get('restored'))

            # ---------------- 4. pause stops COLLECTING ----------------
            print('  -- pause stops collecting, not just painting --')
            paused = page.evaluate("""async () => {
              const A = window.__app;
              const TS = A.TimeSales;
              TS.togglePause();
              await new Promise((r) => setTimeout(r, 150));
              const a = TS.buffer().length;
              await new Promise((r) => setTimeout(r, 1500));
              const b = TS.buffer().length;
              const sumText = (document.querySelector('.ts-sum') || {}).textContent || '';
              const stillPaused = TS.paused();
              TS.togglePause();
              await new Promise((r) => setTimeout(r, 1500));
              const c = TS.buffer().length;
              return { a, b, c, grewWhilePaused: b > a, grewAfter: c > b, sumText, stillPaused };
            }""")
            check('the panel is paused', paused.get('stillPaused') is True, paused)
            check('the buffer does NOT grow while paused', paused.get('grewWhilePaused') is False,
                  [paused.get('a'), paused.get('b')])
            check('resuming collects again', paused.get('grewAfter') is True,
                  [paused.get('b'), paused.get('c')])

            # ---------------- 5. buy/sell colouring ----------------
            print('  -- the tape colours the side --')
            sides = page.evaluate("""() => {
              const A = window.__app;
              const rows = A.TimeSales.visibleRows();
              const kinds = {};
              for (const r of rows) kinds[r.side] = (kinds[r.side] || 0) + 1;
              const buyRow = document.querySelector('#ts-list .ts-buy');
              const sellRow = document.querySelector('#ts-list .ts-sell');
              return { kinds, hasBuy: !!buyRow, hasSell: !!sellRow };
            }""")
            check('the visible rows carry a side', len(sides.get('kinds') or {}) >= 1, sides.get('kinds'))
            # on a live feed at least one of buy/sell must appear, or the colour is dead
            check('at least one row is coloured buy or sell',
                  sides.get('hasBuy') or sides.get('hasSell'), sides)

            # ---------------- 6. CSV ----------------
            print('  -- CSV exports the visible rows --')
            csv = page.evaluate("""async () => {
              const A = window.__app;
              const saved = [];
              const real = window.electronAPI;
              window.electronAPI = Object.assign({}, real || {}, {
                saveTextFile: (text, name) => { saved.push({ text, name }); return Promise.resolve({ ok: true }); },
              });
              const res = A.TimeSales.exportCsv();
              await new Promise((r) => setTimeout(r, 400));
              window.electronAPI = real;
              const s = saved[0] || {};
              return { res, name: s.name, text: s.text || '' };
            }""")
            check('the export ran', bool(csv.get('res')), csv.get('res'))
            check('the file name is a timesales csv',
                  (csv.get('name') or '').startswith('timesales-') and (csv.get('name') or '').endswith('.csv'),
                  csv.get('name'))
            text = csv.get('text') or ''
            check('the CSV has the panel header', 'Time,Bid,Ask,Last,Volume,Side' in text,
                  text[:60])
            check('the CSV has data rows', text.count('\r\n') > 2, text.count('\r\n'))
            check('the CSV starts with a BOM', text[:1] == '\ufeff', repr(text[:1]))

            # ---------------- 7. the classification is real, live ----------------
            print('  -- the classifier works on the feed this app actually has --')
            # THE DEMO FEED PRINTS THE MID PRICE, so NO tick can ever cross the book:
            # a check for "every crossing tick" would never run a single assertion (it
            # silently passed with 0 checked). What the live feed CAN prove is the tick
            # rule — the rule that matters here — while the book rules are pinned in
            # the unit gate against constructed ticks.
            cls = page.evaluate("""() => {
              const A = window.__app;
              const TS = A.TimeSales;
              const buf = TS.buffer();
              let moved = 0, agree = 0, bad = [];
              for (let i = 1; i < buf.length; i++) {
                const t = buf[i], prev = buf[i - 1];
                if (Number(t.price) === Number(prev.price)) continue;
                moved++;
                const side = A.TsFilter.classify(t, prev.price);
                const expected = Number(t.price) > Number(prev.price) ? 'buy' : 'sell';
                if (side === expected) agree++;
                else if (bad.length < 3) bad.push({ price: t.price, prev: prev.price, side, expected });
              }
              const bookBuy = A.TsFilter.classify({ price: 1.2, bid: 1.1, ask: 1.2 }, 1.15);
              const bookSell = A.TsFilter.classify({ price: 1.1, bid: 1.1, ask: 1.2 }, 1.15);
              return { moved, agree, bad, bookBuy, bookSell };
            }""")
            check('the live feed produced price MOVEMENT to classify',
                  (cls.get('moved') or 0) > 0, cls.get('moved'))
            check('the tick rule agrees on every moved tick',
                  cls.get('agree') == cls.get('moved'), cls)
            check('a print at the ask is a buy', cls.get('bookBuy') == 'buy', cls.get('bookBuy'))
            check('a print at the bid is a sell', cls.get('bookSell') == 'sell', cls.get('bookSell'))


            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND332 T&S E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND332 T&S E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
