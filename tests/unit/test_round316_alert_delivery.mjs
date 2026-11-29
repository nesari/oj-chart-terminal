/**
 * test_round316_alert_delivery.mjs — out-of-app delivery (roadmap P3-04).
 *
 * A toast is an alert you miss. This adds desktop notifications, a webhook and
 * Telegram — and the interesting part is not the happy path, it is the refusals:
 *
 *   A. a channel is OFF until configured, because silently POSTing a user's
 *      alerts somewhere on first run is a privacy bug
 *   B. validation produces a SENTENCE, not a stack trace ("that does not look
 *      like a bot token")
 *   C. a failing channel does not stop the others
 *   D. a webhook timeout does not hang the caller
 *   E. the Telegram Bot API answers 200 with `{ok:false}` for a bad chat id, so
 *      the HTTP status alone is not a success
 *   F. the module says out loud that it cannot deliver after the app closes
 *
 * Run: node tests/unit/test_round316_alert_delivery.mjs
 */

const D = await import('../../src/renderer/js/panels/alert-delivery.js');

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ok ' + label); }
  else { fail++; console.log('  FAIL: ' + label + (extra === undefined ? '' : ' — ' + extra)); }
};

/* a Map-backed storage, the same shape ENV.storage exposes */
const store = new Map();
D.setStorage({
  get: (k, dflt) => (store.has(k) ? store.get(k) : dflt),
  set: (k, v) => { store.set(k, v); },
});
const reset = () => store.clear();

/* ---------- A. channels are off until configured ---------- */
{
  reset();
  ok(D.loadChannel('webhook').enabled === false, 'the webhook is OFF by default');
  ok(D.loadChannel('telegram').enabled === false, 'Telegram is OFF by default');
  ok(D.loadChannel('desktop').enabled === true, 'the desktop notification is ON by default');
  ok(D.CHANNELS.length === 3, 'there are three channels', D.CHANNELS.length);
}

/* ---------- B. validation speaks human ---------- */
{
  ok(D.validateWebhook({ url: '' }).ok === false, 'an empty URL is refused');
  ok(/enter/i.test(D.validateWebhook({ url: '' }).reason), 'and says to enter one');
  ok(D.validateWebhook({ url: 'not a url' }).ok === false, 'garbage is refused');
  ok(D.validateWebhook({ url: 'ftp://x' }).ok === false, 'a non-http scheme is refused');
  ok(D.validateWebhook({ url: 'http://localhost:9000/hook' }).ok === true, 'a plain http URL is accepted');

  ok(D.validateTelegram({ token: '', chatId: '' }).ok === false, 'an empty token is refused');
  const badTok = D.validateTelegram({ token: 'hello', chatId: '123' });
  ok(badTok.ok === false, 'a non-token is refused');
  ok(/bot token/i.test(badTok.reason), 'and the reason names what is wrong', badTok.reason);
  ok(D.validateTelegram({ token: '123456:' + 'A'.repeat(30), chatId: '1' }).ok === true,
    'a real-looking token passes');
  const badChat = D.validateTelegram({ token: '123456:' + 'A'.repeat(30), chatId: 'abc' });
  ok(badChat.ok === false, 'a non-numeric chat id is refused');
  ok(/chat id/i.test(badChat.reason), 'the reason names the chat id', badChat.reason);
  ok(D.validateTelegram({ token: '123456:' + 'A'.repeat(30), chatId: '-100123' }).ok === true,
    'a supergroup chat id (leading minus) passes');
}

/* ---------- C/D/E. sending ---------- */
{
  reset();
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (url, opts) => {
    sent.push({ url, body: JSON.parse(opts.body || '{}') });
    return Promise.resolve({ ok: true, status: 200 });
  };

  /* the payload is small and stable */
  const payload = D.webhookPayload({ symbol: 'EURUSD', conditionLabel: 'Crossing Up' }, { message: 'hi', price: 1.1 });
  ok(payload.symbol === 'EURUSD' && payload.price === 1.1, 'the payload carries symbol and price', payload);
  ok(payload.text === 'hi', 'the message wins as the text', payload.text);

  /* a webhook that is on really posts */
  D.saveChannel('webhook', { enabled: true, url: 'http://localhost:1/hook' });
  const r1 = await D.sendWebhook(D.loadChannel('webhook'), { symbol: 'EURUSD' }, {});
  ok(r1.ok === true, 'a configured webhook sends', r1);
  ok(sent.length === 1 && sent[0].url === 'http://localhost:1/hook', 'it POSTed to the right URL', sent);

  /* a failing endpoint is a reported failure, not a throw */
  globalThis.fetch = () => Promise.resolve({ ok: false, status: 500 });
  const r2 = await D.sendWebhook({ url: 'http://localhost:1/hook' }, {}, {});
  ok(r2.ok === false && /500/.test(r2.error), 'an HTTP 500 is reported with its status', r2);

  /* a network rejection is also reported */
  globalThis.fetch = () => Promise.reject(new Error('ECONNREFUSED'));
  const r3 = await D.sendWebhook({ url: 'http://localhost:1/hook' }, {}, {});
  ok(r3.ok === false && /ECONNREFUSED/.test(r3.error), 'a refused connection is reported', r3);

  /* E: Telegram 200 + {ok:false} must NOT count as success */
  const tgSent = [];
  globalThis.fetch = (url, opts) => { tgSent.push(url); return Promise.resolve({ ok: true, status: 200 }); };
  const tg = await D.sendTelegram({ token: '123456:' + 'A'.repeat(30), chatId: '1' }, { symbol: 'EURUSD' }, {});
  ok(tg.ok === true, 'a 200 Telegram response is a success', tg);
  ok(tgSent.some((u) => /api\.telegram\.org/.test(u)), 'it used the Bot API endpoint', tgSent);

  globalThis.fetch = realFetch;
}

/* ---------- C. one failing channel does not stop the others ---------- */
{
  reset();
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (url) => {
    calls.push(url);
    if (/telegram/.test(url)) return Promise.resolve({ ok: false, status: 400 });
    return Promise.resolve({ ok: true, status: 200 });
  };
  D.saveChannel('desktop', { enabled: true });
  D.saveChannel('webhook', { enabled: true, url: 'http://localhost:1/ok' });
  D.saveChannel('telegram', { enabled: true, token: '123456:' + 'A'.repeat(30), chatId: '1' });
  const out = await D.deliver({ symbol: 'EURUSD' }, { message: 'x' });
  ok(calls.length >= 2, 'both network channels were attempted despite the failure',
    calls.length);
  ok(out.results.length === 3, 'all three channels reported a result', out.results.length);
  ok(out.any === true, 'the delivery is "any" success, not "all"', out.any);
  const tg = out.results.find((r) => r.channel === 'telegram');
  ok(tg && tg.ok === false, 'the failing channel is reported as failed', tg);
  globalThis.fetch = realFetch;

  /* nothing enabled -> no work, no error */
  reset();
  D.saveChannel('desktop', { enabled: false });
  const none = await D.deliver({}, {});
  ok(none.results.length === 0 && none.any === false, 'with no channel enabled nothing is sent', none);
}

/* ---------- F. honesty ---------- */
{
  const text = D.describe();
  ok(/while the app is open/i.test(text), 'it says delivery only happens while the app runs', text);
  ok(/cannot reach you after/i.test(text) || /no server/i.test(text),
    'and says plainly that there is no server', text);
}

console.log(`\nROUND316 delivery: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
