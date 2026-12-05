/**
 * ROUND351 / roadmap P13-01 — the panel profiler.
 *
 * The interesting properties are not "it counts renders". They are:
 *   - it is OFF by default (an idle profiler that timestamps every render is a
 *     permanent tax on the app for a diagnostic nobody is looking at),
 *   - the hot path is O(1) and allocation-free (a profiler that costs more than the
 *     thing it measures is worse than none),
 *   - the WINDOW rolls (a panel that was slow once must stop showing as slow),
 *   - renders-per-second is honest about a panel that renders RARELY (a per-window
 *     rate would spike to 60 for a panel that rendered once a minute).
 *
 * Run: node tests/unit/test_round351_panel_profiler.mjs
 */
import { readFileSync } from 'node:fs';
import { Profiler, WINDOW } from '../../src/renderer/js/panels/panel-profiler.js';

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ok  ' + label); }
  else { fail++; console.log('  FAIL ' + label + (extra !== undefined ? ' - ' + JSON.stringify(extra) : '')); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  console.log('[1] off by default');
  {
    Profiler.reset();
    ok(Profiler.on() === false, 'the profiler starts OFF');
    Profiler.tick('watchlist', 5);
    ok(Profiler.panel('watchlist') === null, 'a tick while off records NOTHING', Profiler.panel('watchlist'));
    /* measure() must still RUN the function while off — it is a wrapper, not a gate */
    let ran = false;
    const v = Profiler.measure('x', () => { ran = true; return 42; });
    ok(ran === true && v === 42, 'measure() still runs the function while off', v);
    ok(Profiler.panel('x') === null, 'and records nothing');
  }

  console.log('\n[2] recording and the numbers');
  {
    Profiler.reset();
    Profiler.enable();
    Profiler.tick('chart', 8);
    Profiler.tick('chart', 12);
    Profiler.tick('chart', 4);
    const p = Profiler.panel('chart');
    ok(!!p, 'a panel appears after ticks', !!p);
    ok(p.renders === 3, 'the render count is exact', p.renders);
    ok(p.lastMs === 4, 'lastMs is the MOST RECENT sample', p.lastMs);
    ok(p.maxMs === 12, 'maxMs is the worst sample', p.maxMs);
    ok(Math.abs(p.avgMs - 8) < 1e-9, 'avgMs is the mean', p.avgMs);
    ok(p.sizeBytes === 0, 'size is zero until supplied');

    Profiler.size('chart', 2048);
    ok(Profiler.panel('chart').sizeBytes === 2048, 'size() records the retained bytes');
    ok(Profiler.fmtBytes(2048) === '2 KB', 'bytes are formatted', Profiler.fmtBytes(2048));
    ok(Profiler.fmtBytes(3 * 1024 * 1024) === '3.0 MB', 'megabytes are formatted', Profiler.fmtBytes(3 * 1024 * 1024));
  }

  console.log('\n[3] the window ROLLS');
  {
    Profiler.reset();
    Profiler.enable();
    /* one very slow render, then many fast ones: the slow one must roll out of the
       window so a panel does not stay "slow" forever */
    Profiler.tick('p', 500);
    for (let i = 0; i < WINDOW; i++) Profiler.tick('p', 1);
    const p = Profiler.panel('p');
    ok(p.maxMs === 500, 'maxMs keeps the historical worst (it is a peak, not a window)', p.maxMs);
    ok(p.avgMs < 10, 'but the AVERAGE reflects the rolling window, not the peak', p.avgMs);
    ok(p.p95Ms < 10, 'and p95 comes from the window', p.p95Ms);
  }

  console.log('\n[4] renders per second is honest about a rare panel');
  {
    Profiler.reset();
    Profiler.enable();
    const t0 = Date.now();
    /* two renders, then wait: a per-window rate would report 60/s */
    Profiler.tick('rare', 2);
    Profiler.tick('rare', 2);
    await sleep(120);
    const p = Profiler.panel('rare');
    const elapsed = (Date.now() - t0) / 1000;
    const expected = 2 / Math.max(0.001, elapsed);
    ok(p.rendersPerSec < 200,
      'a panel that rendered twice does not report 60/s (' + p.rendersPerSec + '/s)', p.rendersPerSec);
    /* it is the total-over-session rate, so it must be in the right ballpark */
    ok(Math.abs(p.rendersPerSec - expected) / Math.max(1, expected) < 0.5,
      'and it is renders over elapsed time', [p.rendersPerSec, Math.round(expected * 10) / 10]);
  }

  console.log('\n[5] ordering and the summary');
  {
    Profiler.reset();
    Profiler.enable();
    Profiler.tick('fast', 2);
    Profiler.tick('slow', 40);
    Profiler.tick('mid', 9);
    const all = Profiler.all();
    ok(all.length === 3, 'all() returns every panel', all.length);
    ok(all[0].name === 'slow', 'the heaviest LAST render is first', all.map((p) => p.name));
    const s = Profiler.summary();
    ok(s.panels === 3, 'the summary counts panels', s);
    ok(s.slowest.name === 'slow', 'and names the slowest', s.slowest);
    ok(s.over16 === 1, 'and counts those over a frame (16ms)', s.over16);
    ok(Profiler.panel('nope') === null, 'an unknown panel is null, not a crash');
  }

  console.log('\n[6] measure() times and returns');
  {
    Profiler.reset();
    Profiler.enable();
    const v = Profiler.measure('timed', () => {
      let n = 0;
      for (let i = 0; i < 1000; i++) n++;
      return n;
    });
    ok(v === 1000, 'measure() returns the function result', v);
    const p = Profiler.panel('timed');
    ok(p && p.renders === 1, 'and records one render', p && p.renders);
    /* a THROWING function must still record the time and re-throw */
    let caught = null;
    try { Profiler.measure('boom', () => { throw new Error('x'); }); } catch (e) { caught = e; }
    ok(caught && /x/.test(caught.message), 'a throwing function still re-throws');
    ok(Profiler.panel('boom') && Profiler.panel('boom').renders === 1,
      'and its time was still recorded (finally, not after return)', Profiler.panel('boom'));
  }

  console.log('\n[7] reset and disable');
  {
    Profiler.reset();
    Profiler.enable();
    Profiler.tick('a', 1);
    Profiler.reset();
    ok(Profiler.all().length === 0, 'reset clears every panel');
    Profiler.tick('a', 1);
    Profiler.disable();
    Profiler.tick('a', 50);
    ok(Profiler.panel('a').renders === 1, 'a tick after disable is ignored', Profiler.panel('a').renders);
    ok(Profiler.on() === false, 'and the flag is off');
  }

  console.log('\n[8] the hot path is cheap and the module is pure');
  {
    const src = readFileSync(new URL('../../src/renderer/js/panels/panel-profiler.js', import.meta.url), 'utf8');
    ok(!/\bdocument\./.test(src), 'no DOM in the profiler');
    ok(!/setInterval|requestAnimationFrame/.test(src), 'it owns no timers (it measures, it does not poll)');

    Profiler.reset();
    Profiler.enable();
    const t0 = Date.now();
    for (let i = 0; i < 200000; i++) Profiler.tick('hot', 1);
    const took = Date.now() - t0;
    ok(took < 500, '200k ticks take well under half a second (' + took + 'ms)', took);
  }

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}

main();
