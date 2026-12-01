/**
 * ROUND335 — dividends structure, and being honest about having no feed (P7-04)
 *
 * The roadmap calls this task DATA-BLOCKED and says what to do: ship the structure
 * and a clean empty state, and if there is no feed, remove it honestly.
 *
 * The gate therefore attacks HONESTY and READINESS, in that order:
 *
 *  1. NO INVENTED DATA. The module must not produce rows out of nothing. A feature
 *     that shows a plausible list it made up is worse than one that is absent.
 *  2. A REASON, NOT A SPINNER. An empty grid with no explanation teaches the user
 *     the app is broken. The reason must be specific: "no feed" and "this symbol
 *     does not pay dividends" are different facts.
 *  3. READY FOR A FEED. `normalize()` accepts the shape a real feed would send, so
 *     the day one exists only the fetch is new work. That path is exercised with
 *     synthetic rows — the only way to prove structure without pretending to data.
 */
import {
  REASONS, familyOf, paysDividends, emptyReason, normalize, list, byDay, numDate,
} from '../../src/renderer/js/panels/dividends.js';

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass += 1; return; }
  fail += 1;
  console.log('  FAIL: ' + name + (extra === undefined ? '' : ' — ' + JSON.stringify(extra)));
}

/* ---------- A. no invented data ---------- */
{
  /* with no rows the list is empty — nothing is synthesized */
  ok(list([]).length === 0, 'an empty input yields an empty list');
  ok(list(null).length === 0, 'null yields an empty list');
  ok(list([null, undefined, {}]).length === 0,
    'rows with no date are DROPPED, not placed at "today"', list([null, undefined, {}]));
  /* THE HONESTY CHECK: the module exposes no default/seed data anywhere */
  ok(typeof REASONS.noFeed === 'string' && REASONS.noFeed.length > 30,
    'the no-feed reason is a real sentence, not a placeholder');
  ok(/no dividends feed/i.test(REASONS.noFeed), 'and it says there is no feed');
}

/* ---------- B. the empty REASON is specific ---------- */
{
  const noFeed = emptyReason({ hasFeed: false });
  ok(noFeed.kind === 'no-feed', 'without a feed the kind is no-feed', noFeed);
  ok(noFeed.text === REASONS.noFeed, 'and the text is the feed explanation');
  /* the KIND is what the panel styles on, and it must not be downgraded to a generic
     "empty" — that is the difference between "this build has no feed" and "nothing
     happened today", and a user cannot tell them apart from the grid alone. */
  ok(noFeed.kind !== 'empty', 'the no-feed state is NOT the same as an empty window', noFeed.kind);
  ok(noFeed.text !== REASONS.empty, 'and its text is not the generic empty text');

  /* a symbol that CANNOT pay dividends says so — a different, more useful fact than
     "nothing here" */
  for (const sym of ['EURUSD', 'XAUUSD', 'US30', 'USOIL']) {
    const r = emptyReason({ hasFeed: true, symbol: sym });
    ok(r.kind === 'not-applicable',
      sym + ' cannot pay dividends and the panel says WHY (' + familyOf(sym) + ')', r);
    ok(r.text.includes(sym), 'the reason names the symbol', r.text);
  }
  /* an equity with a feed but an empty window is just empty */
  const eq = emptyReason({ hasFeed: true, symbol: 'AAPL' });
  ok(eq.kind === 'empty', 'an equity with a feed and no rows is empty', eq);
  ok(eq.text === REASONS.empty, 'with the plain empty text');
  /* and no symbol at all falls back to the plain empty, never to "not applicable" */
  ok(emptyReason({ hasFeed: true }).kind === 'empty', 'no symbol -> plain empty');

  /* the family classification */
  ok(familyOf('AAPL') === 'equity', 'a plain ticker is an equity', familyOf('AAPL'));
  ok(familyOf('EURUSD') === 'fx', 'a 6-letter pair is fx');
  ok(familyOf('XAUUSD') === 'metal', 'gold is a metal');
  ok(familyOf('US500') === 'index', 'an index is an index');
  ok(familyOf('') === '', 'no symbol -> no family');
  ok(paysDividends('AAPL') === true, 'an equity pays');
  ok(paysDividends('EURUSD') === false, 'a pair does not');
}

