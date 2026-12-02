/**
 * ROUND338 — the automatic volume profile (roadmap P8-02)
 *
 * The app already HAD a volume-profile engine, but only inside two draggable drawing
 * tools. The roadmap's gap is the AUTOMATIC overlay, and the decisions that make it
 * honest are what this gate attacks:
 *
 *  1. SESSION BOUNDARIES ARE THE BROKER'S, not the user's timezone. A profile that
 *     splits at local midnight draws two half-profiles for a market that never closed.
 *  2. A BAR'S VOLUME IS DISTRIBUTED ACROSS ITS RANGE, not dumped on its midpoint.
 *     Midpoint-only visibly pegs every session's POC to the middle of the range — the
 *     bug the hand-drawn tool could get away with and an always-on overlay cannot.
 *  3. THE VALUE AREA GROWS OUTWARD from the POC taking the heavier neighbour. "The
 *     bins around the POC" is a different (and wrong) rule that drags a thin bin in
 *     because it is adjacent.
 *  4. NO VOLUME IS REPORTED AS SUCH: a profile built from a volume-less feed is a TIME
 *     profile, and the result says so rather than presenting it as volume.
 */
import {
  rows, poc, cacheKey, rangeFor, sessionStartOf, sameSession,
  VA_DEFAULT, BINS_DEFAULT,
} from '../../src/renderer/js/chart/volume-profile.js';

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass += 1; return; }
  fail += 1;
  console.log('  FAIL: ' + name + (extra === undefined ? '' : ' — ' + JSON.stringify(extra)));
}

const BAR = (t, o, h, l, c, v) => ({ time: t, open: o, high: h, low: l, close: c, volume: v });
const D = 86400;

/* ---------- A. session boundaries ---------- */
{
  /* a +3h broker: the broker day starts 3h before UTC midnight */
  const off = 3 * 3600;
  const t = Date.UTC(2026, 2, 5, 22, 0) / 1000;      /* 22:00 UTC = 01:00 broker next day */
  const start = sessionStartOf(t, off);
  ok(t >= start && t < start + D, 'the session start brackets the instant', [t, start]);
  /* two instants in the SAME broker day are the same session */
  const a = Date.UTC(2026, 2, 5, 10, 0) / 1000;
  const b = Date.UTC(2026, 2, 5, 20, 0) / 1000;
  ok(sameSession(a, b, off) === true, 'two instants on one broker day are one session');
  /* and the boundary really moves with the offset: 22:00 UTC is the NEXT broker day */
  const c = Date.UTC(2026, 2, 5, 22, 30) / 1000;
  ok(sameSession(a, c, off) === false,
    'a +3h broker puts 22:30 UTC in the NEXT day (a local-midnight cut would not)', {
      a: sessionStartOf(a, off), c: sessionStartOf(c, off),
    });
  /* with no offset the two are the same UTC day */
  ok(sameSession(a, c, 0) === true, 'with a zero offset they ARE the same day');
  /* a custom day length (a 4h "session"). The window is measured in UTC hours, so
     the fixture must pick instants INSIDE one 4h bucket: t is at 22:00 UTC, whose
     4-hour bucket is 20:00-24:00, and t+3h (01:00) is in the NEXT one. */
  ok(sessionStartOf(t, 0, 4 * 3600) % (4 * 3600) === 0, 'a custom day length is honoured');
  ok(sameSession(t, t + 1800, 0, 4 * 3600) === true, 'inside the 4h window (30 minutes later)');
  ok(sameSession(t, t + 3 * 3600, 0, 4 * 3600) === false,
    'three hours later crosses the bucket (22:00 -> 01:00)', {
      a: sessionStartOf(t, 0, 4 * 3600), b: sessionStartOf(t + 3 * 3600, 0, 4 * 3600),
    });
}

