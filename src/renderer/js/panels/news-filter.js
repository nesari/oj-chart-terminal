/**
 * Economic calendar: search, navigation, sorting, symbol relevance
 * (ROUND333 / roadmap P7-02)
 *
 * The calendar was a list you could only filter by day/impact/currency. Three
 * questions it could not answer:
 *
 *   "where is the CPI release?"      -> SEARCH
 *   "what happened last week?"       -> WEEK NAVIGATION (relative, not a date picker)
 *   "what affects what I am trading?"-> SYMBOL RELEVANCE
 *
 * All three are pure functions of the event list, so they are here and tested
 * without a DOM. The panel keeps only the painting.
 *
 * THE SYMBOL MAPPING IS THE INTERESTING ONE. A calendar event carries a CURRENCY
 * ("USD"), a chart carries a SYMBOL ("EURUSD", "XAUUSD", "US30"). "Relevant to the
 * current symbol" therefore needs a currency <-> symbol rule, and a naive substring
 * match gets it wrong in both directions: "USD" is a substring of "USDJPY" (right)
 * and of nothing else useful, while XAUUSD is a DOLLAR instrument whose events are
 * filed under USD even though "XAU" comes first.
 *
 * @module panels/news-filter
 */

/** Sort orders the panel offers. */
const SORTS = [
  ['time', 'Time'],
  ['impact', 'Impact'],
  ['currency', 'Currency'],
];

const IMPACT_RANK = { high: 3, med: 2, low: 1 };

/**
 * Currencies an event's currency implies for a SYMBOL.
 *
 * `currencyMatches(symbol, ccy)` is the single rule, and it is explicit rather than
 * clever:
 *   - the plain pair rule: a 6-letter FX symbol contains both of its currencies
 *     (`EURUSD` -> EUR and USD), so a USD event IS relevant to it;
 *   - the DOLLAR-QUOTED metals and indices: XAUUSD/XAGUSD/USOIL/US30/NAS100 and the
 *     rest are priced in dollars, so USD events move them;
 *   - a crypto pair (BTCUSD) is the same.
 * A non-USD cross (EURGBP) is NOT matched to USD — the naive "symbol contains USD"
 * rule would be right there too, but this returns the currencies the symbol is
 * actually exposed to, which is what the caller wants to display.
 */
const METALS_AND_INDICES = /^(XAU|XAG|XPT|XPD|USOIL|UKOIL|NATGAS|US30|US500|USTEC|NAS100|GER40|UK100|JP225|DE40|JP225|SPX|NDX|DJI)/i;

