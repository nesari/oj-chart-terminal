/**
 * ROUND322 — trade sounds + the filterable trade log (roadmap P4-05)
 *
 * Two separate gates live here:
 *
 *   A. THE SOUND TABLE. A stop being hit and a position opening must not sound
 *      the same. Every event the trade engine raises maps to exactly one of four
 *      sounds, and each of those four is a DIFFERENT generator (a table pointing
 *      two events at one function would pass a "sounds exist" test and fail the
 *      only requirement that matters).
 *
 *   B. THE LOG FILTER, as a pure function. The panel runs it on every poll, so it
 *      has to be testable without a DOM — and the count chip and the list must
 *      come from the SAME call, or they disagree.
 */
import { U } from '../../src/renderer/js/core/util.js';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear(),
};

const T = await import('../../src/renderer/js/trade/trade-sound.js');
const { TradeLog, SOUNDS, SOUND_LEN, SOUND_FOR, SEVERITY, EVENTS, eventOf, severityOf } = T;

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass += 1; return; }
  fail += 1;
  console.log('  FAIL: ' + name + (extra === undefined ? '' : ' — ' + JSON.stringify(extra)));
}

/* ---------- A. event -> sound ---------- */
{
  /* the four roadmap events each have their own sound */
  ok(eventOf('fill') === 'fill', 'a fill is a fill');
  ok(eventOf('open') === 'fill', 'an open plays the fill sound (the trade started)');
  ok(eventOf('place') === 'fill', 'placing an order is the same "started" event');
  ok(eventOf('sl') === 'sl', 'an SL hit is the SL sound');
  ok(eventOf('tp') === 'tp', 'a TP hit is the TP sound');
  ok(eventOf('margincall') === 'margincall', 'a margin call is its own event');
  ok(eventOf('stopout') === 'margincall', 'a stop-out is a margin call');
  ok(eventOf('margin') === 'margincall', 'so is a bare "margin"');

  /* housekeeping must NOT sound like a fill: a user who hears a fill every time
     they drag a stop learns to ignore the sound that means money */
  ok(eventOf('slmod') === 'other', 'moving an SL is not a trade event');
  ok(eventOf('tpmod') === 'other', 'moving a TP is not a trade event');
  ok(eventOf('close') === 'other', 'a manual close is not a fill');
  ok(eventOf('partial') === 'other', 'a partial close is not a fill');
  ok(eventOf('') === 'other', 'an empty type is other');
  ok(eventOf(null) === 'other', 'a null type is other');

  /* every event that DOES play something must map to a real generator */
  for (const ev of EVENTS) {
    const key = SOUND_FOR[ev];
    ok(key === undefined || typeof SOUNDS[key] === 'function',
      `event "${ev}" maps to a sound that exists`, key);
  }

  /* THE POINT: four DISTINCT generators, not one shared beep */
  const used = new Set();
  for (const t of ['fill', 'sl', 'tp', 'margincall']) used.add(SOUNDS[SOUND_FOR[t]]);
  ok(used.size === 4, 'the four trade events are four DIFFERENT sounds', used.size);
  /* and identity comparison catches a copy-pasted alias */
  ok(SOUNDS.fill !== SOUNDS.sl && SOUNDS.sl !== SOUNDS.tp && SOUNDS.tp !== SOUNDS.margincall,
    'no two of them are the same function');
  ok(typeof SOUND_LEN.fill === 'number' && SOUND_LEN.margincall > SOUND_LEN.fill,
    'a margin call is longer than a fill', [SOUND_LEN.fill, SOUND_LEN.margincall]);
}

/* ---------- B. the sounds actually synthesize (a fake AudioContext) ---------- */
{
  /* A minimal AudioContext that records what was scheduled. If a generator calls
     an API that does not exist (the classic "it throws inside the catch and is
     silently silent" bug), the call throws HERE and the test sees it. */
  function fakeCtx() {
    const log = { osc: 0, gains: 0, freq: [], types: new Set() };
    const makeOsc = () => {
      log.osc++;
      const o = {
        type: 'sine',
        frequency: {
          setValueAtTime(v) { log.freq.push(v); },
          linearRampToValueAtTime() {},
        },
        connect() {}, start() {}, stop() {},
      };
      Object.defineProperty(o, 'type', {
        get() { return o._t; },
        set(v) { o._t = v; log.types.add(v); },
      });
      return o;
    };
    const makeGain = () => {
      log.gains++;
      return {
        gain: {
          setValueAtTime() {}, exponentialRampToValueAtTime() {},
          linearRampToValueAtTime() {},
        },
        connect() {},
      };
    };
    return {
      log,
      destination: {},
      createOscillator: makeOsc,
      createGain: makeGain,
      currentTime: 0,
    };
  }
  for (const name of ['fill', 'sl', 'tp', 'margincall']) {
    const c = fakeCtx();
    let threw = null;
    try { SOUNDS[name](c, 0); } catch (e) { threw = String(e && e.message || e); }
    ok(threw === null, `the "${name}" generator runs without throwing`, threw);
    ok(c.log.osc > 0, `the "${name}" generator creates at least one oscillator`, c.log.osc);
    ok(c.log.gains === c.log.osc,
      `the "${name}" generator gives every oscillator an envelope (no click)`, [c.log.osc, c.log.gains]);
  }
  /* the margin alarm is deliberately the harsh one: square waves */
  const cm = fakeCtx();
  SOUNDS.margincall(cm, 0);
  ok(cm.log.types.has('square'), 'the margin call uses square waves (unmistakable)', Array.from(cm.log.types));
  const cf = fakeCtx();
  SOUNDS.fill(cf, 0);
  ok(!cf.log.types.has('square'), 'a fill is not a square-wave alarm', Array.from(cf.log.types));
  /* fill rises, sl falls — the direction is the signal */
  ok(cf.log.freq.length >= 2 && cf.log.freq[cf.log.freq.length - 1] > cf.log.freq[0],
    'the fill sound rises', cf.log.freq);
  const cs = fakeCtx();
  SOUNDS.sl(cs, 0);
  ok(cs.log.freq.length >= 2 && cs.log.freq[cs.log.freq.length - 1] < cs.log.freq[0],
    'the SL sound falls', cs.log.freq);
}

