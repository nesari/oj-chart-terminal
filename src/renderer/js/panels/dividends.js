/**
 * Dividends / earnings calendar (ROUND335 / roadmap P7-04)
 *
 * THIS ROUND IS DATA-BLOCKED, AND THAT IS THE DESIGN CONSTRAINT.
 *
 * The roadmap says it plainly: without a feed, ship the STRUCTURE and a clean empty
 * state, and if there is no feed, remove it honestly. There is no dividends feed in
 * this app — the provider serves an economic calendar (`provider_common.news_calendar`)
 * and nothing else. So this module does NOT invent numbers, does NOT scrape, and does
 * NOT render a plausible-looking list. It answers one question the UI needs:
 *
 *     "is there data, and if not, why not?"
 *
 * A feature that shows an empty grid with no explanation teaches the user the APP is
 * broken. A feature that says "this build has no dividends feed" teaches them the
 * truth, and gives the app somewhere to put the data the day a feed exists.
 *
 * THE SHAPE IS THE CONTRACT. `normalize()` accepts a row in the shape a real dividend
 * feed would produce and returns the panel's model — so when a feed arrives, the only
 * new work is the fetch, not the rendering. The gate exercises that path with
 * synthetic rows, which is the only way to prove the structure without lying about
 * having data.
 *
 * @module panels/dividends
 */

/** Why the panel is empty. Rendered verbatim — honesty, not a spinner. */
const REASONS = {
  noFeed: 'This build has no dividends feed. The economic calendar covers releases; '
    + 'corporate actions (dividends, earnings) need a separate data source.',
  empty: 'No corporate actions in this window.',
  loading: 'Loading corporate actions…',
};

/** A symbol -> the instrument family a dividend feed would key on. */
function familyOf(symbol) {
  const s = String(symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!s) return '';
  /* only EQUITIES pay dividends. An FX pair, a metal or an index never will, and
     saying so is more useful than an empty list that looks like a fetch failure. */
  if (/^(XAU|XAG|XPT|XPD)/.test(s)) return 'metal';
  if (/^(USOIL|UKOIL|NATGAS)/.test(s)) return 'energy';
  if (/^(US30|US500|USTEC|NAS100|GER40|UK100|JP225|DE40|SPX|NDX|DJI)/.test(s)) return 'index';
  if (/^[A-Z]{6}$/.test(s)) return 'fx';
  return 'equity';
}

/** Does this instrument could plausibly HAVE dividends? Index/forex/metals: no. */
function paysDividends(symbol) {
  return familyOf(symbol) === 'equity';
}

/**
 * Why the panel has nothing to show, in order of specificity:
 *   1. no feed at all -> say so (the honest answer for this build)
 *   2. the symbol cannot pay dividends -> say THAT (a different, more useful fact)
 *   3. a feed but an empty window -> say so
 */
function emptyReason(opts) {
  const o = opts || {};
  if (!o.hasFeed) return { kind: 'no-feed', text: REASONS.noFeed };
  if (o.symbol && !paysDividends(o.symbol)) {
    return {
      kind: 'not-applicable',
      text: o.symbol + ' does not pay dividends (' + familyOf(o.symbol) + '). '
        + 'Corporate actions apply to individual shares.',
    };
  }
  return { kind: 'empty', text: REASONS.empty };
}

/**
 * Normalize one row from a dividend feed into the panel's model.
 *
 * Accepts the fields a provider would realistically send, under the names they are
 * usually sent with, and normalizes:
 *   exDate / ex_date        the ex-dividend date (the one that moves the price)
 *   payDate / pay_date      when it is paid
 *   amount / dividend       the cash amount per share
 *   currency
 *   symbol / ticker
 *
 * Returns `null` for a row with no usable date: a corporate action without a date
 * cannot be placed on a calendar, and placing it "today" would be a fabrication.
 */
function normalize(row) {
  if (!row) return null;
  const ex = numDate(row.exDate != null ? row.exDate : row.ex_date);
  const pay = numDate(row.payDate != null ? row.payDate : row.pay_date);
  if (ex == null && pay == null) return null;
  const amt = Number(row.amount != null ? row.amount : row.dividend);
  return {
    symbol: String(row.symbol || row.ticker || ''),
    exDate: ex,
    payDate: pay,
    /* the date the calendar sorts and groups on: ex first, pay as the fallback */
    at: ex != null ? ex : pay,
    amount: isFinite(amt) ? amt : null,
    currency: String(row.currency || ''),
    kind: String(row.kind || 'dividend'),
    source: String(row.source || ''),
  };
}

/** Accept epoch seconds, epoch millis, or an ISO date string. */
function numDate(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number' && isFinite(v)) {
    /* anything past ~1973 in SECONDS is 1e8; a millis stamp is 1e12. A test that
       passed millis by mistake would land in year 56000, so normalize it. */
    return v > 1e11 ? Math.round(v / 1000) : Math.round(v);
  }
  const s = String(v).trim();
  /* a bare date is treated as UTC midnight */
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(s) ? s + 'T00:00:00Z' : s);
  return isFinite(t) ? Math.round(t / 1000) : null;
}

/** Normalize + sort + drop unusable rows. The list the panel renders. */
function list(rows) {
  const out = [];
  for (const r of rows || []) {
    const n = normalize(r);
    if (n) out.push(n);
  }
  out.sort((a, b) => a.at - b.at);
  return out;
}

/** Group by day for the panel, preserving order. */
function byDay(rows) {
  const groups = [];
  let cur = null;
  for (const r of rows || []) {
    const d = new Date(r.at * 1000);
    const key = d.getUTCFullYear() + '-' + d.getUTCMonth() + '-' + d.getUTCDate();
    if (!cur || cur.key !== key) {
      cur = { key, at: r.at, rows: [] };
      groups.push(cur);
    }
    cur.rows.push(r);
  }
  return groups;
}

export {
  REASONS, familyOf, paysDividends, emptyReason, normalize, list, byDay, numDate,
};
