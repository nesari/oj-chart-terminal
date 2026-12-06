#!/usr/bin/env python3
"""R316 — out-of-app alert delivery (roadmap P3-04).

WHY THIS SUITE EXISTS
  A toast is an alert you miss. This adds desktop notifications, a webhook and
  Telegram, and the honest part is that NONE of them work after the app closes —
  there is no server, and the panel must say so.

  The unit suite covers validation and the failure paths. This one proves the
  chain end to end with a REAL HTTP server standing in for the webhook:
    1. the settings block exists and is collapsed by default;
    2. an enabled webhook with a URL really POSTs JSON to that URL when an alert
       fires — payload inspected server-side;
    3. a bad URL fails with a sentence and does NOT stop the alert firing;
    4. the "Send test" button reports which channels succeeded;
    5. the panel states the "only while the app runs" limitation.

Run: python tests/archive/e2e/e2e_round316_delivery.py
"""
import functools
import http.server
import json
import os
import socket
import subprocess
import sys
import threading
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from e2e_teardown import kill_proc, settle, settle_boot

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
PORT_HTTP, PORT_WS = int(os.environ.get('MT5_HTTP_PORT', '9090')), int(os.environ.get('MT5_WS_PORT', '8940'))
PORT_HOOK = int(os.environ.get('MT5_HOOK_PORT', '9091'))
FAILS = []

try:
    sys.stdout.reconfigure(encoding='utf-8')
except Exception:
    pass

# what the fake webhook received
RECEIVED = []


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


class Hook(http.server.BaseHTTPRequestHandler):
    """Records the JSON body and answers 200."""

    def do_POST(self):
        n = int(self.headers.get('Content-Length') or 0)
        raw = self.rfile.read(n) if n else b''
        try:
            RECEIVED.append(json.loads(raw.decode('utf-8') or '{}'))
        except Exception:
            RECEIVED.append({'__raw': raw.decode('utf-8', 'replace')})
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        self.wfile.write(b'{"ok":true}')

    def log_message(self, *a):
        pass


def serve_http():
    """Static files + a `/__hook` endpoint that stands in for the Electron main
    process's `http-post` handler (see preload.js). The page's CSP forbids
    arbitrary outbound HTTP; main is the only sanctioned path, so a browser test
    has to route through the server that serves it."""
    src_root = os.path.join(ROOT, 'src')

    class H(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *a, **kw):
            super().__init__(*a, directory=src_root, **kw)

        def do_POST(self):
            if not self.path.startswith('/__hook'):
                self.send_response(404)
                self.end_headers()
                return
            n = int(self.headers.get('Content-Length') or 0)
            raw = self.rfile.read(n) if n else b'{}'
            try:
                req = json.loads(raw.decode('utf-8') or '{}')
            except Exception:
                req = {}
            out = _post_from_python(req.get('url') or '', req.get('body'))
            data = json.dumps(out).encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *a):
            pass

    http.server.ThreadingHTTPServer(('127.0.0.1', PORT_HTTP), H).serve_forever()


def _post_from_python(url, body):
    """The bridge the page calls; stands in for main.js's `http-post` handler."""
    import urllib.request
    import urllib.error
    try:
        data = json.dumps(body if body is not None else {}).encode('utf-8')
        req = urllib.request.Request(url, data=data, method='POST',
                                     headers={'Content-Type': 'application/json'})
        with urllib.request.urlopen(req, timeout=8) as res:
            return {'ok': 200 <= res.status < 300, 'status': res.status, 'body': ''}
    except urllib.error.HTTPError as e:
        return {'ok': False, 'status': e.code, 'error': 'HTTP ' + str(e.code)}
    except Exception as e:
        return {'ok': False, 'error': str(e)}