/* ---------- C. severity is derived, never stored ---------- */
{
  ok(severityOf('fill') === 'info' && severityOf('sl') === 'warn' &&
    severityOf('tp') === 'ok' && severityOf('margincall') === 'critical',
    'the four severities are distinct where they need to be');
  ok(severityOf('slmod') === 'info', 'a stop MOVE is not a warning');
  ok(severityOf('nonsense') === 'info', 'an unknown type defaults to info, never blank');

  /* the stored row never gains a sev — decorate() adds it on read, so old
     persisted rows need no migration */
  const row = { id: 'a', type: 'sl', msg: 'x', at: 1 };
  const d = TradeLog.decorate(row);
  ok(row.sev === undefined && d.sev === 'warn', 'decorate does not mutate the stored row', row);
  ok(d.tag === 'SL HIT', 'decorate adds the tag', d.tag);
}

/* ---------- D. the filter ---------- */
{
  const rows = [
    { id: '1', type: 'sl', msg: 'Stop loss hit — EURUSD BUY 0.10', at: 1000 },
    { id: '2', type: 'tp', msg: 'Take profit hit — EURUSD BUY 0.10', at: 2000 },
    { id: '3', type: 'sl', msg: 'Stop loss hit — XAUUSD SELL 0.50', at: 3000 },
    { id: '4', type: 'fill', msg: 'Pending order activated — GBPUSD', at: 4000 },
    { id: '5', type: 'margincall', msg: 'STOP OUT — position #12', at: 5000 },
  ];
  ok(TradeLog.filter(rows).length === 5, 'no options -> everything');
  ok(TradeLog.filter(rows)[0].id === '5', 'newest first');

  const onlySl = TradeLog.filter(rows, { types: ['sl'] });
  ok(onlySl.length === 2 && onlySl.every((r) => r.type === 'sl'), 'filter by ONE type', onlySl.length);
  const two = TradeLog.filter(rows, { types: ['sl', 'tp'] });
  ok(two.length === 3, 'filter by SEVERAL types', two.length);
  ok(TradeLog.filter(rows, { types: [] }).length === 5, 'an empty type list means ALL, not none');

  const q = TradeLog.filter(rows, { q: 'eurusd' });
  ok(q.length === 2, 'the search is case-insensitive', q.length);
  ok(TradeLog.filter(rows, { q: '  EUR  ' }).length === 2, 'and trims spaces');
  ok(TradeLog.filter(rows, { q: 'zzz' }).length === 0, 'a search with no match gives nothing');

  ok(TradeLog.filter(rows, { since: 3000 }).length === 3, 'since keeps the NEWEST rows', 'inclusive boundary');
  ok(TradeLog.filter(rows, { since: 0 }).length === 5, 'since 0 means no time filter');

  /* combinations must AND */
  const combo = TradeLog.filter(rows, { types: ['sl'], q: 'xau' });
  ok(combo.length === 1 && combo[0].id === '3', 'type AND text', combo.map((r) => r.id));
  const none = TradeLog.filter(rows, { types: ['tp'], q: 'xau' });
  ok(none.length === 0, 'a combination with no overlap gives nothing', none.length);

  /* purity: the input is untouched and the same call is stable */
  const before = JSON.stringify(rows);
  TradeLog.filter(rows, { types: ['sl'], q: 'eur' });
  ok(JSON.stringify(rows) === before, 'the filter does not mutate its input');
  ok(TradeLog.filter(rows, { q: 'sl' }).length === TradeLog.filter(rows, { q: 'sl' }).length,
    'and is deterministic');

  /* junk rows can never crash the poll it runs on */
  ok(TradeLog.filter([null, undefined, {}, { type: null }]).length === 4,
    'junk rows survive (decorated, not dropped)', TradeLog.filter([null, undefined, {}, { type: null }]).length);
  ok(TradeLog.filter(null).length === 0, 'a null list is an empty list');
  ok(TradeLog.filter([{ msg: 'x' }])[0].at === 0, 'a missing time becomes 0, not NaN');

  /* typesIn builds the chips from data that exists */
  const types = TradeLog.typesIn(rows);
  ok(types.length === 4 && types.includes('sl') && types.includes('margincall'),
    'typesIn lists exactly the types present', types);
  ok(TradeLog.typesIn([]).length === 0, 'and nothing for an empty log');
}

console.log(`\nROUND322 trade-sound: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
