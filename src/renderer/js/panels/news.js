/**
 * Economic News (right-rail panel + chart marks)
 *
 * Provider calendar (Feed.news) -> tickable Impact/Currency filters ->
 * vertical flag marks on the chart through App.overlayMarkPainters (drawn by
 * the engine's per-frame render pass, so pan/zoom/ticks never leave stale
 * marks). Master switch + per-category checkboxes persist in localStorage.
 *
 * @module panels/news
 */

import { U } from '../core/util.js';
import { icon } from '../ui/icons.js';
import { App } from '../../../core/state.js';
import { TZ } from '../../../core/timezone.js';
import { axisTimeTag } from '../drawing/tools.js';
import { EmptyState, COPY } from '../ui/empty-state.js'; /* ROUND309: shared empty state */
import { UI } from '../drawing/ui.js'; /* ROUND334: the alert toast */
import {
  window as winE, weekWindow, tooltip as newsTooltip, SORTS,
} from './news-filter.js'; /* ROUND333 (P7-02) */
import {
  plan as planE, due as dueE, message as messageE, next as nextE,
} from './news-alerts.js'; /* ROUND334 (P7-03) */
import { emptyReason, list as dividendList } from './dividends.js'; /* ROUND335 (P7-04) */

const IMPACTS = [['high', 'High'], ['med', 'Medium'], ['low', 'Low']];
const CCYS = ['USD', 'EUR', 'GBP', 'JPY', 'CAD', 'AUD', 'NZD', 'CHF', 'CNY'];
const IMP_COL = { high: '#f23645', med: '#f7c948', low: '#787b86' };
/* ROUND66 (user request): personalised day range — show on the chart ONLY the
   news of the period the user picks (tomorrow / today / the current week /
   last week), so a busy calendar never clutters the chart. Single-select,
   'all' by default. Applies to the chart lines/pills AND the panel list
   (both render from News.visible). */
const DAYS = [['all', 'All'], ['today', 'Today'], ['tomorrow', 'Tomorrow'],
  ['thisweek', 'This week'], ['lastweek', 'Last week'],
  /* ROUND333: the navigated window the ‹ / › buttons move through */
  ['week', 'Week']];
const MONTH_IDX = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5,
  Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

const News = {
  cfg: null,
  items: [],
  loaded: false,
};

/* ROUND 62 (user request): first-open defaults are ALL OFF — the chart must
   be clean the first time the user opens it; each filter is opt-in. A saved
   cfg (user who deliberately ticked things) still wins over these defaults.
   ROUND68: `hover` (tag-hover title tooltip) DEFAULTS ON — the user asked
   for the hover summary itself; the panel switch turns it off.
   ROUND131 (user request): `lines` — the vertical dashed per-event lines
   have their OWN switch (default ON, they are the primary chart visual);
   and the master `on` switch now governs ONLY the chart painting — the
   calendar list below always renders (the two were wrongly coupled). */
const DEF_CFG = { on: false, lines: true, hilite: false, hover: true, day: 'all',
  impact: { high: true, med: true, low: true },
  ccy: {} };
CCYS.forEach((c) => { DEF_CFG.ccy[c] = true; });

function save() { U.lsSet('mt5_news_cfg', News.cfg); }

/* ---------- filtering ---------- */
/* ROUND333 (roadmap P7-02): the day serial / inDayRange pair that used to live here
   is GONE. The day chips now produce an epoch WINDOW through `rangeFor()`, which
   delegates the week arithmetic to `news-filter.js` (where it is tested against a
   half-hour timezone). Keeping the old pair as well would have been two answers to
   "which week is this", and the list and the chart would eventually disagree. */
News.visible = function () {
  /* ROUND131: the LIST is decoupled from the master chart switch — visibility
     here means "matches the active filters", nothing else. The chart painter
     (paintNews) applies cfg.on on top of this for the CHART visuals only.
     ROUND333 (roadmap P7-02): the day chips select a WINDOW (today / this week /
     last week / a navigated week); search, sort and the symbol toggle ride on top
     of it through the shared filter engine. */
  if (!News.cfg || !News.loaded) return [];
  const day = News.cfg.day || 'all';
  const range = day === 'all' ? {} : rangeFor(day);
  return winE(News.items, {
    q: News.cfg.q || '',
    impacts: News.cfg.impact,
    ccys: News.cfg.ccy,
    symbol: News.cfg.symOnly ? activeSymbol() : '',
    from: range.from,
    to: range.to,
    sort: News.cfg.sort || 'time',
  });
};

