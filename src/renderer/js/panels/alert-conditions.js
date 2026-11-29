/**
 * Alert conditions (ROUND315 / roadmap P3-01, P3-02)
 *
 * The app had five price conditions and a time alert. TradingView has thirteen,
 * plus multi-condition alerts joined by AND/OR with a custom message. This module
 * is the missing vocabulary, kept separate from the panel so it can be tested
 * without a chart.
 *
 * THE HARD PART IS NOT THE COMPARISON, it is the STATE. "Crossing Up" needs the
 * previous price; "Entering Channel" needs to know whether the last sample was
 * inside; "Moving Up %" needs a value N bars ago and a window. A pure function of
 * `price` is not enough, so every evaluation takes a `ctx` with:
 *
 *   { price, prev, bars: [{o,h,l,c}], barIndex, withinBars }
 *
 * and the multi-condition evaluator keeps a per-alert memory (`a._mem`) between
 * ticks. Forgetting that memory is how a channel alert fires on EVERY tick, which
 * looks like "the alert works" in a demo and pages the user at 3am.
 *
 * @module panels/alert-conditions
 */

/* The thirteen, in TradingView's order and with its exact wording. */
const CONDITIONS = [
  { id: 'cross_up', label: 'Crossing Up', needs: 'level', stateful: true },
  { id: 'cross_dn', label: 'Crossing Down', needs: 'level', stateful: true },
  { id: 'cross', label: 'Crossing', needs: 'level', stateful: true },
  { id: 'greater', label: 'Greater Than', needs: 'level' },
  { id: 'less', label: 'Less Than', needs: 'level' },
  { id: 'enter_ch', label: 'Entering Channel', needs: 'channel', stateful: true },
  { id: 'exit_ch', label: 'Exiting Channel', needs: 'channel', stateful: true },
  { id: 'inside_ch', label: 'Inside Channel', needs: 'channel' },
  { id: 'outside_ch', label: 'Outside Channel', needs: 'channel' },
  { id: 'moving_up_pct', label: 'Moving Up %', needs: 'percent', stateful: true },
  { id: 'moving_dn_pct', label: 'Moving Down %', needs: 'percent', stateful: true },
  { id: 'moving_up', label: 'Moving Up', needs: 'level', stateful: true },
  { id: 'moving_dn', label: 'Moving Down', needs: 'level', stateful: true },
];

const BY_ID = new Map(CONDITIONS.map((c) => [c.id, c]));

/** Does this condition need a second value (channel high/low)? */
function needsChannel(id) {
  const c = BY_ID.get(id);
  return !!(c && c.needs === 'channel');
}

/**
 * Evaluate ONE condition.
 *
 * @param {string} id      one of CONDITIONS[].id
 * @param {object} spec    { value, value2, pct, withinBars }
 * @param {object} ctx     { price, prev, bars, barIndex, mem }
 * @returns {boolean}
 *
 * `ctx.mem` is the per-alert memory object; the caller owns it so the state
 * survives between ticks and is persisted with the alert (a restart must not
 * make a "Crossing" alert fire on the first tick).
 */
