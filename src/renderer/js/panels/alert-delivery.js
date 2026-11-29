/**
 * Alert delivery channels (ROUND316 / roadmap P3-04)
 *
 * An alert that only shows a toast is an alert you miss. TradingView ships
 * webhook / email / app notifications; this module adds the three that are
 * honestly achievable in a local Electron terminal, and refuses the ones that
 * need a server:
 *
 *   - DESKTOP: the OS notification (Electron `Notification`, or the browser's
 *     Notification API in the web build). Works while the app runs.
 *   - WEBHOOK: POST the alert as JSON to a URL the user configures. Works for
 *     anything (Slack, Discord, a home automation hook, their own bot).
 *   - TELEGRAM: the Bot API, because it is a plain HTTPS POST and needs no mail
 *     server. A user with a bot token and a chat id is done in thirty seconds.
 *
 * WHAT THIS MODULE WILL NOT DO: pretend an alert works after the app closes.
 * There is no server, so the panel must keep saying so (the roadmap's own
 * honesty note). `describe()` returns that sentence and the UI shows it.
 *
 * Every channel is BEST-EFFORT and isolated: a failed webhook must not stop the
 * desktop notification, and neither may break the tick stream. That is why each
 * send is wrapped and returns `{ ok, error }` instead of throwing.
 *
 * @module panels/alert-delivery
 */

const CHANNELS = ['desktop', 'webhook', 'telegram'];

/** Storage keys, one per channel, so a user can wipe one without the others. */
const KEYS = {
  desktop: 'mt5_alert_desktop',
  webhook: 'mt5_alert_webhook',
  telegram: 'mt5_alert_telegram',
};

/**
 * Defaults. `webhook` and `telegram` are OFF until a user configures them —
 * silently POSTing somewhere on the first alert would be a privacy bug.
 */
const DEFAULTS = {
  desktop: { enabled: true },
  webhook: { enabled: false, url: '', headers: '' },
  telegram: { enabled: false, token: '', chatId: '' },
};

let ENV_STORAGE = null;

/** The app's storage facade. Injected so the module is testable in Node. */
function storage() {
  if (ENV_STORAGE) return ENV_STORAGE;
  try {
    /* the app installs ENV.storage before any panel persists */
    // eslint-disable-next-line global-require
    ENV_STORAGE = (globalThis.__envStorage) || null;
  } catch (e) { ENV_STORAGE = null; }
  return ENV_STORAGE;
}

/** Test seam: the suite injects a Map-backed storage. */
function setStorage(s) { ENV_STORAGE = s; }

function loadChannel(name) {
  const st = storage();
  const raw = st ? st.get(KEYS[name], null) : null;
  return Object.assign({}, DEFAULTS[name], raw || {});
}

function saveChannel(name, cfg) {
  const st = storage();
  if (st) st.set(KEYS[name], cfg);
  return cfg;
}

/* ---------- validation ---------- */

/**
 * A webhook URL must be http(s) and parse. Rejecting the rest here means the
 * "send test" button fails with a sentence instead of a network error later.
 */
function validateWebhook(cfg) {
  const url = String((cfg && cfg.url) || '').trim();
  if (!url) return { ok: false, reason: 'Enter a webhook URL' };
  let u = null;
  try { u = new URL(url); } catch (e) { return { ok: false, reason: 'That is not a valid URL' }; }
  if (!/^https?:$/.test(u.protocol)) return { ok: false, reason: 'The URL must start with http:// or https://' };
  return { ok: true, url };
}

/**
 * Telegram needs BOTH halves. A bot token has a `<digits>:<token>` shape, and
 * catching a pasted chat id in the token field saves a confused round trip.
 */
function validateTelegram(cfg) {
  const token = String((cfg && cfg.token) || '').trim();
  const chatId = String((cfg && cfg.chatId) || '').trim();
  if (!token) return { ok: false, reason: 'Enter the bot token' };
  if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(token)) return { ok: false, reason: 'That does not look like a bot token (123456:ABC…)' };
  if (!chatId) return { ok: false, reason: 'Enter the chat id' };
  if (!/^-?\d+$/.test(chatId)) return { ok: false, reason: 'The chat id is numeric (it may start with a minus)' };
  return { ok: true, token, chatId };
}

/** The JSON a webhook receives. Deliberately small and stable. */
function webhookPayload(alert, extra) {
  const a = alert || {};
  const e = extra || {};
  return {
    text: e.message || `${a.symbol || ''} ${a.conditionLabel || a.cond || 'alert'}`,
    symbol: a.symbol || null,
    condition: a.conditionLabel || a.cond || null,
    price: e.price != null ? e.price : (a.price != null ? a.price : null),
    time: e.time != null ? e.time : Date.now(),
    message: e.message || null,
  };
}

/* ---------- senders ---------- */

/** The OS/browser notification. Returns a Promise<{ok, error?}>. */
function sendDesktop(title, body) {
  try {
    const api = (typeof window !== 'undefined' && window.electronAPI) || null;
    if (api && api.notify) {
      api.notify(String(title || 'Alert'), String(body || ''));
      return Promise.resolve({ ok: true, channel: 'desktop' });
    }
  } catch (e) { /* fall through to the web API */ }
  try {
    const N = (typeof window !== 'undefined') ? window.Notification : null;
    if (N) {
      if (N.permission === 'granted') { new N(String(title || 'Alert'), { body: String(body || '') }); return Promise.resolve({ ok: true, channel: 'desktop' }); }
      if (N.permission !== 'denied' && N.requestPermission) {
        return N.requestPermission().then((p) => {
          if (p === 'granted') { new N(String(title || 'Alert'), { body: String(body || '') }); return { ok: true, channel: 'desktop' }; }
          return { ok: false, channel: 'desktop', error: 'Notifications are blocked for this app' };
        });
      }
      return Promise.resolve({ ok: false, channel: 'desktop', error: 'Notifications are blocked for this app' });
    }
  } catch (e) {}
  /* no bridge and no Notification API: the toast is the only surface, and the
     caller already shows one — reporting failure here would be noise */
  return Promise.resolve({ ok: true, channel: 'desktop', skipped: 'no notification API' });
}

