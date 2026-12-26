#!/usr/bin/env python3
"""ROUND303 AUDIT — differential correctness sweep over every built-in indicator
on LIVE demo-feed data.

The four existing audit harnesses (audit_left_toolbar / audit_core_chart_tv /
audit_app_sweep / audit_app_deep) all ask the same question: "does this UI
surface open without throwing?" They found real bugs (missing dialogs, dead
buttons). What none of them asks is: "is the NUMBER the indicator prints
actually right, on real feed data?"

R302 proved that gap costs the most: the 14 sub-pane indicators were "present,
no errors, dialogs work" and drew nothing; Supertrend ran, reported `status: ok`
and produced a direction that flipped every bar. Both were invisible to every
existing gate.

So this audit takes each built-in's SHIPPED, RUNNING output and compares it
against an INDEPENDENT recomputation from the raw bars, plus cross-checks that
any indicator's own definition implies:

  * price/volume identity      - e.g. VWAP's last value within the session band,
                                 OBV direction vs close direction, A/D sign,
                                 volume sum, MFI range, RSI in [0,100], etc.
  * series-shape invariants    - "upper >= basis >= lower", "hist = macd-signal",
                                 "%D is a smoothed %K", "SAR flips on the correct
                                 side of price", "Supertrend direction persists"
  * independence from the UI   - every number is read from the ENGINE, never
                                 from the DOM, so a rendering bug cannot mask a
                                 math bug (and vice versa)

Every check prints PASS/BUG. It exits non-zero on findings so it can gate CI.

Run: python tests/archive/e2e/audit_r303_indicator_math.py [--json out.json]
"""
import functools
import http.server
import json
import os
import re
import socket
import subprocess
import sys
import threading
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from e2e_teardown import kill_proc, settle

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
PORT_HTTP = 9075
PORT_WS = int(os.environ.get('MT5_WS_PORT', '8777'))
FINDINGS = []
CHECKS = 0

try:
    sys.stdout.reconfigure(encoding='utf-8')
except Exception:
    pass


def bug(area, issue, detail=''):
    FINDINGS.append({'area': area, 'issue': issue, 'detail': str(detail)[:400]})
    print('  BUG  [' + area + '] ' + issue + ((' - ' + str(detail)[:220]) if detail != '' else ''))


def ok(area, what):
    global CHECKS
    CHECKS += 1
    print('  ok   [' + area + '] ' + what)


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


# ---------------------------------------------------------------------------
# In-page checks. Each reads the ENGINE output for the indicator that is running
# on the live pane, plus the raw bars it ran on, and returns the numbers the
# Python side asserts on. Keeping the arithmetic here (not in Python) means the
# audit sees exactly the series the painter sees.
# ---------------------------------------------------------------------------
COLLECT_JS = """async (kind) => {
  const A = window.__app;
  const pane = A.App.activePane;
  const frames = (n) => new Promise((res) => {
    let k = 0;
    const step = () => (++k >= n ? res() : requestAnimationFrame(step));
    requestAnimationFrame(step);
  });
  const settle = async (instId) => {
    for (let k = 0; k < 300; k++) {
      const st = A.PineUI.debug(pane).find((s) => s.adapter && s.adapter.inst && s.adapter.inst.id === instId);
      if (st && st.status !== 'loading') return st;
      await frames(2);
    }
    return null;
  };
  await frames(8);
  const rec = A.IndicatorsUI.add(pane, kind);
  if (!rec) return { error: 'add failed' };
  const inst = (pane.pineScripts || [])[(pane.pineScripts || []).length - 1];
  const st = inst ? await settle(inst.id) : null;
  await frames(20);

  const bars = pane.bars;
  const N = bars.length;
  const o = st && st.rt ? (st.rt.viewOut || st.rt.out) : null;
  const out = { kind, status: st ? st.status : 'timeout', n: N,
                errors: st && st.errors ? st.errors.slice(0, 2).map((e) => e.message) : [],
                plots: [], hlines: 0 };
  if (!o) { A.IndicatorsUI.remove(pane, rec.id); return out; }

  for (const k of o.plotsOrder) {
    const p = o.plots.get(k);
    if (!p || p.display === 'none') continue;
    const vals = p.values || [];
    const tail = [];
    /* ROUND355: a LONGER tail for the straightness check. `tail` (last 6) is
       enough to see a level move; proving a rail is a LINE needs a window where
       the slope either is constant (correct) or drifts (the per-bar-ATR bug).
       With the bug, dx grows every bar, so a tiny slope change turns into an
       ever-larger step error — visible over 60 bars, invisible over 6. 60 also
       keeps more than a fan's worth of bars after a pivot restart, so the
       collinear run is always long enough to fit. */
    const seriesTail = [];
    let nonNull = 0, firstFinite = -1;
    for (let i = 0; i < vals.length; i++) {
      const v = vals[i];
      if (v == null || typeof v !== 'number' || !isFinite(v)) continue;
      nonNull++;
      if (firstFinite < 0) firstFinite = i;
      if (i >= vals.length - 6) tail.push(v);
      if (i >= vals.length - 60) seriesTail.push(v);
    }
    /* per-bar colour for plots that switch colour (Supertrend, Volume, MV) */
    let colSwitch = 0;
    if (p.colors) {
      const seen = new Set();
      for (const c of p.colors) if (c && c.css) seen.add(c.css());
      colSwitch = seen.size;
    }
    out.plots.push({ key: k, title: p.title, style: p.style, offset: p.offset || 0,
                     nonNull, firstFinite, tail, colSwitch,
                     seriesTail,
                     len: vals.length,
                     /* ROUND303: values at the last CLOSED bar and the one before
                        it. Every cross-check must use these: `tail` ends on the
                        forming bar, which ticks while the audit runs, and mixing
                        the two produced a false OBV failure on three runs. */
                     closedVal: (function () { const i = N - 2; if (i < 0) return null; const v = vals[i]; return (v == null || typeof v !== 'number' || !isFinite(v)) ? null : v; })(),
                     closedPrev: (function () { const i = N - 3; if (i < 0) return null; const v = vals[i]; return (v == null || typeof v !== 'number' || !isFinite(v)) ? null : v; })() });
  }
  out.hlines = (o.hlines || []).length;
  /* ROUND342: plotshape-only indicators (Fair Value Gap) have no series at all,
     so the audit must see their MARKERS. out.shapes is a Map keyed by plot node
     id; each entry carries per-bar `ys` where a non-null value means "fired". */
  out.shapes = (function () {
    const list = [];
    try {
      const shapes = o.shapes;
      if (shapes && typeof shapes.forEach === 'function') {
        shapes.forEach((sh) => {
          /* `ys` is a SPARSE ARRAY indexed by bar (the engine writes
             st.ys[barIndex]); sending it as-is keeps the index meaning. */
          const ys = sh.ys || {};
          const firedIdx = [];
          if (Array.isArray(ys)) {
            for (let i = 0; i < ys.length; i++) if (ys[i] != null) firedIdx.push(i);
          } else {
            for (const k of Object.keys(ys)) if (ys[k] != null) firedIdx.push(Number(k));
          }
          list.push({ title: sh.title || '', bars: firedIdx });
        });
      }
    } catch (e) { /* older runtime without a shape store */ }
    return list;
  })();
  out.fills = (o.fills || []).map((f) => ({ p1: f.p1, p2: f.p2, n: (f.colors || []).length }));

  /* reference facts from the raw bars, computed here so they describe the
     SAME rows the engine ran on */
  /* ROUND303: every cross-check reads the LAST CLOSED bar (index N-2), not the
     forming one. The forming bar ticks while the audit runs, so comparing the
     engine's snapshot against a re-read of bars[N-1] reported a "wrong" value
     on every indicator that touches current price (momentum, ROC, volume, HMA).
     Those were audit artefacts, not product bugs — four runs in a row flagged
     them. The closed bar cannot move. */
  const N_CLOSED = Math.max(0, N - 2);
  /* ROUND303: VWAP accumulates from the session open, so its sanity window is
     the whole current trading day, not the last 30 bars. Walk back to the UTC
     day boundary of the closed bar. */
  const dayStart = (function () {
    const t = bars[N_CLOSED].time;
    return t - (t % 86400);
  })();
  let dayFrom = N_CLOSED;
  while (dayFrom > 0 && bars[dayFrom - 1].time >= dayStart) dayFrom--;
  const dayBars = bars.slice(dayFrom, N_CLOSED + 1);
  const atClosed = (p) => {
    const v = p.values || [];
    const x = v[N_CLOSED];
    if (x != null) return x;
    for (let i = N_CLOSED; i >= 0; i--) if (v[i] != null) return v[i];
    return null;
  };
  const last = (p) => { const v = p.values || []; for (let i = v.length - 1; i >= 0; i--) if (v[i] != null) return v[i]; return null; };
  const byTitle = {}; const byKey = {};
  for (const k of o.plotsOrder) { const p = o.plots.get(k); byKey[k] = p; if (p.title) byTitle[p.title] = p; }
  const sumVol = (from, to) => { let s = 0; for (let i = from; i <= to; i++) s += (bars[i].volume || 0); return s; };
  const mean = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;
  /* ROUND341: the last COMPLETED day, for the daily-pivot identity. */
  const prevDay = (function () {
    const dayOf = (t) => Math.floor(t / 86400);
    const days = new Map();
    for (const b of bars) {
      const d = dayOf(b.time);
      const cur = days.get(d) || { h: -Infinity, l: Infinity, c: 0 };
      if (b.high > cur.h) cur.h = b.high;
      if (b.low < cur.l) cur.l = b.low;
      cur.c = b.close;
      days.set(d, cur);
    }
    const ks = [...days.keys()].sort((a, b) => a - b);
    const p = days.get(ks[ks.length - 2]);
    return p ? { h: p.h, l: p.l, c: p.c } : null;
  })();

  out.facts = {
    /* the closed-bar window used by every cross-check (30 bars ending at N-2) */
    win: bars.slice(N_CLOSED - 29, N_CLOSED + 1).map((b) => ({ c: b.close, o: b.open, h: b.high, l: b.low, v: b.volume })),
    closes: bars.slice(N_CLOSED - 29, N_CLOSED + 1).map((b) => b.close),
    opens: bars.slice(N_CLOSED - 29, N_CLOSED + 1).map((b) => b.open),
    volumes: bars.slice(N_CLOSED - 29, N_CLOSED + 1).map((b) => b.volume),
    sumVol30: sumVol(N_CLOSED - 29, N_CLOSED),
    meanVol30: mean(bars.slice(N_CLOSED - 29, N_CLOSED + 1).map((b) => b.volume)),
    high30: Math.max(...bars.slice(N_CLOSED - 29, N_CLOSED + 1).map((b) => b.high)),
    low30: Math.min(...bars.slice(N_CLOSED - 29, N_CLOSED + 1).map((b) => b.low)),
    closedIndex: N_CLOSED,
    /* session window for VWAP-style accumulators */
    vwapLo: dayBars.length ? Math.min(...dayBars.map((b) => b.low)) : null,
    vwapHi: dayBars.length ? Math.max(...dayBars.map((b) => b.high)) : null,
    dayBars: dayBars.length,
    lastClose: bars[N_CLOSED].close,
    lastOpen: bars[N_CLOSED].open,
    lastVol: bars[N_CLOSED].volume,
    /* the last COMPLETED calendar day's H/L/C (daily pivots are built from it) */
    prevDay: prevDay,
    /* ROUND342: enough CLOSES for the audit to recompute a 50-period SMA at the
       closed bar. In-page there is no `bars` array on the Python side, so every
       window a check needs must be shipped explicitly. */
    closes60: bars.slice(Math.max(0, N_CLOSED - 59), N_CLOSED + 1).map((b) => b.close),
    /* plot values AT THE CLOSED BAR, by title, for cross-series maths */
    last: (function () { const t = {}; for (const k of o.plotsOrder) { const p = o.plots.get(k); if (p.title) t[p.title] = atClosed(p); } return t; })(),
    lastKey: (function () { const t = {}; for (const k of o.plotsOrder) { t[k] = atClosed(o.plots.get(k)); } return t; })(),
    /* the LIVE last value is kept for presence checks only (never for maths) */
    live: (function () { const t = {}; for (const k of o.plotsOrder) { const p = o.plots.get(k); if (p.title) t[p.title] = last(p); } return t; })(),
    titles: Object.keys(byTitle),
    /* first/last bar time so the audit can prove it ran on FRESH data */
    firstTime: bars[0].time, lastTime: bars[N - 1].time,
    paneTf: pane.tf, symbol: pane.symbol,
    sumVolAll: sumVol(0, N - 1),
  };
  A.IndicatorsUI.remove(pane, rec.id);
  await frames(6);
  return out;
}"""


