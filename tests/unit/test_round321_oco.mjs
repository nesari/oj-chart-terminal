/**
 * ROUND321 — OCO / bracket orders (roadmap P4-04)
 *
 * The engine is pure (order list in, cancellation plan out), so this file can test
 * the state machine exhaustively without a browser or a broker.
 *
 * The cases that matter are the ones where an event-driven implementation would
 * silently do nothing:
 *   - one leg filled while the app was CLOSED: at the next pass the resting leg
 *     must die, or the "bracket" becomes a straddle;
 *   - a leg cancelled by hand: the partner must die too (same instruction);
 *   - both legs gone: the group must be DROPPED, or it is re-evaluated forever.
 */
import { U } from '../../src/renderer/js/core/util.js';

/* ---- minimal localStorage, installed BEFORE any import that reads it ---- */
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear(),
};

const T = await import('../../src/renderer/js/trade/oco.js');
const { Oco, OCO_KEY, isPending, sideOf } = T;

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass += 1; return; }
  fail += 1;
  console.log('  FAIL: ' + name + (extra === undefined ? '' : ' — ' + JSON.stringify(extra)));
}

/* order fixtures: 2=BUY LIMIT, 3=SELL LIMIT, 4=BUY STOP, 5=SELL STOP */
const buyStop = (t, sym) => ({ ticket: t, symbol: sym || 'EURUSD', type: 4, volume: 0.1, price: 1.09 });
const sellStop = (t, sym) => ({ ticket: t, symbol: sym || 'EURUSD', type: 5, volume: 0.1, price: 1.08 });
const buyLimit = (t, sym) => ({ ticket: t, symbol: sym || 'EURUSD', type: 2, volume: 0.1, price: 1.08 });
const market = (t, sym) => ({ ticket: t, symbol: sym || 'EURUSD', type: 0, volume: 0.1 });

/* ---------- A. order-type classification ---------- */
{
  ok(isPending(2) && isPending(3) && isPending(4) && isPending(5) && isPending(6) && isPending(7),
    'every pending type is recognised');
  ok(!isPending(0) && !isPending(1), 'a market order is NOT a pending order');
  ok(!isPending(undefined) && !isPending(null) && !isPending('x'), 'junk is not a pending order');
  ok(sideOf(0) === 'buy' && sideOf(2) === 'buy' && sideOf(4) === 'buy' && sideOf(6) === 'buy',
    'buy-family types are buy');
  ok(sideOf(1) === 'sell' && sideOf(3) === 'sell' && sideOf(5) === 'sell' && sideOf(7) === 'sell',
    'sell-family types are sell');
  ok(sideOf(99) === null, 'an unknown type has no side');
}

/* ---------- B. linking refuses what cannot work ---------- */
{
  store.clear();
  const orders = [buyStop(1), sellStop(2), buyStop(3, 'XAUUSD'), market(4)];
  ok(Oco.link(orders, 1, 2).ok === true, 'a buy stop and a sell stop on one symbol link');
  store.clear();
  ok(Oco.link([buyStop(1)], 1, 1).ok === false, 'an order cannot pair with itself');
  ok(Oco.link(orders, 1, 99).ok === false, 'a ticket that is not in the book is refused');
  ok(Oco.link(orders, 1, 3).ok === false, 'two symbols are refused');
  ok(Oco.link([buyStop(1), buyLimit(2)], 1, 2).ok === false,
    'two orders on the SAME side are refused (they would both fill, not cancel)');
  ok(Oco.link([buyStop(1), market(2)], 1, 2).ok === false, 'a market order cannot be a leg');

  /* one order, one link */
  store.clear();
  const two = [buyStop(1), sellStop(2), sellStop(5)];
  ok(Oco.link(two, 1, 2).ok === true, 'first link works');
  ok(Oco.link(two, 1, 5).ok === false, 'an order already in a group cannot join another');
  ok(Oco.link(two, 2, 5).ok === false, 'nor can the PARTNER be re-used');
}

/* ---------- C. the id is derived from the pair, so re-linking cannot duplicate ---------- */
{
  ok(Oco.idFor(9, 4) === Oco.idFor(4, 9), 'the id does not depend on argument order');
  ok(Oco.idFor(4, 9) === 'oco-4-9', 'the id is the sorted pair', Oco.idFor(4, 9));
  ok(Oco.idFor(4, 9) !== Oco.idFor(4, 10), 'different pairs get different ids');
}

