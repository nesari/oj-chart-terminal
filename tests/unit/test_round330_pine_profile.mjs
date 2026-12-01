/**
 * ROUND330 — the Pine profiler (roadmap P6-04)
 *
 * The gate is about the JUDGEMENT, not the arithmetic:
 *
 *  1. A LONG CHART IS NOT A SLOW SCRIPT. 20ms over 5000 bars is healthy throughput;
 *     20ms over 200 bars is a per-bar problem. Flagging the absolute time blames the
 *     user for having history loaded, which is the wrong lesson to teach.
 *  2. ONE SAMPLE IS NOT EVIDENCE. A cold first run is often 3-5x the steady state;
 *     the flag must wait for a second sample or it flickers on every render and is
 *     ignored.
 *  3. THE RANKING puts the problem first. A profiler that lists in insertion order
 *     makes the user do the finding.
 *  4. THE RING keeps recent history, so "40ms steady" and "40ms once" differ.
 */
import { Profile, median, RING, SLOW_BARS_PER_SEC } from '../../src/renderer/js/panels/pine-profile.js';

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass += 1; return; }
  fail += 1;
  console.log('  FAIL: ' + name + (extra === undefined ? '' : ' — ' + JSON.stringify(extra)));
}

/* ---------- A. recording ---------- */
{
  let raw = Profile.init();
  raw = Profile.record(raw, 10, 1000, 111);
  let st = Profile.view(raw);
  ok(st.runs === 1, 'one run recorded', st.runs);
  ok(st.last === 10, 'the last run time', st.last);
  ok(st.lastBars === 1000, 'the bars it consumed', st.lastBars);
  ok(st.at === 111, 'the timestamp', st.at);
  /* bars/sec is the throughput of the LAST pass */
  ok(st.barsPerSec === 100000, 'bars/sec = bars / ms * 1000', st.barsPerSec);

  /* a second run updates the last without losing the first */
  raw = Profile.record(raw, 20, 2000, 222);
  st = Profile.view(raw);
  ok(st.runs === 2, 'two runs', st.runs);
  ok(st.last === 20 && st.median === 15, 'last is 20, median is 15', [st.last, st.median]);
  ok(st.max === 20, 'max tracks the worst', st.max);
  /* the STATE can be fed back in — the bug this shape exists to prevent */
  ok(Array.isArray(raw.runs) && raw.runs.length === 2, 'the state keeps the raw samples',
    raw.runs.length);
}

/* ---------- B. the ring is bounded ---------- */
{
  let raw = Profile.init();
  for (let i = 0; i < RING + 12; i++) raw = Profile.record(raw, 5 + i, 1000, i);
  const st = Profile.view(raw);
  ok(st.runs === RING, 'the ring caps at RING', st.runs);
  ok(st.last === 5 + (RING + 11), 'the newest is kept', st.last);
}

/* ---------- C. junk input never corrupts the state ---------- */
{
  let raw = Profile.init();
  raw = Profile.record(raw, 10, 1000, 1);
  /* a pass with no bars tells us nothing about cost */
  ok(Profile.record(raw, 999, 0, 2).runs.length === 1, 'a zero-bar pass is ignored',
    Profile.record(raw, 999, 0, 2).runs.length);
  ok(Profile.record(raw, NaN, 1000, 3).runs.length === 1, 'a NaN time is ignored');
  ok(Profile.record(raw, -5, 1000, 3).runs.length === 1, 'a negative time is ignored');
  ok(Profile.record(raw, 10, -100, 3).runs.length === 1, 'negative bars are ignored');
  ok(Profile.record(null, 10, 1000, 1).runs.length === 1, 'a null state starts fresh');
  /* and a VIEW passed in by mistake is treated as empty, not crashed on */
  const view = Profile.view(raw);
  const rescued = Profile.record(view, 10, 1000, 5);
  ok(Array.isArray(rescued.runs) && rescued.runs.length === 1,
    'a view passed by mistake starts a fresh state instead of crashing',
    rescued.runs.length);
}

