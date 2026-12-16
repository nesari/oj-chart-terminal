"""ROUND363 — the chart cache must never freeze a hole (provider/chart_cache.py).

User report (v1.9.297, XAUUSD M5): "candles from 9 Dec are missing, the chart
gaps until 15 Dec" while the terminal's own chart was complete. Cause: the
cache's tail merge trusted the raw answer to cover the WHOLE asked window.
MT5 does not promise that — a terminal that has just started answers a wide
copy_rates_range with only the part it already has (measured: the merge stored
`...9 Dec 20:10` + `15 Dec 01:00...` and every later open rebuilt from the new
last bar, so the 1497-bar hole became permanent).

These tests drive ChartCache with a StubBroker that reproduces the source
semantics (windows, halts that the source genuinely cannot fill, a "mid-sync"
terminal that truncates the first wide answer) and assert:

  1. a partial tail answer is repaired in the SAME serve (no hole reaches the
     chart)
  2. an entry already poisoned by an older build heals on the next open
  3. a genuine closure is probed once and then remembered — a repeated open
     costs ZERO source calls for it
  4. a remembered closure is re-probed after PROBE_TTL (history can arrive late)
  5. tick timeframes are never hole-probed (their tail path restarts the era)
  6. healed entries stay sorted, unique and one contiguous span
  7. the paged ("load older") path heals too

Run: python -m unittest tests.provider.test_round363_cache_hole -v
  or: npm run check:mt5
"""
import os
import sys
import tempfile
import shutil
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, os.path.join(ROOT, 'provider'))

from provider_common import TF_SEC, bucket_start        # noqa: E402
import chart_cache                                       # noqa: E402
from chart_cache import ChartCache                      # noqa: E402

# The suite also runs against the pre-ROUND363 module (breaking proof), where
# these constants do not exist yet.
PROBE_TTL = getattr(chart_cache, 'PROBE_TTL', 6 * 3600)

SERVER = 'Hole-Server'
# A weekday, 12:00 UTC, whole hour — anchored near real time so the sweep's
# time.time() comparison treats the entries as fresh.
NOW = int(time.time())
NOW -= NOW % 3600
while time.gmtime(NOW).tm_wday >= 5:
    NOW += 86400
START = NOW - 30 * 86400


class StubBroker:
    """The raw provider surface ChartCache relies on.

    The market is always open (no weekend noise) so the only holes in the bar
    list are the ones a test creates: `halt` = a window the source genuinely
    cannot fill (a real market closure), `sync_from` = the first wide answer
    of a terminal that has only the current session (the measured failure)."""

    def __init__(self, now=NOW, start=START, halt=None):
        self.now = int(now)
        self.start = int(start)
        self.halt = halt
        self.range_calls = []
        self.raw_calls = []
        self.sync_from = None
        self.truncated = False

    # -- clock / identity ------------------------------------------------
    def now_epoch(self):
        return self.now

    def cache_server(self):
        return SERVER

    def mt5_history_dir(self):
        return None

    # -- bars ------------------------------------------------------------
    def window(self, tf, frm, to):
        sec = TF_SEC[tf]
        t = bucket_start(tf, frm)
        out = []
        while t < to:
            if not (self.halt and self.halt[0] <= t < self.halt[1]):
                px = 2000.0 + (t - START) * 1e-3
                out.append({'time': t, 'open': px, 'high': px + 1, 'low': px - 1,
                            'close': px + 0.5, 'volume': 100})
            t += sec
        return out

    def raw_bars(self, sym, tf, count, to=None):
        self.raw_calls.append((sym, tf, count, to))
        end = self.now if to is None else int(to)
        return self.window(tf, self.start, end + 1)[-int(count):]

    def fetch_range(self, sym, tf, frm, to):
        frm, to = int(frm), int(to)
        self.range_calls.append((frm, to))
        if to <= frm:
            return []
        frm = max(frm, self.start)
        if self.sync_from is not None and not self.truncated:
            # the mid-sync terminal: the first answer is only what it has
            self.truncated = True
            frm = max(frm, int(self.sync_from))
        if frm >= to:
            return []
        return self.window(tf, frm, to)