function symbolCurrencies(symbol) {
  const sym = String(symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const out = [];
  if (!sym) return out;
  /* ROUND333: METALS AND INDICES FIRST. XAUUSD is six letters, so the FX-pair rule
     below claimed it as the currencies "XAU" and "USD" — and "XAU" is not a
     currency, so a USD event was matched only by luck on the second token. The
     prefix test must run before the pair test, not after it. */
  if (METALS_AND_INDICES.test(sym)) { out.push('USD'); return out; }
  if (/^[A-Z]{6}$/.test(sym)) {
    out.push(sym.slice(0, 3), sym.slice(3));
    return out;
  }
  /* any other XXX + USD (crypto, exotic) is dollar-priced */
  if (/USD$/.test(sym) && sym.length > 3) return ['USD'];
  /* an index or a name we do not know: make NO claim, rather than a wrong one.
     `[]` means "this symbol has no currency exposure we can name", which makes a
     symbol filter show NOTHING — the honest answer, not "everything is relevant". */
  return out;
}

/** Does an event's currency affect this symbol? */
function currencyMatches(symbol, ccy) {
  const c = String(ccy || '').toUpperCase();
  if (!c) return false;
  return symbolCurrencies(symbol).includes(c);
}

/**
 * TEXT SEARCH over an event.
 *
 * Case-insensitive, and every whitespace-separated term must match (AND, not OR):
 * "cpi usd" should find the USD CPI row, not every CPI row plus every USD row —
 * an OR search that returns more than the user asked for is the one people stop
 * trusting.
 *
 * The fields searched are the ones a human would search: the event NAME, its
 * currency, and its forecast/previous/actual values ("3.2" is a real query).
 */
function matchesQuery(ev, query) {
  const q = String(query == null ? '' : query).trim().toLowerCase();
  if (!q) return true;
  const hay = [
    ev && ev.name, ev && ev.currency, ev && ev.forecast, ev && ev.previous, ev && ev.actual,
  ].map((v) => String(v == null ? '' : v).toLowerCase()).join(' ');
  return q.split(/\s+/).every((term) => hay.includes(term));
}

/** The reference "now" in seconds, injectable so a test is deterministic. */
function nowSec(opts) {
  const n = opts && opts.now;
  return Number.isFinite(n) ? n : Math.floor(Date.now() / 1000);
}

/**
 * The event list for one window, filtered and sorted.
 *
 * `opts`:
 *   q         search text
 *   impacts   `{ high, med, low }` toggles (missing = on)
 *   ccys      `{ USD: true … }` toggles (missing = on)
 *   symbol    show only events that affect this symbol ('' or absent = no filter)
 *   from,to   the window, epoch SECONDS, inclusive (from null = open start)
 *   sort      'time' | 'impact' | 'currency'
 *   limit     cap (default none)
 *
 * Returns a new array; the input is never mutated.
 */
function window(events, opts) {
  const o = opts || {};
  const list = Array.isArray(events) ? events : [];
  const from = Number.isFinite(o.from) ? o.from : null;
  const to = Number.isFinite(o.to) ? o.to : null;
  const sym = String(o.symbol || '').trim();
  const impacts = o.impacts || {};
  const ccys = o.ccys || {};
  let out = list.filter((ev) => {
    if (!ev) return false;
    if (impacts[ev.impact] === false) return false;
    if (ccys[ev.currency] === false) return false;
    if (!matchesQuery(ev, o.q)) return false;
    if (sym && !currencyMatches(sym, ev.currency)) return false;
    const t = Number(ev.time);
    if (!isFinite(t)) return false;
    if (from != null && t < from) return false;
    if (to != null && t > to) return false;
    return true;
  });
  out = sortEvents(out, o.sort);
  if (Number.isFinite(o.limit) && o.limit > 0) out = out.slice(0, o.limit);
  return out;
}

/**
 * Sort. `impact` puts the HIGHEST first and then the EARLIEST — "the big one first"
 * is the question, and a secondary time sort keeps the result stable (an unstable
 * sort shuffles equal rows between renders, which looks like a bug).
 */
function sortEvents(events, sort) {
  const list = (events || []).slice();
  if (sort === 'impact') {
    list.sort((a, b) => ((IMPACT_RANK[b.impact] || 0) - (IMPACT_RANK[a.impact] || 0))
      || (Number(a.time) - Number(b.time)));
  } else if (sort === 'currency') {
    list.sort((a, b) => String(a.currency || '').localeCompare(String(b.currency || ''))
      || (Number(a.time) - Number(b.time)));
  } else {
    list.sort((a, b) => Number(a.time) - Number(b.time));
  }
  return list;
}

/**
 * The windows the "previous / next week" buttons move between.
 *
 * Monday-based weeks in LOCAL chart time, matching the day chips the panel already
 * has (a user who clicked "Last week" and then "next" must land back on this week).
 * `delta` is in weeks: -1 previous, +1 next, 0 the current week.
 *
 * `tzParts` is injected (`(sec) => TZ.partsUtc(App.tz, sec)`). It must return
 * `{ year, monthIdx, day, hour, minute, second }` — the local wall clock for `sec`.
 * The window edges are LOCAL midnight, so the caller's timezone decides them; a UTC
 * midnight edge would slice a day off for every user east of Greenwich.
 *
 * Returns `{ from, to, label }` as epoch SECONDS, inclusive of the whole week.
 */
function weekWindow(delta, now, tzParts) {
  const n = Number.isFinite(now) ? now : Math.floor(Date.now() / 1000);
  const p = tzParts(n);
  /* ROUND333 BUGFIX: the local DATE must come from the tz parts (p.day), not from
     dividing the shifted wall clock by 86400 — with a +3:30 offset that lands on the
     PREVIOUS day, and the whole window slid a week back. */
  const wallMidnight = Date.UTC(+p.year, p.monthIdx, +p.day, 0, 0, 0) / 1000;
  /* the wall clock of `now`, expressed as if UTC, minus the instant = the offset */
  const wallNow = Date.UTC(+p.year, p.monthIdx, +p.day,
    +p.hour || 0, +p.minute || 0, +p.second || 0) / 1000;
  const offSec = Math.round(wallNow - n);
  const todayStart = wallMidnight - offSec;   /* LOCAL midnight as a real instant */
  const dow = new Date(wallMidnight * 1000).getUTCDay();   /* the local weekday */
  const sinceMonday = (dow + 6) % 7;      /* Mon=0 … Sun=6 */
  const weekStart = todayStart - sinceMonday * 86400 + delta * 7 * 86400;
  const weekEnd = weekStart + 7 * 86400 - 1;
  return { from: weekStart, to: weekEnd, label: labelOf(weekStart) };
}

function labelOf(startSec) {
  const d = new Date(startSec * 1000);
  const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return M[d.getUTCMonth()] + ' ' + d.getUTCDate();
}

/**
 * The text for the chart-mark tooltip: title, time, and the numbers a trader looks
 * for. Pure so the same string is testable and cannot drift from the panel row.
 */
function tooltip(ev, fmt) {
  if (!ev) return '';
  const f = fmt || ((s) => String(s));
  const parts = [String(ev.name || ''), f(ev.time)];
  const fc = ev.forecast ? 'F ' + ev.forecast : '';
  const pv = ev.previous ? 'P ' + ev.previous : '';
  const ac = ev.actual ? 'A ' + ev.actual : '';
  const nums = [fc, pv, ac].filter(Boolean).join(' · ');
  if (nums) parts.push(nums);
  return parts.filter(Boolean).join(' — ');
}

export {
  window, sortEvents, matchesQuery, currencyMatches, symbolCurrencies,
  weekWindow, tooltip, SORTS, IMPACT_RANK,
};
