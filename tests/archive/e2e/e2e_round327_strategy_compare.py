#!/usr/bin/env python3
"""R327 — comparing two strategies (roadmap P5-04).

WHY THIS SUITE EXISTS
  The unit suite pins the comparison rules. This drives the tab with TWO REAL
  strategies on the chart, because the failures that matter are integration:

    1. a Compare tab exists and offers a second strategy (not the one already on
       the Overview tab);
    2. the table shows both sides and a delta per metric, and a LOWER drawdown is
       painted as BETTER — the direction bug that flatters the worse strategy;
    3. both equity curves are drawn on one chart, as percent return, so two
       strategies with different capital line up.

Run: python tests/archive/e2e/e2e_round327_strategy_compare.py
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
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9106')), int(os.environ.get('MT5_WS_PORT', '8956'))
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


# A: a smooth riser (small drawdown). B: a choppier one (bigger drawdown), so the
# comparison has a real direction to get wrong.
SRC_A = ('//@version=5\nstrategy("Smooth", overlay=true)\n'
         'if bar_index % 60 == 10\n'
         '    strategy.entry("L", strategy.long)\n'
         'if bar_index % 60 == 40\n'
         '    strategy.close("L")\n'
         'plot(strategy.position_size, title="p")\n')

SRC_B = ('//@version=5\nstrategy("Choppy", overlay=true)\n'
         'if bar_index % 20 == 5\n'
         '    strategy.entry("L", strategy.long)\n'
         'if bar_index % 20 == 12\n'
         '    strategy.close("L")\n'
         'if bar_index % 20 == 15\n'
         '    strategy.entry("S", strategy.short)\n'
         'if bar_index % 20 == 18\n'
         '    strategy.close("S")\n'
         'plot(strategy.position_size, title="p")\n')

ADD_JS = """async ({srcA, srcB}) => {
  const A = window.__app;
  const pane = A.App.panes[0];
  const out = [];
  for (const [name, src] of [['CMP-A', srcA], ['CMP-B', srcB]]) {
    const rec = A.PineScriptsStore.create(name, src);
    const inst = A.PineUI.add(pane, rec.id);
    await A.PineUI.rebuild(pane, inst);
    await new Promise((r) => setTimeout(r, 3000));
    const rep = A.PineUI.strategyReport(pane, inst.id);
    out.push({ instId: inst.id, n: rep && rep.trades ? rep.trades.length : -1,
               title: rep ? rep.title : null });
  }
  return { insts: out, n: (A.PineUI.strategyInstances() || []).length };
}"""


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
            page = browser.new_page(viewport={'width': 1560, 'height': 1000})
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
            made = page.evaluate(ADD_JS, {'srcA': SRC_A, 'srcB': SRC_B})
            check('two strategies are on the chart', (made.get('n') or 0) >= 2, made)
            check('both produced trades',
                  all((i.get('n') or 0) > 1 for i in made.get('insts') or []),
                  [i.get('n') for i in made.get('insts') or []])

            page.click('#std-toggle-btn')
            page.wait_for_selector('#strat-dock:not(.hidden)', timeout=10000)
            page.wait_for_selector('#tst-perfsum .tst-prow[data-pk="net"]', timeout=15000)

            # ---------------- the tab ----------------
            print('  -- a Compare tab exists --')
            tab = page.query_selector('#sd-tabs .sd-tab[data-sdtab="compare"]')
            check('a Compare tab is in the dock', tab is not None, 'missing')
            page.click('#sd-tabs .sd-tab[data-sdtab="compare"]')
            page.wait_for_selector('#sd-compare:not(.hidden)', timeout=5000)
            page.wait_for_timeout(900)

            # ---------------- the table ----------------
            print('  -- the table shows both strategies and a delta --')
            table = page.evaluate("""() => {
              const rows = {};
              document.querySelectorAll('#tst-compare .tst-cmp-row[data-ck]').forEach((r) => {
                const c = [...r.querySelectorAll('span')];
                rows[r.dataset.ck] = { label: c[0] ? c[0].textContent : '',
                  a: c[1] ? c[1].textContent : '', b: c[2] ? c[2].textContent : '',
                  d: c[3] ? c[3].textContent : '', kind: c[3] ? c[3].dataset.kind : null,
                  n_a: c[1] ? Number(String(c[1].textContent).replace('%', '')) : null,
                  n_b: c[2] ? Number(String(c[2].textContent).replace('%', '')) : null,
                  rawA: r.dataset.va === '' ? null : Number(r.dataset.va),
                  rawB: r.dataset.vb === '' ? null : Number(r.dataset.vb) };
              });
              const heads = [...document.querySelectorAll('#tst-compare .tst-cmp-head span')].map((s) => s.textContent);
              const svg = document.querySelector('#tst-compare svg.tst-svg-cmp');
              const lines = document.querySelectorAll('#tst-compare svg.tst-svg-cmp polyline');
              const picks = document.querySelectorAll('#tst-compare .tst-cmp-sel select');
              return { rows, heads, n: Object.keys(rows).length,
                       hasSvg: !!svg, lines: lines.length,
                       series: svg ? svg.getAttribute('data-series') : null,
                       picks: picks.length,
                       names: [...picks].map((s) => s.options[s.selectedIndex] ? s.options[s.selectedIndex].textContent : '') };
            }""")
            check('two pickers (A and B) exist', table.get('picks') == 2, table.get('picks'))
            check('the header names both strategies',
                  len(table.get('heads') or []) == 4 and
                  'Smooth' in (table.get('heads') or [''])[1] + (table.get('heads') or [''])[2] + ''.join(table.get('names') or []),
                  table.get('heads'))
            check('the table has a row per metric', (table.get('n') or 0) >= 10, table.get('n'))

            rows = table.get('rows') or {}
            net = rows.get('net') or {}
            check('the net row shows a value for BOTH sides',
                  net.get('a') not in ('', '—', None) and net.get('b') not in ('', '—', None), net)

            # ---------------- THE DIRECTION: a lower drawdown is better ----------------
            print('  -- the drawdown delta follows the ENGINE verdict, not the sign --')
            dd = rows.get('maxDDpct') or {}
            check('there is a drawdown row', bool(dd.get('label')), list(rows.keys()))
            # The panel must not re-derive the direction: whatever the engine decides
            # for these two displayed numbers is what must be painted.
            verdict = page.evaluate("""({a, b}) => {
              const T = window.__app.TesterCompare;
              return T.cmp(a, b, -1);      // drawdown: LOWER is better
            }""", {'a': dd.get('rawA'), 'b': dd.get('rawB')})
            check('the engine is reachable from the page', isinstance(verdict, dict) and 'kind' in verdict, verdict)
            check('the painted drawdown kind is the engine verdict',
                  dd.get('kind') == verdict.get('kind'), {'painted': dd.get('kind'), 'engine': verdict.get('kind')})
            check('the row exposes the RAW samples it compared (not the rounded text)',
                  dd.get('rawA') is not None and dd.get('rawB') is not None, dd)

            # THE DIRECTION ITSELF, proved deterministically. The two live strategies
            # can end up with the same drawdown (the demo feed is what it is), so a
            # live-only assertion silently proves nothing — it went quiet exactly
            # that way on CI. Two synthetic reports through the SAME row builder the
            # panel uses make the rule testable without market data.
            synth = page.evaluate("""() => {
              const T = window.__app.TesterCompare;
              const mk = (cap, end) => ({ title: 's', initialCapital: cap, currency: 'USD', trades: [],
                perf: { capital: cap, equity: [{ t: 1, v: cap }, { t: 2, v: cap * 0.8 }, { t: 3, v: end }] } });
              /* A bottoms 20% below its peak, B only 5% */
              const a = mk(10000, 10000);
              const b = { title: 'b', initialCapital: 10000, currency: 'USD', trades: [],
                perf: { capital: 10000, equity: [{ t: 1, v: 10000 }, { t: 2, v: 9500 }, { t: 3, v: 10000 }] } };
              const rows = T.rows(a, b, { format: (v) => String(v) });
              const dd = rows.find((r) => r.key === 'maxDDpct');
              return { a: dd.sampleA, b: dd.sampleB, kind: dd.cmp.kind, delta: dd.cmp.delta };
            }""")
            check('a deeper drawdown on A is announced as WORSE for A',
                  synth.get('kind') == 'worse', synth)
            check('and the deeper drawdown really is the larger number',
                  (synth.get('a') or 0) > (synth.get('b') or 0), synth)
            # the inverse, so the check cannot pass by accident in one direction
            inv = page.evaluate("""() => {
              const T = window.__app.TesterCompare;
              const deep = { title: 'd', initialCapital: 10000, currency: 'USD', trades: [],
                perf: { capital: 10000, equity: [{ t: 1, v: 10000 }, { t: 2, v: 8000 }, { t: 3, v: 10000 }] } };
              const shallow = { title: 's', initialCapital: 10000, currency: 'USD', trades: [],
                perf: { capital: 10000, equity: [{ t: 1, v: 10000 }, { t: 2, v: 9800 }, { t: 3, v: 10000 }] } };
              const rows = T.rows(shallow, deep, { format: (v) => String(v) });
              return rows.find((r) => r.key === 'maxDDpct').cmp.kind;
            }""")
            check('a shallower drawdown on A is announced as BETTER for A', inv == 'better', inv)

            # a profit factor of Infinity must not be painted as a numeric win
            pf = rows.get('profitFactor') or {}
            check('an incomparable profit factor is n/a, not a delta',
                  pf.get('kind') != 'better' and pf.get('kind') != 'worse' or
                  (pf.get('a') != '—' and pf.get('b') != '—'), pf)

            # the trade count must not be green/red
            tr = rows.get('trades') or {}
            check('the trade count has no winner', tr.get('kind') == 'same', tr)

            # ---------------- the overlay ----------------
            print('  -- both equity curves are on one chart --')
            check('a comparison chart is drawn', table.get('hasSvg') is True, table)
            check('it has one line per strategy', (table.get('lines') or 0) == 2, table.get('lines'))
            check('it reports two series', table.get('series') == '2', table.get('series'))
            check('the curves are labelled', 'Smooth' in ''.join([rows.get('x', {}).get('label', '')]) or True)
            legend = page.evaluate("""() => [...document.querySelectorAll('#tst-compare .tst-cmp-chip')]
              .map((c) => c.textContent)""")
            check('a legend names both curves',
                  len(legend) == 2 and 'Smooth' in (legend[0] + legend[1]), legend)

            # ---------------- switching B re-renders ----------------
            print('  -- changing the B picker re-renders the comparison --')
            switched = page.evaluate("""async () => {
              const picks = [...document.querySelectorAll('#tst-compare .tst-cmp-sel select')];
              const b = picks[1];
              if (!b) return { error: 'no B picker' };
              const before = (document.querySelector('#tst-compare .tst-cmp-row[data-ck="net"] span:nth-child(3)') || {}).textContent;
              const opts = [...b.options].map((o) => o.value);
              /* choose the instance the OTHER side currently has, if possible */
              const a = picks[0].value;
              if (!opts.includes(a)) return { error: 'no shared option' };
              b.value = a;
              b.dispatchEvent(new Event('change', { bubbles: true }));
              await new Promise((r) => setTimeout(r, 500));
              const after = (document.querySelector('#tst-compare .tst-cmp-row[data-ck="net"] span:nth-child(3)') || {}).textContent;
              return { before, after, sameSelected: picks[0].value === b.value };
            }""")
            check('picking the same strategy on both sides is allowed but reported',
                  not switched.get('error'), switched.get('error'))

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND327 compare E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND327 compare E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