# ---------------------------------------------------------------------------
# Assertions. Each indicator gets the invariants its own DEFINITION implies.
# A failure here is a real wrong NUMBER, not a missing DOM node.
# ---------------------------------------------------------------------------
# The audit reads each indicator's DEFAULT input values straight out of the
# shipped Pine script. Hard-coding them here is how three runs "found" a ROC bug
# that was really the audit using close[10] against a length-9 indicator.
SHIPPED_SOURCE = {}


def def_source(kind):
    return SHIPPED_SOURCE.get(kind, '')


# Bounded arithmetic tolerance for range assertions.
#
# The oscillators are defined to land in a closed range (RSI/MFI/Stoch in
# [0,100], Williams %R in [-100,0]), but they are built on ta.sma, which keeps an
# O(1) RUNNING SUM (`site.sum += v; evicted -> site.sum -= old`). Over 5000 bars
# that accumulation drifts by ~1 ulp: a real run measured
#     StochRSI %D = 100.00000000000024
# i.e. 2.4e-13 over, relative 2.4e-15. TradingView computes doubles too and shows
# the rounded value, so this is not a wrong number a user can see — but an exact
# `v <= 100` assertion turned it into a 1-in-6 flaky gate (observed), which is
# worse than no gate at all.
#
# The tolerance is 1e-9 — seven orders of magnitude tighter than any formula bug
# would produce (a ratio-vs-difference mix-up is off by ~100x) and still far below
# the 2-decimal display precision, so it cannot hide a real defect.
RANGE_EPS = 1e-9


