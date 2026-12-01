/**
 * Event alerts: "N minutes before a high-impact release" (ROUND334 / roadmap P7-03)
 *
 * The alert engine from phase 3 already supports a `time` alert that fires when the
 * clock passes a stamp. An EVENT alert is not that: the stamp is derived from the
 * calendar, the lead time is a user setting, and the same calendar carries dozens of
 * events — so the question is "which alerts should exist, and which have fired".
 *
 * THREE DECISIONS, and each is a way this feature goes wrong:
 *
 *  1. THE STAMP IS `eventTime - lead`, not the release time. A trader wants to be at
 *     the screen BEFORE, and an alert that fires at the release is a report, not a
 *     warning.
 *  2. AN ALERT FIRES ONCE. The calendar refreshes every five minutes; a naive
 *     implementation re-fires every refresh because the event is still upcoming. So
 *     firing is recorded by a STABLE key (`ev.time|ev.name|lead`), not by array
 *     position — a reorder or an updated forecast must not re-arm it.
 *  3. A MISSED ALERT STILL MATTERS, but only for a while. If the app was closed over
 *     the trigger moment, replaying it hours later is noise; a short grace window
 *     (`GRACE_SEC`) keeps a worth-knowing late alert and drops the stale one.
 *
 * @module panels/news-alerts
 */

/** How late a missed alert may still fire. Ten minutes: long enough for a tab that
 *  was in the background, short enough that a morning restart does not replay the
 *  whole Asian session. */
const GRACE_SEC = 600;

/** The default lead times offered in the UI, in minutes. */
const LEADS = [5, 10, 15, 30, 60];

/** A stable identity for "this alert about this event". */
function keyOf(ev, leadMin) {
  if (!ev) return '';
  return String(Number(ev.time)) + '|' + String(ev.name || ev.currency || '') + '|' + Number(leadMin);
}

/**
 * Which events deserve an alert under the current settings.
 *
 * `cfg` is `{ on, impacts: { high, med, low }, leads: { high: 15, med: 5, … } }`.
 * A missing lead for a tier means that tier is off; the caller's UI writes an
 * explicit 0 for "off" as well, so both are treated the same.
 *
 * Returns `[{ ev, lead, at, key }]` sorted by trigger time, so the FIRST is the next
 * thing to happen.
 */
function plan(events, cfg, now) {
  const c = cfg || {};
  const out = [];
  if (!c.on) return out;
  const impacts = c.impacts || {};
  const leads = c.leads || {};
  for (const ev of events || []) {
    if (!ev || !isFinite(Number(ev.time))) continue;
    if (impacts[ev.impact] === false) continue;
    const lead = Number(leads[ev.impact]);
    if (!isFinite(lead) || lead <= 0) continue;
    const at = Number(ev.time) - lead * 60;
    if (!isFinite(at)) continue;
    out.push({ ev, lead, at, key: keyOf(ev, lead) });
  }
  out.sort((a, b) => a.at - b.at);
  void now;
  return out;
}

/**
 * Which planned alerts are due NOW.
 *
 * `fired` is the set of keys already announced. An alert is due when
 * `now >= at` (the moment has arrived) and `now <= at + GRACE_SEC` (it is still
 * worth saying). Anything older is dropped silently — the caller records it as
 * handled so it is not reconsidered on every tick.
 *
 * Returns `{ due: [...], expired: [keys] }`. `expired` matters: without it, an old
 * alert stays "not fired" forever and the scan does pointless work every tick.
 */
function due(planList, fired, now) {
  const done = fired instanceof Set ? fired : new Set(fired || []);
  const t = Number(now);
  const out = { due: [], expired: [] };
  for (const p of planList || []) {
    if (done.has(p.key)) continue;
    if (t < p.at) continue;                 /* not yet */
    if (t > p.at + GRACE_SEC) { out.expired.push(p.key); continue; }
    out.due.push(p);
  }
  return out;
}

/**
 * What an alert SAYS. Built here so the toast, the OS notification and the log row
 * cannot describe the same event differently.
 *
 * "USD CPI m/m in 15 min (14:30)" — the currency first because that is what decides
 * whether the reader cares, and the release time because "in 15 min" alone is
 * useless in a log read an hour later.
 */
function message(p, fmtClock) {
  if (!p || !p.ev) return '';
  const ev = p.ev;
  const f = fmtClock || ((s) => String(s));
  return String(ev.currency || '') + ' ' + String(ev.name || 'event')
    + ' in ' + p.lead + ' min (' + f(ev.time) + ')';
}

/**
 * The ONE upcoming alert worth a badge: the first planned alert that has not fired.
 * The panel shows this so the feature is visible without opening a dialog.
 */
function next(planList, fired, now) {
  const done = fired instanceof Set ? fired : new Set(fired || []);
  const t = Number(now);
  for (const p of planList || []) {
    if (done.has(p.key)) continue;
    if (t > p.at + GRACE_SEC) continue;     /* stale */
    return p;
  }
  return null;
}

export { plan, due, message, next, keyOf, LEADS, GRACE_SEC };