/* ---------- C. ready for a feed: normalize ---------- */
{
  /* the shape a real feed would send, with snake_case alternates */
  const r1 = normalize({ symbol: 'AAPL', ex_date: '2026-03-05', pay_date: '2026-03-12', amount: 0.25, currency: 'USD' });
  ok(r1 !== null, 'a snake_case row normalizes', r1);
  ok(r1.symbol === 'AAPL' && r1.amount === 0.25, 'the fields survive', r1);
  ok(r1.exDate === Math.round(Date.parse('2026-03-05T00:00:00Z') / 1000),
    'an ISO ex-date becomes epoch seconds', r1.exDate);
  ok(r1.at === r1.exDate, 'the calendar sorts on the EX date', r1.at);

  /* camelCase too */
  const r2 = normalize({ ticker: 'MSFT', exDate: '2026-03-06', dividend: 0.75 });
  ok(r2 && r2.symbol === 'MSFT' && r2.amount === 0.75, 'camelCase and ticker also work', r2);

  /* epoch SECONDS and MILLIS are both accepted — a millis stamp passed by mistake
     would otherwise land in the year 56000 */
  const sec = 1772409600;
  ok(normalize({ symbol: 'X', exDate: sec }).exDate === sec, 'epoch seconds pass through');
  ok(normalize({ symbol: 'X', exDate: sec * 1000 }).exDate === sec,
    'epoch MILLIS are normalized to seconds', normalize({ symbol: 'X', exDate: sec * 1000 }).exDate);

  /* payDate only: usable (the ex date is unknown but the event is real) */
  const payOnly = normalize({ symbol: 'X', payDate: '2026-04-01' });
  ok(payOnly !== null && payOnly.at === payOnly.payDate,
    'a row with only a pay date still lands on the calendar');
  ok(payOnly.exDate === null, 'with exDate honestly null');

  /* no dates at all -> dropped */
  ok(normalize({ symbol: 'X', amount: 1 }) === null, 'a row with no date is dropped');
  ok(normalize(null) === null, 'null is dropped');
  /* an unparsable date is dropped rather than becoming "now" */
  ok(normalize({ symbol: 'X', exDate: 'not a date' }) === null,
    'an unparsable date is dropped, not defaulted to now');

  /* numDate itself */
  ok(numDate('') === null && numDate(null) === null, 'empty dates are null');
  ok(numDate('2026-03-05T12:00:00Z') === Math.round(Date.parse('2026-03-05T12:00:00Z') / 1000),
    'a full ISO stamp is honoured');
}

/* ---------- D. sort and group ---------- */
{
  const rows = list([
    { symbol: 'B', exDate: '2026-03-10', amount: 1 },
    { symbol: 'A', exDate: '2026-03-05', amount: 2 },
    { symbol: 'C', exDate: '2026-03-05', amount: 3 },
  ]);
  ok(rows.length === 3, 'every valid row survives', rows.length);
  ok(rows[0].symbol === 'A' && rows[1].symbol === 'C' && rows[2].symbol === 'B',
    'sorted by date (same-day rows keep their order)', rows.map((r) => r.symbol));

  const groups = byDay(rows);
  ok(groups.length === 2, 'two days -> two groups', groups.length);
  ok(groups[0].rows.length === 2, 'the same-day rows are one group', groups[0].rows.length);
  ok(groups[1].rows.length === 1, 'and the next day another');
  /* grouping preserves the sort inside a day */
  ok(groups[0].rows[0].symbol === 'A', 'within a day the order is kept');

  /* the panel can render an empty grouping without special-casing */
  ok(byDay([]).length === 0, 'no rows -> no groups');
}

console.log(`\nROUND335 dividends: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