/* ---------- D. THE CENTRAL RULE: a long chart is not a slow script ---------- */
{
  /* 20ms over 5000 bars = 250k bars/s: healthy, NOT slow, even across samples */
  let raw = Profile.init();
  raw = Profile.record(raw, 20, 5000);
  raw = Profile.record(raw, 20, 5000);
  const fast = Profile.view(raw);
  ok(fast.barsPerSec === 250000, 'throughput is 250k bars/s', fast.barsPerSec);
  ok(fast.slow === false, 'a big chart with good throughput is NOT flagged', fast);
  ok(!/SLOW/.test(fast.note), 'and the note does not say SLOW', fast.note);

  /* 20ms over 200 bars = 10k bars/s: the same TIME, a per-bar problem */
  let raw2 = Profile.init();
  raw2 = Profile.record(raw2, 20, 200);
  raw2 = Profile.record(raw2, 20, 200);
  const slow = Profile.view(raw2);
  ok(slow.last === fast.last, 'both passes take the same 20ms', [slow.last, fast.last]);
  ok(slow.slow === true, 'but the poor throughput IS flagged', slow);
  ok(/SLOW/.test(slow.note), 'and the note says SLOW', slow.note);
  ok(SLOW_BARS_PER_SEC === 20000, 'the throughput threshold is the documented one');

  /* an absolutely long pass is flagged regardless of throughput */
  let raw3 = Profile.init();
  raw3 = Profile.record(raw3, 400, 5000);
  raw3 = Profile.record(raw3, 400, 5000);
  ok(Profile.view(raw3).slow === true, 'a 400ms pass is slow even at high throughput',
    Profile.view(raw3));
}

/* ---------- E. one sample is not evidence ---------- */
{
  let raw = Profile.record(Profile.init(), 500, 100);
  const one = Profile.view(raw);
  ok(one.runs === 1, 'one sample recorded');
  ok(one.slow === false, 'but NOT flagged on the first sample', one);
  ok(/timing/.test(one.note), 'the note says it is still timing', one.note);
  raw = Profile.record(raw, 500, 100);
  ok(Profile.view(raw).slow === true, 'the second sample flags it');
}

/* ---------- F. the note is human ---------- */
{
  let raw = Profile.init();
  raw = Profile.record(raw, 8, 40000);
  raw = Profile.record(raw, 8, 40000);
  const st = Profile.view(raw);
  /* 40000/8*1000 = 5M bars/s -> shown as k */
  ok(/k bars\/s/.test(st.note), 'a fast rate is shown in k', st.note);
  ok(/8 ms/.test(st.note), 'the time is in ms', st.note);
  ok(/40000 bars/.test(st.note), 'the bar count is shown', st.note);
  /* no run yet */
  ok(/no full run/.test(Profile.view(Profile.init()).note), 'an empty profile says so');
}

/* ---------- G. ranking puts the problem first ---------- */
{
  const rows = [
    { name: 'ok1', slow: false, last: 5, barsPerSec: 200000 },
    { name: 'slowShort', slow: true, last: 30, barsPerSec: 5000 },
    { name: 'ok2', slow: false, last: 40, barsPerSec: 300000 },
    { name: 'slowLong', slow: true, last: 200, barsPerSec: 90000 },
  ];
  const ranked = Profile.rank(rows);
  ok(ranked[0].name === 'slowLong', 'the slowest slow row is first', ranked.map((r) => r.name));
  ok(ranked[1].name === 'slowShort', 'then the other slow one', ranked.map((r) => r.name));
  ok(ranked[2].name === 'ok2', 'then the healthy ones by run time', ranked.map((r) => r.name));
  /* the input is not mutated */
  ok(rows[0].name === 'ok1', 'rank does not reorder the input');
  /* an empty list is fine */
  ok(Profile.rank(null).length === 0, 'rank handles null');
}

/* ---------- H. median ---------- */
{
  ok(median([]) === 0, 'median of nothing is 0');
  ok(median([5]) === 5, 'median of one');
  ok(median([3, 1, 2]) === 2, 'median of an odd list');
  ok(median([4, 1, 3, 2]) === 2.5, 'median of an even list');
  ok(median([1, NaN, 3]) === 2, 'NaN is skipped');
}

console.log(`\nROUND330 pine profile: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
