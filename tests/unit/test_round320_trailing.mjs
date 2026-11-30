/**
 * test_round320_trailing.mjs — trailing stop, break-even, close-by
 * (roadmap P4-02, P4-03).
 *
 * This is money-side logic, so the tests aim at the failures that cost rather
 * than at the happy path:
 *
 *   A. A TRAIL NEVER LOOSENS. A trailing stop that can move backward widens the
 *      stop under the trade — the opposite of what it is for. This is the bug you
 *      only notice when it fires at a loss.
 *   B. A TRAIL NEVER CROSSES THE MARKET. A buy's SL must be BELOW the price; a bad
 *      distance would otherwise place an instant stop-out.
 *   C. THREE DISTANCE MODES, and the point size comes from the symbol.
 *   D. BREAK-EVEN FIRES ONCE. A break-even that re-sends the same SL every tick
 *      would flood the broker.
 *   E. CLOSE-BY PAIRS one buy with one sell on the SAME symbol, and closes the
 *      SMALLER volume (closing more than one side holds is a reject).
 *   F. The plan keeps the caller's broker path: it returns updates, it does not
 *      place orders.
 *
 * Run: node tests/unit/test_round320_trailing.mjs
 */

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k), clear: () => store.clear(),
};
globalThis.document = {
  getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
  createElement: () => ({ classList: { add() {}, remove() {}, toggle() {} }, style: {}, dataset: {} }),
  addEventListener() {}, removeEventListener() {}, body: {},
};
globalThis.window = { addEventListener() {} };

const T = await import('../../src/renderer/js/trade/trailing.js');

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ok ' + label); }
  else { fail++; console.log('  FAIL: ' + label + (extra === undefined ? '' : ' — ' + extra)); }
};

const buy = (open, sl) => ({ ticket: 1, symbol: 'EURUSD', type: 0, open, sl, volume: 0.1 });
const sell = (open, sl) => ({ ticket: 2, symbol: 'EURUSD', type: 1, open, sl, volume: 0.1 });
const PTS = { mode: 'points', points: 200, digits: 5, point: 0.00001 };

/* ---------- A. a trail never loosens ---------- */
{
  /* a buy at 1.1000 with the price at 1.1100 and a 200-point (20 pip) trail:
     the SL wants 1.1080 */
  const p = buy(1.1000, null);
  const first = T.trailStop(p, 1.1100, PTS);
  ok(Math.abs(first - 1.1080) < 1e-9, 'a buy trails 200 points behind the price', first);

  /* the price DROPS back: the SL must not move down with it */
  const back = T.trailStop({ ...p, sl: first }, 1.1050, PTS);
  ok(back === null, 'when the price falls the trail does NOT move down', back);

  /* the price rises: it moves up */
  const up = T.trailStop({ ...p, sl: first }, 1.1200, PTS);
  ok(up != null && up > first, 'when the price rises the trail follows', `${first} -> ${up}`);
  ok(Math.abs(up - 1.1180) < 1e-9, 'and sits the configured distance behind', up);

  /* a SELL mirrors it */
  const s = sell(1.1000, null);
  const sf = T.trailStop(s, 1.0900, PTS);
  ok(Math.abs(sf - 1.0920) < 1e-9, 'a sell trails above the price', sf);
  const sback = T.trailStop({ ...s, sl: sf }, 1.0950, PTS);
  ok(sback === null, 'a sell trail does not move UP when the price rises', sback);
  const sup = T.trailStop({ ...s, sl: sf }, 1.0800, PTS);
  ok(sup != null && sup < sf, 'and follows down', `${sf} -> ${sup}`);
}

/* ---------- B. a trail never crosses the market ---------- */
{
  /* an absurd point count puts the stop on the wrong side of the price */
  const p = buy(1.1000, null);
  const crossed = T.trailStop(p, 1.1000, { ...PTS, points: 200000 });
  ok(crossed === null, 'a distance wider than the price is refused, not placed', crossed);

  const s = sell(1.1000, null);
  const scrossed = T.trailStop(s, 1.1000, { ...PTS, points: 200000 });
  ok(scrossed === null, 'same on the sell side', scrossed);

  /* and a zero/negative distance is refused */
  ok(T.trailStop(p, 1.1, { ...PTS, points: 0 }) === null, 'a zero distance is refused');
  ok(T.trailStop(p, 1.1, { mode: 'atr', atr: 0, digits: 5 }) === null, 'no ATR means no trail');
}

