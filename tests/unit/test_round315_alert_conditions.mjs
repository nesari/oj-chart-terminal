/**
 * test_round315_alert_conditions.mjs — the 13 condition vocabulary
 * (roadmap P3-01 / P3-02).
 *
 * The app had five price comparisons in a switch. TradingView has thirteen, and
 * four of them are STATEFUL: "Entering Channel" without memory is just "inside
 * the channel", which fires on every tick. A condition that fires too often looks
 * like it works in a demo and pages the user at 3am, so the state is what this
 * suite attacks.
 *
 * Pinned:
 *   A. the 13 exist, with TV's labels and the right `needs`
 *   B. the stateless comparisons
 *   C. channel conditions fire on a TRANSITION, once
 *   D. percent conditions compare to a BAR, not the previous tick
 *   E. Moving Up/Down compare to the previous sample
 *   F. multi-condition AND/OR, with per-index memory
 *   G. the legacy five labels still resolve (saved alerts keep working)
 *   H. message placeholders
 *
 * Run: node tests/unit/test_round315_alert_conditions.mjs
 */

const C = await import('../../src/renderer/js/panels/alert-conditions.js');

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ok ' + label); }
  else { fail++; console.log('  FAIL: ' + label + (extra === undefined ? '' : ' — ' + extra)); }
};

/* ---------- A. the vocabulary ---------- */
{
  ok(C.CONDITIONS.length === 13, 'there are exactly 13 conditions', C.CONDITIONS.length);
  const ids = C.CONDITIONS.map((c) => c.id);
  ok(new Set(ids).size === 13, 'every id is unique');
  for (const need of ['cross_up', 'cross_dn', 'cross', 'greater', 'less',
    'enter_ch', 'exit_ch', 'inside_ch', 'outside_ch',
    'moving_up_pct', 'moving_dn_pct', 'moving_up', 'moving_dn']) {
    ok(ids.includes(need), `it has ${need}`);
  }
  /* the labels are TradingView's, because that is what a user reads */
  ok(C.BY_ID.get('cross_up').label === 'Crossing Up', 'Crossing Up is spelled like TV');
  ok(C.BY_ID.get('enter_ch').label === 'Entering Channel', 'Entering Channel is spelled like TV');
  ok(C.BY_ID.get('moving_up_pct').label === 'Moving Up %', 'Moving Up % is spelled like TV');

  /* the four stateful ones must be flagged, or a future refactor may "simplify"
     them into stateless comparisons */
  const stateful = C.CONDITIONS.filter((c) => c.stateful).map((c) => c.id).sort();
  ok(stateful.join(',') === 'cross,cross_dn,cross_up,enter_ch,exit_ch,moving_dn,moving_up,moving_up_pct,moving_dn_pct'.split(',').sort().join(','),
    'the stateful set is exactly the ones that need previous state', stateful.join(','));
  ok(C.needsChannel('enter_ch') === true, 'channel conditions declare their need for two bounds');
  ok(C.needsChannel('greater') === false, 'a level condition does not');
}

/* ---------- B. stateless comparisons ---------- */
{
  const at = (price, prev, spec = { value: 100 }) => C.evaluate('greater', spec, { price, prev, mem: {} });
  ok(at(100) === true, 'Greater Than is >= (TV includes it)');
  ok(at(99.99) === false, 'below the level is false');
  ok(C.evaluate('less', { value: 100 }, { price: 100, mem: {} }) === true, 'Less Than is <=');

  const cross = (prev, price, id = 'cross_up') => C.evaluate(id, { value: 100 }, { price, prev, mem: {} });
  ok(cross(99, 101) === true, 'Crossing Up fires when it passes through');
  ok(cross(101, 99) === false, 'Crossing Up does not fire downward');
  ok(cross(101, 99, 'cross_dn') === true, 'Crossing Down fires downward');
  ok(cross(99, 101, 'cross_dn') === false, 'Crossing Down does not fire upward');
  ok(cross(99, 101, 'cross') === true && cross(101, 99, 'cross') === true,
    'Crossing fires in both directions');
  ok(cross(null, 101) === false, 'with no previous sample a crossing does not fire (it cannot know)');
}

