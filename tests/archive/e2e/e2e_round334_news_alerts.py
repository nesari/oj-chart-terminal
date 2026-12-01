#!/usr/bin/env python3
"""R334 — event alerts, N minutes before a high-impact release (roadmap P7-03).

WHY THIS SUITE EXISTS
  The unit gate pins the plan/due/message logic. This drives the panel clock against
  the REAL calendar, with a synthetic event injected at a known time so the alert is
  deterministic:

    1. the controls exist and are OFF by default (an app that announces the calendar
       on first launch is an app people mute);
    2. arming schedules a trigger `lead` minutes BEFORE the release;
    3. the clock fires it once, through the app's own notification sink;
    4. it does NOT fire again on the next pass (the calendar reloads every 5 min).

Run: python tests/archive/e2e/e2e_round334_news_alerts.py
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
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9120')), int(os.environ.get('MT5_WS_PORT', '8970'))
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
            page.evaluate("() => window.__app.RightPanel.showTab('news')")
            page.wait_for_function(
                "() => { const A = window.__app; return A.News && A.News.loaded; }",
                timeout=30000)
            page.wait_for_timeout(600)

            # ---------------- 1. the controls, OFF by default ----------------
            print('  -- the alert controls exist and start OFF --')
            ctl = page.evaluate("""() => {
              const on = document.getElementById('news-alert-on');
              const med = document.getElementById('news-alert-med');
              const lead = document.getElementById('news-alert-lead');
              const next = document.getElementById('news-alert-next');
              return {
                hasOn: !!on, hasMed: !!med, hasLead: !!lead, hasNext: !!next,
                onChecked: on ? on.checked : null,
                medChecked: med ? med.checked : null,
                lead: lead ? lead.value : null,
                cfgOn: window.__app.News.cfg.alertOn,
              };
            }""")
            check('the alert switch exists', ctl.get('hasOn') is True, ctl)
            check('a medium-impact toggle exists', ctl.get('hasMed') is True, ctl)
            check('a lead-time select exists', ctl.get('hasLead') is True, ctl)
            check('the next-alert badge exists', ctl.get('hasNext') is True, ctl)
            check('alerts are OFF by default', ctl.get('cfgOn') is not True, ctl.get('cfgOn'))
            check('the lead defaults to 15 minutes', ctl.get('lead') == '15', ctl.get('lead'))

            # ---------------- 2. arming schedules BEFORE the release ----------------
            print('  -- arming schedules the alert `lead` minutes BEFORE the event --')
            sched = page.evaluate("""() => {
              const A = window.__app;
              /* a synthetic event 60 minutes from now, so the arithmetic is exact */
              const now = Math.floor(Date.now() / 1000);
              const ev = { time: now + 3600, name: 'CPI m/m', impact: 'high', currency: 'USD' };
              A.News.items = [ev];
              A.News.loaded = true;
              A.News.cfg.alertOn = true;
              A.News.cfg.alertLeadHigh = 15;
              const plan = A.News.alertPlan();
              return { n: plan.length, at: plan.length ? plan[0].at : null,
                       release: ev.time, lead: plan.length ? plan[0].lead : null,
                       now };
            }""")
            check('arming plans one alert', sched.get('n') == 1, sched)
            check('the trigger is 15 minutes BEFORE the release',
                  sched.get('at') == (sched.get('release') or 0) - 900,
                  {'at': sched.get('at'), 'release': sched.get('release')})

            # ---------------- 3. it fires when due, through the sink ----------------
            print('  -- the clock fires it once, through the app notification path --')
            fired = page.evaluate("""() => {
              const A = window.__app;
              const now = Math.floor(Date.now() / 1000);
              const ev = { time: now + 600, name: 'NFP', impact: 'high', currency: 'USD' };
              A.News.items = [ev];
              A.News.cfg.alertOn = true;
              A.News.cfg.alertLeadHigh = 15;
              A.News.clearAlertFired();
              const seen = [];
              A.News.setAlertSink((d, msg) => seen.push({ lead: d.lead, msg }));
              /* the trigger is 15 min before a release 10 min away = 5 min in the past,
                 which is inside the grace window -> due NOW */
              const r1 = A.News.tickAlerts();
              const r2 = A.News.tickAlerts();   /* a second pass must not re-fire */
              return { seen, first: !!r1, secondFired: r2 ? r2.due.length : 0,
                       firedSet: A.News.alertFired().length };
            }""")
            check('the alert fired', len(fired.get('seen') or []) == 1, fired.get('seen'))
            check('the message names the currency and the event',
                  'USD' in ((fired.get('seen') or [{}])[0].get('msg') or '')
                  and 'NFP' in ((fired.get('seen') or [{}])[0].get('msg') or ''), fired.get('seen'))
            check('the message says how long before',
                  'in 15 min' in ((fired.get('seen') or [{}])[0].get('msg') or ''), fired.get('seen'))
            check('a second pass does NOT re-fire', fired.get('secondFired') == 0, fired)
            check('the fired key is recorded', (fired.get('firedSet') or 0) == 1, fired.get('firedSet'))

            # ---------------- 4. a future event does NOT fire early ----------------
            print('  -- a futuree event stays silent until its trigger --')
            future = page.evaluate("""() => {
              const A = window.__app;
              const now = Math.floor(Date.now() / 1000);
              /* release in 2 hours, lead 15 -> trigger 1h45m away */
              A.News.items = [{ time: now + 7200, name: 'Later', impact: 'high', currency: 'EUR' }];
              A.News.clearAlertFired();
              const seen = [];
              A.News.setAlertSink((d, msg) => seen.push(msg));
              const r = A.News.tickAlerts();
              return { seen, dueNow: r ? r.due.length : 0 };
            }""")
            check('nothing fires before the trigger', (future.get('dueNow') or 0) == 0, future)
            check('and the sink was not called', (future.get('seen') or []) == [], future)

            # ---------------- 5. impact and lead settings are honoured ----------------
            print('  -- the impact toggle and the lead time are honoured --')
            settings = page.evaluate("""() => {
              const A = window.__app;
              const now = Math.floor(Date.now() / 1000);
              A.News.items = [
                { time: now + 3600, name: 'H', impact: 'high', currency: 'USD' },
                { time: now + 3600, name: 'M', impact: 'med', currency: 'USD' },
              ];
              A.News.cfg.alertOn = true;
              A.News.cfg.alertMed = false;
              const p1 = A.News.alertPlan().map((x) => x.ev.name);
              A.News.cfg.alertMed = true;
              const p2 = A.News.alertPlan().map((x) => x.ev.name);
              A.News.cfg.alertLeadHigh = 30;
              const p3 = A.News.alertPlan().filter((x) => x.ev.name === 'H')[0];
              return { p1, p2, p3lead: p3 ? p3.lead : null };
            }""")
            check('medium is excluded when its toggle is off',
                  'M' not in (settings.get('p1') or []), settings.get('p1'))
            check('and included when it is on', 'M' in (settings.get('p2') or []), settings.get('p2'))
            check('changing the lead time changes the plan', settings.get('p3lead') == 30,
                  settings.get('p3lead'))

            # ---------------- 6. the badge ----------------
            print('  -- the badge shows the next alert --')
            badge = page.evaluate("""async () => {
              const A = window.__app;
              const now = Math.floor(Date.now() / 1000);
              A.News.items = [{ time: now + 1800, name: 'Soon', impact: 'high', currency: 'USD' }];
              A.News.cfg.alertOn = true;
              A.News.cfg.alertMed = false;
              A.News.cfg.alertLeadHigh = 15;
              A.News.clearAlertFired();
              /* repaint by allowing a tick (nothing due yet, but the badge updates) */
              A.News.tickAlerts();
              await new Promise((r) => setTimeout(r, 200));
              const el = document.getElementById('news-alert-next');
              return { text: el ? el.textContent : null, hidden: el ? el.classList.contains('hidden') : null };
            }""")
            check('the badge is visible when armed', badge.get('hidden') is False, badge)
            check('and names the next event', 'Soon' in (badge.get('text') or ''), badge.get('text'))
            check('with its countdown', 'in ' in (badge.get('text') or ''), badge.get('text'))

            # ---------------- 7. disarming hides it ----------------
            print('  -- turning alerts off hides the badge --')
            off = page.evaluate("""async () => {
              const A = window.__app;
              const el = document.getElementById('news-alert-on');
              el.checked = false;
              el.dispatchEvent(new Event('change', { bubbles: true }));
              await new Promise((r) => setTimeout(r, 200));
              const b = document.getElementById('news-alert-next');
              return { cfg: A.News.cfg.alertOn, hidden: b.classList.contains('hidden') };
            }""")
            check('the switch writes cfg.alertOn=false', off.get('cfg') is False, off.get('cfg'))
            check('and the badge hides', off.get('hidden') is True, off)

            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND334 news alerts E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND334 news alerts E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