/* ---------- D. the state machine ---------- */
{
  store.clear();
  let st = Oco.load();
  st.groups = [{ id: Oco.idFor(1, 2), symbol: 'EURUSD', legs: [1, 2], note: '' }];
  Oco.save(st);

  /* both resting: nothing to do, keep the group */
  let p = Oco.evaluate([buyStop(1), sellStop(2)], st);
  ok(p.cancel.length === 0, 'both legs resting -> nothing cancelled', p.cancel);
  ok(p.keep.length === 1 && p.drop.length === 0, 'and the group is kept', p);

  /* leg 1 filled (gone), leg 2 still resting: 2 must die */
  p = Oco.evaluate([sellStop(2)], st);
  ok(p.cancel.length === 1 && p.cancel[0] === 2,
    'one leg gone -> the RESTING leg is cancelled', p.cancel);

  /* leg 2 was the one that vanished */
  p = Oco.evaluate([buyStop(1)], st);
  ok(p.cancel.length === 1 && p.cancel[0] === 1,
    'the same holds when it is the other leg that went', p.cancel);

  /* both gone: drop the group */
  p = Oco.evaluate([], st);
  ok(p.cancel.length === 0 && p.drop.length === 1,
    'both legs gone -> the group is DROPPED (not re-evaluated forever)', p);
  ok(p.drop[0] === Oco.idFor(1, 2), 'and it is the right group', p.drop);

  /* a DIFFERENT symbol's order list is an important edge: `evaluate` receives the
     whole book, so an unrelated order cannot make a group look alive */
  p = Oco.evaluate([buyStop(7, 'XAUUSD')], st);
  ok(p.cancel.length === 0 && p.drop.length === 1,
    'an unrelated symbol is not mistaken for a live leg', p);

  /* the rule that a bracket must follow a MANUAL cancel too: the caller only ever
     passes the live book, so both "filled" and "cancelled by hand" look identical */
  p = Oco.evaluate([buyStop(1)], st);
  ok(p.cancel[0] === 1, 'a manual cancel of the partner kills the survivor');
}

/* ---------- E. run(): applies the plan, persists, never double-cancels ---------- */
{
  store.clear();
  let st = Oco.load();
  st.groups = [
    { id: Oco.idFor(1, 2), symbol: 'EURUSD', legs: [1, 2], note: '' },   /* 1 filled */
    { id: Oco.idFor(3, 4), symbol: 'EURUSD', legs: [3, 4], note: '' },   /* both resting */
  ];
  Oco.save(st);

  const asked = [];
  let r = Oco.run([sellStop(2), buyStop(3), sellStop(4)], (t) => { asked.push(t); return { ok: true }; }, st);
  ok(asked.length === 1 && asked[0] === 2,
    'only the surviving leg of the half-filled group is cancelled', asked);
  ok(r.cancelled.length === 1 && r.cancelled[0] === 2, 'run reports what it cancelled', r);
  /* A group whose survivor was cancelled is KEPT until both legs are actually
     gone. Dropping it here would mean a failed/asynchronous cancel silently
     unlinks a still-live order — the one outcome a bracket must never allow. */
  ok(r.dropped.length === 0, 'the spent group is kept until its cancel is confirmed', r.dropped);

  st = Oco.load();
  ok(st.groups.length === 2, 'both groups still on file after the cancel pass', st.groups.length);

  /* next pass: the survivor is gone too -> now the group is dropped */
  r = Oco.run([buyStop(3), sellStop(4)], (t) => { asked.push(t); return { ok: true }; }, st);
  st = Oco.load();
  ok(st.groups.length === 1 && st.groups[0].id === Oco.idFor(3, 4),
    'the resolved group is dropped, the untouched group survives', st.groups);

  /* BOTH groups half-filled: two survivors, cancelled in one pass */
  store.clear();
  st = Oco.load();
  st.groups = [
    { id: Oco.idFor(1, 2), symbol: 'EURUSD', legs: [1, 2], note: '' },
    { id: Oco.idFor(3, 4), symbol: 'EURUSD', legs: [3, 4], note: '' },
  ];
  Oco.save(st);
  asked.length = 0;
  r = Oco.run([sellStop(2), buyStop(3)], (t) => { asked.push(t); return { ok: true }; }, st);
  ok(asked.length === 2 && asked.includes(2) && asked.includes(3),
    'two half-filled groups cancel both survivors', asked);
  ok(r.cancelled.length === 2, 'and report both', r.cancelled);
  /* a second pass with nothing resting finally retires them */
  r = Oco.run([], (t) => { asked.push(t); return { ok: true }; }, st);
  ok(r.dropped.length === 2, 'the following pass drops both spent groups', r.dropped);
  ok(Oco.load().groups.length === 0, 'nothing is left to re-evaluate', Oco.load().groups);

  /* a corrupted state with one ticket in TWO groups must cancel it once */
  store.clear();
  st = Oco.load();
  st.groups = [
    { id: 'g1', symbol: 'EURUSD', legs: [7, 8], note: '' },
    { id: 'g2', symbol: 'EURUSD', legs: [7, 9], note: '' },
  ];
  Oco.save(st);
  asked.length = 0;
  r = Oco.run([sellStop(7)], (t) => { asked.push(t); return { ok: true }; }, st);
  ok(asked.length === 1 && asked[0] === 7,
    'a ticket present in two groups is cancelled once', asked);

  /* a throwing cancel leaves the order alone (no silent unlink) */
  store.clear();
  st = Oco.load();
  st.groups = [{ id: Oco.idFor(1, 2), symbol: 'EURUSD', legs: [1, 2], note: '' }];
  Oco.save(st);
  r = Oco.run([sellStop(2)], () => { throw new Error('broker says no'); }, st);
  ok(r.failed.length === 1 && r.failed[0].ticket === 2, 'a failed cancel is reported', r);
  ok(Oco.load().groups.length === 1,
    'and the group SURVIVES so the next pass retries (never a silent unlink)', Oco.load().groups);
}