/* ---------- C. the three modes ---------- */
{
  const price = 1.1100;
  /* points: 200 points at 5 digits = 0.0020 */
  const pts = T.trailStop(buy(1.1, null), price, { mode: 'points', points: 200, digits: 5, point: 0.00001 });
  ok(Math.abs(pts - 1.1080) < 1e-9, 'points mode multiplies by the point size', pts);
  /* the SAME number of points on a 2-digit symbol is a much bigger move */
  const gold = T.trailStop({ ticket: 3, symbol: 'XAUUSD', type: 0, open: 2300, sl: null },
    2350, { mode: 'points', points: 200, digits: 2, point: 0.01 });
  ok(Math.abs(gold - 2348) < 1e-9, 'the point size follows the symbol, not a constant', gold);

  /* price mode: an explicit distance */
  const pr = T.trailStop(buy(1.1, null), price, { mode: 'price', distance: 0.005, digits: 5 });
  ok(Math.abs(pr - 1.1050) < 1e-9, 'price mode uses the distance directly', pr);

  /* atr mode */
  const atr = T.trailStop(buy(1.1, null), price, { mode: 'atr', atr: 0.0020, atrMult: 2, digits: 5 });
  ok(Math.abs(atr - 1.1060) < 1e-9, 'ATR mode multiplies the ATR by the multiplier', atr);

  /* the fallback mode is points */
  const def = T.trailStop(buy(1.1, null), price, { points: 100, digits: 5, point: 0.00001 });
  ok(Math.abs(def - 1.1090) < 1e-9, 'with no mode it uses points', def);
}

/* ---------- D. break-even fires once ---------- */
{
  const cfg = { triggerPoints: 100, digits: 5, point: 0.00001 };
  /* a buy at 1.1000 needs 100 points (10 pips) of profit = 1.1010 */
  ok(T.breakEvenStop(buy(1.1000, null), 1.1005, cfg) === null, 'below the trigger it does nothing');
  const be = T.breakEvenStop(buy(1.1000, null), 1.1010, cfg);
  ok(be != null && Math.abs(be - 1.1000) < 1e-9, 'at the trigger it snaps the SL to the entry', be);

  /* once the SL is at the entry, it must not send the same order again */
  ok(T.breakEvenStop(buy(1.1000, 1.1000), 1.1020, cfg) === null,
    'with the SL already at the entry it sends nothing (no order flood)');

  /* a buffer puts the SL slightly past the entry */
  const buf = T.breakEvenStop(buy(1.1000, null), 1.1010, { ...cfg, bufferPoints: 20 });
  ok(buf != null && Math.abs(buf - 1.1002) < 1e-9, 'a buffer locks a little profit', buf);

  /* a sell mirrors it */
  const sbe = T.breakEvenStop(sell(1.1000, null), 1.0990, cfg);
  ok(sbe != null && Math.abs(sbe - 1.1000) < 1e-9, 'a sell break-evens from above', sbe);

  /* and it must never WIDEN an existing better stop */
  ok(T.breakEvenStop(buy(1.1000, 1.1050), 1.1060, cfg) === null,
    'break-even never replaces a better existing stop');
}

/* ---------- E. close-by ---------- */
{
  const positions = [
    { ticket: 10, symbol: 'EURUSD', type: 0, volume: 0.5 },
    { ticket: 11, symbol: 'EURUSD', type: 1, volume: 0.3 },
    { ticket: 12, symbol: 'EURUSD', type: 0, volume: 0.2 },
    { ticket: 13, symbol: 'GBPUSD', type: 0, volume: 0.1 },
    { ticket: 14, symbol: 'XAUUSD', type: 1, volume: 0.1 },
  ];
  const pairs = T.closeByPairs(positions);
  const eur = pairs.filter((p) => p.symbol === 'EURUSD');
  ok(eur.length === 1, 'one EURUSD pair (one buy meets one sell)', eur.length);
  ok(eur[0].buy.ticket === 10 && eur[0].sell.ticket === 11, 'the first of each side pairs',
    `${eur[0].buy.ticket}/${eur[0].sell.ticket}`);
  ok(!pairs.some((p) => p.symbol === 'GBPUSD'), 'a lone buy does not pair');
  ok(!pairs.some((p) => p.symbol === 'XAUUSD'), 'a lone sell does not pair');

  /* the volume closed is the SMALLER of the two */
  ok(T.closeByVolume(eur[0]) === 0.3, 'close-by closes the smaller volume', T.closeByVolume(eur[0]));
  ok(T.closeByVolume(null) === 0, 'no pair means no volume');
  ok(T.closeByVolume({ buy: { volume: 0 }, sell: { volume: 1 } }) === 0, 'a zero side closes nothing');
}

