/**
 * ROUND334 — event alerts (roadmap P7-03)
 *
 * The gate attacks the three ways a pre-event alert silently fails:
 *
 *  1. THE WRONG MOMENT. `eventTime - lead`, not the release time. An alert at the
 *     release is a report, not a warning.
 *  2. RE-FIRING EVERY REFRESH. The calendar reloads every five minutes; keying the
 *     "fired" set on ARRAY POSITION re-arms the alert on every reload, so the user
 *     gets the same warning eleven times before the release.
 *  3. REPLAYING THE MORNING. A missed alert is worth a short grace window and not
 *     worth reading at lunchtime.
 */
import {
  plan, due, message, next, keyOf, LEADS, GRACE_SEC,
} from '../../src/renderer/js/panels/news-alerts.js';

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass += 1; return; }
  fail += 1;
  console.log('  FAIL: ' + name + (extra === undefined ? '' : ' — ' + JSON.stringify(extra)));
}

const NOW = 1772409600;                 /* a fixed instant */
const M = 60;
const EV = (offMin, name, impact, ccy) => ({
  time: NOW + offMin * M, name, impact: impact || 'high', currency: ccy || 'USD',
});
const CFG = (over) => Object.assign({
  on: true,
  impacts: { high: true, med: true, low: true },
  leads: { high: 15, med: 5, low: 0 },
}, over || {});

/* ---------- A. the plan: the trigger is BEFORE the release ---------- */
{
  const evs = [EV(60, 'CPI', 'high'), EV(120, 'GDP', 'med'), EV(180, 'Trade', 'low')];
  const p = plan(evs, CFG(), NOW);
  ok(p.length === 2, 'a lead of 0 means that tier is OFF', p.map((x) => x.ev.name));
  ok(p[0].ev.name === 'CPI', 'the plan is sorted by trigger time', p.map((x) => x.ev.name));
  /* the STAMP is the release minus the lead */
  ok(p[0].at === NOW + 60 * M - 15 * M, 'the alert fires 15 minutes BEFORE the release',
    { at: p[0].at, release: NOW + 60 * M });
  ok(p[1].at === NOW + 120 * M - 5 * M, 'and 5 minutes for the medium tier');
  /* the plan is a plan, not a state: nothing is "fired" yet */
  ok(p.every((x) => typeof x.key === 'string' && x.key.length > 0), 'every alert has a key');
  /* on=false is off, not "everything" */
  ok(plan(evs, CFG({ on: false }), NOW).length === 0, 'the master switch off plans nothing');
  /* an impact toggle removes that tier */
  ok(plan(evs, CFG({ impacts: { high: false } }), NOW).length === 1, 'impact:false drops the tier');
  /* junk */
  ok(plan(null, CFG(), NOW).length === 0, 'a null list plans nothing');
  ok(plan([null, { name: 'x' }], CFG(), NOW).length === 0, 'an event with no time is skipped');
  ok(plan([EV(60, 'X', 'high')], {}, NOW).length === 0, 'no cfg -> nothing (on is undefined)');
  ok(LEADS.includes(15) && LEADS.includes(5), 'the offered leads include the defaults', LEADS);
}

/* ---------- B. due(): fires once, at the right moment ---------- */
{
  const evs = [EV(60, 'CPI', 'high')];       /* trigger at NOW + 45m */
  const p = plan(evs, CFG(), NOW);
  const at = p[0].at;
  /* before the trigger: nothing */
  ok(due(p, new Set(), at - 1).due.length === 0, 'one second before: not yet');
  /* AT the trigger: fires */
  const d = due(p, new Set(), at);
  ok(d.due.length === 1, 'at the trigger it fires', d.due.length);
  /* once fired, it does not fire again */
  const fired = new Set([p[0].key]);
  ok(due(p, fired, at + 1).due.length === 0, 'a fired alert does not fire again');
  ok(due(p, fired, at + 100).due.length === 0, 'nor later');

  /* THE REFRESH CASE: the same event re-appears in a NEW array (the calendar
     reloaded). The key must match, or the alert re-fires every five minutes. */
  const reloaded = plan(evs.map((e) => Object.assign({}, e, { forecast: '0.3%' })), CFG(), NOW);
  ok(reloaded[0].key === p[0].key,
    'a reloaded event (new object, updated forecast) keeps the SAME key',
    [reloaded[0].key, p[0].key]);
  ok(due(reloaded, fired, at + 1).due.length === 0,
    'so the reload does NOT re-fire it (the bug this keying prevents)');

  /* an unrelated event has a DIFFERENT key */
  const other = plan([EV(60, 'NFP', 'high')], CFG(), NOW);
  ok(other[0].key !== p[0].key, 'a different event has a different key');
}