function evaluate(id, spec, ctx) {
  const s = spec || {};
  const c = ctx || {};
  const price = c.price;
  const prev = c.prev;
  if (price == null || !Number.isFinite(price)) return false;
  const v = s.value;
  const mem = c.mem || {};

  const evalOne = () => {
    switch (id) {
      case 'cross_up': return prev != null && prev < v && price >= v;
      case 'cross_dn': return prev != null && prev > v && price <= v;
      case 'cross': return prev != null && ((prev < v && price >= v) || (prev > v && price <= v));
      case 'greater': return price >= v;
      case 'less': return price <= v;

      case 'enter_ch': {
        /* ENTERING needs the previous sample's side. Without memory this is
           "inside the channel", which fires on every tick — the bug this whole
           stateful design exists to prevent. */
        const hi = v, lo = s.value2;
        if (hi == null || lo == null) return false;
        const nowIn = price >= lo && price <= hi;
        const wasIn = mem.inChannel;
        mem.inChannel = nowIn;
        return !!nowIn && wasIn === false;
      }
      case 'exit_ch': {
        const hi = v, lo = s.value2;
        if (hi == null || lo == null) return false;
        const nowIn = price >= lo && price <= hi;
        const wasIn = mem.inChannel;
        mem.inChannel = nowIn;
        return wasIn === true && !nowIn;
      }
      case 'inside_ch': {
        const hi = v, lo = s.value2;
        if (hi == null || lo == null) return false;
        const nowIn = price >= lo && price <= hi;
        mem.inChannel = nowIn;
        return nowIn;
      }
      case 'outside_ch': {
        const hi = v, lo = s.value2;
        if (hi == null || lo == null) return false;
        const nowIn = price >= lo && price <= hi;
        mem.inChannel = nowIn;
        return !nowIn;
      }

      case 'moving_up_pct':
      case 'moving_dn_pct': {
        /* "Moving Up %" compares the price with the one `withinBars` bars ago.
           `prev` is the previous TICK, which on a quiet market is the same price
           forever — so a tick-relative percentage never fires. TradingView uses
           bars, and so does this. */
        const n = Math.max(1, Number(s.withinBars) || 1);
        const bars = c.bars || [];
        const i = (c.barIndex != null ? c.barIndex : bars.length - 1);
        const ref = bars[i - n];
        if (!ref) return false;
        const base = ref.c != null ? ref.c : ref.close;
        if (!base) return false;
        const pct = Math.abs(Number(s.pct) || 0);
        if (!pct) return false;
        const chg = ((price - base) / base) * 100;
        return id === 'moving_up_pct' ? chg >= pct : chg <= -pct;
      }

      case 'moving_up':
      case 'moving_dn': {
        /* Up/down vs the last sample: `prev` is exactly the right reference here,
           because "moving up" means "higher than the previous tick". */
        if (prev == null) return false;
        return id === 'moving_up' ? price > prev : price < prev;
      }
      default: return false;
    }
  };

  return evalOne();
}

/**
 * Evaluate a multi-condition alert (roadmap P3-02).
 *
 * `alert.conditions` is `[{ id, value, value2, pct, withinBars }, …]` and
 * `alert.op` is 'and' | 'or'. An empty list never fires (an alert with no
 * condition would be a machine gun).
 *
 * Per-condition memory is keyed by INDEX, so editing condition 2 does not inherit
 * condition 1's channel state.
 */
function evaluateAlert(alert, ctx) {
  const list = Array.isArray(alert && alert.conditions) ? alert.conditions : null;
  if (!list || !list.length) {
    /* legacy single-condition alert: `{ cond, price, value2 }` */
    if (!alert || !alert.cond) return false;
    const legacyId = legacyToId(alert.cond);
    if (!legacyId) return false;
    alert._mem = alert._mem || {};
    return evaluate(legacyId, { value: alert.price, value2: alert.value2 }, { ...ctx, mem: alert._mem });
  }
  if (!alert._mem || typeof alert._mem !== 'object') alert._mem = {};
  const results = list.map((cond, i) => {
    const key = 'c' + i;
    if (!alert._mem[key]) alert._mem[key] = {};
    const sub = { ...ctx, mem: alert._mem[key] };
    const r = evaluate(cond.id, cond, sub);
    return { r, stateful: !!(BY_ID.get(cond.id) || {}).stateful };
  });
  if (alert.op === 'or') return results.some((x) => x.r);
  return results.every((x) => x.r);
}

/** The old five labels -> the new ids, so saved alerts keep working. */
const LEGACY = {
  'Crossing Up': 'cross_up',
  'Crossing Down': 'cross_dn',
  'Crossing': 'cross',
  'Greater Than': 'greater',
  'Less Than': 'less',
};
function legacyToId(label) {
  return LEGACY[String(label)] || (BY_ID.has(String(label)) ? String(label) : null);
}

/** Render `{{close}}`-style placeholders in a custom message (TV parity). */
function renderMessage(template, vars) {
  const t = String(template || '');
  if (!t) return '';
  const v = vars || {};
  return t.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (m, key) => {
    if (key in v && v[key] != null) return String(v[key]);
    return m; /* an unknown placeholder is left visible, not blanked */
  });
}

/** The variables a message can use — one list, so the dialog can show them. */
const MESSAGE_VARS = [
  { key: 'ticker', label: 'Symbol' },
  { key: 'close', label: 'Price' },
  { key: 'time', label: 'Time' },
  { key: 'volume', label: 'Volume' },
  { key: 'interval', label: 'Timeframe' },
  { key: 'condition', label: 'Condition' },
];

export {
  CONDITIONS, BY_ID, needsChannel, evaluate, evaluateAlert,
  legacyToId, renderMessage, MESSAGE_VARS,
};