/** The epoch window a day chip implies, using the shared (tested) week maths. */
function rangeFor(day) {
  const now = Math.floor(Date.now() / 1000);
  if (day === 'today' || day === 'tomorrow' || day === 'all') {
    const parts = (sec) => tzPartsOf(sec);
    const w = weekWindow(0, now, parts);
    const p = tzPartsOf(now);
    const midnight = Math.floor(wallOf(p) / 86400) * 86400 - offsetOf(p, now);
    const add = day === 'tomorrow' ? 86400 : 0;
    return { from: midnight + add, to: midnight + add + 86400 - 1 };
  }
  if (day === 'thisweek' || day === 'lastweek' || day === 'week') {
    const delta = day === 'lastweek' ? -1 : (News.cfg.weekDelta || 0);
    const w = weekWindow(delta, now, (sec) => tzPartsOf(sec));
    return { from: w.from, to: w.to };
  }
  return {};
}

function tzPartsOf(sec) {
  const p = TZ.partsUtc(App.tz, sec);
  const mo = MONTH_IDX[p.monthShort] != null ? MONTH_IDX[p.monthShort] : 0;
  return { year: +p.year || 1970, monthIdx: mo, day: +p.day || 1,
    hour: +p.hour || 0, minute: +p.minute || 0, second: +p.second || 0 };
}
function wallOf(p) {
  return Date.UTC(p.year, p.monthIdx, p.day, p.hour, p.minute, p.second) / 1000;
}
function offsetOf(p, sec) { return Math.round(wallOf(p) - sec); }

/** The symbol the user is watching, or '' when there is no chart. */
function activeSymbol() {
  const pane = App.activePane || (App.panes && App.panes[0]);
  return pane && pane.symbol ? pane.symbol : '';
}

/* ===================== ROUND334 (P7-03): event alerts =====================
   "N minutes before a high-impact release". The PLAN/due/message logic lives in
   `news-alerts.js` (pure, tested); this only runs the clock and speaks through the
   app's existing notification path, so an event alert is delivered exactly like a
   price alert (toast + OS notification + the sound the user configured). */
const alertFired = new Set();

function alertCfg() {
  const c = News.cfg || {};
  return {
    on: c.alertOn === true,
    impacts: { high: c.alertHigh !== false, med: c.alertMed === true, low: false },
    leads: { high: c.alertLeadHigh || 15, med: c.alertLeadMed || 5, low: 0 },
  };
}

function alertPlan() {
  if (!News.loaded) return [];
  return planE(News.items, alertCfg(), Math.floor(Date.now() / 1000));
}

/** One pass of the event-alert clock. */
News.tickAlerts = function (nowMs) {
  const now = Math.floor((nowMs == null ? Date.now() : nowMs) / 1000);
  if (!News.cfg || News.cfg.alertOn !== true || !News.loaded) return null;
  const p = alertPlan();
  const res = dueE(p, alertFired, now);
  /* expired alerts are recorded so the scan does not reconsider them forever */
  for (const k of res.expired) alertFired.add(k);
  for (const d of res.due) {
    alertFired.add(d.key);
    const msg = messageE(d, (sec) => fmtClock(evChart ? d.ev.time : sec));
    /* the SAME delivery path a price alert uses: toast + OS notification + the
       sound the user already configured. A second notification path would be a
       second thing to keep in sync with the settings. */
    if (typeof onNewsAlert === 'function') { try { onNewsAlert(d, msg); } catch (e) {} }
  }
  paintAlertBadge();
  return res.due.length ? res : null;
};

/** The badge in the header: the next alert, so the feature is visible. */
function paintAlertBadge() {
  const el = document.getElementById('news-alert-next');
  if (!el) return;
  if (!News.cfg || News.cfg.alertOn !== true) { el.textContent = ''; el.classList.add('hidden'); return; }
  const p = nextE(alertPlan(), alertFired, Math.floor(Date.now() / 1000));
  el.classList.remove('hidden');
  if (!p) { el.textContent = 'alert: nothing scheduled'; el.classList.remove('soon'); return; }
  const mins = Math.max(0, Math.round((p.at - Math.floor(Date.now() / 1000)) / 60));
  el.textContent = 'alert ' + p.lead + 'm: ' + p.ev.currency + ' ' + p.ev.name
    + ' in ' + mins + 'm';
  el.classList.toggle('soon', mins <= 5);
}

/** The hook the panel sets at init so this module needs no UI import. */
let onNewsAlert = null;
News.setAlertSink = function (fn) { onNewsAlert = typeof fn === 'function' ? fn : null; };

/** Test seams. */
News.alertFired = function () { return Array.from(alertFired); };
News.clearAlertFired = function () { alertFired.clear(); };
News.alertPlan = alertPlan;

/* ===================== ROUND335 (P7-04): corporate actions =====================
   DATA-BLOCKED, and rendered as such. There is no dividends feed in this build, so
   this prints the REASON (from `dividends.js`) instead of an empty grid that reads
   as a broken fetch. The renderer already understands a feed's row shape, so the
   day one exists the only new work is the fetch. */