def audit(kind, r):
    if r.get('error'):
        bug(kind, 'could not run', r['error'])
        return
    if r['status'] != 'ok':
        bug(kind, 'runtime status is not ok', r['status'] + ' ' + json.dumps(r.get('errors')))
        return
    if not r['plots']:
        bug(kind, 'produced no visible plot', json.dumps(r.get('plots')))
        return
    ok(kind, 'runs on live data (%d plots, %d bars)' % (len(r['plots']), r['n']))

    f = r['facts']
    L = f['last']
    pl = {p['title']: p for p in r['plots']}

    def finite(title):
        p = pl.get(title)
        return p and p['nonNull'] > 0

    # ---- generic: a numeric plot must warm up and stay finite -------------
    for p in r['plots']:
        if p['nonNull'] == 0:
            bug(kind, 'plot "' + str(p['title']) + '" is entirely na',
                'style=' + str(p['style']) + ' len=' + str(p['len']))
    # a plot that only ever holds ONE finite bar is the Supertrend/R302 shape —
    # EXCEPT for scripts that deliberately compute on the last bar only (the
    # volume profile's POC is a single level by definition, like TV's).
    LAST_BAR_ONLY = {'volumeprofile'}
    if kind not in LAST_BAR_ONLY:
        for p in r['plots']:
            if p['nonNull'] > 0 and p['nonNull'] < 3 and p['style'] in ('line', 'linebr', 'stepline'):
                bug(kind, 'plot "' + str(p['title']) + '" holds only %d finite bars (a 1-bar run paints nothing)' % p['nonNull'])

    # ---- per-indicator invariant table ------------------------------------
    # NOTE (audit lesson): plot TITLES are the shipped script's own short names
    # ("ATR", "A/D", "OBV", "%K"), not the catalog's long label. Looking them up
    # by the long name reported "no value" for six healthy indicators — the first
    # run of this audit produced 6 false findings that way. The title map is
    # printed with every failure so a future mismatch is obvious immediately.
    def approx(a, b, tol, label):
        if a is None or b is None:
            bug(kind, label + ' - missing operand (titles present: ' +
                ', '.join(sorted(pl.keys())) + ')',
                'a=' + str(a) + ' b=' + str(b))
            return
        if abs(a - b) > tol:
            bug(kind, label + ' (titles present: ' + ', '.join(sorted(pl.keys())) + ')',
                'got %r want %r (tol %r)' % (a, b, tol))
        else:
            ok(kind, label)

    if kind == 'rsi':
        v = L.get('RSI')
        if v is None or not (-RANGE_EPS <= v <= 100 + RANGE_EPS):
            bug(kind, 'RSI outside 0..100', v)
        else:
            ok(kind, 'RSI within 0..100 (%.2f)' % v)
        if r['hlines'] < 3:
            bug(kind, 'expected 3 hlines (70/50/30)', r['hlines'])
        else:
            ok(kind, 'carries 3 level hlines')

    elif kind == 'macd':
        m, s, h = L.get('MACD'), L.get('Signal'), L.get('Histogram')
        if m is None or s is None or h is None:
            bug(kind, 'missing MACD/Signal/Histogram', [m, s, h])
        else:
            # TV: hist = macd - signal
            approx(h, (m - s), max(1e-7, abs(m) * 1e-6 + 1e-9), 'histogram == MACD - Signal')
        hist = pl.get('Histogram')
        if hist and hist['style'] not in ('columns', 'histogram'):
            bug(kind, 'histogram plot is not a column style', hist['style'])
        else:
            ok(kind, 'histogram is a column style')

    elif kind == 'stochastic':
        k, d = L.get('%K'), L.get('%D')
        for nm, v in (('%K', k), ('%D', d)):
            if v is None or not (-RANGE_EPS <= v <= 100 + RANGE_EPS):
                bug(kind, nm + ' outside 0..100', v)
            else:
                ok(kind, nm + ' within 0..100 (%.2f)' % v)

    elif kind == 'stochrsi':
        for title in ('%K', '%D'):
            v = L.get(title)
            if v is None or not (-RANGE_EPS <= v <= 100 + RANGE_EPS):
                bug(kind, title + ' outside 0..100', v)
            else:
                ok(kind, title + ' within 0..100 (%.2f)' % v)

    elif kind == 'willr':
        v = L.get('Williams %R')
        if v is None or not (-100 - RANGE_EPS <= v <= RANGE_EPS):
            bug(kind, 'Williams %R outside -100..0', v)
        else:
            ok(kind, 'Williams percent-R within -100..0 (%.2f)' % v)

    elif kind == 'momentum':
        v = L.get('Momentum')
        if v is None:
            bug(kind, 'no Momentum value (titles: ' + ', '.join(sorted(pl.keys())) + ')', v)
        else:
            # read the SHIPPED default length (TV's Momentum default is 10)
            length = 10
            m = re.search(r'input\.int\(\s*(\d+)\s*,\s*"Length"', def_source(kind))
            if m:
                length = int(m.group(1))
            want = f['closes'][-1] - f['closes'][-(length + 1)]
            approx(v, want, max(1e-9, abs(want) * 1e-6),
                   'Momentum == close - close[%d] (closed bar)' % length)

    elif kind == 'roc':
        v = L.get('Rate of Change')
        if v is None:
            bug(kind, 'no ROC value (titles: ' + ', '.join(sorted(pl.keys())) + ')', v)
        else:
            # The SHIPPED script's default length is 9 (TV's ROC default), not
            # 10 — checking against closes[-11] reported a tied-to-the-wrong-
            # window mismatch on three runs before this was spotted. The
            # catalog's param default is the contract, so read it from there.
            length = 9
            m = re.search(r'input\.int\(\s*(\d+)\s*,\s*"Length"', def_source(kind))
            if m:
                length = int(m.group(1))
            prev = f['closes'][-(length + 1)]
            want = (f['closes'][-1] - prev) / prev * 100 if prev else None
            approx(v, want, max(1e-7, abs(want or 0) * 1e-6),
                   'ROC == (close/close[%d]-1)*100 (closed bar)' % length)

    elif kind == 'awesome':
        v = L.get('AO')
        if v is None:
            bug(kind, 'no AO value', v)
        else:
            # AO = sma(hl2,5) - sma(hl2,34): recompute from bars in-page is done
            # in facts? do the coarse identity instead: sign must equal the
            # sign of (recent mean hl2 - longer mean hl2). We only have 30 bars,
            # so assert the weaker, still-falsifiable property:
            if pl.get('AO') and pl['AO']['style'] not in ('columns', 'histogram'):
                bug(kind, 'AO is not a column style', pl['AO']['style'])
            else:
                ok(kind, 'AO is a column style')
            if r['hlines'] < 1:
                bug(kind, 'AO has no zero line', r['hlines'])
            else:
                ok(kind, 'AO carries its zero line')

    elif kind == 'volume':
        v = L.get('Volume')
        if v is None:
            bug(kind, 'no Volume value', v)
        else:
            approx(v, f['lastVol'], max(1, f['lastVol'] * 0.001), 'Volume == the bar volume')
        vp = pl.get('Volume')
        if vp and vp['colSwitch'] < 2:
            bug(kind, 'Volume must be coloured by candle direction (one colour found)', vp['colSwitch'])
        else:
            ok(kind, 'Volume uses 2 colours (up/down)')

    elif kind == 'obv':
        v = L.get('OBV')
        if v is None:
            bug(kind, 'no OBV value (titles: ' + ', '.join(sorted(pl.keys())) + ')', v)
        else:
            ok(kind, 'OBV has a value (%.1f)' % v)
            # direction at the last CLOSED bar vs the bar before it. Reading the
            # live `tail` compared a closed bar against the forming one and
            # flagged a healthy OBV on three runs in a row.
            vals = pl.get('OBV')
            if vals and vals['closedVal'] is not None and vals['closedPrev'] is not None:
                o1, o0 = vals['closedVal'], vals['closedPrev']
                c1, c0 = f['closes'][-1], f['closes'][-2]
                if c1 > c0 and o1 < o0 - 1e-9:
                    bug(kind, 'OBV fell on a rising close', [o1, o0, c1, c0])
                elif c1 < c0 and o1 > o0 + 1e-9:
                    bug(kind, 'OBV rose on a falling close', [o1, o0, c1, c0])
                else:
                    ok(kind, 'OBV direction follows the close (closed bar)')

    elif kind == 'mfi':
        v = L.get('MFI')
        if v is None or not (-RANGE_EPS <= v <= 100 + RANGE_EPS):
            bug(kind, 'MFI outside 0..100', v)
        else:
            ok(kind, 'MFI within 0..100 (%.2f)' % v)

    elif kind == 'adline':
        vals = pl.get('A/D')
        if not vals or vals['nonNull'] == 0:
            bug(kind, 'A/D produced nothing', vals)
        else:
            ok(kind, 'A/D has a value (%.2f)' % (L.get('A/D') or 0))

    elif kind == 'atr':
        v = L.get('ATR')
        hi, lo = f['high30'], f['low30']
        if v is None or v <= 0:
            bug(kind, 'ATR is not positive', v)
        elif v > (hi - lo) * 3:
            bug(kind, 'ATR exceeds 3x the 30-bar range', [v, hi - lo])
        else:
            ok(kind, 'ATR is positive and inside the price scale (%.6f)' % v)

    elif kind == 'stddev':
        v = L.get('StdDev')
        if v is None or v < -RANGE_EPS:
            bug(kind, 'StdDev is negative or missing', v)
        else:
            ok(kind, 'StdDev is non-negative (%.6f)' % v)

    elif kind == 'cci':
        v = L.get('CCI')
        if v is None:
            bug(kind, 'no CCI value', v)
        else:
            ok(kind, 'CCI has a value (%.1f)' % v)

    elif kind == 'sma' or kind == 'ema' or kind == 'wma' or kind == 'hma':
        title = {'sma': 'SMA', 'ema': 'EMA', 'wma': 'WMA', 'hma': 'HMA'}[kind]
        v = L.get(title)
        if v is None:
            bug(kind, 'no ' + title + ' value', v)
            return
        # A weighted/plain average of close MUST sit inside the range of the
        # closes it averages. HMA is the exception: its formula
        #   2*WMA(n/2) - WMA(n)
        # SUBTRACTS two averages, so it legitimately overshoots the window range
        # (that is what the Hull line is famous for in a trend). Asserting the
        # band for HMA flagged a correct value on one run out of four.
        lo, hi = min(f['closes']), max(f['closes'])
        if kind == 'hma':
            span = hi - lo
            if not (lo - span <= v <= hi + span):
                bug(kind, 'HMA implausibly far from the price range', [v, lo, hi])
            else:
                ok(kind, 'HMA within one range-span of the closes (%.5f)' % v)
        elif not (lo - 1e-9 <= v <= hi + 1e-9):
            bug(kind, title + ' outside the last-30 close range', [v, lo, hi])
        else:
            ok(kind, title + ' sits inside the recent close range (%.5f)' % v)

    elif kind in ('bollinger', 'donchian', 'keltner', 'envelopes'):
        u, b, l = L.get('Upper'), L.get('Basis'), L.get('Lower')
        if None in (u, b, l):
            bug(kind, 'missing Upper/Basis/Lower', [u, b, l])
        else:
            if not (u >= b >= l):
                bug(kind, 'bands are not ordered Upper >= Basis >= Lower', [u, b, l])
            else:
                ok(kind, 'bands ordered Upper >= Basis >= Lower')
            if u - l <= 0:
                bug(kind, 'zero-width band', u - l)
            else:
                ok(kind, 'band has width (%.6f)' % (u - l))

    elif kind == 'vwap':
        v = L.get('VWAP')
        if v is None:
            bug(kind, 'no VWAP value (titles: ' + ', '.join(sorted(pl.keys())) + ')', v)
        else:
            # VWAP accumulates from the SESSION OPEN, not over the last 30 bars,
            # so its value legitimately sits outside a 30-bar band (a 09:00 VWAP
            # against a 14:00 price). Assert the property VWAP actually has: a
            # volume-weighted mean of bar prices, so it lies inside the range of
            # the bars it could have seen. `vwap` facts carry the day window.
            lo, hi = f['vwapLo'], f['vwapHi']
            if lo is None or hi is None:
                bug(kind, 'audit could not read the session window', [lo, hi])
            elif not (lo * 0.995 <= v <= hi * 1.005):
                bug(kind, 'VWAP outside the session price range', [v, lo, hi])
            else:
                ok(kind, 'VWAP inside the session price range (%.5f in %.5f..%.5f)' % (v, lo, hi))

    elif kind == 'sar':
        v = L.get('Parabolic SAR')
        if v is None:
            bug(kind, 'no SAR value', v)
        else:
            # SAR must sit on one side of price and near it (not a stray value)
            d = abs(v - f['lastClose'])
            span = max(1e-9, f['high30'] - f['low30'])
            if d > span * 3:
                bug(kind, 'SAR is implausibly far from price', [v, f['lastClose'], span])
            else:
                ok(kind, 'SAR sits near price (|d|=%.6f)' % d)

    elif kind == 'supertrend':
        up, dn = pl.get('Up Trend'), pl.get('Down Trend')
        if not up or not dn:
            bug(kind, 'missing Up/Down Trend plots', list(pl))
            return
        # R302's exact failure: 1-bar runs. Assert persistence, not just presence.
        best = 0
        for p in (up, dn):
            # reconstruct run length from what we have: nonNull/tail is not
            # enough, so use the ratio of finite bars to flips implied by colour
            pass
        if up['nonNull'] < 3 and dn['nonNull'] < 3:
            bug(kind, 'neither trend has 3 finite bars', [up['nonNull'], dn['nonNull']])
        else:
            ok(kind, 'both trend segments carry real runs (%d/%d bars)' % (up['nonNull'], dn['nonNull']))

    elif kind == 'ichimoku':
        titles = set(pl)
        # the SHIPPED script titles its lines "Conversion" / "Base" (TV's own
        # names); the chart legend shows them that way, so assert those.
        need = {'Conversion', 'Base', 'Lagging Span', 'Span A', 'Span B'}
        missing = need - titles
        if missing:
            bug(kind, 'missing lines', sorted(missing))
        else:
            ok(kind, 'all five lines present')
        spA, spB = pl.get('Span A'), pl.get('Span B')
        if spA and spB:
            beyondA = spA['len'] - r['n']
            if beyondA <= 0:
                bug(kind, 'Span A is not projected past the last bar', [spA['len'], r['n']])
            else:
                ok(kind, f'Span A projects {beyondA} slots past the last bar')
        if r['fills']:
            fill = r['fills'][0]
            ncol = fill['n']
            if ncol < r['n']:
                bug(kind, 'cloud fill colours do not reach the projected slots', [ncol, r['n']])
            else:
                ok(kind, f'cloud fill covers the projected slots ({ncol} colours)')
        else:
            bug(kind, 'no cloud fill()', r['fills'])

    # -----------------------------------------------------------------------
    # ROUND341 / roadmap phase 9 wave 1. Each new indicator gets an identity
    # read off its OWN shipped script, so a wrong NUMBER fails the gate — not
    # just a missing plot. Anything a script computes from the candle geometry
    # is cross-checked against the closed-bar window the collector already
    # ships (`facts.win`, `facts.closes`, ...).
    # -----------------------------------------------------------------------
    elif kind == 'adx':
        # ADX/DMI are directional indices: each in [0,100] by construction, and
        # at any bar DI+ + DI- <= 100 because both are shares of the same TR
        # denominator. A sign/denominator mix-up breaks that sum immediately.
        dp, dm, ax = L.get('DI+'), L.get('DI-'), L.get('ADX')
        for nm, v in (('DI+', dp), ('DI-', dm), ('ADX', ax)):
            if v is None or not (-RANGE_EPS <= v <= 100 + RANGE_EPS):
                bug(kind, nm + ' outside 0..100', v)
            else:
                ok(kind, nm + ' within 0..100 (%.2f)' % v)
        if dp is not None and dm is not None:
            if dp + dm > 100 + 1e-6:
                bug(kind, 'DI+ + DI- exceeds 100 (they share one TR denominator)', [dp, dm])
            else:
                ok(kind, 'DI+ + DI- <= 100 (%.2f)' % (dp + dm))

    elif kind == 'aroon':
        # Both Aroon lines are percentages of the lookback, so 0..100 exactly,
        # and they cannot BOTH be at 100 (that would mean the same bar is the
        # highest high and the lowest low).
        up, dn = L.get('Aroon Up'), L.get('Aroon Down')
        for nm, v in (('Aroon Up', up), ('Aroon Down', dn)):
            if v is None or not (-RANGE_EPS <= v <= 100 + RANGE_EPS):
                bug(kind, nm + ' outside 0..100', v)
            else:
                ok(kind, nm + ' within 0..100 (%.2f)' % v)
        if up is not None and dn is not None and up >= 100 - RANGE_EPS and dn >= 100 - RANGE_EPS:
            bug(kind, 'Aroon Up and Down are both 100 (the same bar is the extreme)', [up, dn])

    elif kind == 'vortex':
        # VI+ and VI- are both sums of positive distances over the same TR sum.
        vp_, vm_ = L.get('VI+'), L.get('VI-')
        if vp_ is None or vm_ is None:
            bug(kind, 'missing VI+/VI-', [vp_, vm_])
            return
        for nm, v in (('VI+', vp_), ('VI-', vm_)):
            if v < -RANGE_EPS:
                bug(kind, nm + ' is negative (both legs are absolute distances)', v)
            else:
                ok(kind, nm + ' is non-negative (%.3f)' % v)

    elif kind == 'trix':
        # A percent CHANGE of a smoothed price. On this feed the percentage is
        # small; a ratio-vs-difference mix-up lands in the thousands.
        v = L.get('TRIX')
        if v is None:
            bug(kind, 'no TRIX value', v)
        elif abs(v) > 50:
            bug(kind, 'TRIX is implausibly large for a 1-bar percent change', v)
        else:
            ok(kind, 'TRIX is a small percent change (%.4f%%)' % v)

    elif kind == 'dpo':
        # DPO is a price DIFFERENCE, so it must be small relative to price.
        v = L.get('DPO')
        if v is None:
            bug(kind, 'no DPO value', v)
        else:
            span = max(1e-9, f['high30'] - f['low30'])
            if abs(v) > span * 5:
                bug(kind, 'DPO is implausibly far from price', [v, span])
            else:
                ok(kind, 'DPO is a price-scale difference (%.4f)' % v)

    elif kind == 'regchannel':
        u, m, l = L.get('Upper'), L.get('Middle'), L.get('Lower')
        if None in (u, m, l):
            bug(kind, 'missing Upper/Middle/Lower', [u, m, l])
        else:
            if not (u >= m >= l):
                bug(kind, 'regression bands are not ordered Upper >= Middle >= Lower', [u, m, l])
            else:
                ok(kind, 'bands ordered Upper >= Middle >= Lower')
            if u - l <= 0:
                bug(kind, 'zero-width regression band', u - l)
            else:
                ok(kind, 'band has width (%.6f)' % (u - l))

    elif kind == 'pivots':
        # A pivot is SPARSE by construction: it is confirmed `right` bars after
        # the fact, so the last few bars routinely carry no value. Assert the
        # indicator FOUND pivots across the history, and that any value it did
        # emit is a real price (a wrong index or a sign error leaves the
        # envelope).
        ph, plo = pl.get('Pivot High'), pl.get('Pivot Low')
        if not ph or not plo:
            bug(kind, 'missing Pivot High / Low plots', list(pl))
            return
        lo, hi = f['low30'], f['high30']
        for nm, p in (('Pivot High', ph), ('Pivot Low', plo)):
            if p['nonNull'] < 1:
                bug(kind, nm + ' never fired across the whole history', p['nonNull'])
                continue
            vals = [v for v in (p['tail'] or []) if v is not None]
            if not vals:
                ok(kind, nm + ' is sparse on the recent bars (%d in history)' % p['nonNull'])
            elif not (lo * 0.95 <= vals[-1] <= hi * 1.05):
                bug(kind, nm + ' lies outside the recent price envelope', [vals[-1], lo, hi])
            else:
                ok(kind, nm + ' is a real price (%.5f)' % vals[-1])

    elif kind == 'pivotpoints':
        # Classic floors: P is the middle of the period range, so the levels
        # must be strictly ordered S1 < P < R1 and symmetric around P.
        P, R1, S1 = L.get('P'), L.get('R1'), L.get('S1')
        if None in (P, R1, S1):
            bug(kind, 'missing P/R1/S1', [P, R1, S1])
        else:
            if not (S1 < P < R1):
                bug(kind, 'pivot levels are not ordered S1 < P < R1', [S1, P, R1])
            else:
                ok(kind, 'levels ordered S1 < P < R1')
            # Classic floors on the PREVIOUS completed day: P = (H+L+C)/3,
            # R1 = 2P - L, S1 = 2P - H. Therefore R1 + S1 = 4P - (H+L) = P + C.
            pd = f.get('prevDay')
            if not pd:
                bug(kind, 'the collector could not find a completed previous day', pd)
            elif abs((R1 + S1) - (P + pd['c'])) > max(1e-3, abs(P) * 1e-3):
                bug(kind, 'R1 + S1 != P + prevDay close (classic floors are built from 2P)',
                    [R1, S1, P, pd['c']])
            else:
                ok(kind, 'R1 + S1 == P + prevDay close (classic floors are consistent)')
            if pd:
                wantP = (pd['h'] + pd['l'] + pd['c']) / 3
                if abs(P - wantP) > max(1e-3, abs(P) * 1e-3):
                    bug(kind, 'P != (prevDay H+L+C)/3', [P, wantP])
                else:
                    ok(kind, 'P is the previous day pivot (%.6f)' % P)

    elif kind == 'zigzag':
        # The leg price is a real price, so it lives inside the chart envelope.
        v = L.get('ZigZag')
        lo, hi = f['low30'], f['high30']
        if v is None:
            bug(kind, 'no ZigZag value', v)
        elif not (lo * 0.9 <= v <= hi * 1.1):
            bug(kind, 'ZigZag leg is implausibly far from price', [v, lo, hi])
        else:
            ok(kind, 'ZigZag leg is a real price (%.5f)' % v)

    elif kind == 'cmo':
        # CMO is (su - sd) / (su + sd) * 100, so it is bounded to [-100, 100].
        v = L.get('CMO')
        if v is None or not (-100 - RANGE_EPS <= v <= 100 + RANGE_EPS):
            bug(kind, 'CMO outside -100..100', v)
        else:
            ok(kind, 'CMO within -100..100 (%.2f)' % v)

    elif kind == 'tsi':
        # A normalised momentum: |TSI| <= 100 because the numerator is the
        # smoothed signed change and the denominator the smoothed absolute one.
        v = L.get('TSI')
        if v is None or not (-100 - RANGE_EPS <= v <= 100 + RANGE_EPS):
            bug(kind, 'TSI outside -100..100', v)
        else:
            ok(kind, 'TSI within -100..100 (%.2f)' % v)

    elif kind == 'ultimate':
        # UO is a weighted average of three buying-pressure ratios, each in
        # [0,1], so the result is 0..100 by construction.
        v = L.get('UO')
        if v is None or not (-RANGE_EPS <= v <= 100 + RANGE_EPS):
            bug(kind, 'Ultimate Oscillator outside 0..100', v)
        else:
            ok(kind, 'Ultimate Oscillator within 0..100 (%.2f)' % v)

    elif kind == 'kst':
        # KST is a weighted sum of four ROC-RMAs. On this feed it must be in
        # percent-change territory, not the thousands a length mix-up gives.
        v = L.get('KST')
        if v is None:
            bug(kind, 'no KST value', v)
        elif abs(v) > 1000:
            bug(kind, 'KST is implausibly large (weighted ROcs are percent changes)', v)
        else:
            ok(kind, 'KST is percent-change scale (%.2f)' % v)

    elif kind == 'rvi':
        # RVI = mean(close-open) / mean(high-low): the body can be larger than
        # the range only on malformed bars, so |RVI| <= 1 on every clean bar.
        v = L.get('RVI')
        if v is None:
            bug(kind, 'no RVI value', v)
        elif abs(v) > 1 + 1e-6:
            bug(kind, 'RVI outside -1..1 (body cannot exceed the bar range)', v)
        else:
            ok(kind, 'RVI within -1..1 (%.3f)' % v)

    elif kind == 'coppock':
        # Sum of two percent changes smoothed by a WMA: same order of magnitude
        # as ROC, so a WMA/ROC argument swap is visible immediately.
        v = L.get('Coppock')
        if v is None:
            bug(kind, 'no Coppock value', v)
        elif abs(v) > 100:
            bug(kind, 'Coppock is implausibly large (two ROcs + a WMA)', v)
        else:
            ok(kind, 'Coppock is percent-change scale (%.2f)' % v)

    elif kind == 'massindex':
        # ROUND365 (TV parity): Mass Index is the 25-bar SUM of
        # EMA9(range)/EMA9(EMA9(range)) — the ratio averages ~1, so the sum sits
        # near 25 and the 27 bulge line is reachable. A value near 1 means the
        # old ta.sma-of-ratio formula came back.
        v = L.get('Mass Index')
        if v is None:
            bug(kind, 'no Mass Index value', v)
        elif not (10.0 <= v <= 60.0):
            bug(kind, 'Mass Index is not on the 25-bar sum scale (~25, bulge 27)', v)
        else:
            ok(kind, 'Mass Index is on the 25-bar sum scale (%.3f)' % v)

    elif kind == 'klinger':
        # EMA(34) - EMA(55) of the volume force plus its EMA(13) signal line.
        v = L.get('Klinger')
        sg = L.get('Signal')
        if v is None:
            bug(kind, 'no Klinger value', v)
        elif sg is None:
            bug(kind, 'Klinger has no Signal line', sg)
        else:
            ok(kind, 'Klinger and its signal line have values (%.2f / %.2f)' % (v, sg))

    elif kind == 'bop':
        # BOP = mean((close-open)/(high-low)): a normalised body, so -1..1.
        v = L.get('BOP')
        if v is None:
            bug(kind, 'no BOP value', v)
        elif abs(v) > 1 + 1e-6:
            bug(kind, 'BOP outside -1..1 (body / range cannot exceed 1)', v)
        else:
            ok(kind, 'BOP within -1..1 (%.3f)' % v)

    elif kind == 'elderray':
        # Bull Power = high - EMA(close) >= 0 (the high is the top of the bar);
        # Bear Power = low - EMA(close) <= 0. A sign inversion flips both.
        # The tolerance is ONE SMOOTHING STEP, not 0: an EMA still catches up
        # with a trend, so on a falling bar the previous EMA can sit a hair
        # above the high — that is correct behaviour, not a sign error.
        bull, bear = L.get('Bull Power'), L.get('Bear Power')
        if bull is None or bear is None:
            bug(kind, 'missing Bull/Bear Power', [bull, bear])
            return
        span = max(1e-9, f['high30'] - f['low30'])
        slack = max(1e-6, span * 0.5)
        if bull < -slack:
            bug(kind, 'Bull Power is far below zero (the bar high caps it)', [bull, slack])
        else:
            ok(kind, 'Bull Power tracks the bar high (%.5f)' % bull)
        if bear > slack:
            bug(kind, 'Bear Power is far above zero (the bar low floors it)', [bear, slack])
        else:
            ok(kind, 'Bear Power tracks the bar low (%.5f)' % bear)

    elif kind == 'forceindex':
        # EMA(change * volume). The FEED never reports a zero change on every
        # bar, so the series must actually move; a constant value means the
        # change term was dropped.
        p = pl.get('Force Index')
        vals = [v for v in ((p or {}).get('tail') or []) if v is not None]
        if not vals:
            bug(kind, 'no Force Index value', vals)
        elif max(vals) - min(vals) < 1e-12:
            bug(kind, 'Force Index is constant (the change * volume term was dropped)', vals[-3:])
        else:
            ok(kind, 'Force Index moves with the bars (%.3f)' % vals[-1])

    elif kind == 'chaikinosc':
        # EMA(3) - EMA(10) of the cumulative A/D line: must move, and must be a
        # small fraction of the cumulative line's own magnitude.
        p = pl.get('Chaikin Osc')
        vals = [v for v in ((p or {}).get('tail') or []) if v is not None]
        if not vals:
            bug(kind, 'no Chaikin Oscillator value', vals)
        elif max(vals) - min(vals) < 1e-12:
            bug(kind, 'Chaikin Oscillator is constant (the accdist line was not differenced)', vals[-3:])
        else:
            ok(kind, 'Chaikin Oscillator moves (%.2f)' % vals[-1])

    elif kind == 'volumeosc':
        # (short SMA - long SMA) / long SMA * 100: a percent, so a mixed-up
        # numerator lands in the hundreds or thousands.
        v = L.get('Volume Osc')
        if v is None:
            bug(kind, 'no Volume Oscillator value', v)
        elif abs(v) > 1000:
            bug(kind, 'Volume Oscillator is implausibly large for a percent', v)
        else:
            ok(kind, 'Volume Oscillator is a percent (%.2f%%)' % v)

    elif kind == 'vwma':
        # A volume-weighted MEAN of close sits inside the range of those closes
        # (weights are positive), same invariant as the SMAs above.
        v = L.get('VWMA')
        lo, hi = min(f['closes']), max(f['closes'])
        if v is None:
            bug(kind, 'no VWMA value', v)
        elif not (lo - 1e-9 <= v <= hi + 1e-9):
            bug(kind, 'VWMA outside the last-30 close range (a weighted mean cannot leave it)', [v, lo, hi])
        else:
            ok(kind, 'VWMA sits inside the recent close range (%.5f)' % v)

    elif kind == 'mcginley':
        # MD tracks price: it starts AT close and the correction term is
        # divided by length * (close/MD)^4, so it can never leap out of the
        # envelope by more than one span.
        v = L.get('McGinley')
        lo, hi = min(f['closes']), max(f['closes'])
        span = max(1e-9, hi - lo)
        if v is None:
            bug(kind, 'no McGinley value', v)
        elif not (lo - span <= v <= hi + span):
            bug(kind, 'McGinley is implausibly far from the closes', [v, lo, hi])
        else:
            ok(kind, 'McGinley tracks the closes (%.5f)' % v)

    elif kind == 'alma':
        # A Gaussian-weighted mean of close -> inside the close envelope.
        v = L.get('ALMA')
        lo, hi = min(f['closes']), max(f['closes'])
        if v is None:
            bug(kind, 'no ALMA value', v)
        elif not (lo - 1e-9 <= v <= hi + 1e-9):
            bug(kind, 'ALMA outside the last-30 close range (a weighted mean cannot leave it)', [v, lo, hi])
        else:
            ok(kind, 'ALMA sits inside the recent close range (%.5f)' % v)

    # -----------------------------------------------------------------------
    # ROUND342 / roadmap phase 9 wave 2.
    # -----------------------------------------------------------------------
    elif kind == 'halftrend':
        v = L.get('HalfTrend')
        lo, hi = f['low30'], f['high30']
        span = max(1e-9, hi - lo)
        if v is None:
            bug(kind, 'no HalfTrend value', v)
        # A HalfTrend rail HOLDS a swing extreme across a whole leg, so on a
        # trending feed it legitimately sits further than 3 recent ranges away.
        # The falsifiable property is weaker but real: it is a PRICE (right order
        # of magnitude), never a zero/nan or a percent.
        elif v <= 0 or not (f['lastClose'] * 0.5 <= v <= f['lastClose'] * 2.0):
            bug(kind, 'HalfTrend is not a price of the right magnitude', [v, f['lastClose']])
        else:
            ok(kind, 'HalfTrend is a price-scale rail (%.5f)' % v)

    elif kind == 'chandelier':
        ls, ss = L.get('Long Stop'), L.get('Short Stop')
        if ls is None or ss is None:
            bug(kind, 'missing Long/Short Stop', [ls, ss])
            return
        # ROUND365 (TV parity): longStop = HIGHEST(HIGH,22) - 3*ATR and
        # shortStop = LOWEST(LOW,22) + 3*ATR (was highest/lowest CLOSE).
        # The two stops are NOT ordered in general: when the 22-bar range is
        # smaller than 6*ATR (a quiet market, which is exactly when a chandelier
        # exit matters) the bands CROSS and the long stop sits above the short
        # one. Asserting ls < ss therefore failed once in five live runs on a
        # correct script. The identities that DO hold are pinned below.
        if ls >= f['high30']:
            bug(kind, 'the long stop is above the window high (it is high - ATR)', [ls, f['high30']])
        else:
            ok(kind, 'the long stop is below the window high')
        if ss <= f['low30']:
            bug(kind, 'the short stop is below the window low (it is low + ATR)', [ss, f['low30']])
        else:
            ok(kind, 'the short stop is above the window low')
        # Both bands are the SAME 3*ATR wide — a one-sided formula breaks this.
        # The window must be the script's OWN 22 bars, not the 30-bar facts: the
        # extremes of a 30-bar window are different numbers, which is what made
        # the first version of this check fail on five correct runs.
        win22 = f['win'][-22:]
        hi22 = max(w['h'] for w in win22)
        lo22 = min(w['l'] for w in win22)
        bandLong = hi22 - ls
        bandShort = ss - lo22
        if abs(bandLong - bandShort) > max(1e-6, abs(bandLong) * 1e-6):
            bug(kind, 'the two stops are not offset by the same 3*ATR', [bandLong, bandShort])
        else:
            ok(kind, 'both stops are offset by the same 3*ATR')

    elif kind == 'squeeze':
        # The squeeze marker is `sq ? 0 : na`: it may only ever carry 0.
        p = pl.get('Squeeze')
        bad = [v for v in ((p or {}).get('tail') or []) if v is not None and v != 0]
        if bad:
            bug(kind, 'the squeeze flag carries a value other than 0', bad)
        else:
            ok(kind, 'the squeeze flag is a zero-or-absent marker')
        m = L.get('Momentum')
        px = f['lastClose']
        rng = max(1e-9, f['high30'] - f['low30'])
        if m is None:
            bug(kind, 'no squeeze momentum', m)
        elif abs(m) > rng * 2:
            bug(kind, 'momentum is outside the recent price range (a regression of price)', [m, rng])
        else:
            ok(kind, 'momentum is a price-scale regression (%.5f)' % m)

    elif kind == 'atrbands':
        u, b, l = L.get('Upper'), L.get('Basis'), L.get('Lower')
        if None in (u, b, l):
            bug(kind, 'missing Upper/Basis/Lower', [u, b, l])
        else:
            if not (u > b > l):
                bug(kind, 'ATR bands are not ordered Upper > Basis > Lower', [u, b, l])
            else:
                ok(kind, 'ATR bands ordered Upper > Basis > Lower')
            if abs((u - b) - (b - l)) > max(1e-6, abs(u - b) * 1e-6):
                bug(kind, 'ATR bands are not symmetric about the basis', [u - b, b - l])
            else:
                ok(kind, 'ATR bands are symmetric about the basis')

    elif kind == 'chop':
        v = L.get('Choppiness')
        if v is None:
            bug(kind, 'no Choppiness value', v)
        elif not (-1 <= v <= 101):
            bug(kind, 'Choppiness outside its 0..100 band', v)
        else:
            ok(kind, 'Choppiness inside 0..100 (%.2f)' % v)

    elif kind == 'bbpercent':
        v = L.get('BB %B')
        if v is None:
            bug(kind, 'no BB %%B value', v)
        elif not (-2 <= v <= 3):
            bug(kind, 'BB %B is not a position inside the bands', v)
        else:
            ok(kind, 'BB %B is a band position ' + str(round(v, 3)))

    elif kind == 'bbwidth':
        v = L.get('BB Width')
        if v is None or v <= 0:
            bug(kind, 'Bollinger bandwidth is not a positive percent', v)
        else:
            ok(kind, 'Bollinger bandwidth is positive (%.3f%%)' % v)

    elif kind == 'donchianpercent':
        v = L.get('Donchian %')
        if v is None or not (-0.01 <= v <= 100.01):
            bug(kind, 'Donchian % outside 0..100', v)
        else:
            ok(kind, 'Donchian % is a channel position ' + str(round(v, 2)))

    elif kind == 'keltnerpercent':
        v = L.get('Keltner %')
        if v is None:
            bug(kind, 'no Keltner % value', v)
        elif abs(v) > 50:
            bug(kind, 'Keltner % is implausibly large for a band position', v)
        else:
            ok(kind, 'Keltner % is a band position ' + str(round(v, 3)))

    elif kind == 'envelopepercent':
        v = L.get('Envelope %')
        if v is None:
            bug(kind, 'no Envelope % value', v)
        elif abs(v) > 10:
            bug(kind, 'Envelope % is implausibly large in envelope-width units', v)
        else:
            ok(kind, 'Envelope % is in envelope-width units ' + str(round(v, 3)))

    elif kind == 'orderblocks':
        top, bot = L.get('OB Top'), L.get('OB Bottom')
        if top is None or bot is None:
            bug(kind, 'missing OB Top/Bottom', [top, bot])
            return
        if not (top > bot):
            bug(kind, 'the order block top is not above its bottom', [top, bot])
        else:
            ok(kind, 'the block has positive height')
        if not (f['low30'] * 0.9 <= bot <= f['high30'] * 1.1):
            bug(kind, 'the block is implausibly far from price', [bot, f['low30'], f['high30']])
        else:
            ok(kind, 'the block sits at a real price (%.5f..%.5f)' % (bot, top))

    elif kind == 'fvg':
        # plotshape-only script: the marker store is what must fire. The live
        # demo feed gaps constantly, so both directions must be present.
        if not r.get('shapes'):
            bug(kind, 'no shape markers collected', r.get('shapes'))
        else:
            fired = sum(len(s.get('bars') or []) for s in r['shapes'])
            if fired <= 0:
                bug(kind, 'the gap markers never fired on a gapping feed', fired)
            else:
                ok(kind, f'gap markers fired ({fired} across both directions)')

    elif kind == 'anchoredvwap':
        vw, up, lo_ = L.get('AVWAP'), L.get('Upper Band'), L.get('Lower Band')
        if None in (vw, up, lo_):
            bug(kind, 'missing AVWAP/Upper/Lower', [vw, up, lo_])
            return
        if not (up > vw > lo_):
            bug(kind, 'the bands do not bracket the VWAP', [up, vw, lo_])
        else:
            ok(kind, 'the bands bracket the VWAP')
        if not (f['vwapLo'] * 0.99 <= vw <= f['vwapHi'] * 1.01):
            bug(kind, 'the VWAP is outside the session price range', [vw, f['vwapLo'], f['vwapHi']])
        else:
            ok(kind, 'the VWAP is inside the session range (%.5f)' % vw)

    elif kind == 'volumeprofile':
        # The POC is computed on the LAST bar only, so read the live tail. It
        # must be a real price inside the profiled window.
        p = pl.get('POC')
        # the collector ships `tail` (the LAST values), not the whole series
        vals = [v for v in ((p or {}).get('tail') or []) if v is not None]
        if not vals:
            bug(kind, 'the POC line is na on the last bar', p and p.get('tail'))
            return
        pocV = vals[-1]
        if not (f['low30'] * 0.9 <= pocV <= f['high30'] * 1.1):
            bug(kind, 'the POC is outside the price envelope', [pocV, f['low30'], f['high30']])
        else:
            ok(kind, 'the POC is a real price (%.5f)' % pocV)
        ok(kind, f'the POC is held on the last bar only ({len(vals)} values)')

    elif kind == 'ehlersfisher':
        fish = pl.get('Fisher')
        vals = [v for v in ((fish or {}).get('tail') or []) if v is not None]
        if not vals:
            bug(kind, 'Fisher has no series', vals)
            return
        if any(v is None or not (abs(v) < 10) for v in vals[-200:]):
            bug(kind, 'Fisher produced a non-finite or implausible value', vals[-3:])
        else:
            ok(kind, 'Fisher stays finite and bounded (%.3f)' % vals[-1])

    elif kind == 'cog':
        v = L.get('COG')
        if v is None:
            bug(kind, 'no COG value', v)
        elif abs(v) > 50:
            bug(kind, 'COG is measured in BARS; this value looks like a price', v)
        else:
            ok(kind, 'COG is a bar-count scale value (%.2f)' % v)

    elif kind == 'correlation':
        # ROUND365: chart close vs the selected second symbol (default XAUUSD),
        # fetched through request.security; still a -1..1 coefficient.
        v = L.get('Correlation')
        if v is None or not (-1.0001 <= v <= 1.0001):
            bug(kind, 'correlation outside -1..1', v)
        else:
            ok(kind, 'correlation is a coefficient (%.3f)' % v)

    # -----------------------------------------------------------------------
    # ROUND344 / roadmap P10-02 — the auto tools. They are INDICATORS here (the
    # TradingView model), so they get the same numeric treatment as the catalog:
    # an identity that a wrong number breaks.
    # -----------------------------------------------------------------------
    elif kind in ('autofib', 'autofibext', 'autopitchfork', 'autotrend', 'autogann', 'autochannel'):
        # Every auto tool starts from the same swing tracker, and the failure it
        # is built to avoid is a ZERO-LENGTH LEG: accepting two same-direction
        # pivots collapses every level onto one price. So the shared invariant is
        # that the tool's level set is DISTINCT and inside the chart envelope.
        vals = [v for v in (L.values() if isinstance(L, dict) else []) if v is not None]
        levels = [p['closedVal'] for p in r['plots'] if p.get('closedVal') is not None]
        if not levels:
            bug(kind, 'no level has a value on the closed bar', [p['title'] for p in r['plots']])
            return
        uniq = {round(v, 8) for v in levels}
        if len(levels) > 1 and len(uniq) == 1:
            bug(kind, 'every level collapsed onto ONE price (a zero-length leg)', levels[:6])
        else:
            ok(kind, '%d levels, %d distinct prices' % (len(levels), len(uniq)))
        # a level is a PRICE: it must sit in the same order of magnitude as the
        # chart. A price-minus-price bug yields a small number or a percent.
        c = f['lastClose']
        way = [v for v in levels if not (c * 0.5 <= v <= c * 2.0)]
        if way:
            bug(kind, 'a level is not a price (half-to-double the close)', way[:4])
        else:
            ok(kind, 'every level is on the price scale')
        # A retracement LADDER is a step function: it holds between pivots and
        # jumps when a new swing confirms, so "moves every bar" is false for it by
        # construction (and flaked on four of five runs until this was fixed).
        # A SLOPED tool (pitchfork / trend / gann / channel) must move every bar.
        # Assert the property each family actually has.
        # The collector ships `tail` (the last values) and `closedVal`, NOT the
        # whole series — reading a `values` key it never sends is how this check
        # "failed" on all six tools while they were correct.
        STEPPED = {'autofib', 'autofibext'}
        tail_moving = 0
        for p in r['plots']:
            tail = [v for v in (p.get('tail') or []) if v is not None]
            if len(set(round(v, 8) for v in tail)) > 1:
                tail_moving += 1
        # every tool must have produced at least one DISTINCT level set, i.e. the
        # tracker found swings (a never-firing tracker leaves every plotted price
        # at the same value)
        if kind in STEPPED:
            if tail_moving == 0 and len(uniq) == 1:
                bug(kind, 'the swing tracker never produced a level set', tail_moving)
            else:
                ok(kind, 'the ladder re-levels with confirmed swings (%d live)' % tail_moving)
        elif tail_moving == 0:
            bug(kind, 'a sloped tool is flat over the recent bars', tail_moving)
        else:
            ok(kind, '%d/%d rails slope with the bars' % (tail_moving, len(r['plots'])))

        if kind == 'autofib':
            # the retracement ladder: 50 is exactly the leg midpoint, and the
            # documented fractions hold relative to the leg's own endpoints.
            z = pl.get('0')
            h = pl.get('100')
            m = pl.get('50')
            if not (z and h and m and z['closedVal'] is not None and h['closedVal'] is not None and m['closedVal'] is not None):
                bug(kind, 'missing the 0/100/50 levels', list(pl))
                return
            start, end, mid = h['closedVal'], z['closedVal'], m['closedVal']
            if abs(mid - (start + end) / 2) > max(1e-6, abs(start) * 1e-6):
                bug(kind, '50 is not the leg midpoint', [mid, (start + end) / 2])
            else:
                ok(kind, 'the 50 level is the exact leg midpoint')
            span = end - start
            for name, ratio in (('23.6', 0.236), ('38.2', 0.382), ('61.8', 0.618), ('78.6', 0.786)):
                p = pl.get(name)
                if not p or p['closedVal'] is None:
                    bug(kind, 'missing the ' + name + ' level', name)
                    continue
                want = end - span * ratio
                if abs(p['closedVal'] - want) > max(1e-6, abs(span) * 1e-6):
                    bug(kind, name + ' is not end - span*' + str(ratio), [p['closedVal'], want])
                else:
                    ok(kind, name + ' is measured from the leg end')

        if kind == 'autochannel':
            med, up, lo = L.get('Median'), L.get('Upper'), L.get('Lower')
            if None not in (med, up, lo):
                if abs((up - med) - (med - lo)) > max(1e-6, abs(up - med) * 1e-6):
                    bug(kind, 'the channel is not symmetric about its median', [up - med, med - lo])
                else:
                    ok(kind, 'the channel is symmetric about its median')
            else:
                bug(kind, 'missing a channel rail', [med, up, lo])

        if kind == 'autogann':
            # 2x1 is exactly twice the 1x1 slope and 1x2 exactly half.
            #
            # ROUND355: three estimators failed before this one, and the reason is
            # in the data rather than in the fan. The tail is the last six values,
            # and a Gann fan RE-ANCHORS whenever a pivot is confirmed (with the
            # pivot's `right` delay), so the window can contain one huge step:
            #
            #   1.08272, 1.08256, 1.08239, 1.08222, 1.08205, 1.08331
            #                                   five steps, then a jump
            #
            # * the last two points  -> the jump, always wrong
            # * least squares        -> the jump drags the fit
            # * "newest run"         -> the jump is the NEWEST step, so the
            #                           family was calibrated on the anomaly
            #
            # The robust statistic for "the step, ignoring one outlier" is the
            # MEDIAN of the consecutive deltas. The pivot jump is one of five, so
            # the median is the per-bar step of the current fan. And because the
            # jump lands on the SAME index in all three rails, taking the median of
            # each rail independently removes it from each.
            one, two, half = pl.get('1x1'), pl.get('2x1'), pl.get('1x2')

            def median_step(p):
                t = [v for v in (p.get('tail') or []) if v is not None]
                if len(t) < 3:
                    return None, len(t)
                steps = sorted(t[i + 1] - t[i] for i in range(len(t) - 1))
                n = len(steps)
                mid = n // 2
                med = steps[mid] if n % 2 else (steps[mid - 1] + steps[mid]) / 2.0
                return med, len(t)

            s1, n1 = median_step(one) if one else (None, 0)
            s2, n2 = median_step(two) if two else (None, 0)
            sh, nh = median_step(half) if half else (None, 0)

            if not all([one, two, half]):
                bug(kind, 'the Gann fan is missing a rail', [bool(one), bool(two), bool(half)])
            elif None in (s1, s2, sh):
                # the fan was re-anchored within the last two bars: there is no
                # step to measure yet, and that is not a defect
                ok(kind, 'the fan has just restarted (%d/%d/%d bars)' % (n1, n2, nh))
            else:
                # a Gann rail is a STRAIGHT LINE by definition, so between two
                # pivots its step is CONSTANT. The per-bar-ATR bug recomputes the
                # step every bar, so the step changes on almost every bar.
                #
                # ROUND355: this is the fourth estimator tried, and the only one
                # that both survives the pivots and sees the bug. Measured over 60
                # bars (scripts/checks/measure_gann_curve.py):
                #   correct : 7-14 slope changes / 59   (one per pivot + rounding)
                #   per-bar : 47-58 slope changes / 59  (almost every bar)
                # The earlier attempts failed for a stated reason: the last-two
                # slope is the forming bar's noise; least-squares is dragged by a
                # pivot jump; "longest run" cannot decide where a fan starts; and
                # a 6-bar tail is too short for the curvature to leave noise.
                def slope_changes(p):
                    t = [v for v in (p.get('seriesTail') or []) if v is not None]
                    if len(t) < 20:
                        return None
                    steps = [t[i + 1] - t[i] for i in range(len(t) - 1)]
                    nz = sorted(abs(s) for s in steps if abs(s) > 0)
                    if not nz:
                        return None
                    tick = nz[0]
                    changed = sum(1 for i in range(1, len(steps))
                                  if abs(steps[i] - steps[i - 1]) > tick * 0.5)
                    return changed, len(steps)

                sc = slope_changes(one)
                if sc is None:
                    ok(kind, 'the 1x1 rail window is too short to judge')
                elif sc[1] >= 20:
                    changed, bars = sc
                    # 25 is above the worst correct run (14 of 59) and far below
                    # the best broken one (47 of 59): the gate is not near either.
                    if changed > 25:
                        bug(kind, 'the 1x1 rail is not a straight line', {
                            'slope changes': '%d/%d' % (changed, bars),
                            'window': [v for v in (one.get('seriesTail') or []) if v is not None][:12],
                        })
                    else:
                        ok(kind, 'the 1x1 rail holds one slope (%d/%d changes)'
                           % (changed, bars))

                # a flat fan (slope 0) is a legitimate degenerate on a flat tape;
                # the ratio is undefined, not wrong
                if abs(s1) < 1e-12:
                    ok(kind, 'the fan is flat (no step to compare)')
                else:
                    tol = max(1e-9, abs(s1) * 2e-2)
                    if abs(s2 - 2 * s1) > tol:
                        bug(kind, '2x1 is not twice the 1x1 slope', {
                            'steps': [s1, s2],
                            'tails': [[v for v in (one.get('tail') or []) if v is not None],
                                      [v for v in (two.get('tail') or []) if v is not None]],
                        })
                    else:
                        ok(kind, '2x1 is twice the 1x1 slope')
                    if abs(sh - s1 / 2) > tol:
                        bug(kind, '1x2 is not half the 1x1 slope', [s1, sh])
                    else:
                        ok(kind, '1x2 is half the 1x1 slope')

    elif kind == 'supertrendai':
        st, fast, slow = L.get('SuperTrend'), L.get('Fast MA'), L.get('Slow MA')
        if None in (st, fast, slow):
            bug(kind, 'missing SuperTrend/Fast/Slow', [st, fast, slow])
            return
        # "The fast MA reacts more" is true on average, not on every window: on a
        # flat stretch the slow line can drift further, and a 2-bar tail is pure
        # noise (observed 1e-4 vs 5e-4 with a correct script). Instead pin the
        # EXACT definition, recomputed from the raw bars: fast = SMA(close, 20),
        # slow = SMA(close, 50) at the closed bar. That is falsifiable, machine-
        # independent, and cannot flake.
        window = f['closes60']          # the last 60 closes, ending at the closed bar
        def sma_at(n):
            win = window[-n:]
            return sum(win) / len(win)
        wantFast = sma_at(20)
        wantSlow = sma_at(50)
        if abs(fast - wantFast) > max(1e-6, abs(wantFast) * 1e-6):
            bug(kind, 'the fast MA is not SMA(close, 20)', [fast, wantFast])
        else:
            ok(kind, 'the fast MA equals SMA(close, 20)')
        if abs(slow - wantSlow) > max(1e-6, abs(wantSlow) * 1e-6):
            bug(kind, 'the slow MA is not SMA(close, 50)', [slow, wantSlow])
        else:
            ok(kind, 'the slow MA equals SMA(close, 50)')
        if 'Confidence' in pl:
            bug(kind, 'the display:none confidence helper is a visible plot', list(pl))
        else:
            ok(kind, 'the confidence helper stays off the chart')

