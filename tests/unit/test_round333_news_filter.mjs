/**
 * ROUND333 — news search / navigation / relevance (roadmap P7-02)
 *
 * The gate attacks the decisions that make a calendar USEFUL:
 *
 *  1. THE SYMBOL MAPPING. "Relevant to my symbol" needs currency <-> symbol. A naive
 *     substring grabs USDJPY correctly but also claims XAUUSD is "XAU", and a USD
 *     event is exactly what moves gold. Getting this wrong hides the events the user
 *     opened the panel for.
 *  2. SEARCH THAT RESPECTS THE QUERY. "cpi usd" must be AND, not OR: an OR search
 *     returns everything the user did not ask for and is the one they stop trusting.
 *  3. WEEK EDGES AT LOCAL MIDNIGHT. A UTC edge slices a day off for everyone east of
 *     Greenwich, and the user sees yesterday's events under "this week".
 *  4. STABLE SORTS. An unstable sort shuffles equal rows between renders, which
 *     looks like data changing under the cursor.
 */
import {
  window as win, sortEvents, matchesQuery, currencyMatches, symbolCurrencies,
  weekWindow, tooltip, SORTS, IMPACT_RANK,
} from '../../src/renderer/js/panels/news-filter.js';

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass += 1; return; }
  fail += 1;
  console.log('  FAIL: ' + name + (extra === undefined ? '' : ' — ' + JSON.stringify(extra)));
}

/* a Monday 2026-03-02T00:00:00Z as a fixed reference instant */
const MON = 1772409600;
const H = 3600, D = 86400;
const EV = (t, name, ccy, impact, extra) => Object.assign(
  { time: t, name, currency: ccy, impact: impact || 'med', forecast: '', previous: '', actual: '' },
  extra || {});

/* ---------- A. the symbol mapping ---------- */
{
  ok(JSON.stringify(symbolCurrencies('EURUSD')) === '["EUR","USD"]',
    'an FX pair exposes both currencies', symbolCurrencies('EURUSD'));
  ok(JSON.stringify(symbolCurrencies('EURGBP')) === '["EUR","GBP"]',
    'a cross does NOT include USD', symbolCurrencies('EURGBP'));
  ok(currencyMatches('EURUSD', 'USD') === true, 'USD affects EURUSD');
  ok(currencyMatches('EURUSD', 'EUR') === true, 'EUR affects EURUSD');
  ok(currencyMatches('EURGBP', 'USD') === false,
    'USD does NOT affect a non-USD cross (the naive membership rule would say yes)');
  /* THE CASE A SUBSTRING RULE GETS WRONG: gold is a DOLLAR instrument, and it is
     six letters, so the FX-pair rule would split it into "XAU"/"USD" — a currency
     that does not exist plus the right one by luck. */
  ok(currencyMatches('XAUUSD', 'USD') === true, 'USD affects gold');
  ok(symbolCurrencies('XAUUSD').length === 1,
    'gold is ONE dollar exposure, not an "XAU" currency pair', symbolCurrencies('XAUUSD'));
  ok(currencyMatches('XAUUSD', 'XAU') === false, 'and there is no "XAU" currency to match');
  ok(currencyMatches('US30', 'USD') === true, 'a US index is dollar-priced');
  ok(currencyMatches('BTCUSD', 'USD') === true, 'a crypto dollar pair is dollar-priced');
  /* a non-dollar index makes NO claim rather than a wrong one. GER40 IS in the
     dollar-index list (it is quoted in USD by most brokers), so the "unknown"
     example has to be something genuinely outside the table. */
  ok(symbolCurrencies('RANDOMX').length === 0,
    'an unknown instrument claims no currency (rather than borrowing USD)',
    symbolCurrencies('RANDOMX'));
  ok(currencyMatches('RANDOMX', 'USD') === false, 'so no USD event is claimed for it');
  /* junk */
  ok(symbolCurrencies('').length === 0, 'no symbol -> no currencies');
  ok(symbolCurrencies(null).length === 0, 'null symbol -> no currencies');
  ok(currencyMatches('EURUSD', '') === false, 'an empty currency matches nothing');
  ok(currencyMatches('EURUSD', null) === false, 'a null currency matches nothing');
}

/* ---------- B. search is AND, and covers the numbers ---------- */
{
  const cpi = EV(MON, 'CPI m/m', 'USD', 'high', { forecast: '0.3%', previous: '0.2%' });
  const gdp = EV(MON + H, 'GDP q/q', 'USD');
  ok(matchesQuery(cpi, '') === true, 'an empty query matches everything');
  ok(matchesQuery(cpi, 'cpi') === true, 'a name match', true);
  ok(matchesQuery(cpi, 'CPI') === true, 'case-insensitive');
  ok(matchesQuery(cpi, '  cpi  ') === true, 'surrounding spaces are trimmed');
  ok(matchesQuery(cpi, 'usd') === true, 'the currency is searchable');
  ok(matchesQuery(cpi, '0.3%') === true, 'a forecast value is searchable');
  /* AND, not OR */
  ok(matchesQuery(cpi, 'cpi usd') === true, 'both terms present -> match');
  ok(matchesQuery(gdp, 'cpi usd') === false, 'a row with only ONE term does not match',
    'OR search would return this');
  ok(matchesQuery(cpi, 'cpi eur') === false, 'an absent term rejects the row');
  /* junk */
  ok(matchesQuery(null, 'x') === false, 'a null event matches nothing');
  ok(matchesQuery(null, '') === true, 'but an empty query still matches');
}