function renderDividends() {
  const box = document.getElementById('news-dividends');
  if (!box) return;
  U.clear(box);
  const sym = activeSymbol();
  const rows = News.dividends || [];
  if (rows.length) {
    /* a feed produced rows: the structure is ready for them */
    for (const r of rows) {
      const row = U.el('div', 'nd-row', box);
      U.el('span', 'nd-sym', row).textContent = r.symbol;
      U.el('span', 'nd-date', row).textContent = fmtClock(r.at);
      U.el('span', 'nd-amt', row).textContent = r.amount == null ? '—'
        : (r.amount + (r.currency ? ' ' + r.currency : ''));
    }
    return;
  }
  const why = emptyReason({ hasFeed: News.dividendsFeed === true, symbol: sym });
  const msg = U.el('div', 'nd-empty nd-' + why.kind, box);
  msg.textContent = why.text;
  /* the honest footnote: this is not a loading state, it is the final answer */
  const note = U.el('div', 'nd-note', box);
  note.textContent = why.kind === 'no-feed'
    ? 'The tab is kept so a feed can fill it without moving the UI.'
    : '';
}

/** Test/introspection seam: the reason the panel is where it is. */
News.dividendState = function () {
  return emptyReason({ hasFeed: News.dividendsFeed === true, symbol: activeSymbol() });
};

/** Feed a list in (the shape a provider would send) and repaint.
 *
 *  ROUND335: this exists because the data and the paint were separated badly — the
 *  renderer only ran from `refresh()`, so code that SET the rows saw nothing change.
 *  A feed hook needs an entry point that both stores and draws. The rows are
 *  normalized HERE so a provider can hand over its raw shape. */
News.setDividends = function (rows, hasFeed) {
  News.dividendsFeed = hasFeed === true;
  News.dividends = rows && rows.length ? dividendList(rows) : [];
  try { renderDividends(); } catch (e) {}
  return News.dividends.length;
};

/* ---------- fetching ---------- */
News.load = async function () {
  try {
    const items = await App.feed.news();
    News.items = Array.isArray(items) ? items : [];
    News.loaded = true;
    renderList();
    renderCount();
  } catch (e) {
    /* provider without the news hook (old backend): stay silent, show empty */
    News.loaded = News.loaded || false;
    renderList();
    renderCount();
  }
};

/* ---------- chart marks painter ----------
   ROUND 64 (user report — the r63 contract could still paint wrong lines):
   the OLD wire contract pre-shifted the stamps ONCE at the PROVIDER with the
   offset captured at FETCH time, and the renderer then displayed them as
   chart stamps ("broker offset already baked in"). That bakes TWO independent
   clocks into one line: the provider's estimate at fetch moment (0 on a
   fresh boot before the first measurement, or a stale persisted value after
   a weekend restart) and the client's live feed.serverOff. The moment those
   disagree — fresh boot, offset re-measured, broker DST change, server
   switch — every news line sat exactly the difference away from the bar
   where the release actually happened, no matter the chart timezone.
   NEW contract (user's funnel, one clock): the wire carries TRUE UTC
   (provider no longer shifts — provider_common 'news' handler, r64); HERE,
   at render time, the broker offset is calculated/applied exactly ONCE
   through the SAME live feed.serverOff the axis, crosshair and clock use:
     x position / locate : ev.time + serverOff  -> the server-label bar the
                           release really happened on
     chip / panel clocks : TZ.partsUtc (utc + serverOff -> true UTC -> the
                           user's selected chart timezone)
   A late-measured offset now heals the LINES, the chips and the panel live
   (News re-renders on onBrokerOff). */
function evChart(ev) {
  const off = (App.feed && App.feed.serverOff) || 0;
  return ev.time + off;
}