/* ---------- C. channel conditions fire on a TRANSITION ---------- */
{
  const spec = { value: 105, value2: 95 };
  let mem = {};
  const step = (price, id = 'enter_ch') => C.evaluate(id, spec, { price, mem });

  /* outside -> inside fires exactly once */
  ok(step(90) === false, 'outside the channel: Entering does not fire');
  ok(step(100) === true, 'stepping INSIDE fires Entering');
  ok(step(101) === false, 'staying inside does NOT fire again (this is the bug the memory prevents)');
  ok(step(102) === false, 'still inside, still no second fire');

  /* and the memory is per-alert, not global: a fresh alert starts clean */
  let mem2 = {};
  ok(C.evaluate('enter_ch', spec, { price: 100, mem: mem2 }) === false,
    'a fresh alert does not fire on its first inside tick (wasIn is unknown, not false)');

  let mem3 = { inChannel: true };
  ok(C.evaluate('exit_ch', spec, { price: 110, mem: mem3 }) === true,
    'Exiting fires when it leaves from inside');
  ok(mem3.inChannel === false, 'and the memory is updated');
  ok(C.evaluate('exit_ch', spec, { price: 90, mem: mem3 }) === false,
    'it does not fire twice');

  const inside = (p) => C.evaluate('inside_ch', spec, { price: p, mem: {} });
  ok(inside(100) === true && inside(110) === false, 'Inside Channel is a state, not a transition');
  const outside = (p) => C.evaluate('outside_ch', spec, { price: p, mem: {} });
  ok(outside(110) === true && outside(100) === false, 'Outside Channel is the complement');

  /* a channel without its second bound must not fire, not fire on everything */
  ok(C.evaluate('inside_ch', { value: 105 }, { price: 100, mem: {} }) === false,
    'a half-specified channel never fires (rather than matching everything)');
}

/* ---------- D. percent conditions compare to a BAR ---------- */
{
  /* 5 bars back the close was 100; now it is 103 → +3% */
  const bars = [
    { c: 100 }, { c: 100.5 }, { c: 101 }, { c: 101.5 }, { c: 102 }, { c: 103 },
  ];
  const ctx = (price, extra) => ({ price, prev: price, bars, barIndex: bars.length - 1, mem: {}, ...extra });

  ok(C.evaluate('moving_up_pct', { pct: 2, withinBars: 5 }, ctx(103)) === true,
    'Moving Up % fires when the price is 3% above the bar 5 back');
  ok(C.evaluate('moving_up_pct', { pct: 5, withinBars: 5 }, ctx(103)) === false,
    'it does not fire when the threshold is higher than the move');
  /* `price 97` against the bar 5 back (100) is a -3% move, so Moving Down % at a
     2% threshold MUST fire. The first draft of this test asserted the opposite and
     was simply wrong — worth keeping the comment, because a future reader will
     have the same doubt. */
  ok(C.evaluate('moving_dn_pct', { pct: 2, withinBars: 5 }, ctx(97)) === true,
    'Moving Down % fires on a -3% move');
  ok(C.evaluate('moving_dn_pct', { pct: 5, withinBars: 5 }, ctx(97)) === false,
    'and not when the threshold is beyond the move');
  ok(C.evaluate('moving_up_pct', { pct: 2, withinBars: 5 }, ctx(97)) === false,
    'Moving Up % does not fire on a fall');

  /* the reference is the BAR, not the previous tick: a flat tick stream with a
     rising bar must still fire */
  const flatTick = { price: 103, prev: 103, bars, barIndex: 5, mem: {} };
  ok(C.evaluate('moving_up_pct', { pct: 2, withinBars: 5 }, flatTick) === true,
    'a flat tick does not stop a bar-based percent condition (the reason `prev` is wrong here)');

  /* no reference bar -> no fire */
  ok(C.evaluate('moving_up_pct', { pct: 1, withinBars: 99 }, ctx(103)) === false,
    'with no bar that far back it does not fire');
}