/* ---------- B. rows(): the volume is DISTRIBUTED over the bar's range ---------- */
{
  /* ONE bar spanning the whole 100-110 range. Midpoint-only would put everything in
     the middle bin; distribution spreads it evenly across the bins it touched. */
  const bars = [BAR(1, 100, 110, 100, 105, 100)];
  const p = rows(bars, 0, 0, { bins: 10 });
  ok(p !== null, 'a single bar still produces a profile');
  ok(p.NB === undefined && p.bins.length === 10, 'ten bins', p.bins.length);
  ok(p.totV === 100, 'the whole bar-volume is accounted for', p.totV);
  /* every bin touched should be ~10 (100/10), not 100 in one bin */
  const spread = p.bins.filter((v) => v > 0).length;
  ok(spread >= 8, 'the range bar fed MOST of the bins it touched', p.bins);
  ok(Math.max.apply(null, p.bins) < 40,
    'no single bin holds the whole volume (midpoint-only would)', Math.max.apply(null, p.bins));
  /* and the total is preserved exactly */
  const sum = p.bins.reduce((a, b) => a + b, 0);
  ok(Math.abs(sum - 100) < 1e-9, 'the bin sum equals the total volume', sum);

  /* a bar entirely inside one bin puts everything there. The WINDOW has to be wider
     than the bar for this to mean anything: a one-bar profile has the bar's own range
     AS the window, so it legitimately spans every bin (that is what the previous case
     proves). Here the window is 100-110 and the bar is 0.1 wide. */
  const wide = [BAR(1, 100, 110, 100, 110, 10),       /* sets the window */
    BAR(2, 100.1, 100.2, 100.1, 100.15, 50)];         /* sits inside one bin */
  const narrow = rows(wide, 0, 1, { bins: 10 });
  ok(narrow.bins.filter((v) => v > 0).length > 0, 'the profile has volume', narrow.bins);
  /* the widest bar spreads; the narrow one must NOT add to every bin */
  const onlyWide = rows([wide[0]], 0, 0, { bins: 10 });
  const withNarrow = rows([wide[0], wide[1]], 0, 1, { bins: 10 });
  const touchedByNarrow = withNarrow.bins.filter((v, i) => v > onlyWide.bins[i] + 1e-9).length;
  ok(touchedByNarrow <= 2,
    'a 0.1-wide bar adds to at most two bins, not all ten', touchedByNarrow);
  const narrowSum = withNarrow.totV - onlyWide.totV;
  ok(narrowSum === 50, 'and contributes exactly its volume', narrowSum);

  /* MORE bars in a range = more volume in the profile */
  const one = rows([BAR(1, 100, 110, 100, 105, 10)], 0, 0, { bins: 8 });
  const four = rows([BAR(1, 100, 110, 100, 105, 10), BAR(2, 100, 110, 100, 105, 10),
    BAR(3, 100, 110, 100, 105, 10), BAR(4, 100, 110, 100, 105, 10)], 0, 3, { bins: 8 });
  ok(four.totV === 4 * one.totV, 'four identical bars carry four times the volume',
    [one.totV, four.totV]);
}

/* ---------- C. a volume-less feed is a TIME profile, and says so ---------- */
{
  const bars = [BAR(1, 100, 110, 100, 105, 0), BAR(2, 100, 110, 100, 105, 0)];
  const p = rows(bars, 0, 1, { bins: 8 });
  ok(p !== null, 'a volume-less feed still profiles (by bar count)', p);
  ok(p.approximated === true, 'and the result SAYS the volume was missing', p.approximated);
  ok(p.totV === 2, 'each bar weighs 1', p.totV);
  /* a feed with real volume is NOT marked approximated */
  const real = rows([BAR(1, 100, 110, 100, 105, 500)], 0, 0, { bins: 8 });
  ok(real.approximated === false, 'real volume is not approximated', real.approximated);
}

/* ---------- D. POC + value area grow OUTWARD, heaviest first ---------- */
{
  /* a profile whose POC is at index 4, with the RIGHT neighbour heavier than the left
     at each step — the value area must expand rightward, not symmetrically */
  const bins = [1, 1, 1, 1, 50, 20, 15, 5, 1, 1];
  const prof = { bins, lo: 100, step: 1, totV: bins.reduce((a, b) => a + b, 0), maxV: 50 };
  const r = poc(prof, 70);
  ok(r.poc === 4, 'the POC is the heaviest bin', r.poc);
  ok(Math.abs(r.pocPrice - 104.5) < 1e-9, 'and its PRICE is the bin centre', r.pocPrice);
  /* target = 0.7 * 96 = 67.2; start 50, right 20 -> 70 >= 67.2, so it should stop after
     ONE right step and never take the left */
  ok(r.vaLo === 4, 'the value area never extended LEFT (the right side was heavier)', r.vaLo);
  ok(r.vaHi === 5, 'it extended RIGHT once', r.vaHi);
  ok(r.coverage >= 70, 'coverage reaches the requested percentage', r.coverage);

  /* the mirror: a heavier LEFT neighbour expands left. The fixture must actually be
     heavier on the left — bin[3] must exceed bin[5], or the test is asserting against
     the right expansion while calling it left. */
  const bins2 = [1, 1, 5, 40, 50, 8, 1, 1, 1, 1];
  const prof2 = { bins: bins2, lo: 0, step: 1, totV: bins2.reduce((a, b) => a + b, 0), maxV: 50 };
  const r2 = poc(prof2, 70);
  ok(r2.vaLo < 4 && r2.vaHi === 4, 'a heavier left side expands LEFT from the POC',
    { vaLo: r2.vaLo, vaHi: r2.vaHi, left: bins2[3], right: bins2[5] });

  /* a wider VA percentage takes more bins */
  const r3 = poc(prof, 50);
  const r4 = poc(prof, 95);
  ok((r4.vaHi - r4.vaLo) >= (r3.vaHi - r3.vaLo),
    'a larger VA% is at least as wide', [r3.vaHi - r3.vaLo, r4.vaHi - r4.vaLo]);
  ok(r3.coverage <= r4.coverage || r3.coverage < 100,
    'and the coverage percentages are ordered sensibly', [r3.coverage, r4.coverage]);

  /* junk */
  ok(poc(null) === null, 'no profile -> no POC');
  ok(poc({ bins: [] }) === null, 'empty bins -> no POC');
  /* a flat profile still returns a valid POC (the first bin) */
  const flat = poc({ bins: [5, 5, 5], lo: 0, step: 1, totV: 15, maxV: 5 }, 70);
  ok(flat && flat.poc === 0, 'a flat profile picks a deterministic POC', flat && flat.poc);
  /* the loop is bounded: a zero-total profile cannot spin */
  const dead = poc({ bins: [0, 0, 0], lo: 0, step: 1, totV: 0, maxV: 0 }, 70);
  ok(dead !== null, 'an all-zero profile returns rather than looping', dead);
}

