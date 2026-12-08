#!/usr/bin/env python3
"""ROUND354 — the flake gate: run the SAME panel suites under LOAD and require green.

The whole point of replacing fixed sleeps with condition waits is that a suite
survives a busy machine. Proving that needs a busy machine, so this runs N CPU
hogs while the suites run, which is exactly the condition that made a fixed 400ms
sleep read a stale DOM.

A suite that only passes when nothing else is running is not a gate; it is a
coin flip. This proves the difference.

Run: python scripts/checks/e2e-load-gate.py [--suites N] [--workers N]
"""
import argparse
import multiprocessing as mp
import os
import re
import socket
import subprocess
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DIR = os.path.join(ROOT, 'tests', 'archive', 'e2e')

# The suites that were originally flaky, plus a control that was never flaky.
SUITES = [
    'e2e_round311_watchlist_rows.py',
    'e2e_round305_command_palette.py',
    'e2e_round307_shortcuts.py',
    'e2e_round306_chart_menu.py',
    'e2e_round312_datawindow.py',
    'e2e_round319_ladder.py',
    'e2e_round310_watchlists.py',
    'e2e_round309_consistency.py',
    # ROUND354: these three place real orders and were the suites whose failure
    # only appeared in the full panel run, never standalone — the exact case this
    # gate exists to reproduce.
    'e2e_round320_trailing.py',
    'e2e_round321_oco.py',
    'e2e_round323_history_csv.py',
    # ROUND356: the volume profile failed the tag run with ink=21 because the
    # overlay painter only runs inside the chart's render loop, and a quiet chart
    # may not paint for seconds. Added here so the "quiet chart" condition is
    # exercised under load.
    'e2e_round338_volume_profile.py',
]


def burn(stop_at):
    """A CPU hog: keeps one core busy until `stop_at` (epoch seconds)."""
    x = 0
    while time.time() < stop_at:
        for _ in range(50000):
            x = (x * 1103515245 + 12345) & 0x7FFFFFFF
    return x


def port_free(port):
    try:
        with socket.create_connection(('127.0.0.1', port), 0.3):
            return False
    except OSError:
        return True


def run_one(name):
    p = subprocess.run([sys.executable, os.path.join(DIR, name)],
                       capture_output=True, text=True, cwd=ROOT, timeout=420)
    tail = [l for l in (p.stdout or '').splitlines() if 'all green' in l or 'FAILED' in l]
    return name, p.returncode == 0, (tail[-1] if tail else (p.stdout or p.stderr or '')[-200:]), p


BOOT_TIMEOUT = re.compile(
    r'Page\.wait_for_selector: Timeout|wait_for_selector.*Timeout \d+ms exceeded'
    r'|ERR_CONNECTION_REFUSED|ECONNREFUSED|did not start|did not come up',
    re.I,
)
# a suite that reached its own assertions must never be retried — the real gate
# (`scripts/checks/e2e-gate.mjs`) uses exactly this rule, and this load gate has
# to agree with it or it reports a failure the gate would have accepted.
ASSERT_FAIL = re.compile(r'^\s+(?:FAIL|  FAIL)', re.M)


def looks_like_boot_timeout(p):
    out = (p.stdout or '') + '\n' + (p.stderr or '')
    return bool(BOOT_TIMEOUT.search(out)) and not ASSERT_FAIL.search(p.stdout or '')


def run_with_retry(name, attempts=4):
    """Mirror `runWithRetry` in the real gate: boot timeouts retry, real failures do not."""
    last = None
    for i in range(attempts):
        if i:
            print('     (boot timeout, retry %d/%d)' % (i, attempts - 1), flush=True)
            time.sleep(8 * i)
        n, ok, tail, p = run_one(name)
        last = (n, ok, tail)
        if ok or not looks_like_boot_timeout(p):
            return last
    return last


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--workers', type=int, default=max(2, (os.cpu_count() or 2)))
    ap.add_argument('--suites', type=int, default=len(SUITES))
    ap.add_argument('--no-load', action='store_true')
    a = ap.parse_args()

    suites = SUITES[:a.suites]
    stop_at = time.time() + 600
    procs = []
    if not a.no_load:
        for _ in range(a.workers):
            pr = mp.Process(target=burn, args=(stop_at,))
            pr.daemon = True
            pr.start()
            procs.append(pr)
        print(f'[load] {len(procs)} CPU hogs running')

    bad = []
    try:
        for name in suites:
            t0 = time.time()
            n, ok, tail = run_with_retry(name)
            print(('  ok ' if ok else '  FAIL ') + n + f'  {int((time.time() - t0) * 1000)}ms  {tail}')
            if not ok:
                bad.append(n)
    finally:
        for pr in procs:
            pr.terminate()

    print()
    if bad:
        print(f'[load] {len(bad)} suite(s) FAILED under load: ' + ', '.join(bad))
        return 1
    print(f'[load] all {len(suites)} suite(s) green under load ({len(procs)} hogs)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