function paintNews(pane, v, ctx) {
  pane._newsChips = null; pane._newsTip = null; /* rebuilt (or dropped) EVERY frame */
  if (!News.cfg || !News.cfg.on || !News.loaded) return;
  const evs = News.visible();
  if (!evs.length) return;
  const lanes = v._markLanes || (v._markLanes = []);
  const placed = [];
  for (const ev of evs) {
    const x = v.xOf(evChart(ev));
    if (x < -60 || x > v.pw + 60) continue;
    /* ROUND131: the vertical dashed lines have their OWN switch — the chips,
       axis pills and hover titles stay under the master "Show on chart" */
    if (News.cfg.lines !== false) {
      ctx.save();
      ctx.strokeStyle = IMP_COL[ev.impact] || IMP_COL.low;
      ctx.globalAlpha = 0.55;
      ctx.lineWidth = 1;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, v.ph);
      ctx.stroke();
      ctx.restore();
    }
    placed.push({ ev, x });
  }
  /* ROUND66 (user request): the news TIME highlight on the time-axis bar —
     opt-in via the panel switch ("Axis bar highlight"), painted into the SAME
     always-above DOM layer the drawn vertical lines use (.tax-tags above the
     .tax-ext numbers), impact-coloured, showing the SAME clock as the chip
     (TZ.partsUtc — the one true-UTC funnel). Cleared + rebuilt by the engine
     every frame, so pan/zoom/filters never leave a stale pill. */
  if (News.cfg.hilite) {
    const t66 = App.tz;
    /* ROUND67 (user): several events can share one minute — the TIME goes on
       the axis bar exactly ONCE for that minute (highest impact wins the
       colour); the per-event currencies stay in the tags above the chart.
       Dedupe key = the chart time through the SAME one-clock funnel. */
    const RANK = { high: 0, med: 1, low: 2 };
    const best = new Map();
    for (const { ev } of placed) {
      const k = evChart(ev);
      const cur = best.get(k);
      if (!cur || (RANK[ev.impact] ?? 2) < (RANK[cur.impact] ?? 2)) best.set(k, ev);
    }
    for (const ev of best.values()) {
      const x = v.xOf(evChart(ev));
      const p66 = TZ.partsUtc(t66, ev.time);
      /* ROUND68: noClamp — the pill follows its OWN minute; panned off the
         display it disappears instead of sticking to the edge. */
      axisTimeTag(v, x, `${p66.hour}:${p66.minute}`, IMP_COL[ev.impact] || IMP_COL.low,
        'news-pill' + (ev.impact === 'med' ? ' med' : ''), true);
    }
  }
  /* chips last so they sit above every line */
  ctx.save();
  ctx.setLineDash([]);
  ctx.textBaseline = 'middle';
  /* ROUND67 (user): the tag above the chart carries the CURRENCY only —
     the time lives on the time-axis bar (once per minute, see above), so
     the same minute never paints twice on the chart. */
  const chips = []; /* ROUND68: hit rects for the hover tooltip (per pane) */
  for (const { ev, x } of placed) {
    const label = ev.currency;
    ctx.font = '600 9.5px "Segoe UI", Arial, sans-serif';
    const w = ctx.measureText(label).width + 12;
    let lane = 0;
    while (lane < 4 && lanes.some((b) => b.lane === lane && x < b.x1 + 6 && x + w > b.x0 - 6)) lane++;
    if (lane >= 4) continue; // too dense — line only
    const y = 4 + lane * 15;
    lanes.push({ lane, x0: x, x1: x + w });
    chips.push({ x0: x, y0: y, x1: x + w, y1: y + 13, w, ev });
    const col = IMP_COL[ev.impact] || IMP_COL.low;
    ctx.globalAlpha = 0.95;
    ctx.fillStyle = col;
    ctx.beginPath();
    (ctx.roundRect ? ctx.roundRect(x, y, w, 13, 3) : ctx.rect(x, y, w, 13));
    ctx.fill();
    ctx.fillStyle = ev.impact === 'med' ? '#1c2030' : '#ffffff';
    ctx.fillText(label, x + 6, y + 7);
  }
  ctx.restore();
  pane._newsChips = chips;
  /* ROUND68 (user request): hovering a currency tag shows the news TITLE
     ("Core CPI") as a summary. Canvas-drawn (theme-aware -> dark AND light,
     and it reaches the app's own snapshots like every chart layer), hit-
     tested against the tag rects EVERY frame, so it follows the pointer
     and vanishes the moment the pointer leaves the tag or the pane.
     Multi-chart: the hover position is pane-scoped (pane._newsHover). */
  if (News.cfg.hover && pane._newsHover && chips.length) {
    const m = pane._newsHover;
    const hit = chips.find((c) => m.x >= c.x0 && m.x <= c.x1 && m.y >= c.y0 && m.y <= c.y1);
    if (hit) pane._newsTip = drawTip(ctx, v, hit, hit.ev);
  }
}

/* ROUND68: tag-hover tooltip — colours follow the active theme (body.theme-light,
   the same class Theme.apply toggles), so both modes render correctly. */