/* ---------- C. the window filter ---------- */
{
  const list = [
    EV(MON - D, 'before', 'USD', 'high'),
    EV(MON + H, 'inside-a', 'USD', 'med'),
    EV(MON + 2 * H, 'inside-b', 'EUR', 'high'),
    EV(MON + 2 * D, 'after', 'EUR', 'low'),
  ];
  const all = win(list, {});
  ok(all.length === 4, 'no options -> everything', all.length);
  ok(all[0].name === 'before' && all[3].name === 'after', 'and in time order');

  /* the window is INCLUSIVE on both edges */
  const w = win(list, { from: MON, to: MON + 2 * H });
  ok(w.length === 2, 'the window keeps only what is inside', w.map((e) => e.name));
  ok(win(list, { from: MON + H, to: MON + H }).length === 1,
    'a single-second window includes that second');
  ok(win(list, { from: MON + H + 1, to: MON + 2 * H }).length === 1,
    'and excludes the left edge when strictly inside');

  /* impact / currency toggles */
  ok(win(list, { impacts: { high: false } }).length === 2, 'impact:false removes that tier',
    win(list, { impacts: { high: false } }).length);
  ok(win(list, { ccys: { USD: false } }).length === 2, 'ccy:false removes that currency');
  /* a missing toggle means ON, not OFF — the default that matters */
  ok(win(list, { impacts: {} }).length === 4, 'a missing impact toggle means ON');

  /* the symbol filter */
  const usdOnly = win(list, { symbol: 'EURUSD' });
  ok(usdOnly.length === 4, 'a USD pair keeps USD and EUR events (all four here)',
    usdOnly.map((e) => e.currency));
  const gold = win(list, { symbol: 'XAUUSD' });
  ok(gold.length === 2 && gold.every((e) => e.currency === 'USD'),
    'gold keeps only USD events', gold.map((e) => e.currency));
  const cross = win(list, { symbol: 'GER40' });
  ok(cross.length === 2 && cross.every((e) => e.currency === 'USD'),
    'a USD-quoted index keeps only USD events', cross.map((e) => e.currency));
  ok(win(list, { symbol: '' }).length === 4, 'an empty symbol means no symbol filter');

  /* everything combines (AND) */
  const combo = win(list, { symbol: 'EURUSD', q: 'inside', impacts: { high: false } });
  ok(combo.length === 1 && combo[0].name === 'inside-a', 'all filters AND together',
    combo.map((e) => e.name));

  /* junk never throws */
  ok(win(null, {}).length === 0, 'a null list is empty');
  ok(win([null, undefined, { time: 'x' }], {}).length === 0, 'junk rows are dropped');
  /* an event with no usable time is dropped rather than sorted to the top */
  ok(win([EV(MON, 'ok'), { name: 'no time', currency: 'USD' }], {}).length === 1,
    'an event with no time is dropped');
  /* the input is not mutated */
  const before = JSON.stringify(list);
  win(list, { impacts: { high: false }, sort: 'impact' });
  ok(JSON.stringify(list) === before, 'the filter does not reorder its input');
}

/* ---------- D. sorting is stable and meaningful ---------- */
{
  const list = [
    EV(MON + 2 * H, 'low-late', 'USD', 'low'),
    EV(MON, 'high-first', 'EUR', 'high'),
    EV(MON + H, 'high-late', 'USD', 'high'),
    EV(MON + 3 * H, 'med', 'GBP', 'med'),
  ];
  const byTime = sortEvents(list, 'time');
  ok(byTime.map((e) => e.name).join(',') === 'high-first,high-late,low-late,med',
    'time order', byTime.map((e) => e.name));
  const byImpact = sortEvents(list, 'impact');
  ok(byImpact[0].name === 'high-first' && byImpact[1].name === 'high-late',
    'impact order puts the highest tier first, then by time', byImpact.map((e) => e.name));
  ok(byImpact[byImpact.length - 1].name === 'low-late', 'and the low tier last');
  const byCcy = sortEvents(list, 'currency');
  ok(byCcy[0].currency === 'EUR', 'currency order starts at EUR', byCcy.map((e) => e.currency));
  /* STABILITY: equal keys keep their relative order every time */
  const a = sortEvents(list, 'impact').map((e) => e.name).join(',');
  const b = sortEvents(list.slice().reverse(), 'impact').map((e) => e.name).join(',');
  ok(a === b, 'an equal-key sort is deterministic whatever the input order', [a, b]);
  /* an unknown sort falls back to time rather than to "no order" */
  ok(sortEvents(list, 'nonsense').map((e) => e.name).join(',') === byTime.map((e) => e.name).join(','),
    'an unknown sort falls back to time');
  ok(IMPACT_RANK.high > IMPACT_RANK.med && IMPACT_RANK.med > IMPACT_RANK.low,
    'the impact ranks are ordered');
  ok(SORTS.length >= 3 && SORTS.some((s) => s[0] === 'impact'), 'the offered sorts include impact');
}

