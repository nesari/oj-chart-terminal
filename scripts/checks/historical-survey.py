"""Measure the REAL pass rate of the HISTORICAL list.

Not a gate — a survey. It answers the only question that matters about the 100
suites nobody runs: how many of them still pass today? Anything else (a list, a
flag, a claim in a doc) is bookkeeping until this number exists.
"""
import os
import re
import subprocess
import sys
import time

ROOT = r'C:\Users\amirh\Desktop\test'
GATE = os.path.join(ROOT, 'scripts', 'checks', 'e2e-gate.mjs')
DIR = os.path.join(ROOT, 'tests', 'archive', 'e2e')
OUT = r'C:\Users\amirh\AppData\Local\Temp\opencode\historical-survey.json'


def historical():
    src = open(GATE, encoding='utf-8').read()
    m = re.search(r'const HISTORICAL = \[(.*?)\n\];', src, re.S)
    return re.findall(r"'([^']+\.py)'", m.group(1))


def main():
    suites = historical()
    limit = int(sys.argv[1]) if len(sys.argv) > 1 else len(suites)
    suites = suites[:limit]
    print('[survey] %d suite(s)' % len(suites), flush=True)
    results = []
    t_start = time.time()
    for i, f in enumerate(suites, 1):
        t0 = time.time()
        try:
            p = subprocess.run([sys.executable, os.path.join(DIR, f)],
                               capture_output=True, text=True, cwd=ROOT, timeout=180)
            code = p.returncode
            out = (p.stdout or '') + (p.stderr or '')
        except subprocess.TimeoutExpired:
            code = 124
            out = '(timeout)'
        ms = int((time.time() - t0) * 1000)
        # a crash is not a failing assertion: separate them honestly
        if code == 0:
            kind = 'pass'
        elif 'Traceback (most recent call last)' in out:
            kind = 'crash'
        elif code == 124:
            kind = 'timeout'
        else:
            kind = 'fail'
        tail = ''
        for line in out.splitlines():
            if 'FAIL' in line or 'Error' in line:
                tail = line.strip()[:120]
        results.append({'file': f, 'code': code, 'kind': kind, 'ms': ms, 'tail': tail})
        print('%3d/%d %-7s %-44s %6dms %s' % (i, len(suites), kind, f, ms, tail), flush=True)

    counts = {}
    for r in results:
        counts[r['kind']] = counts.get(r['kind'], 0) + 1
    print('\n[survey] %s  (%ds total)' % (counts, int(time.time() - t_start)), flush=True)
    if limit >= len(suites):
        import json
        json.dump({'counts': counts, 'results': results}, open(OUT, 'w', encoding='utf-8'), indent=1)
        print('[survey] saved ' + OUT, flush=True)
    else:
        print('[survey] partial run (' + str(len(suites)) + ' of the list) - result not saved', flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