function tipColors() {
  const light = document.body.classList.contains('theme-light');
  return light
    ? { bg: '#ffffff', fg: '#131722', bd: '#c9cdd6', sh: 'rgba(0,0,0,0.14)' }
    : { bg: '#2a2e39', fg: '#d1d4dc', bd: '#434651', sh: 'rgba(0,0,0,0.5)' };
}
function drawTip(ctx, v, c, ev) {
  const col = tipColors();
  ctx.save();
  ctx.setLineDash([]);
  ctx.font = '600 10px "Segoe UI", Arial, sans-serif';
  /* ROUND333 (roadmap P7-02): the chart mark's tooltip now carries the TIME and the
     numbers, not just the name — the same string the panel row would produce, built
     in one place so the mark and the row cannot say different things about the same
     release. `fmtClock` is the panel's own clock funnel. */
  let txt = newsTooltip(ev, (sec2) => fmtClock(evChart ? evChart(ev) : sec2));
  if (!txt) txt = String(ev.name || ev.currency || '');
  const MAX = 240;
  if (ctx.measureText(txt).width > MAX) {
    while (txt.length > 4 && ctx.measureText(txt + '…').width > MAX) txt = txt.slice(0, -1);
    txt += '…';
  }
  const tw = ctx.measureText(txt).width;
  const w = tw + 14, h = 17;
  let tx = Math.min(Math.max(c.x0 + c.w / 2 - w / 2, 2), Math.max(2, v.pw - w - 2));
  let ty = c.y0 - h - 3;
  if (ty < 2) ty = c.y1 + 4;
  ctx.globalAlpha = 1;
  ctx.shadowColor = col.sh; ctx.shadowBlur = 6; ctx.shadowOffsetY = 2;
  ctx.fillStyle = col.bg;
  ctx.beginPath();
  (ctx.roundRect ? ctx.roundRect(tx, ty, w, h, 4) : ctx.rect(tx, ty, w, h));
  ctx.fill();
  ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
  ctx.lineWidth = 1; ctx.strokeStyle = col.bd;
  ctx.stroke();
  ctx.fillStyle = col.fg;
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.fillText(txt, tx + 7, ty + h / 2 + 0.5);
  ctx.restore();
  return { text: txt, bg: col.bg, fg: col.fg };
}

/* click a row -> centre every main pane on the event time (TV "go to") */
News.locate = function (ev) {
  const target = evChart(ev); /* true UTC + live broker offset -> the real bar (ROUND 64) */
  for (const pane of App.panes) {
    try {
      const l = U.timeToLogical(pane.barTimes, target);
      if (!isFinite(l)) continue;
      const ts = pane.chart.timeScale();
      const cur = ts.getVisibleLogicalRange();
      const span = cur ? (cur.to - cur.from) : 160;
      ts.setVisibleLogicalRange({ from: l - span / 2, to: l + span / 2 });
    } catch (e) {}
  }
};

/* ---------- panel ---------- */
function chipRow(host, entries, get, set) {
  U.clear(host);
  for (const [key, label] of entries) {
    const lb = U.el('label', 'nf-chip' + (get(key) ? ' on' : ''), host);
    const cb = U.el('input', '', lb);
    cb.type = 'checkbox';
    cb.checked = !!get(key);
    U.el('span', '', lb).textContent = label;
    cb.addEventListener('change', () => { set(key, cb.checked); save(); refresh(); });
  }
}

function renderFilters() {
  if (!News.cfg) return;
  const on = document.getElementById('news-on');
  if (on && on.checked !== !!News.cfg.on) on.checked = !!News.cfg.on;
  /* ROUND131: the vertical dashed lines switch + the master-off dim state */
  const lin = document.getElementById('news-lines');
  if (lin && lin.checked !== (News.cfg.lines !== false)) lin.checked = News.cfg.lines !== false;
  const master = document.querySelector('.news-master');
  if (master) master.classList.toggle('news-off', !News.cfg.on);
  /* ROUND66: the axis-bar highlight switch + the day-range chips */
  const hil = document.getElementById('news-hilite');
  if (hil && hil.checked !== !!News.cfg.hilite) hil.checked = !!News.cfg.hilite;
  /* ROUND68: the tag-hover title switch (default ON) */
  const hov = document.getElementById('news-hover');
  if (hov && hov.checked !== !!News.cfg.hover) hov.checked = !!News.cfg.hover;
  renderDays();
  chipRow(document.getElementById('news-impacts'), IMPACTS,
    (k) => News.cfg.impact[k] !== false, (k, val) => { News.cfg.impact[k] = val; });
  chipRow(document.getElementById('news-ccys'), CCYS.map((c) => [c, c]),
    (k) => News.cfg.ccy[k] !== false, (k, val) => { News.cfg.ccy[k] = val; });
}

/* ROUND66: single-select day-range chips (All / Today / Tomorrow /
   This week / Last week) — the personalised chart de-cluttering the user
   asked for; picking a range immediately refilters the list AND the chart
   marks (both render from News.visible). */
function renderDays() {
  const host = document.getElementById('news-days');
  if (!host) return;
  U.clear(host);
  const cur = News.cfg.day || 'all';
  for (const [key, label] of DAYS) {
    const b = U.el('button', 'day-chip' + (cur === key ? ' on' : ''), host);
    b.type = 'button';
    b.textContent = label;
    b.addEventListener('click', () => {
      if (News.cfg.day === key) return;
      News.cfg.day = key;
      /* picking a named range resets the week offset: "This week" must mean THIS
         week, not "this week, three weeks from the one I navigated to" */
      if (key === 'thisweek') News.cfg.weekDelta = 0;
      save();
      refresh();
    });
  }
  /* ROUND333: the navigated week's label, so "‹" and "›" cannot be pressed into a
     week the user cannot identify */
  const lab = document.getElementById('news-weeklabel');
  if (lab) {
    const delta = News.cfg.weekDelta || 0;
    if (cur !== 'week') lab.textContent = delta ? 'navigated' : 'This week';
    else {
      const w = weekWindow(delta, Math.floor(Date.now() / 1000), (sec) => tzPartsOf(sec));
      lab.textContent = delta === 0 ? 'This week' : (delta < 0 ? 'Week of ' : 'Week of ') + w.label;
    }
  }
}