/* ---------- C. the grace window ---------- */
{
  const evs = [EV(60, 'CPI', 'high')];
  const p = plan(evs, CFG(), NOW);
  const at = p[0].at;
  /* just inside the grace: still due */
  ok(due(p, new Set(), at + GRACE_SEC).due.length === 1, 'at the end of the grace it still fires');
  /* past it: expired, NOT due, and reported so the caller can stop looking */
  const late = due(p, new Set(), at + GRACE_SEC + 1);
  ok(late.due.length === 0, 'past the grace it does not fire', late.due.length);
  ok(late.expired.length === 1, 'and it is reported as EXPIRED', late.expired.length);
  ok(late.expired[0] === p[0].key, 'with its key, so the caller can record it');
  ok(GRACE_SEC === 600, 'the grace window is ten minutes', GRACE_SEC);
}

/* ---------- D. the message ---------- */
{
  const ev = EV(60, 'CPI m/m', 'high', 'USD');
  const p = plan([ev], CFG(), NOW)[0];
  const m = message(p, (s) => '09:30');
  ok(m.indexOf('USD') === 0, 'the message starts with the currency', m);
  ok(m.includes('CPI m/m'), 'carries the event name', m);
  ok(m.includes('in 15 min'), 'and the lead time', m);
  ok(m.includes('09:30'), 'and the RELEASE time (not the alert time)', m);
  ok(message(null) === '', 'no plan -> no message');
  /* a missing clock formatter still produces something usable */
  ok(message(p).includes('in 15 min'), 'the message works without a clock formatter');
}

/* ---------- E. next(): the one alert worth showing as a badge ---------- */
{
  const evs = [EV(30, 'Soon', 'high'), EV(300, 'Later', 'med')];
  const p = plan(evs, CFG(), NOW);
  const n = next(p, new Set(), NOW);
  ok(n && n.ev.name === 'Soon', 'next() returns the earliest unfired alert', n && n.ev.name);
  /* once it fires, the badge moves to the next one */
  const n2 = next(p, new Set([p[0].key]), NOW);
  ok(n2 && n2.ev.name === 'Later', 'after the first fires, the badge advances', n2 && n2.ev.name);
  /* an already-stale alert is not the "next" one */
  const stale = next(p, new Set(), NOW + 100 * M);
  ok(!stale || stale.ev.name === 'Later', 'a stale alert is skipped for the badge',
    stale && stale.ev.name);
  /* nothing planned -> null, so the panel can hide the badge */
  ok(next([], new Set(), NOW) === null, 'no plan -> no next');
}

/* ---------- F. keys are stable and specific ---------- */
{
  ok(keyOf(EV(60, 'CPI', 'high'), 15) === keyOf(EV(60, 'CPI', 'high'), 15),
    'the same event and lead give the same key');
  ok(keyOf(EV(60, 'CPI', 'high'), 15) !== keyOf(EV(60, 'CPI', 'high'), 30),
    'a different LEAD is a different alert');
  ok(keyOf(EV(61, 'CPI', 'high'), 15) !== keyOf(EV(60, 'CPI', 'high'), 15),
    'a different time is a different alert');
  ok(keyOf(null, 15) === '', 'no event -> no key');
}

console.log(`\nROUND334 news-alerts: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
