"""Shared teardown for the archived Playwright suites.

Windows `Popen.terminate()` only signals the direct child; the demo provider
spawns nothing today, but the pattern still leaks when a suite times out (the
parent is killed before its `finally` runs). Running a dozen suites back to
back on a 2-vCPU CI runner then piles up dead Python processes and the next
suite's page never reaches `#app:not(.hidden)`.

`kill_proc()` uses `taskkill /T /F` on Windows (whole tree) and SIGKILL
elsewhere. Import it in a suite's `finally`:

    from e2e_teardown import kill_proc
    finally:
        kill_proc(prov)

Keep this dependency-free: the suites must run with a bare Python 3.
"""
import os
import signal
import subprocess
import sys
import time


def kill_proc(proc, timeout=5):
    """Terminate `proc` and every child it spawned (best effort, never raises)."""
    if proc is None:
        return
    try:
        if proc.poll() is not None:
            return
    except Exception:
        pass
    try:
        if os.name == 'nt':
            subprocess.run(['taskkill', '/pid', str(proc.pid), '/T', '/F'],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                           timeout=timeout)
        else:
            try:
                os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
            except Exception:
                proc.kill()
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass
    try:
        proc.wait(timeout=timeout)
    except Exception:
        pass


def kill_all(procs):
    for p in (procs or []):
        kill_proc(p)


def settle(page, js, timeout=4000, interval=40):
    """Wait until the page-side expression `js` is truthy.

    ROUND354: the archived suites were full of `wait_for_timeout(400)` — a FIXED
    sleep after an action. On an idle machine 400ms is generous; on a loaded one
    (a dozen Chromium instances in sequence, a 2-vCPU runner, a busy dev box) the
    same work takes 900ms and the very next `evaluate()` reads a DOM that has not
    updated yet. That is the flake this gate kept reporting, and the fix is to wait
    for the CONDITION rather than for a guessed duration.

    Returns True if the predicate became true, False on timeout — never raises, so
    the calling `check()` still produces its own readable message.
    """
    deadline = time.time() + (timeout / 1000.0)
    while True:
        try:
            if page.evaluate(js):
                return True
        except Exception:
            pass
        if time.time() >= deadline:
            return False
        time.sleep(interval / 1000.0)


def settle_dialog(page, timeout=4000):
    """Wait for ANY visible dialog backdrop (the convention every dialog follows)."""
    return settle(page, "() => !!document.querySelector('.dialog-backdrop:not(.hidden)')", timeout)


def settle_no_dialog(page, timeout=4000):
    """Wait until no dialog is visible — the mirror of settle_dialog."""
    return settle(page, "() => !document.querySelector('.dialog-backdrop:not(.hidden)')", timeout)


#: The chart has enough history to be usable. Every archived suite spins on this
#: (or an older, weaker form of it) before doing anything, because a panel that
#: reads `App.panes[0].bars` renders "no data" until the first page of history
#: arrives. Kept as one expression so the suites cannot drift apart.
BOOT_READY_JS = ("() => !!(window.__app && window.__app.App && window.__app.App.panes.length"
                 " && window.__app.App.panes[0] && window.__app.App.panes[0].bars"
                 " && window.__app.App.panes[0].bars.length > 200)")


def settle_boot(page, timeout=60000):
    """Wait for the app to be genuinely usable, instead of guessing "2.5 seconds".

    ROUND354: eleven panel suites ended their boot with
    `page.wait_for_timeout(2500)` after an `#app:not(.hidden)` selector. That is
    the single most common source of load-sensitive flake in the panel gate: the
    login screen hides as soon as the feed CONNECTS, while the bars, the manager
    and the trade stack settle afterwards. 2.5s covers it on an idle box and does
    not on a loaded one.

    The condition is the same one the suites' own poll loops already use, so this
    is not a new assumption — it is the assumption made explicit. The timeout is
    generous because it is an upper bound, not a duration.
    """
    return settle(page, BOOT_READY_JS, timeout)


#: A usable bid/ask for the active pane's symbol. `available()` in the trade
#: stack refuses an order without one ("No price source — start Bar Replay or
#: wait for live quotes"), so this — not the bar count — is the precondition for
#: every order-placing suite. Bars and quotes arrive from different messages and
#: in either order.
QUOTE_READY_JS = ("() => { const A = window.__app; if (!A || !A.App || !A.App.activePane) return false;"
                  " const s = A.App.activePane.symbol; const q = A.Trade && A.Trade.quote ? A.Trade.quote(s) : null;"
                  " return !!(q && q.bid > 0 && q.ask > 0); }")


def settle_quote(page, timeout=20000):
    """Wait until the trade stack actually has a price to trade.

    ROUND354: two suites placed their first order right after boot and failed
    with "No price source" under load — the chart had its bars, but the first
    quote for the symbol had not arrived. Waiting on the quote is what the trade
    stack itself checks before accepting an order.
    """
    return settle(page, QUOTE_READY_JS, timeout)