function renderCount() {
  const el = document.getElementById('news-count');
  if (!el) return;
  const shown = News.visible().length;
  el.textContent = News.loaded ? `${shown} of ${News.items.length} events` : 'loading calendar…';
}

/* ROUND 64: panel clocks/days share the ONE true-UTC funnel (TZ.partsUtc —
   utc + serverOff -> chart stamp -> true UTC -> selected zone), the same
   live-offset pipeline as the axis, the crosshair and the flag chips; the
   wire carries TRUE UTC, so the broker offset is applied exactly once, at
   render time, no matter when the list was fetched. */
function fmtClock(sec) {
  const p = TZ.partsUtc(App.tz, sec);
  return `${p.hour}:${p.minute}`;
}
function dayKey(sec) {
  const p = TZ.partsUtc(App.tz, sec);
  return `${p.dow} ${p.day} ${p.monthShort}`;
}
function todayKey() {
  /* "now" as true UTC — the same base the wire stamps use */
  return dayKey(Math.floor(Date.now() / 1000));
}

/* ROUND131 (user request): the calendar renders as a clean GRID — every row
   carries the event's Forecast / Previous / Actual values in fixed, aligned
   columns under one sticky caption row, so the economic numbers scan like a
   professional calendar table instead of the old cramped one-liner.
   The shared grid template lives in CSS (.nl-head / .n-row). */
function nlHead(host) {
  const h = U.el('div', 'nl-head', host);
  h.innerHTML = '<span>Time</span><span></span><span>Event</span>' +
    '<span class="nl-r">Fcst</span><span class="nl-r">Prev</span><span class="nl-r">Act</span>';
  return h;
}
function renderList() {
  const box = document.getElementById('news-list');
  if (!box) return;
  U.clear(box);
  if (!News.loaded) {
    EmptyState.render(box, { icon: 'news', title: 'Loading calendar…' });
    return;
  }
  const evs = News.visible();
  if (!evs.length) {
    EmptyState.render(box, COPY.news);
    return;
  }
  nlHead(box);
  const today = todayKey();
  let lastDay = null;
  for (const ev of evs) {
    const dk = dayKey(ev.time);
    if (dk !== lastDay) {
      lastDay = dk;
      const h = U.el('div', 'n-day', box);
      h.textContent = (dk === today ? 'Today · ' : '') + dk;
    }
    const row = U.el('button', 'n-row', box);
    const impLvl = IMP_COL[ev.impact] ? ev.impact : 'low'; // whitelisted key only
    const bars = { high: 3, med: 2, low: 1 }[ev.impact] || 1;
    /* SECURITY: ev.* comes from the provider's calendar feed (provider/*.py),
       not from a hardcoded literal — any field derived from it must be
       HTML-escaped before it lands in innerHTML, or a malformed/compromised
       feed payload can inject markup that executes in the renderer.
       fmtClock()/imp/bars are internal values, not feed strings, so they
       stay as-is. */
    const hasActual = ev.actual !== '' && ev.actual != null;
    row.innerHTML =
      `<span class="n-time">${fmtClock(ev.time)}</span>` +
      `<span class="n-imp n-imp-${impLvl}" title="${U.esc(ev.impact)} impact">${[1, 2, 3].map((i) =>
        `<i class="${i <= bars ? 'n-imp-bar-on' : 'n-imp-bar-off'}"></i>`).join('')}</span>` +
      `<span class="n-main">` +
        `<span class="n-name" title="${U.esc(ev.name)}">${U.esc(ev.name)}</span>` +
        `<span class="n-ccy">${U.esc(ev.currency)}</span>` +
      `</span>` +
      `<span class="n-val n-f" title="Forecast">${ev.forecast ? U.esc(ev.forecast) : '—'}</span>` +
      `<span class="n-val n-p" title="Previous">${ev.previous ? U.esc(ev.previous) : '—'}</span>` +
      `<span class="n-val n-a ${hasActual ? 'n-a-have' : ''}" title="Actual">${hasActual ? U.esc(ev.actual) : '—'}</span>`;
    row.addEventListener('click', () => News.locate(ev));
  }
}

function refresh() { renderFilters(); renderList(); renderCount(); renderDividends(); }

News.setAll = function (group, val) {
  if (!News.cfg) return;
  for (const k of Object.keys(News.cfg[group])) News.cfg[group][k] = val;
  save();
  refresh();
};