/* ---------- F. the plan does not place orders ---------- */
{
  const positions = [
    { ticket: 1, symbol: 'EURUSD', type: 0, open: 1.1, sl: null, volume: 0.1 },
    { ticket: 2, symbol: 'GBPUSD', type: 1, open: 1.3, sl: null, volume: 0.1 },
  ];
  const prices = { EURUSD: 1.12, GBPUSD: 1.28 };
  const plan = T.planUpdates(positions, prices, {
    trailing: { enabled: true, mode: 'points', points: 200, digits: 5, point: 0.00001 },
    breakEven: { enabled: false },
  });
  ok(plan.length === 2, 'both positions get an update', plan.length);
  ok(plan.every((u) => u.sl != null && u.ticket != null), 'each carries a ticket and an SL', plan);
  ok(!('order' in (plan[0] || {})), 'the plan carries no order side — the caller owns the broker path');

  /* a symbol with no price is skipped, not crashed */
  const partial = T.planUpdates(positions, { EURUSD: 1.12 }, { trailing: { enabled: true, mode: 'points', points: 200, digits: 5 } });
  ok(partial.length === 1 && partial[0].symbol === 'EURUSD', 'a position with no price is skipped', partial);

  /* everything disabled means no work */
  ok(T.planUpdates(positions, prices, {}).length === 0, 'with nothing enabled the plan is empty');

  /* break-even is the fallback when trailing does not want to move */
  const beOnly = T.planUpdates(
    [{ ticket: 3, symbol: 'EURUSD', type: 0, open: 1.1, sl: null, volume: 0.1 }],
    { EURUSD: 1.12 },
    { trailing: { enabled: true, mode: 'points', points: 200, digits: 5, point: 0.00001 },
      breakEven: { enabled: true, triggerPoints: 100, digits: 5, point: 0.00001 } },
  );
  ok(beOnly.length === 1, 'the position still gets a stop', beOnly);
}

/* ---------- config: per symbol ---------- */
{
  store.clear();
  const base = T.TrailingCfg.load();
  ok(base.trailing.enabled === false, 'trailing is OFF by default (a trail that turns itself on is dangerous)');
  ok(base.breakEven.enabled === false, 'break-even is OFF by default');

  const cfg = T.TrailingCfg.load();
  cfg.perSymbol = { XAUUSD: { trailing: { enabled: true, points: 500 } } };
  T.TrailingCfg.save(cfg);

  const forGold = T.TrailingCfg.forSymbol('XAUUSD');
  ok(forGold.trailing.enabled === true && forGold.trailing.points === 500,
    'a symbol can have its own trailing config', forGold.trailing);
  const forEur = T.TrailingCfg.forSymbol('EURUSD');
  ok(forEur.trailing.enabled === false, 'and other symbols keep the global config', forEur.trailing);
  /* the global fields survive the per-symbol override */
  ok(forGold.trailing.mode === 'points', 'the per-symbol entry merges over the global, it does not replace it',
    forGold.trailing);
}