/* ---------- E. Moving Up / Down vs the previous sample ---------- */
{
  ok(C.evaluate('moving_up', {}, { price: 101, prev: 100, mem: {} }) === true, 'Moving Up on a rise');
  ok(C.evaluate('moving_up', {}, { price: 99, prev: 100, mem: {} }) === false, 'not on a fall');
  ok(C.evaluate('moving_dn', {}, { price: 99, prev: 100, mem: {} }) === true, 'Moving Down on a fall');
  ok(C.evaluate('moving_up', {}, { price: 100, prev: 100, mem: {} }) === false, 'a flat tick is not "up"');
}

/* ---------- F. multi-condition ---------- */
{
  const bars = [{ c: 100 }, { c: 101 }];
  const baseCtx = { price: 105, prev: 95, bars, barIndex: 1 };

  const andAlert = {
    op: 'and',
    conditions: [
      { id: 'greater', value: 100 },
      { id: 'moving_up', },
    ],
  };
  ok(C.evaluateAlert(andAlert, { ...baseCtx }) === true, 'AND: both true -> fires');

  const andFalse = {
    op: 'and',
    conditions: [
      { id: 'greater', value: 200 },
      { id: 'moving_up' },
    ],
  };
  ok(C.evaluateAlert(andFalse, { ...baseCtx }) === false, 'AND: one false -> no fire');

  const orAlert = {
    op: 'or',
    conditions: [
      { id: 'greater', value: 200 },
      { id: 'moving_up' },
    ],
  };
  ok(C.evaluateAlert(orAlert, { ...baseCtx }) === true, 'OR: one true -> fires');

  /* an empty condition list must never fire, or it is a machine gun */
  ok(C.evaluateAlert({ conditions: [] }, { ...baseCtx }) === false,
    'an alert with no conditions never fires');

  /* per-index memory: two channel conditions in one alert do not share state */
  const two = {
    op: 'and',
    conditions: [
      { id: 'inside_ch', value: 110, value2: 100 },
      { id: 'inside_ch', value: 200, value2: 150 },
    ],
  };
  const ctx2 = { price: 105, prev: 105, bars, barIndex: 1 };
  const r = C.evaluateAlert(two, ctx2);
  ok(r === false, 'two channels: only the one containing the price is true (AND fails)');
  ok(two._mem && two._mem.c0 && two._mem.c1, 'each condition kept its OWN memory slot');
  ok(two._mem.c0.inChannel === true && two._mem.c1.inChannel === false,
    'the memories hold different values (they did not share one object)',
    JSON.stringify(two._mem));
}

/* ---------- G. legacy labels ---------- */
{
  for (const [label, id] of Object.entries({
    'Crossing Up': 'cross_up', 'Crossing Down': 'cross_dn', Crossing: 'cross',
    'Greater Than': 'greater', 'Less Than': 'less',
  })) {
    ok(C.legacyToId(label) === id, `the old label "${label}" maps to ${id}`);
  }
  ok(C.legacyToId('greater') === 'greater', 'a new id passes through unchanged');
  ok(C.legacyToId('nonsense') === null, 'an unknown label maps to null (no accidental fire)');

  /* a SAVED legacy alert still evaluates through evaluateAlert */
  const legacy = { cond: 'Crossing Up', price: 100 };
  ok(C.evaluateAlert(legacy, { price: 101, prev: 99 }) === true,
    'a legacy saved alert still fires (migration is not required to ship this)');
}

/* ---------- H. message placeholders ---------- */
{
  const vars = { ticker: 'EURUSD', close: '1.08432', time: '12:30', condition: 'Crossing Up' };
  ok(C.renderMessage('{{ticker}} {{condition}} at {{close}}', vars) === 'EURUSD Crossing Up at 1.08432',
    'placeholders are substituted');
  ok(C.renderMessage('{{ ticker }} fired', vars) === 'EURUSD fired', 'spaces inside the braces are allowed');
  ok(C.renderMessage('{{unknown}} here', vars) === '{{unknown}} here',
    'an unknown placeholder is left visible, not blanked (a blank message is a lie)');
  ok(C.renderMessage('', vars) === '', 'an empty template stays empty');
  ok(C.MESSAGE_VARS.length >= 5, 'the dialog can list the available variables', C.MESSAGE_VARS.length);
}

console.log(`\nROUND315 conditions: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