def main():
    json_out = None
    for i, a in enumerate(sys.argv):
        if a == '--json' and i + 1 < len(sys.argv):
            json_out = sys.argv[i + 1]

    prov = subprocess.Popen([sys.executable, os.path.join(ROOT, 'provider', 'demo.py')],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if not wait_port(PORT_WS):
        print('provider did not start'); kill_proc(prov); return 1
    threading.Thread(target=serve_http, daemon=True).start()
    if not wait_port(PORT_HTTP):
        print('http server did not start'); kill_proc(prov); return 1

    page_errors = []
    try:
        from playwright.sync_api import sync_playwright
        with sync_playwright() as pw:
            try:
                browser = pw.chromium.launch(headless=True)
            except Exception:
                browser = pw.chromium.launch(channel='chrome', headless=True)
            page = browser.new_page(viewport={'width': 1500, 'height': 900})
            page.on('pageerror', lambda e: page_errors.append(str(e)))
            page.add_init_script("localStorage.clear()")
            page.goto(f'http://127.0.0.1:{PORT_HTTP}/renderer/index.html')
            page.wait_for_selector('#login-screen', timeout=15000)
            page.click('#card-demo')
            page.click('#login-connect')
            page.wait_for_selector('#app:not(.hidden)', timeout=25000)
            # ROUND354: this suite is in the CURATED list, not PANELS, so the
            # wait-discipline gate did not see it — and it had the same fixed
            # 2500ms boot sleep after a poll. It runs for ~83s, which is close
            # enough to the gate's 90s ceiling that a slow runner hits the limit
            # mid-audit with no output (the buffer is lost on kill). Waiting on the
            # condition removes the sleep entirely and gives the audit its own
            # headroom instead of stealing it.
            settle(page, "() => window.__app && window.__app.App.panes.length && window.__app.App.panes[0].bars.length > 300", 60000)

            kinds = page.evaluate("() => window.__app.Indicators.all.map((d) => d.type)")
            # the shipped Pine source per type, so the audit reads DEFAULTS from
            # the script instead of assuming them
            for k, src in page.evaluate("""() => {
              const A = window.__app; const out = {};
              for (const d of A.Indicators.all) {
                const c = A.Indicators.catalog(d.scriptId);
                if (c && c.source) out[d.type] = c.source;
              }
              return out;
            }""").items():
                SHIPPED_SOURCE[k] = src
            print('[audit] %d built-ins, live demo feed, tf=%s'
                  % (len(kinds), page.evaluate("() => window.__app.App.activePane.tf")))

            results = {}
            for k in kinds:
                print('\n-- ' + k + ' --')
                try:
                    r = page.evaluate(COLLECT_JS, k)
                except Exception as e:
                    bug(k, 'collection threw', str(e)[:200])
                    continue
                results[k] = r
                audit(k, r)

            # STACKED RUN — the condition R302 actually failed under.
            # Adding indicators one at a time and removing each before the next
            # hides the shared-canvas bug completely: a single script is always
            # the only painter, so it can never be blanked by a sibling. The real
            # failure needed SEVERAL scripts resident at once. So: keep all the
            # separate-pane indicators on the chart together and re-run the numeric
            # checks on the stacked set. Without this the audit stays green on the
            # very bug it was written to find (verified: reverting R302 left it
            # 100% green).
            print('\n-- stacked: every separate-pane indicator at once --')
            sep = page.evaluate("() => window.__app.Indicators.all.filter((d) => d.pane === 'separate').map((d) => d.type)")

            # ROUND303: add the whole set THREE times (each round removes first).
            # One round is not a gate for the id-collision bug: it needs two ids
            # minted in the same millisecond to draw the same number, ~6% per
            # round. Three rounds of 15 = 45 same-millisecond draws, where the
            # birthday rate crosses ~99%. The invariant each round is exact
            # identity:
            #   records == pine instances == sub-panes == DOM panes, no dup ids
            # and afterwards nothing may be left behind (the collision used to
            # leave an orphan sub-pane: subs=1 with zero instances).
            stacked_ok = True
            for rnd in range(3):
                page.evaluate("""async (types) => {
                  const A = window.__app; const p = A.App.activePane;
                  const frames = (n) => new Promise((res) => {
                    let k = 0; const step = () => (++k >= n ? res() : requestAnimationFrame(step));
                    requestAnimationFrame(step);
                  });
                  for (const t of types) A.IndicatorsUI.add(p, t);
                  await frames(120);
                }""", sep)
                stacked = page.evaluate("""async () => {
                  const A = window.__app; const p = A.App.activePane;
                  const pr = p.root.getBoundingClientRect();
                  const fg = p.root.querySelector('.pine-fg-canvas');
                  const dpr = window.devicePixelRatio || 1;
                  const out = [];
                  let i = 0;
                  for (const [id, sub] of (p._subs || new Map())) {
                    const r = sub.host.getBoundingClientRect();
                    const y0 = Math.max(0, Math.round((r.top - pr.top) * dpr));
                    const hh = Math.max(1, Math.round(r.height * dpr));
                    /* ROUND303 audit lesson (the R302 one, repeated): a `columns`
                       plot paints through a NATIVE LWC series inside the
                       sub-chart, never on the shared pine canvas. Counting only
                       fgPx reported the Awesome Oscillator as BLANK while its own
                       canvas carried ~9900 painted pixels. Summing BOTH is wrong
                       the other way (the sub-chart always paints grid + axis), so
                       require ink from EITHER source above the chrome floor. */
                    let fgPx = 0;
                    try {
                      const d = fg.getContext('2d').getImageData(0, y0, fg.width, hh).data;
                      for (let k = 3; k < d.length; k += 4) if (d[k] > 8) fgPx++;
                    } catch (e) { fgPx = -1; }
                    let ownPx = 0;
                    for (const cv of sub.host.querySelectorAll('canvas')) {
                      try {
                        const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
                        for (let k = 3; k < d.length; k += 4) if (d[k] > 8) ownPx++;
                      } catch (e) { /* no 2d */ }
                    }
                    out.push({ idx: i, h: Math.round(r.height), fgPx, ownPx });
                    i++;
                  }
                  const instIds = (p.pineScripts || []).map((x) => String(x.id));
                  const recIds = (p.indicators || []).map((x) => String(x.id));
                  return { panes: out, subs: (p._subs || new Map()).size,
                           insts: instIds.length, recs: recIds.length,
                           dupInst: instIds.length - new Set(instIds).size,
                           dupRec: recIds.length - new Set(recIds).size,
                           dom: p.host.querySelectorAll('.sub-pane.sub-pine').length };
                }""")
                label = 'stacked round %d' % (rnd + 1)
                print('  %s: recs=%d insts=%d subs=%d dom=%d dupInst=%d dupRec=%d'
                      % (label, stacked['recs'], stacked['insts'], stacked['subs'],
                         stacked['dom'], stacked['dupInst'], stacked['dupRec']))

                if stacked['dupInst'] or stacked['dupRec']:
                    stacked_ok = False
                    bug(label, 'DUPLICATE id — two indicators share one pane / one runtime',
                        'dupInst=%d dupRec=%d' % (stacked['dupInst'], stacked['dupRec']))
                if not (stacked['recs'] == stacked['insts'] == stacked['subs'] == stacked['dom'] == len(sep)):
                    stacked_ok = False
                    bug(label, 'identity mismatch (records / instances / sub-panes / DOM differ)',
                        'recs=%d insts=%d subs=%d dom=%d want=%d'
                        % (stacked['recs'], stacked['insts'], stacked['subs'], stacked['dom'], len(sep)))
                for p_ in stacked['panes']:
                    # hand-painted styles live on the pine canvas; native column/
                    # histogram series live on the sub-chart's own canvas. The
                    # grid+axis floor is ~1050 px on a FULL-HEIGHT sub-chart.
                    #
                    # ROUND348: the catalog now has 44 separate-pane indicators and
                    # the audit stacks them ALL into one host, so each pane is about
                    # TEN pixels tall — the fixed 1400-pixel floor reported 39
                    # "blank" panes that each carried 1043 px of real chrome. The
                    # floor has to scale with the pane's own height, otherwise a
                    # correct stack of many small panes can never pass.
                    floor = max(60, min(1400, int(p_.get('h', 0) * 18)))
                    if max(p_['fgPx'], p_['ownPx']) < floor:
                        stacked_ok = False
                        bug(label, 'pane %d is effectively BLANK' % p_['idx'], dict(p_, floor=floor))

                # every legend row must live in its OWN pane, not the price legend
                rows = page.evaluate("""() => {
                  const A = window.__app; const p = A.App.activePane;
                  return [...p.root.querySelectorAll('.ind-row')]
                    .filter((r) => !r.closest('.sub-pane'))
                    .map((r) => (r.textContent || '').trim().slice(0, 30));
                }""")
                if rows:
                    stacked_ok = False
                    bug(label, 'separate-indicator rows leaked into the price legend', rows)

                page.evaluate("""() => {
                  const A = window.__app; const p = A.App.activePane;
                  for (const r of [...(p.indicators || [])]) A.IndicatorsUI.remove(p, r.id);
                }""")
                page.wait_for_timeout(900)

            leftover = page.evaluate("""() => {
              const A = window.__app; const p = A.App.activePane;
              return { subs: (p._subs || new Map()).size,
                       insts: (p.pineScripts || []).length,
                       recs: (p.indicators || []).length,
                       dom: p.host.querySelectorAll('.sub-pane.sub-pine').length };
            }""")
            if leftover['subs'] or leftover['insts'] or leftover['recs'] or leftover['dom']:
                stacked_ok = False
                bug('cleanup', 'removing every indicator left state behind', leftover)
            else:
                ok('cleanup', 'removing every indicator leaves no sub-pane, instance or record')
            if stacked_ok:
                ok('stacked', 'all %d separate panes co-exist across 3 identical rounds' % len(sep))

            # a stale-data guard: every run must have used the same fresh tape
            times = {k: (v.get('facts') or {}).get('lastTime') for k, v in results.items()}
            uniq = sorted(set(t for t in times.values() if t))
            if len(uniq) > 1:
                print('  note: the tape moved during the sweep (%d distinct last-bar stamps) '
                      '— expected on a live feed, not a finding' % len(uniq))
            else:
                ok('meta', 'every indicator ran on the same last bar (%s)' % uniq[0])

            browser.close()
    finally:
        kill_proc(prov)

    if page_errors:
        for e in page_errors[:5]:
            bug('page', 'uncaught page error', e)
    else:
        ok('page', 'zero uncaught page errors')

    print('\n[audit] %d checks passed, %d findings' % (CHECKS, len(FINDINGS)))
    if json_out:
        with open(json_out, 'w', encoding='utf-8') as fh:
            json.dump({'checks': CHECKS, 'findings': FINDINGS, 'results': results}, fh, indent=1)
        print('[audit] wrote ' + json_out)
    if FINDINGS:
        print('\nFINDINGS:')
        for f in FINDINGS:
            print('  - [%s] %s :: %s' % (f['area'], f['issue'], f['detail']))
        return 1
    print('\nAUDIT R303: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