/* ---------- E. week navigation lands on LOCAL midnight ---------- */
{
  /* parts in UTC+3:30 (a half-hour zone, the case a whole-hour offset gets wrong) */
  const tzPlus = (sec) => {
    const d = new Date((sec + 12600) * 1000);   /* +3h30m */
    return {
      year: d.getUTCFullYear(), monthIdx: d.getUTCMonth(), day: d.getUTCDate(),
      hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds(),
    };
  };
  /* Monday 2026-03-02 10:00 UTC = 13:30 local in +3:30. That local time is on the
     SAME UTC day, so it does NOT exercise the midnight rule — a version that divided
     the wall clock by 86400 still produced the right answer. The cases below use
     local times that fall on a DIFFERENT UTC day, which is exactly where the offset
     arithmetic breaks. */
  const now = MON + 10 * H;
  /* local 02:30 Monday = Sunday 23:00 UTC — the local date and the UTC date differ */
  const earlyMonday = MON - 1 * H;
  const early = weekWindow(0, earlyMonday, tzPlus);
  ok(early.from === MON - 3.5 * H,
    'a local 02:30 Monday still starts the week on THAT Monday, not the UTC one',
    { from: new Date(early.from * 1000).toISOString(), want: new Date((MON - 3.5 * H) * 1000).toISOString() });
  /* local 01:45 Saturday = Friday 22:15 UTC — the off-by-one that shifts a week */
  const satEarly = MON + 4 * D + 22 * H + 15 * 60;   /* Fri 22:15 UTC */
  const satWin = weekWindow(0, satEarly, tzPlus);
  ok(satWin.from === MON - 3.5 * H,
    'a local Saturday 01:45 belongs to the week that began that Monday',
    { from: new Date(satWin.from * 1000).toISOString() });
  const cur = weekWindow(0, now, tzPlus);
  /* local midnight Monday is 2026-03-01T20:30Z */
  ok(cur.from === MON - 3.5 * H, 'the week starts at LOCAL Monday midnight', cur.from);
  ok(cur.to === cur.from + 7 * D - 1, 'and ends 7 days later, inclusive', cur.to);
  /* the window really contains "now" */
  ok(now >= cur.from && now <= cur.to, 'this week contains now');
  /* previous / next are exactly one week apart */
  const prev = weekWindow(-1, now, tzPlus);
  const next = weekWindow(1, now, tzPlus);
  ok(prev.to === cur.from - 1, 'last week ends one second before this one starts', [prev.to, cur.from]);
  ok(next.from === cur.to + 1, 'next week starts one second after this one ends');
  /* walking back one and forward one returns to the same window */
  ok(weekWindow(-1, prev.from + H, tzPlus).from === weekWindow(-2, now, tzPlus).from,
    'stepping works from any instant inside a week');

  /* a Sunday instant belongs to the week that STARTED six days earlier, not the
     one starting tomorrow — the off-by-one that makes "last week" miss a release */
  const sunday = MON + 6 * D + 12 * H;
  const sunWin = weekWindow(0, sunday, tzPlus);
  const monWin = weekWindow(0, now, tzPlus);
  ok(sunWin.from === monWin.from, 'a Sunday is still in the week that began on Monday',
    [sunWin.from, monWin.from]);
}

/* ---------- F. the chart tooltip ---------- */
{
  const ev = EV(MON, 'CPI m/m', 'USD', 'high', { forecast: '0.3%', previous: '0.2%', actual: '0.4%' });
  const t = tooltip(ev, () => '14:30');
  ok(t.indexOf('CPI m/m') === 0, 'the tooltip starts with the name', t);
  ok(t.indexOf('14:30') > 0, 'and carries the time');
  ok(t.indexOf('F 0.3%') > 0 && t.indexOf('P 0.2%') > 0 && t.indexOf('A 0.4%') > 0,
    'and forecast / previous / actual', t);
  /* a missing value is omitted, not printed as "F " with nothing after it */
  const bare = EV(MON, 'GDP', 'USD', 'high');
  const bt = tooltip(bare, () => '09:00');
  ok(!/F \s*(·|$)/.test(bt) && !bt.includes('F '), 'a missing forecast is omitted, not blank', bt);
  ok(tooltip(null) === '', 'no event -> no tooltip');
}

console.log(`\nROUND333 news-filter: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