/* ---------- G. the runner (debounce, isolation) ---------- */
{
  const R = T.TrailingRunner;
  store.clear();
  const cfg = T.TrailingCfg.load();
  cfg.trailing = { enabled: true, mode: 'points', points: 200, digits: 5, point: 0.00001 };
  T.TrailingCfg.save(cfg);

  const modified = [];
  R._reset();   /* the runner is a singleton: forget any state from an earlier case */
  R.start({
    positions: () => [{ ticket: 7, symbol: 'EURUSD', type: 0, open: 1.1, sl: null, volume: 0.1 }],
    prices: () => ({ EURUSD: 1.12 }),
    modify: (ticket, sl) => { modified.push({ ticket, sl }); return Promise.resolve({ ok: true }); },
  });
  ok(R.isRunning() === true, 'the runner starts');

  const plan = R.tick(1000);
  ok(plan.length === 1, 'a pass produces one update', plan.length);
  ok(modified.length === 1, 'and calls the modify path once', modified.length);

  /* a SECOND pass inside the debounce must not send the same order again */
  R.tick(1500);
  ok(modified.length === 1, 'a second pass within 3s is debounced (no duplicate order)', modified.length);

  /* after the debounce it may send again IF the plan asks for a move. The fake
     broker in this case never echoes the new SL back, so the plan is identical —
     which is exactly what a REAL echo looks like before it lands, and the reason
     the debounce exists. */
  modified.length = 0;
  R.tick(5000);
  ok(modified.length === 1, 'after 3s a still-unchanged plan may be re-sent (the echo never landed)',
    modified.length);

  /* with an ECHOING broker the second pass has nothing to do */
  modified.length = 0;
  R._reset();
  let echoedSl = null;
  R.start({
    positions: () => [{ ticket: 7, symbol: 'EURUSD', type: 0, open: 1.1, sl: echoedSl, volume: 0.1 }],
    prices: () => ({ EURUSD: 1.12 }),
    modify: (ticket, sl) => { modified.push({ ticket, sl }); echoedSl = sl; return Promise.resolve({ ok: true }); },
  });
  R.tick(10000);
  R.tick(20000);
  ok(modified.length === 1, 'once the broker echoes the new SL, no further order is sent', modified.length);

  R.stop();
  ok(R.isRunning() === false, 'the runner stops');

  /* nothing enabled -> no work at all */
  store.clear();
  const off = T.TrailingCfg.load();
  off.trailing.enabled = false;
  off.breakEven.enabled = false;
  T.TrailingCfg.save(off);
  modified.length = 0;
  R._reset();
  R.start({
    positions: () => [{ ticket: 8, symbol: 'EURUSD', type: 0, open: 1.1, sl: null, volume: 0.1 }],
    prices: () => ({ EURUSD: 1.12 }),
    modify: (t, s) => { modified.push({ t, s }); return Promise.resolve({ ok: true }); },
  });
  R.tick(10000);
  ok(modified.length === 0, 'with both features off the runner does nothing', modified.length);
  R.stop();

  /* a throwing modify is reported once, not once per pass */
  store.clear();
  const on = T.TrailingCfg.load();
  on.trailing = { enabled: true, mode: 'points', points: 200, digits: 5, point: 0.00001 };
  T.TrailingCfg.save(on);
  const logs = [];
  R._reset();
  R.start({
    positions: () => [{ ticket: 9, symbol: 'EURUSD', type: 0, open: 1.1, sl: null, volume: 0.1 }],
    prices: () => ({ EURUSD: 1.12 }),
    modify: () => { throw new Error('broker says no'); },
    log: (lvl, msg) => logs.push(msg),
  });
  R.tick(20000);
  R.tick(30000);
  ok(logs.length === 1, 'a rejected modify is logged once, not every pass', logs.length);
  R.stop();
}

/* ---------- H. an UNKNOWN side must be refused, not guessed ---------- */
{
  /* A position that reaches this module without `type` OR `side` cannot be
     trailed: guessing is a money bug. The demo engine normally sets `type`, so
     this is the defensive case — and the important part is that it FAILS SAFE. */
  const unknown = { ticket: 1, symbol: 'EURUSD', volume: 0.1, open: 1.08424, sl: 0, tp: 0 };
  ok(T.hasKnownSide(unknown) === false, 'a row with neither `type` nor `side` has an UNKNOWN side');
  ok(T.trailStop({ ...unknown, sl: null }, 1.09, { mode: 'points', points: 200, digits: 5 }) === null,
    'and no trail is produced for an unknown side (never guess the direction)');

  /* the MT5 shape is unambiguous */
  ok(T.hasKnownSide({ type: 0 }) === true, 'type 0 is known');
  ok(T.hasKnownSide({ type: 1 }) === true, 'type 1 is known');
  ok(T.isBuyPos({ type: 0 }) === true, 'type 0 is a BUY');
  ok(T.isBuyPos({ type: 1 }) === false, 'type 1 is a SELL');
  /* and the string side */
  ok(T.hasKnownSide({ side: 'sell' }) === true, 'an explicit side is known');
  ok(T.isBuyPos({ side: 'buy' }) === true, 'side "buy" is a BUY');
  ok(T.isBuyPos({ side: 'sell' }) === false, 'side "sell" is a SELL');

  /* the demo shape (ticket/symbol/volume/open/time/sl/tp + type) trails upward */
  const demoBuy = { ticket: 2, symbol: 'EURUSD', volume: 0.1, open: 1.08424, sl: 0, tp: 0, type: 0 };
  const sl = T.trailStop({ ...demoBuy, sl: null }, 1.0900, { mode: 'points', points: 200, digits: 5, point: 0.00001 });
  ok(sl != null && sl < 1.09, 'a demo BUY trails below the price', sl);

  /* close-by pairing works across both shapes */
  const pairs = T.closeByPairs([
    { ticket: 1, symbol: 'EURUSD', volume: 0.1, type: 0 },
    { ticket: 2, symbol: 'EURUSD', volume: 0.1, side: 'sell' },
  ]);
  ok(pairs.length === 1, 'an MT5 buy pairs with a string-side sell', pairs.length);
}

console.log(`\nROUND320 trailing: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
