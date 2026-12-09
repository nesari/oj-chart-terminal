"""Provider harness: exercises provider/mt5.py against a replayable MT5 package.

Run:  python -m unittest discover -s tests/provider -p "test_*.py" -v
or:   npm run check:mt5

No Windows terminal, broker login or MetaTrader5 package is required: each
test installs `tests/provider/mt5_fake.py` under the name `MetaTrader5` and
drives the bridge with a JSON-shaped scenario (the same schema a recorded
fixture uses, see record_mt5.py).
"""

import importlib.util
import os
import pathlib
import shutil
import sys
import tempfile
import time
import unittest

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parents[1]
PROVIDER = ROOT / 'provider'
# Real broker session recorded with record_mt5.py (account id/name/money
# redacted). Committed so every CI runner replays real symbol specs, bars and
# ticks — not just the synthetic scenarios above.
FIXTURE = HERE / 'fixtures' / 'mt5_session.json'

sys.path.insert(0, str(HERE))
sys.path.insert(0, str(PROVIDER))

import mt5_fake  # noqa: E402

_counter = [0]


def _symbol(name, **over):
    base = mt5_fake._price_base(name)
    digits = 5 if base < 10 else 2
    point = 1.0 / (10 ** digits)
    s = {
        'name': name, 'digits': digits, 'point': point, 'visible': True,
        'spread': 10, 'trade_contract_size': 100000 if base < 10 else 100,
        'trade_tick_value': 1.0, 'trade_tick_size': point,
        'volume_min': 0.01, 'volume_max': 100.0, 'volume_step': 0.01,
        'trade_stops_level': 0, 'trade_freeze_level': 0,
        'filling_mode': 1, 'trade_mode': 4, 'currency_profit': 'USD',
    }
    s.update(over)
    return s


def make_scenario(**over):
    sc = {
        'now': int(time.time()),
        'account': {
            'login': 900001, 'name': 'Harness', 'server': 'Acme-Live',
            'currency': 'USD', 'leverage': 100, 'balance': 10000.0,
            'equity': 10000.0, 'profit': 0.0, 'margin': 0.0,
            'margin_free': 10000.0, 'margin_level': 0.0,
        },
        'terminal': {
            'connected': True, 'trade_allowed': True, 'server': 'Acme-Live',
            'path': '', 'data_path': '', 'name': 'MetaTrader 5', 'build': 4000,
        },
        'symbols': [_symbol('EURUSD'), _symbol('XAUUSD'), _symbol('USDJPY')],
    }
    sc.update(over)
    return sc


def deal(ticket, pid, entry, profit, when, **over):
    d = {
        'ticket': ticket, 'order': ticket + 1000, 'time': int(when), 'type': 0,
        'entry': int(entry), 'position_id': int(pid), 'volume': 1.0,
        'price': 1.1, 'commission': -0.1, 'swap': 0.0, 'profit': float(profit),
        'symbol': 'EURUSD', 'comment': '', 'magic': 0, 'reason': 0, 'fee': 0.0,
    }
    d.update(over)
    return d