def new_cache(root):
    c = ChartCache(root=root, agg_tf={}, tick_span={'S1': 3 * 3600, 'S30': 7 * 86400})
    # Other provider suites leave MT5CHART_CACHE=0 in the shared process env;
    # these tests are about the cache engine itself, so it is always on here.
    c.enabled = True
    return c


def holes(bars, sec):
    return [(a['time'], b['time']) for a, b in zip(bars, bars[1:])
            if b['time'] - a['time'] > sec * 2]


class Round363CacheHole(unittest.TestCase):

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='cdc363-')

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    # 1 ---------------------------------------------------------------
    def test_partial_tail_answer_is_repaired_in_the_same_serve(self):
        """The measured failure: the raw answer starts at the current session."""
        b = StubBroker()
        c = new_cache(self.tmp)
        first = c.serve_bars(b, 'XAUUSD', 'M5', 4000)
        self.assertEqual(holes(first, 300), [])
        self.assertEqual(len(first), 4000)

        # Three days later the chart is reopened; the terminal was restarted a
        # moment ago and answers only the last 2 hours of a 3-day window.
        b.now = NOW + 3 * 86400
        b.sync_from = b.now - 2 * 3600
        bars = c.serve_bars(b, 'XAUUSD', 'M5', 4000)

        self.assertEqual(holes(bars, 300), [],
                         'a partial raw answer must not reach the chart')
        self.assertEqual(bars[-1]['time'], bucket_start('M5', b.now))
        self.assertEqual(len(bars), 4000)
        self.assertTrue(b.truncated, 'the stub must have truncated one answer')

    # 2 ---------------------------------------------------------------
    def test_entry_poisoned_by_an_older_build_heals_on_the_next_open(self):
        """A stored hole (v1.9.297 on disk) is repaired when it is served."""
        b = StubBroker()
        c = new_cache(self.tmp)
        c.serve_bars(b, 'XAUUSD', 'M5', 4000)

        key = (b.cache_server(), 'XAUUSD', 'M5')
        ent = c._load(key)
        gap_from = b.now - 3 * 86400
        ent['bars'] = [x for x in ent['bars'] if not (gap_from < x['time'] < gap_from + 3 * 86400)]
        ent['dirty'] = True
        c._save(key, ent, force=True)
        before = len(ent['bars'])
        self.assertGreater(len(holes(ent['bars'], 300)), 0, 'the fixture must hold a hole')

        c2 = new_cache(self.tmp)          # app restarted after the update
        bars = c2.serve_bars(b, 'XAUUSD', 'M5', 4000)
        self.assertEqual(holes(bars, 300), [], 'the stored hole must be healed')
        healed = c2._load(key)
        self.assertGreater(len(healed['bars']), before)
        times = [x['time'] for x in healed['bars']]
        self.assertEqual(times, sorted(set(times)))

    # 3 ---------------------------------------------------------------
    def test_genuine_closure_is_probed_once_then_remembered(self):
        halt = (NOW - 6 * 86400, NOW - 4 * 86400)
        b = StubBroker(halt=halt)
        c = new_cache(self.tmp)
        c.serve_bars(b, 'XAUUSD', 'M5', 4000)      # first serve probes it
        probed = c._load((SERVER, 'XAUUSD', 'M5'))['hdr'].get('probed') or []
        self.assertTrue(probed, 'the empty window must be remembered')
        self.assertIn(halt[0] - 300, [int(t) for t, _ in probed],
                      'the probe marker is keyed by the hole start')

        b.range_calls.clear()
        c2 = new_cache(self.tmp)                   # next open, same hour
        bars = c2.serve_bars(b, 'XAUUSD', 'M5', 4000)
        self.assertEqual(len(bars), 4000)
        self.assertEqual(holes(bars, 300), [(halt[0] - 300, halt[1])],
                         'the real closure stays (it is real)')
        self.assertNotIn((halt[0] - 300, halt[1]), b.range_calls,
                         'a confirmed closure must not be re-asked on every open')

    # 4 ---------------------------------------------------------------
    def test_a_remembered_closure_is_reprobed_after_the_ttl(self):
        halt = (NOW - 6 * 86400, NOW - 4 * 86400)
        b = StubBroker(halt=halt)
        c = new_cache(self.tmp)
        c.serve_bars(b, 'XAUUSD', 'M5', 4000)

        key = (SERVER, 'XAUUSD', 'M5')
        ent = c._load(key)
        remembered = ent['hdr'].get('probed') or []
        if not remembered:
            self.fail('no closure marker to expire — nothing was remembered')
        old = int(time.time()) - PROBE_TTL - 60
        ent['hdr']['probed'] = [[int(t), old] for t, _ in remembered]
        c._save(key, ent, force=True)

        b.range_calls.clear()
        c2 = new_cache(self.tmp)
        c2.serve_bars(b, 'XAUUSD', 'M5', 4000)
        self.assertIn((halt[0] - 300, halt[1]), b.range_calls,
                      'closed windows must be re-asked once the TTL expires')

    # 5 ---------------------------------------------------------------
    def test_tick_timeframes_are_not_hole_probed(self):
        b = StubBroker()
        c = new_cache(self.tmp)
        c.serve_bars(b, 'XAUUSD', 'S1', 500)
        key = (SERVER, 'XAUUSD', 'S1')
        ent = c._load(key)
        cut = ent['bars'][len(ent['bars']) // 2]['time']
        ent['bars'] = [x for x in ent['bars'] if not (cut - 60 < x['time'] < cut + 600)]
        ent['dirty'] = True
        c._save(key, ent, force=True)

        b.range_calls.clear()
        c2 = new_cache(self.tmp)
        c2.serve_bars(b, 'XAUUSD', 'S1', 500)
        ent2 = c2._load(key)
        self.assertFalse(ent2['hdr'].get('probed'),
                         'a seconds series must never be hole-probed (tick walk)')
        self.assertLessEqual(len(b.range_calls), 1,
                             'only the normal tail rebuild may run: %s' % (b.range_calls,))

    # 6 ---------------------------------------------------------------
    def test_healed_span_stays_one_sorted_unique_span(self):
        b = StubBroker()
        c = new_cache(self.tmp)
        c.serve_bars(b, 'EURUSD', 'M15', 1500)
        key = (SERVER, 'EURUSD', 'M15')
        ent = c._load(key)
        cut = ent['bars'][len(ent['bars']) // 3]['time']
        ent['bars'] = [x for x in ent['bars'] if abs(x['time'] - cut) > 3 * 3600]
        c._save(key, ent, force=True)

        c2 = new_cache(self.tmp)
        bars = c2.serve_bars(b, 'EURUSD', 'M15', 1500)
        times = [x['time'] for x in bars]
        self.assertEqual(times, sorted(set(times)))
        self.assertEqual(holes(bars, 900), [])
        self.assertTrue(all(t % 900 == 0 for t in times))

    # 7 ---------------------------------------------------------------
    def test_paged_path_heals_as_well(self):
        b = StubBroker()
        c = new_cache(self.tmp)
        c.serve_bars(b, 'XAUUSD', 'M5', 3000)
        key = (SERVER, 'XAUUSD', 'M5')
        ent = c._load(key)
        cut = ent['bars'][len(ent['bars']) // 4]['time']
        ent['bars'] = [x for x in ent['bars'] if not (cut < x['time'] < cut + 2 * 86400)]
        c._save(key, ent, force=True)

        c2 = new_cache(self.tmp)
        page = c2.serve_bars(b, 'XAUUSD', 'M5', 2000, to=ent['bars'][-1]['time'])
        self.assertEqual(holes(page, 300), [], 'older pages must be healed too')


if __name__ == '__main__':
    unittest.main(verbosity=2)