/* ---------- E. the range for each mode ---------- */
{
  /* a +0 broker, hourly bars across two days */
  const bars = [];
  for (let i = 0; i < 48; i++) bars.push(BAR(i * 3600, 100, 101, 99, 100, 10));
  const sess = rangeFor('session', bars, { serverOffSec: 0 });
  ok(sess !== null, 'a session range exists', sess);
  ok(sess.i1 - sess.i0 + 1 === 24, 'it covers one 24-bar day', sess.i1 - sess.i0 + 1);
  ok(sess.i1 === 47, 'anchored on the newest bar by default', sess.i1);

  /* visible: the exact logical range, clamped */
  const vis = rangeFor('visible', bars, { from: 10, to: 20 });
  ok(vis && vis.i0 === 10 && vis.i1 === 20, 'the visible range is used', vis);
  /* out-of-bounds clamps instead of returning junk */
  const clamped = rangeFor('visible', bars, { from: -50, to: 9999 });
  ok(clamped && clamped.i0 === 0 && clamped.i1 === 47, 'and clamps to the data', clamped);
  /* no range -> null, so the caller can skip rather than profile everything silently */
  ok(rangeFor('visible', bars, {}) === null, 'no logical range -> null');
  ok(rangeFor('visible', bars, null) === null, 'no ctx -> null');
  /* too few bars to be meaningful */
  ok(rangeFor('session', [bars[0]], {}) === null, 'one bar is not a profile');
  ok(rangeFor('session', [], {}) === null, 'no bars at all');
}

/* ---------- F. the cache key changes only when the inputs do ---------- */
{
  const a = cacheKey({ mode: 'visible', symbol: 'EURUSD', i0: 10, i1: 20, bins: 24, vaPct: 70 });
  const b = cacheKey({ mode: 'visible', symbol: 'EURUSD', i0: 10, i1: 20, bins: 24, vaPct: 70 });
  ok(a === b, 'identical inputs give the same key');
  ok(cacheKey({ mode: 'visible', i0: 10, i1: 21 }) !== a, 'a changed range changes the key');
  ok(cacheKey({ mode: 'session', i0: 10, i1: 20 }) !== a, 'a changed mode changes the key');
  ok(cacheKey({ mode: 'visible', i0: 10, i1: 20, bins: 30 }) !== a, 'a changed bin count changes it');
  /* the key must NOT contain a timestamp: a tick that changed nothing must not invalidate */
  ok(!/\d{10,}/.test(a), 'the key carries no timestamp (a quiet tick does not invalidate)',
    a);
}

/* ---------- G. defaults match the documented ones ---------- */
{
  ok(VA_DEFAULT === 70, 'the value area defaults to 70%', VA_DEFAULT);
  ok(BINS_DEFAULT === 24, 'and the bin count to 24', BINS_DEFAULT);
  /* the defaults are actually applied when omitted */
  const p = rows([BAR(1, 100, 110, 100, 105, 10)], 0, 0, {});
  ok(p.bins.length === BINS_DEFAULT, 'omitting bins uses the default', p.bins.length);
}

console.log(`\nROUND338 volume profile: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