News.init = function () {
  /* deep-merge persisted cfg over defaults (storage may predate a currency);
     ROUND 62: `on` now defaults to FALSE — only an explicit saved true wins.
     ROUND 66: `hilite` (axis-bar highlight) and `day` (day range) join the
     same opt-in defaults; an unknown persisted day falls back to 'all'. */
  const st = U.lsGet('mt5_news_cfg', {}) || {};
  /* ROUND131 one-time migration: profiles saved before the list/chart
     decoupling carried the old opt-in defaults (every impact + currency
     filter explicitly false) — under the new "the list always renders"
     contract that reads as an empty calendar. A stamp gates the one-shot
     heal: untouched slates flip every filter ON; a cfg where the user
     deliberately ticked something keeps its values. */
  if (st.filtersMigrated !== true) {
    const anyOn = (o) => o && Object.values(o).some((v) => v === true);
    const impact = Object.assign({}, { high: false, med: false, low: false }, st.impact || {});
    const ccy0 = {}; CCYS.forEach((c) => { ccy0[c] = false; });
    const ccy = Object.assign(ccy0, st.ccy || {});
    if (!anyOn(impact) && !anyOn(ccy)) {
      st.impact = { high: true, med: true, low: true };
      st.ccy = {}; CCYS.forEach((c) => { st.ccy[c] = true; });
    }
    st.filtersMigrated = true;
    U.lsSet('mt5_news_cfg', st);
  }
  News.cfg = {
    on: st.on === true,
    lines: st.lines !== false, /* ROUND131: default ON — the switch turns it off */
    hilite: st.hilite === true,
    hover: st.hover !== false, /* ROUND68: default ON — the switch turns it off */
    day: DAYS.some((d) => d[0] === st.day) ? st.day : 'all',
    impact: Object.assign({}, DEF_CFG.impact, st.impact || {}),
    ccy: Object.assign({}, DEF_CFG.ccy, st.ccy || {}),
    /* ROUND333 (roadmap P7-02) */
    q: typeof st.q === 'string' ? st.q : '',
    sort: SORTS.some((s) => s[0] === st.sort) ? st.sort : 'time',
    symOnly: st.symOnly === true,
    weekDelta: Number.isFinite(st.weekDelta) ? st.weekDelta : 0,
    /* ROUND334 (roadmap P7-03): event alerts default OFF — an app that starts
       announcing calendar events on first launch is an app people mute. */
    alertOn: st.alertOn === true,
    alertMed: st.alertMed === true,
    alertLeadHigh: Number.isFinite(st.alertLeadHigh) ? st.alertLeadHigh : 15,
    alertLeadMed: Number.isFinite(st.alertLeadMed) ? st.alertLeadMed : 5,
  };
  const on = document.getElementById('news-on');
  on.checked = !!News.cfg.on;
  on.addEventListener('change', () => { News.cfg.on = on.checked; save(); refresh(); });
  /* ROUND333 (roadmap P7-02): search, sort, the symbol toggle and week navigation.
     Every one writes the cfg and re-renders, so the list, the count and the chart
     marks always describe the same query. */
  const qEl = document.getElementById('news-q');
  if (qEl) {
    qEl.value = News.cfg.q || '';
    qEl.addEventListener('input', () => {
      News.cfg.q = qEl.value;
      save();
      renderList();
      renderCount();
    });
  }
  const sortEl = document.getElementById('news-sort');
  if (sortEl) {
    sortEl.value = News.cfg.sort || 'time';
    sortEl.addEventListener('change', () => {
      News.cfg.sort = sortEl.value;
      save(); refresh();
    });
  }
  const symBtn = document.getElementById('news-sym-only');
  if (symBtn) {
    const paintSym = () => {
      symBtn.classList.toggle('on', !!News.cfg.symOnly);
      const sym = activeSymbol();
      symBtn.title = News.cfg.symOnly
        ? 'Showing only events that affect ' + (sym || 'this symbol') + ' — click to show all'
        : 'Show only events that affect ' + (sym || 'the current symbol');
    };
    symBtn.addEventListener('click', () => {
      News.cfg.symOnly = !News.cfg.symOnly;
      save(); paintSym(); refresh();
    });
    paintSym();
  }
  const prevW = document.getElementById('news-prevweek');
  const nextW = document.getElementById('news-nextweek');
  const stepWeek = (d) => {
    News.cfg.weekDelta = (News.cfg.weekDelta || 0) + d;
    News.cfg.day = 'week';
    save(); refresh();
  };
  if (prevW) prevW.addEventListener('click', () => stepWeek(-1));
  if (nextW) nextW.addEventListener('click', () => stepWeek(1));
  /* ROUND334 (roadmap P7-03): the event-alert controls. */
  const aOn = document.getElementById('news-alert-on');
  const aMed = document.getElementById('news-alert-med');
  const aLead = document.getElementById('news-alert-lead');
  if (aOn) {
    aOn.checked = News.cfg.alertOn === true;
    aOn.addEventListener('change', () => {
      News.cfg.alertOn = aOn.checked;
      save();
      paintAlertBadge();
      /* arming now must not replay alerts that already passed unnoticed */
      if (!aOn.checked) alertFired.clear();
    });
  }
  if (aMed) {
    aMed.checked = News.cfg.alertMed === true;
    aMed.addEventListener('change', () => {
      News.cfg.alertMed = aMed.checked;
      save(); paintAlertBadge();
    });
  }
  if (aLead) {
    aLead.value = String(News.cfg.alertLeadHigh || 15);
    aLead.addEventListener('change', () => {
      News.cfg.alertLeadHigh = Number(aLead.value) || 15;
      News.cfg.alertLeadMed = Math.max(1, Math.round(News.cfg.alertLeadHigh / 3));
      save(); paintAlertBadge();
    });
  }
  /* ROUND131: the vertical dashed news lines — a pure display preference of
     the chart view (the painter repaints every frame, so the lines appear /
     vanish on the next frame) */
  const lin = document.getElementById('news-lines');
  if (lin) {
    lin.checked = News.cfg.lines !== false;
    lin.addEventListener('change', () => { News.cfg.lines = lin.checked; save(); });
  }
  /* ROUND66: the axis-bar highlight is a pure display preference — the chart
     repaints every frame, so the pills appear/vanish on the next frame */
  const hil = document.getElementById('news-hilite');
  if (hil) {
    hil.checked = !!News.cfg.hilite;
    hil.addEventListener('change', () => { News.cfg.hilite = hil.checked; save(); });
  }
  /* ROUND68: the tag-hover title tooltip switch (default ON, persisted) */
  const hov = document.getElementById('news-hover');
  if (hov) {
    hov.checked = !!News.cfg.hover;
    hov.addEventListener('change', () => { News.cfg.hover = hov.checked; save(); });
  }
  const rf = document.getElementById('news-refresh');
  rf.innerHTML = icon('sync');
  rf.addEventListener('click', () => News.load());
  /* right-click a filter group: tick-all / clear-all that group */
  for (const [id, group] of [['news-impacts', 'impact'], ['news-ccys', 'ccy']]) {
    const el = document.getElementById(id);
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const all = Object.values(News.cfg[group]).every((v) => v !== false);
      News.setAll(group, !all);
    });
  }
  renderFilters();
  renderList();
  renderCount();
  renderDividends();
  News.load();
  setInterval(() => { try { News.load(); } catch (e) {} }, 5 * 60 * 1000);
  /* ROUND334 (roadmap P7-03): the event-alert clock. Tick every 10s: a lead time is
     measured in minutes, and a 1s timer would scan the calendar 60x more often for
     no benefit. It runs whether or not the panel is visible — the whole point of an
     alert is to reach a user who is looking at the CHART, not at this tab. */
  setInterval(() => { try { News.tickAlerts(); } catch (e) {} }, 10000);
  try {
    News.setAlertSink((d, msg) => {
      UI.toast('Event in ' + d.lead + ' min: ' + msg, 'warn');
      try { window.electronAPI && window.electronAPI.notify('Event alert', msg); } catch (e) {}
    });
  } catch (e) {}
  setTimeout(() => { try { paintAlertBadge(); } catch (e) {} }, 1500);
  /* ROUND 64: the broker offset was (re)measured — re-render the list so the
     row clocks/day headers follow the same live offset the chart does */
  if (App.feed) App.feed.onBrokerOff.push(() => { try { refresh(); } catch (e) {} });
  /* chart marks: register the painter consumed by engine.render() */
  App.overlayMarkPainters = App.overlayMarkPainters || [];
  if (!App.overlayMarkPainters.includes(paintNews)) App.overlayMarkPainters.push(paintNews);
  /* ROUND68: ONE document-level pointer tracker maps the cursor into every
     pane's overlay-canvas coordinates (multi-chart: each pane gets its own
     _newsHover; leaving a pane clears it, so the tooltip dies with the
     hover). paintNews hit-tests it against the tag rects every frame. */
  if (!News._hoverBound) {
    News._hoverBound = true;
    document.addEventListener('pointermove', (e) => {
      for (const pane of App.panes || []) {
        let hv = null;
        try {
          const cv = pane.engine && pane.engine.canvas;
          if (cv) {
            const r = cv.getBoundingClientRect();
            if (e.clientX >= r.left && e.clientX <= r.right &&
                e.clientY >= r.top && e.clientY <= r.bottom) {
              hv = { x: e.clientX - r.left, y: e.clientY - r.top };
            }
          }
        } catch (err) {}
        pane._newsHover = hv;
      }
    }, true);
  }
};

export { News };