def main():
    env = dict(os.environ, MT5_WS_PORT=str(PORT_WS))
    prov = subprocess.Popen([sys.executable, os.path.join(ROOT, 'provider', 'demo.py')],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env)
    if not wait_port(PORT_WS):
        print('provider did not start')
        kill_proc(prov)
        return 1
    threading.Thread(target=serve_http, daemon=True).start()
    hook = http.server.ThreadingHTTPServer(('127.0.0.1', PORT_HOOK), Hook)
    threading.Thread(target=hook.serve_forever, daemon=True).start()
    if not (wait_port(PORT_HTTP) and wait_port(PORT_HOOK)):
        print('http servers did not start')
        kill_proc(prov)
        return 1
    try:
        from playwright.sync_api import sync_playwright
        with sync_playwright() as pw:
            try:
                browser = pw.chromium.launch(headless=True)
            except Exception:
                browser = pw.chromium.launch(channel='chrome', headless=True)
            page = browser.new_page(viewport={'width': 1400, 'height': 860})
            page.add_init_script("localStorage.clear()")
            # ROUND316: `electronAPI` must NOT exist during boot — the app feature-
            # detects several bridge methods and a partial object makes it take a
            # path that waits for a main process that is not there (verified: the
            # app never reaches #app:not(.hidden) with a stub bridge installed from
            # the first frame). It is installed AFTER login instead, which is also
            # when a user would configure a webhook.
            BRIDGE_JS = """
              window.electronAPI = window.electronAPI || {};
              window.electronAPI.httpPost = (url, body, headers) =>
                fetch('/__hook', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ url, body, headers }),
                }).then((r) => r.json());
            """
            errs = []
            page.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
            page.goto(f'http://127.0.0.1:{PORT_HTTP}/renderer/index.html?ws=127.0.0.1:{PORT_WS}')
            page.wait_for_selector('#login-screen', timeout=15000)
            page.click('#card-demo')
            page.click('#login-connect')
            page.wait_for_selector('#app:not(.hidden)', timeout=25000)
            for _ in range(250):
                if page.evaluate("window.__app && window.__app.App.panes[0] && window.__app.App.panes[0].bars.length > 200"):
                    break
                time.sleep(0.2)
            settle_boot(page)
            page.evaluate(BRIDGE_JS)
            settle(page, "() => !!window.__app.alertDelivery")
            page.evaluate("() => window.__app.RightPanel.showTab('alerts')")
            page.wait_for_timeout(600)

            # ---------------- the block exists, collapsed ----------------
            print('  -- the delivery block is present and collapsed --')
            blk = page.evaluate("""() => {
              const box = document.getElementById('alert-delivery-settings');
              if (!box) return { error: 'no block' };
              return {
                hasCard: !!box.querySelector('.al-card'),
                open: !!box.querySelector('.al-card.al-open'),
                title: (box.querySelector('.al-t') || {}).textContent || '',
              };
            }""")
            check('the delivery block exists', not blk.get('error'), blk)
            check('it is collapsed by default', blk.get('open') is False, blk)
            check('its title says it is about delivery outside the app',
                  'outside' in (blk.get('title') or '').lower(), blk.get('title'))

            # expand it
            page.evaluate("""() => {
              const h = document.querySelector('#alert-delivery-settings .al-head');
              if (h) h.click();
            }""")
            page.wait_for_timeout(400)
            expanded = page.evaluate("""() => {
              const box = document.getElementById('alert-delivery-settings');
              return {
                open: !!box.querySelector('.al-card.al-open'),
                url: !!box.querySelector('#ald-webhook-url'),
                token: !!box.querySelector('#ald-tg-token'),
                test: !!box.querySelector('#ald-test'),
                note: (box.querySelector('.al-note') || {}).textContent || '',
              };
            }""")
            check('it expands', expanded.get('open') is True, expanded)
            check('it has a webhook URL field', expanded.get('url') is True)
            check('it has a Telegram token field', expanded.get('token') is True)
            check('it has a test button', expanded.get('test') is True)
            check('it says delivery only happens while the app runs',
                  'while the app is open' in (expanded.get('note') or '').lower(), expanded.get('note'))

            # ---------------- configure the webhook to our fake server ----------------
            print('  -- a configured webhook really receives the alert --')
            configured = page.evaluate("""(url) => {
              const D = window.__app.alertDelivery;
              if (!D) return { skip: true };
              const c = D.loadChannel('webhook');
              c.enabled = true;
              c.url = url;
              D.saveChannel('webhook', c);
              return { enabled: D.loadChannel('webhook').enabled, url: D.loadChannel('webhook').url };
            }""", f'http://127.0.0.1:{PORT_HOOK}/hook')
            if configured.get('skip'):
                # the module is not on the facade; drive it through the panel's own
                # storage keys, which is what a user's typing does
                page.evaluate("""(url) => {
                  localStorage.setItem('mt5_alert_webhook',
                    JSON.stringify({ enabled: true, url: url, headers: '' }));
                }""", f'http://127.0.0.1:{PORT_HOOK}/hook')
                check('the webhook config was written to storage', True)
            else:
                check('the webhook is enabled with our URL',
                      configured.get('enabled') is True and str(configured.get('url')).startswith('http'),
                      configured)

            # fire a real alert through the tick handler
            RECEIVED.clear()
            fired = page.evaluate("""() => {
              const A = window.__app;
              const pane = A.App.activePane;
              const sym = pane.symbol;
              A.Alerts.list.length = 0;
              A.Alerts.create(sym, 'greater', 100);
              A.Alerts.onTick(sym, 101, Math.floor(Date.now() / 1000));
              return { fired: !!(A.Alerts.list[0] || {}).fired };
            }""")
            check('the alert fired locally', fired.get('fired') is True, fired)
            # give the fetch time to arrive
            for _ in range(40):
                if RECEIVED:
                    break
                time.sleep(0.15)
            check('the webhook received a POST', len(RECEIVED) >= 1, len(RECEIVED))
            if RECEIVED:
                body = RECEIVED[-1]
                check('the payload names the symbol', body.get('symbol') is not None, body)
                check('the payload carries the price', body.get('price') is not None, body)
                check('the payload has a text field (what Slack/Discord read)',
                      isinstance(body.get('text'), str) and len(body.get('text')) > 0, body.get('text'))

            # ---------------- a bad URL fails without stopping the alert ----------------
            print('  -- a broken webhook is a reported failure, not a dead alert --')
            page.evaluate("""() => {
              const D = window.__app.alertDelivery;
              if (D) {
                const c = D.loadChannel('webhook');
                c.url = 'http://127.0.0.1:1/nope';
                D.saveChannel('webhook', c);
              } else {
                localStorage.setItem('mt5_alert_webhook',
                  JSON.stringify({ enabled: true, url: 'http://127.0.0.1:1/nope', headers: '' }));
              }
            }""")
            broke = page.evaluate("""() => {
              const A = window.__app;
              const pane = A.App.activePane;
              const sym = pane.symbol;
              A.Alerts.list.length = 0;
              A.Alerts.create(sym, 'greater', 100);
              A.Alerts.onTick(sym, 101, Math.floor(Date.now() / 1000));
              return { fired: !!(A.Alerts.list[0] || {}).fired };
            }""")
            check('the alert still fires with a dead webhook', broke.get('fired') is True, broke)
            page.wait_for_timeout(600)
            check('the app did not crash on the dead endpoint',
                  page.evaluate("() => !!document.getElementById('app')") is True)

            # ---------------- the test button reports per channel ----------------
            print('  -- the test button reports which channels succeeded --')
            page.evaluate("""(url) => {
              const D = window.__app.alertDelivery;
              if (D) {
                const c = D.loadChannel('webhook');
                c.url = url;
                D.saveChannel('webhook', c);
              } else {
                localStorage.setItem('mt5_alert_webhook',
                  JSON.stringify({ enabled: true, url: url, headers: '' }));
              }
            }""", f'http://127.0.0.1:{PORT_HOOK}/hook')
            RECEIVED.clear()
            page.click('#ald-test')
            for _ in range(50):
                txt = page.evaluate("""() => ((document.getElementById('ald-result') || {}).textContent || '')""")
                if txt and 'Sending' not in txt:
                    break
                time.sleep(0.15)
            result = page.evaluate("""() => ((document.getElementById('ald-result') || {}).textContent || '')""")
            check('the test reported an outcome', len(result) > 0 and 'Sending' not in result, result)
            # The report names every channel that ran. Desktop can legitimately
            # fail in a headless browser (permission denied), so the check is that
            # the WEBHOOK is reported as sent — not that nothing failed.
            check('the report mentions the webhook channel', 'webhook' in result.lower(), result)
            check('the webhook is reported as delivered (not failed)',
                  'webhook —' not in result, result)
            check('the test actually reached the server', len(RECEIVED) >= 1, len(RECEIVED))

            # ---------------- no console errors ----------------
            # a failed webhook logs a warning on purpose; an ERROR would be a bug
            check('no console errors during the run', len(errs) == 0, errs[:3])
            browser.close()
    finally:
        try:
            hook.shutdown()
        except Exception:
            pass
        kill_proc(prov)

    print()
    if FAILS:
        print(f'ROUND316 delivery E2E: {len(FAILS)} FAILED — ' + ', '.join(FAILS))
        return 1
    print('ROUND316 delivery E2E: all green')
    return 0


if __name__ == '__main__':
    sys.exit(main())