/* ---------- F. persistence: survives a reload, ignores junk ---------- */
{
  store.clear();
  let st = Oco.load();
  Oco.link([buyStop(11), sellStop(12)], 11, 12, st);
  const reread = Oco.load();
  ok(reread.groups.length === 1, 'a link survives a reload (the app can restart mid-bracket)', reread);
  ok(reread.groups[0].legs[0] === 11 && reread.groups[0].legs[1] === 12, 'with the right tickets', reread.groups[0]);

  /* corrupt storage must not throw in the trading loop */
  store.set(OCO_KEY, '{not json');
  ok(Oco.load().groups.length === 0, 'corrupt storage yields no groups instead of throwing');
  store.set(OCO_KEY, JSON.stringify({ groups: [{ legs: [1] }, null, { legs: [3, 4] }] }));
  const cleaned = Oco.load();
  ok(cleaned.groups.length === 1, 'malformed groups are dropped, good ones kept', cleaned.groups);
  store.set(OCO_KEY, JSON.stringify({ groups: [{ legs: ['x', 'y'] }] }));
  ok(Oco.load().groups.length === 0, 'non-numeric tickets are dropped');

  /* unlink by either ticket, and by id */
  store.clear();
  st = Oco.load();
  const g = Oco.link([buyStop(21), sellStop(22)], 21, 22, st).group;
  ok(Oco.unlink(st, 22).ok === true, 'unlink accepts EITHER leg');
  ok(Oco.load().groups.length === 0, 'and the group is gone');
  store.clear();
  st = Oco.load();
  const g2 = Oco.link([buyStop(31), sellStop(32)], 31, 32, st).group;
  ok(Oco.unlink(st, g2.id).ok === true, 'unlink accepts the group id');
  ok(Oco.groupOf(Oco.load(), 31) === null, 'and groupOf then finds nothing');
}

/* ---------- G. groupOf ---------- */
{
  store.clear();
  const st = Oco.load();
  Oco.link([buyStop(41), sellStop(42)], 41, 42, st);
  ok(Oco.groupOf(st, 41) !== null && Oco.groupOf(st, 42) !== null,
    'groupOf finds the group from either leg');
  ok(Oco.groupOf(st, 99) === null, 'and null for an unrelated ticket');
}

/* ---------- H. the candidate rules (shared by the picker and by link()) ---------- */
{
  store.clear();
  const book = [
    buyStop(51),                 /* self */
    sellStop(52),                /* eligible */
    buyLimit(53),                /* refused: same direction */
    sellStop(54, 'XAUUSD'),      /* refused: other symbol */
    { ticket: 55, symbol: 'EURUSD', type: 0, price: 1.08 },  /* refused: market */
  ];
  const rows = Oco.candidates(book, 51);
  const byT = new Map(rows.map((r) => [r.order.ticket, r.why]));
  ok(!byT.has(51), 'the picked order is not offered as its own partner');
  ok(byT.get(52) === '', 'an opposite pending order on the same symbol is eligible', byT.get(52));
  ok(byT.get(53) === 'same direction', 'same-direction neighbours are refused WITH a reason', byT.get(53));
  ok(byT.get(54) === 'different symbol', 'another symbol is refused with a reason', byT.get(54));
  ok(byT.get(55) === 'not a pending order', 'a market order is refused with a reason', byT.get(55));
  ok(rows.length === 4, 'every neighbour is listed — nothing silently disappears', rows.length);

  /* an already-linked order is refused too */
  store.clear();
  const st2 = Oco.load();
  const six = [buyStop(61), sellStop(62), sellStop(63)];
  Oco.link(six, 61, 62, st2);
  const m2 = new Map(Oco.candidates(six, 63).map((r) => [r.order.ticket, r.why]));
  ok(m2.get(61) === 'already linked', 'a linked order cannot be picked again', m2.get(61));
  ok(m2.get(62) === 'already linked', 'nor its partner', m2.get(62));

  /* partnerOf is the chip's data source */
  ok(Oco.partnerOf(null, 61) === 62 && Oco.partnerOf(null, 62) === 61,
    'partnerOf answers from either side');
  ok(Oco.partnerOf(null, 63) === 0, 'and 0 when there is no link');

  /* the picker offers what link() accepts: the one eligible row, and it works */
  const pick = Oco.candidates(six, 62).find((r) => !r.why);
  ok(!pick, 'the partner of a linked order has no eligible row either', pick && pick.order.ticket);
}

console.log(`\nROUND321 oco: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