class ProviderHarness(unittest.TestCase):
    maxDiff = None

    def load(self, scenario=None, cache=False):
        """Fresh provider module + fake MT5 + isolated temp/OFF/cache paths."""
        _counter[0] += 1
        tmp = tempfile.mkdtemp(prefix='mt5-harness-')
        self.addCleanup(lambda p=tmp: shutil.rmtree(p, ignore_errors=True))
        os.environ['TEMP'] = tmp
        os.environ['TMP'] = tmp
        os.environ['MT5CHART_CACHE'] = '1' if cache else '0'
        os.environ['MT5CHART_CACHE_DIR'] = os.path.join(tmp, 'cache')
        broker = mt5_fake.install(scenario or make_scenario())
        sys.modules.pop('chart_cache', None)
        name = 'mt5_uut_%d' % _counter[0]
        spec = importlib.util.spec_from_file_location(name, PROVIDER / 'mt5.py')
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod, broker

    def broker_obj(self, mod, server='Acme-Live'):
        return mod.MT5Broker('', '', server, '')

    def connected(self, mod, broker, server='Acme-Live'):
        b = self.broker_obj(mod, server)
        self.assertTrue(b.connect())
        return b

    # ---- data path ---------------------------------------------------
    def test_native_bars_and_older_pagination(self):
        mod, _ = self.load()
        b = self.broker_obj(mod)
        bars = b.get_bars('EURUSD', 'M5', 60)
        self.assertEqual(len(bars), 60)
        self.assertEqual([x['time'] for x in bars], sorted(x['time'] for x in bars))
        self.assertTrue(all(set(x) == {'time', 'open', 'high', 'low', 'close', 'volume'} for x in bars))

        to = bars[0]['time']
        older = b.get_bars('EURUSD', 'M5', 50, to=to)
        self.assertEqual(len(older), 50)
        self.assertTrue(all(x['time'] < to for x in older))
        self.assertTrue(all(x['high'] >= x['low'] for x in bars))

    def test_fetch_range_is_exclusive_at_end(self):
        mod, _ = self.load()
        b = self.broker_obj(mod)
        frm = (int(time.time()) // 300) * 300 - 5 * 300
        to = frm + 5 * 300
        rows = b.fetch_range('EURUSD', 'M5', frm, to)
        self.assertEqual(len(rows), 5)
        self.assertTrue(all(frm <= r['time'] < to for r in rows))

    def test_app_built_m45_aggregates_m15(self):
        mod, _ = self.load()
        b = self.broker_obj(mod)
        to = (int(time.time()) // 2700) * 2700
        frm = to - 10 * 2700
        rows = b.fetch_range('EURUSD', 'M45', frm, to)
        self.assertEqual(len(rows), 10)
        self.assertTrue(all(r['time'] % 2700 == 0 for r in rows))
        self.assertTrue(all(r['high'] >= r['open'] and r['high'] >= r['close'] for r in rows))
        self.assertTrue(all(r['low'] <= r['open'] and r['low'] <= r['close'] for r in rows))

    def test_seconds_timeframe_is_built_from_ticks(self):
        mod, _ = self.load()
        b = self.broker_obj(mod)
        bars = b.get_bars('EURUSD', 'S1', 120)
        self.assertEqual(len(bars), 120)
        self.assertEqual([x['time'] for x in bars], sorted(x['time'] for x in bars))
        self.assertTrue(all(b2['time'] - b1['time'] == 1 for b1, b2 in zip(bars, bars[1:])))
        info = mod.ensure_symbol('EURUSD')[1]
        tick = mod.mt5.symbol_info_tick('EURUSD')
        self.assertGreater(info.digits, 0)
        self.assertGreater(tick.bid, 0)

    # ---- ROUND357: seconds timeframes must stay off the event loop's back --
    # User report: switching to S30 on a real broker froze the app for ~a minute
    # and then flooded the log. Seconds bars are aggregated from RAW TICKS, and
    # one 2500-bar request asked the terminal for 21 hours of ticks inside a
    # single copy_ticks_range call. The MetaTrader5 extension holds the GIL for
    # that whole call, so pings went unanswered, the stall watchdog closed the
    # socket and `trade` timed out behind the single data worker.
    #
    # These tests pin the three bounds that fix it. `_slow_terminal` below makes
    # a copy_ticks_range call cost time IN PROPORTION TO ITS WINDOW, which is
    # what the real one does (it downloads the missing ticks); a revert to one
    # big window therefore blows the wall-clock assertion instead of passing.

    @staticmethod
    def _slow_terminal(mod, seconds_per_hour=0.35):
        """Wrap copy_ticks_range so the cost tracks the window it asks for."""
        real = mod.mt5.copy_ticks_range
        windows = []

        def slow(sym, frm, to, flags=None):
            frm_ts = int(frm.timestamp()) if hasattr(frm, 'timestamp') else int(frm)
            to_ts = int(to.timestamp()) if hasattr(to, 'timestamp') else int(to)
            span = max(0, to_ts - frm_ts)
            windows.append(span)
            time.sleep(span / 3600.0 * seconds_per_hour)
            return real(sym, frm, to, flags) if flags is not None else real(sym, frm, to)

        mod.mt5.copy_ticks_range = slow
        return windows

    def test_seconds_request_is_capped(self):
        mod, _ = self.load()
        self.assertEqual(mod.SEC_TF_MAX_BARS['S30'], 1200)
        self.assertEqual(mod.SEC_TF_MAX_BARS['S1'], 900)
        sc = make_scenario(synthetic_tick_span=7 * 86400, synthetic_tick_step=10)
        mod, _ = self.load(sc)
        b = self.broker_obj(mod)
        # the renderer used to ask for 2500 S30 bars = 21 hours of ticks
        bars = b.get_bars('EURUSD', 'S30', 2500)
        self.assertLessEqual(len(bars), mod.SEC_TF_MAX_BARS['S30'], len(bars))
        self.assertGreater(len(bars), 100)

    def test_seconds_build_is_sliced_and_budgeted(self):
        sc = make_scenario(synthetic_tick_span=7 * 86400, synthetic_tick_step=10)
        mod, _ = self.load(sc)
        mod.TICK_BUILD_BUDGET = 1.0
        b = self.broker_obj(mod)
        windows = self._slow_terminal(mod, seconds_per_hour=0.35)
        t0 = time.time()
        bars = b.get_bars('EURUSD', 'S30', 1200)
        elapsed = time.time() - t0
        # Slabs, not one 10.5-hour download: every call is a slice, and the
        # build stops at the budget instead of running to completion.
        self.assertGreater(len(windows), 1, windows)
        self.assertLess(max(windows), 2 * 3600, windows)
        self.assertLess(elapsed, 2.0, elapsed)
        self.assertGreater(len(bars), 0)
        self.assertEqual([x['time'] for x in bars], sorted(x['time'] for x in bars))

    def test_seconds_build_returns_partial_instead_of_freezing(self):
        sc = make_scenario(synthetic_tick_span=7 * 86400, synthetic_tick_step=10)
        mod, _ = self.load(sc)
        mod.TICK_BUILD_BUDGET = 0.4
        b = self.broker_obj(mod)
        windows = self._slow_terminal(mod, seconds_per_hour=1.0)
        t0 = time.time()
        bars = b.get_bars('EURUSD', 'S30', 1200)
        elapsed = time.time() - t0
        # a partial window is the honest outcome; a frozen provider is not
        self.assertLess(elapsed, 1.5, elapsed)
        self.assertGreater(len(bars), 0)
        self.assertLess(len(bars), 1200)
        self.assertGreater(len(windows), 0)

    def test_empty_seconds_tail_is_not_downloaded_four_times(self):
        mod, _ = self.load()
        b = self.broker_obj(mod)
        calls = []

        def nothing(sym, frm, to, flags=None):
            calls.append(1)
            return None

        mod.mt5.copy_ticks_range = nothing
        self.assertEqual(b.get_bars('EURUSD', 'S30', 1200), [])
        first = len(calls)
        self.assertGreater(first, 0)
        # loadBars retries an empty answer 4 times, 1.5s apart; the retries must
        # not each start the same multi-second tick download over again
        for _ in range(3):
            self.assertEqual(b.get_bars('EURUSD', 'S30', 1200), [])
        self.assertEqual(len(calls), first, calls)

    # ---- ROUND359: fetch_range must not rot after a rename ----------------
    # User report: on S5 the candles stopped drawing and only the price line
    # moved, with `AttributeError: 'MT5Broker' object has no attribute
    # '_tick_bars_span'` in the log. ROUND357 renamed the builder to
    # `_tick_bars_window` but left ONE call site on the old name; `fetch_range`
    # caught the AttributeError and returned [], so every rebuild of the
    # FORMING bar produced no bars — the last candle froze while ticks kept
    # moving the price line, and axis-guard logged a divergence every 3s.
    #
    # The rename-proof test is deliberately name-agnostic: it walks the class
    # and fails if any method calls `self._something(...)` that the class does
    # not define. That catches the NEXT rename, not just this one.
    def test_no_method_calls_a_missing_self_method(self):
        mod, _ = self.load()
        import inspect
        import re
        missing = []
        for name, fn in inspect.getmembers(mod.MT5Broker, inspect.isfunction):
            try:
                src = inspect.getsource(fn)
            except (OSError, TypeError):
                continue
            for attr in re.findall(r'\bself\.(_[A-Za-z0-9_]+)\s*\(', src):
                if not hasattr(mod.MT5Broker, attr):
                    missing.append('%s -> %s' % (name, attr))
        self.assertEqual(missing, [], 'methods call undefined self methods: %s' % missing)

    def test_seconds_fetch_range_returns_bars(self):
        """`fetch_range` is the path chart_cache uses to rebuild the forming bar.
        If it answers [] the chart freezes on its last candle even though ticks
        keep arriving, which is exactly the reported symptom."""
        sc = make_scenario(synthetic_tick_span=3 * 86400, synthetic_tick_step=5)
        mod, _ = self.load(sc)
        b = self.broker_obj(mod)
        end = (int(time.time()) // 5) * 5
        rows = b.fetch_range('EURUSD', 'S5', end - 600, end)
        self.assertGreater(len(rows), 0, 'fetch_range returned no S5 bars')
        self.assertTrue(all(r['time'] % 5 == 0 for r in rows), [r['time'] for r in rows[:4]])
        self.assertTrue(all(end - 600 <= r['time'] < end for r in rows))

    def test_seconds_older_page_is_bounded_and_strictly_older(self):
        sc = make_scenario(synthetic_tick_span=7 * 86400, synthetic_tick_step=10)
        mod, _ = self.load(sc)
        b = self.broker_obj(mod)
        tail = b.get_bars('EURUSD', 'S30', 300)
        self.assertGreater(len(tail), 0)
        to = tail[0]['time']
        windows = self._slow_terminal(mod, seconds_per_hour=0.0)
        older = b.get_bars('EURUSD', 'S30', 300, to=to)
        self.assertGreater(len(older), 0)
        self.assertTrue(all(x['time'] < to for x in older))
        # a page asks for its own window (+2 days of gap slack), not the 7-day span
        cap = 300 * 30 + 2 * 86400
        self.assertTrue(all(w <= cap for w in windows), windows)

    def test_search_is_case_insensitive_and_prefers_visible(self):
        sc = make_scenario(symbols=[
            _symbol('EURUSD', visible=True),
            _symbol('USDJPY', visible=False),
            _symbol('XAUUSD', visible=True),
        ])
        mod, _ = self.load(sc)
        b = self.broker_obj(mod)
        self.assertEqual(b.search('usd'), ['EURUSD', 'XAUUSD', 'USDJPY'])
        self.assertEqual(b.search('eur'), ['EURUSD'])
        self.assertEqual(b.search(''), ['EURUSD', 'XAUUSD', 'USDJPY'])

    def test_ensure_symbol_resolves_case_and_reveals(self):
        sc = make_scenario(symbols=[_symbol('EURUSD', visible=False)])
        mod, _ = self.load(sc)
        sym, info = mod.ensure_symbol('eurusd')
        self.assertEqual(sym, 'EURUSD')
        self.assertIsNotNone(info)
        self.assertTrue(info.visible)
        self.assertIn('EURUSD', mod.ENSURED)
        b = self.broker_obj(mod)
        self.assertEqual(b.get_digits('EURUSD'), 5)
        self.assertEqual(b.get_digits('NOPE'), 5)

    def test_next_tick_shape_and_market_closed_gate(self):
        mod, _ = self.load()
        b = self.broker_obj(mod)
        tk = b.next_tick('EURUSD')
        self.assertIsNotNone(tk)
        self.assertEqual(len(tk), 6)
        price, vol, stamp, bid, ask, off = tk
        self.assertEqual(vol, 1)
        self.assertGreater(price, 0)
        self.assertEqual(price, bid)  # MT5 parity: BID is the painted price
        self.assertGreaterEqual(int(off), -14 * 3600)

        stale = make_scenario(quote_age={'EURUSD': 600})
        mod2, _ = self.load(stale)
        b2 = self.broker_obj(mod2)
        self.assertIsNone(b2.next_tick('EURUSD'))  # frozen quote -> closed market

        missing = make_scenario(symbols=[_symbol('EURUSD', no_quotes=True)])
        mod3, _ = self.load(missing)
        b3 = self.broker_obj(mod3)
        self.assertIsNone(b3.next_tick('EURUSD'))

    def test_cache_serves_the_same_tail_twice(self):
        mod, _ = self.load(cache=True)
        b = self.broker_obj(mod)
        first = b.get_bars('EURUSD', 'M5', 50)
        second = b.get_bars('EURUSD', 'M5', 50)
        self.assertEqual(first, second)
        self.assertEqual(len(first), 50)
        root = os.environ['MT5CHART_CACHE_DIR']
        files = []
        for dirpath, _dirs, names in os.walk(root):
            files.extend(os.path.join(dirpath, n) for n in names)
        self.assertTrue(files, 'chart cache should have persisted at least one entry')

    # ---- trading bridge ---------------------------------------------
    def test_account_spec_and_state_shapes(self):
        mod, broker = self.load()
        b = self.connected(mod, broker)

        acc = b.trade_rpc({'op': 'account'})
        self.assertTrue(acc['ok'])
        self.assertEqual(acc['data']['login'], 900001)
        self.assertEqual(acc['data']['currency'], 'USD')

        spec = b.trade_rpc({'op': 'spec', 'symbol': 'EURUSD'})
        self.assertTrue(spec['ok'])
        for key in ('symbol', 'digits', 'point', 'contract', 'tick_value', 'tick_size',
                    'vol_min', 'vol_max', 'vol_step', 'stops_level', 'freeze_level',
                    'filling_mask', 'trade_mode', 'currency_profit', 'bid', 'ask', 'spread'):
            self.assertIn(key, spec['data'])

        state = b.trade_rpc({'op': 'state'})
        self.assertTrue(state['ok'])
        self.assertEqual(state['data']['account']['balance'], 10000.0)
        self.assertEqual(state['data']['positions'], [])
        self.assertEqual(state['data']['orders'], [])
        self.assertEqual(b.trade_rpc({'op': 'positions'})['data'], {'positions': []})
        self.assertEqual(b.trade_rpc({'op': 'orders'})['data'], {'orders': []})

    def test_market_order_creates_position_and_deal(self):
        mod, broker = self.load()
        b = self.connected(mod, broker)
        r = b.trade_rpc({'op': 'order_send', 'symbol': 'EURUSD', 'volume': 0.25,
                         'order_type': 0, 'sl': 1.0, 'tp': 1.2})
        self.assertTrue(r['ok'], r)
        self.assertEqual(r['data']['retcode'], 10009)
        self.assertGreater(r['data']['position'], 0)

        rows = b.trade_rpc({'op': 'positions'})['data']['positions']
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['symbol'], 'EURUSD')
        self.assertEqual(rows[0]['type'], 0)
        self.assertEqual(rows[0]['volume'], 0.25)
        self.assertEqual(len(broker.deals), 1)
        self.assertEqual(broker.deals[0]['entry'], 0)

    def test_pending_order_modify_and_cancel(self):
        mod, broker = self.load()
        b = self.connected(mod, broker)
        price = mod.mt5.symbol_info_tick('EURUSD').bid - 0.0100
        r = b.trade_rpc({'op': 'order_send', 'symbol': 'EURUSD', 'volume': 0.10,
                         'order_type': 2, 'price': price, 'sl': price - 0.005,
                         'tp': price + 0.010})
        self.assertTrue(r['ok'], r)
        self.assertGreater(r['data']['order'], 0)

        pend = b.trade_rpc({'op': 'orders'})['data']['orders']
        self.assertEqual(len(pend), 1)
        self.assertEqual(pend[0]['price'], price)
        self.assertEqual(pend[0]['filled'], 0)

        ticket = pend[0]['ticket']
        mod_r = b.trade_rpc({'op': 'order_modify', 'ticket': ticket,
                             'price': price - 0.001, 'sl': price - 0.006})
        self.assertTrue(mod_r['ok'], mod_r)
        self.assertEqual(b.trade_rpc({'op': 'orders'})['data']['orders'][0]['price'], price - 0.001)

        can = b.trade_rpc({'op': 'order_cancel', 'ticket': ticket})
        self.assertTrue(can['ok'], can)
        self.assertEqual(b.trade_rpc({'op': 'orders'})['data']['orders'], [])

    def test_close_partial_then_full_and_close_all(self):
        mod, broker = self.load()
        b = self.connected(mod, broker)
        open_r = b.trade_rpc({'op': 'order_send', 'symbol': 'EURUSD', 'volume': 1.0,
                              'order_type': 0})
        ticket = open_r['data']['position']

        part = b.trade_rpc({'op': 'close', 'ticket': ticket, 'volume': 0.4})
        self.assertTrue(part['ok'], part)
        pos = b.trade_rpc({'op': 'positions'})['data']['positions']
        self.assertEqual(len(pos), 1)
        self.assertAlmostEqual(pos[0]['volume'], 0.6, places=8)

        full = b.trade_rpc({'op': 'close', 'ticket': ticket, 'volume': 0})
        self.assertTrue(full['ok'], full)
        self.assertEqual(b.trade_rpc({'op': 'positions'})['data']['positions'], [])

        b.trade_rpc({'op': 'order_send', 'symbol': 'EURUSD', 'volume': 0.1, 'order_type': 0})
        b.trade_rpc({'op': 'order_send', 'symbol': 'XAUUSD', 'volume': 0.1, 'order_type': 0})
        all_r = b.trade_rpc({'op': 'close_all', 'symbol': 'EURUSD'})
        self.assertTrue(all_r['ok'])
        self.assertEqual(all_r['data']['closed'], 1)
        self.assertEqual(len(b.trade_rpc({'op': 'positions'})['data']['positions']), 1)
        self.assertEqual(b.trade_rpc({'op': 'state'})['data']['positions'][0]['symbol'], 'XAUUSD')

    def test_modify_sltp(self):
        mod, broker = self.load()
        b = self.connected(mod, broker)
        r = b.trade_rpc({'op': 'order_send', 'symbol': 'EURUSD', 'volume': 0.2, 'order_type': 1})
        ticket = r['data']['position']
        m = b.trade_rpc({'op': 'modify_sltp', 'ticket': ticket, 'sl': 1.1234, 'tp': 1.0987})
        self.assertTrue(m['ok'], m)
        row = b.trade_rpc({'op': 'positions'})['data']['positions'][0]
        self.assertAlmostEqual(row['sl'], 1.1234, places=6)
        self.assertAlmostEqual(row['tp'], 1.0987, places=6)

    def test_invalid_trade_requests(self):
        mod, broker = self.load()
        b = self.connected(mod, broker)
        cases = [
            ({'op': 'spec', 'symbol': 'NOPE'}, 'unknown symbol'),
            ({'op': 'order_send', 'symbol': 'NOPE', 'volume': 1, 'order_type': 0}, 'unknown symbol'),
            ({'op': 'order_send', 'symbol': 'EURUSD', 'volume': 0, 'order_type': 0}, 'Invalid volume'),
            ({'op': 'order_send', 'symbol': 'EURUSD', 'volume': 1, 'order_type': 9}, 'Invalid order type'),
            ({'op': 'order_send', 'symbol': 'EURUSD', 'volume': 1, 'order_type': 2, 'price': 0}, 'Invalid price'),
            ({'op': 'order_send', 'symbol': 'EURUSD', 'volume': 1, 'order_type': 6, 'price': 1.1}, 'Stop-limit'),
            ({'op': 'close', 'ticket': 42}, 'not found'),
            ({'op': 'modify_sltp', 'ticket': 42}, 'not found'),
            ({'op': 'order_modify', 'ticket': 42}, 'not found'),
            ({'op': 'nope'}, 'Unknown trade op'),
        ]
        for msg, expected in cases:
            r = b.trade_rpc(msg)
            self.assertFalse(r['ok'], msg)
            self.assertIn(expected, r['error'], msg)

        noquote = make_scenario(symbols=[_symbol('EURUSD', no_quotes=True)])
        mod2, broker2 = self.load(noquote)
        b2 = self.connected(mod2, broker2)
        r = b2.trade_rpc({'op': 'order_send', 'symbol': 'EURUSD', 'volume': 1, 'order_type': 0})
        self.assertFalse(r['ok'])
        self.assertIn('No quotes', r['error'])

    def test_invalid_fill_retry_and_hard_api_error(self):
        mod, broker = self.load()
        b = self.connected(mod, broker)
        broker.order_fail = [10030]  # INVALID_FILL -> provider must retry once
        r = b.trade_rpc({'op': 'order_send', 'symbol': 'EURUSD', 'volume': 0.1, 'order_type': 0})
        self.assertTrue(r['ok'], r)
        self.assertEqual(broker.order_send_calls, 2)

        mod2, broker2 = self.load()
        b2 = self.connected(mod2, broker2)
        broker2.order_none = 1
        broker2.last_error_value = (10027, 'Autotrading disabled')
        r2 = b2.trade_rpc({'op': 'order_send', 'symbol': 'EURUSD', 'volume': 0.1, 'order_type': 0})
        self.assertFalse(r2['ok'])
        self.assertIn('Algo Trading', r2['error'])

    def test_history_backfills_missing_entry_and_summarizes(self):
        now = int(time.time())
        deals = [
            deal(1, 5, 1, 25.0, now - 500),
            deal(2, 5, 0, 0.0, now - 20000),
            deal(3, 6, 1, -10.0, now - 600),
            deal(4, 6, 0, 0.0, now - 21000),
        ]
        sc = make_scenario(now=now, deals=deals)
        mod, broker = self.load(sc)
        b = self.connected(mod, broker)
        r = b.trade_rpc({'op': 'history', 'from': now - 10000, 'to': now})
        self.assertTrue(r['ok'])
        data = r['data']
        self.assertEqual(len(data['deals']), 4)          # two OUT + two backfilled IN
        self.assertEqual(len([d for d in data['deals'] if d['entry'] == 0]), 2)
        self.assertEqual(data['summary']['trades'], 2)
        self.assertEqual(data['summary']['wins'], 1)
        self.assertAlmostEqual(data['summary']['profit'], 14.8, places=6)

    # ---- server tree / offset helpers -----------------------------------------
    def test_servers_dat_parse_and_fallback(self):
        mod, broker = self.load()
        b = self.broker_obj(mod, server='Acme-Live')
        self.assertEqual(b.server_entries(), [{'name': 'Acme-Live'}])

        harvest = [(0, 'Acme-Live'), (1, 'acme-live.com:443'),
                   (2, 'Acme-Live2'), (3, 'acme2.com:443'),
                   (4, 'OtherBroker-Live'), (5, 'other.com:443')]
        tree = mod._srv_tree(harvest, 'Acme-Live')
        self.assertEqual(tree, {'Acme-Live': ['acme-live.com:443'],
                                'Acme-Live2': ['acme2.com:443']})

        names = ['Acme-Live', 'acme-live.com:443', 'Acme-Live2', 'acme2.com:443']
        blob = b''.join(len(n).to_bytes(4, 'little') + n.encode('latin-1') for n in names)
        found = [s for _, s in mod._srv_harvest(blob)]
        self.assertIn('Acme-Live', found)
        self.assertIn('acme-live.com:443', found)

        self.assertEqual(mod._srv_addr('host.example.com:443'), 'host.example.com:443')
        self.assertIsNone(mod._srv_addr('Acme-Live'))
        self.assertIsNone(mod._srv_addr('host.example.com:99999'))

    def test_offset_quantization_and_snap(self):
        mod, _ = self.load()
        self.assertTrue(mod._quantized(7140))
        self.assertTrue(mod._quantized(7200))
        self.assertFalse(mod._quantized(7350))
        self.assertEqual(mod._snap_off(7140), 7200)
        self.assertEqual(mod._snap_off(7141), 7200)
        self.assertEqual(mod._snap_off(-10830), -10800)

    @unittest.skipUnless(os.environ.get('MT5_FIXTURE'),
                         'set MT5_FIXTURE=<recorded.json> to replay a real session')
    def test_replay_recorded_fixture(self):
        sc = mt5_fake.load_scenario(os.environ['MT5_FIXTURE'])
        mod, broker = self.load(sc)
        b = self.broker_obj(mod, server=sc.get('account', {}).get('server', '') or 'Acme-Live')
        sym = sc['symbols'][0]['name']
        tf = next(iter(sc.get('bars', {}).get(sym) or {'M5': []}))
        recorded = sc['bars'][sym][tf]
        if not recorded:
            self.skipTest('fixture has no bars for the first symbol')
        want = min(100, len(recorded))
        rows = b.raw_bars(sym, tf, want)
        self.assertEqual(len(rows), min(len(recorded), max(50, want)))
        self.assertEqual(rows[-1]['time'], recorded[-1][0])
        self.assertAlmostEqual(rows[-1]['close'], recorded[-1][4], places=6)

        spec = b.trade_rpc({'op': 'spec', 'symbol': sym})
        if spec.get('ok'):
            self.assertEqual(spec['data']['symbol'], sym)

    def test_replay_committed_real_fixture(self):
        """The committed real-broker fixture replays on every OS/CI runner.

        Unlike `test_replay_recorded_fixture` (MT5_FIXTURE, private sessions)
        this always runs: the fixture is recorded from a live terminal, so it
        pins the shapes a real broker actually returns (symbol suffix-free
        names, digits/point, 5 native timeframes, real ticks) and catches any
        change that only works against synthetic scenarios.
        """
        if not FIXTURE.exists():
            self.skipTest('committed fixture missing: ' + str(FIXTURE))
        sc = mt5_fake.load_scenario(str(FIXTURE))
        self.assertTrue(sc.get('symbols'), 'fixture carries symbol specs')

        sym = sc['symbols'][0]['name']
        tfs = sc.get('bars', {}).get(sym) or {}
        if not tfs:
            self.skipTest('fixture has no bars for the first symbol')
        tf = 'M5' if 'M5' in tfs else next(iter(tfs))
        recorded = tfs[tf]
        self.assertGreaterEqual(len(recorded), 50, 'fixture is big enough to page')

        mod, broker = self.load(sc)
        server = sc.get('account', {}).get('server', '') or 'Acme-Live'
        b = self.connected(mod, broker, server)

        # Newest page: last bar must be the recorded bar, value-exact.
        rows = b.raw_bars(sym, tf, 100)
        self.assertEqual(len(rows), 100)
        self.assertEqual(rows[-1]['time'], recorded[-1][0])
        self.assertAlmostEqual(rows[-1]['close'], recorded[-1][4], places=6)
        self.assertEqual([r['time'] for r in rows], sorted(r['time'] for r in rows))

        # Older-page pagination against real data (to is exclusive).
        older = b.raw_bars(sym, tf, 50, to=rows[0]['time'])
        self.assertEqual(len(older), 50)
        self.assertTrue(all(r['time'] < rows[0]['time'] for r in older))

        # Real broker spec round-trips through trade_rpc.
        spec = b.trade_rpc({'op': 'spec', 'symbol': sym})
        self.assertTrue(spec.get('ok'), spec.get('error'))
        self.assertEqual(spec['data']['symbol'], sym)
        self.assertEqual(int(spec['data']['digits']), int(sc['symbols'][0]['digits']))
        self.assertAlmostEqual(float(spec['data']['point']), float(sc['symbols'][0]['point']), places=10)


if __name__ == '__main__':
    unittest.main(verbosity=2)