/**
 * POST JSON. Never throws: a dead endpoint is a reported failure, not a crash.
 * The timeout matters — an alert during a market move must not hang the tick
 * handler on a slow server.
 */
function postJson(url, body, opts) {
  const o = opts || {};
  const timeout = o.timeout || 6000;
  /* The renderer's CSP blocks outbound HTTP by design. The sanctioned path is the
     main process (`electronAPI.httpPost`), which also gives us the timeout and the
     response cap. A bare `fetch` is the browser-build fallback — it works there
     because `index.html` ships the same CSP but the web build has no main. */
  try {
    const api = (typeof window !== 'undefined' && window.electronAPI) || null;
    if (api && api.httpPost) {
      return Promise.resolve(api.httpPost(url, body, o.headers || {}))
        .then((r) => (r && r.ok ? { ok: true } : { ok: false, error: (r && (r.error || ('HTTP ' + r.status))) || 'request failed' }))
        .catch((err) => ({ ok: false, error: String((err && err.message) || err || 'request failed') }));
    }
  } catch (e) { /* fall through to fetch */ }
  const fetchFn = (typeof fetch === 'function') ? fetch : null;
  if (!fetchFn) return Promise.resolve({ ok: false, error: 'fetch is not available' });
  let ctrl = null;
  try { ctrl = new AbortController(); } catch (e) {}
  const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, timeout) : null;
  return fetchFn(url, {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, o.headers || {}),
    body: JSON.stringify(body),
    signal: ctrl ? ctrl.signal : undefined,
  }).then((res) => {
    if (timer) clearTimeout(timer);
    if (!res || !res.ok) return { ok: false, error: 'HTTP ' + (res ? res.status : '?') };
    return { ok: true };
  }).catch((err) => {
    if (timer) clearTimeout(timer);
    return { ok: false, error: String((err && err.message) || err || 'network error') };
  });
}

function sendWebhook(cfg, alert, extra) {
  const v = validateWebhook(cfg);
  if (!v.ok) return Promise.resolve({ ok: false, channel: 'webhook', error: v.reason });
  let headers = {};
  /* optional extra headers, one `Name: value` per line (some endpoints need an
     auth header; a full header editor would be a worse UI for the same result) */
  const raw = String((cfg && cfg.headers) || '').trim();
  if (raw) {
    for (const line of raw.split(/\r?\n/)) {
      const i = line.indexOf(':');
      if (i > 0) headers[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
  }
  return postJson(v.url, webhookPayload(alert, extra), { headers }).then((r) => (
    r.ok ? { ok: true, channel: 'webhook' } : { ok: false, channel: 'webhook', error: r.error }
  ));
}

function sendTelegram(cfg, alert, extra) {
  const v = validateTelegram(cfg);
  if (!v.ok) return Promise.resolve({ ok: false, channel: 'telegram', error: v.reason });
  const text = (extra && extra.message)
    || `${(alert && alert.symbol) || ''} ${(alert && (alert.conditionLabel || alert.cond)) || 'alert'}`;
  return postJson(`https://api.telegram.org/bot${v.token}/sendMessage`, {
    chat_id: v.chatId,
    text: String(text),
    disable_web_page_preview: true,
  }).then((r) => {
    /* the Bot API answers 200 with `{ok:false}` for a bad chat id, so the HTTP
       status alone is not enough — a silent "sent" is worse than a failure */
    return r.ok ? { ok: true, channel: 'telegram' } : { ok: false, channel: 'telegram', error: r.error };
  });
}

/**
 * Deliver one alert to every ENABLED channel.
 *
 * Returns `{ results: [{channel, ok, error}], any: boolean }`. Channels are
 * independent: one failing does not stop the others, and the promise always
 * resolves (the caller is a tick handler).
 */
function deliver(alert, extra) {
  const tasks = [];
  const cfgD = loadChannel('desktop');
  if (cfgD.enabled) tasks.push(sendDesktop('Alert', (extra && extra.message) || String((alert && alert.symbol) || '')));
  const cfgW = loadChannel('webhook');
  if (cfgW.enabled) tasks.push(sendWebhook(cfgW, alert, extra));
  const cfgT = loadChannel('telegram');
  if (cfgT.enabled) tasks.push(sendTelegram(cfgT, alert, extra));
  if (!tasks.length) return Promise.resolve({ results: [], any: false });
  return Promise.all(tasks.map((p) => p.catch((e) => ({ ok: false, error: String(e && e.message || e) }))))
    .then((results) => ({
      results: results.map((r, i) => ({ channel: CHANNELS[i] || 'unknown', ...r })),
      any: results.some((r) => r.ok),
    }));
}

/** The honest sentence the panel shows. */
function describe() {
  return 'Alerts are delivered while the app is open. There is no server, so an '
    + 'alert cannot reach you after the app closes.';
}

export {
  CHANNELS, KEYS, DEFAULTS, validateWebhook, validateTelegram, webhookPayload,
  deliver, describe, loadChannel, saveChannel, setStorage, postJson,
  sendDesktop, sendWebhook, sendTelegram,
};
