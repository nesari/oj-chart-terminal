/**
 * ROUND348 / roadmap P12c-01 — TPO profiles.
 *
 * TPO is the same binned distribution as a volume profile with TIME as the
 * currency instead of volume. The assertions here are therefore split:
 *
 *   - it must AGREE with the volume profile on the bins (that is the whole point of
 *     reusing one binner — a TPO that disagrees with the profile beside it is a
 *     chart contradicting itself);
 *   - it must NOT depend on volume (a volume-less feed is not "approximated", it is
 *     a normal TPO chart);
 *   - the letters must cycle per period and the cell grid must match the bins, or
 *     the drawn letters drift from the drawn histogram.
 *
 * Run: node tests/unit/test_round348_tpo.mjs
 */
import { readFileSync } from 'node:fs';
import { build, summary, LETTERS, DEFAULT_PERIOD_BARS } from '../../src/renderer/js/chart/tpo.js';
import { rows as vpRows, poc as vpPoc } from '../../src/renderer/js/chart/volume-profile.js';

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ok  ' + label); }
  else { fail++; console.log('  FAIL ' + label + (extra !== undefined ? ' - ' + JSON.stringify(extra) : '')); }
};

function makeBars(n, withVolume) {
  const bars = [];
  let px = 100;
  for (let i = 0; i < n; i++) {
    px = 100 + Math.sin(i / 40) * 3 + Math.sin(i / 9) * 0.3;
    const o = i ? bars[i - 1].close : px;
    bars.push({
      time: 1790600400 + i * 60,
      open: o,
      high: Math.max(o, px) + 0.2,
      low: Math.min(o, px) - 0.2,
      close: px,
      volume: withVolume ? (100 + (i % 11) * 37) : 0,
    });
  }
  return bars;
}

const BARS = makeBars(300, true);

console.log('[1] the shape');
{
  const t = build(BARS, 0, BARS.length - 1, { bins: 24 });
  ok(!!t, 'build() returns a profile', !!t);
  ok(t.bins === 24, 'it honours the bin count', t.bins);
  ok(t.bins === t.prof.bins.length, 'the bin array matches the count', [t.bins, t.prof.bins.length]);
  ok(t.lo < t.hi, 'the range is non-degenerate', [t.lo, t.hi]);
  ok(t.step > 0, 'the bin step is positive', t.step);
  ok(t.letters.length === 300, 'one letter per bar', t.letters.length);
  ok(t.grid.length === 300, 'one grid cell per bar', t.grid.length);
  ok(t.poc != null, 'it has a POC', t.poc);
  ok(Array.isArray(t.valueArea) && t.valueArea.length > 0, 'it has a value area', t.valueArea);
}

console.log('\n[2] TIME is the currency, not volume');
{
  const noVol = makeBars(300, false);
  const a = build(BARS, 0, BARS.length - 1, { bins: 24 });
  const b = build(noVol, 0, noVol.length - 1, { bins: 24 });
  /* the POC must be the SAME price on both feeds: volume must not move a TPO */
  ok(a.poc === b.poc, 'the POC does not depend on volume', { withVol: a.poc, noVol: b.poc });
  /* and a volume-less TPO is NOT "approximated" — it is a normal chart */
  ok(b.prof.approximated === true,
    'the underlying binner reports the volume-less feed honestly', b.prof.approximated);
  ok(summary(b).poc != null, 'the TPO summary still has a POC without volume');
  /* the bins must be identical too */
  const sameBins = a.prof.bins.every((v, i) => Math.abs(v - b.prof.bins[i]) < 1e-9);
  ok(sameBins, 'every bin is identical with and without volume');
}

console.log('\n[3] it AGREES with the volume profile BESIDE it');
{
  const t = build(BARS, 0, BARS.length - 1, { bins: 24 });
  /* when every bar has the same volume, a volume profile IS a time profile */
  const flat = BARS.map((b) => ({ ...b, volume: 1 }));
  const vp = vpRows(flat, 0, flat.length - 1, { bins: 24 });
  ok(!!vp, 'the volume profile built on unit volumes exists');
  const agree = vp.bins.every((v, i) => Math.abs(v - t.prof.bins[i]) < 1e-9);
  ok(agree, 'the TPO bins equal the unit-volume profile bins', { tpo: t.prof.bins.slice(0, 4), vp: vp.bins.slice(0, 4) });
  const vpVa = vpPoc(vp, 70);
  ok(vpVa && Math.abs(vpVa.pocPrice - t.poc) < 1e-9,
    'both find the SAME POC on the same distribution', { vp: vpVa && vpVa.pocPrice, tpo: t.poc });
}

console.log('\n[4] letters cycle per period');
{
  const t = build(BARS, 0, 40, { bins: 12, periodBars: 5 });
  /* the first 5 bars are A, the next 5 B, ... */
  ok(t.letters[0].letter === 'A', 'the first period is A', t.letters[0].letter);
  ok(t.letters[4].letter === 'A', 'the fifth bar is still A', t.letters[4].letter);
  ok(t.letters[5].letter === 'B', 'the sixth bar starts B', t.letters[5].letter);
  ok(t.letters[10].letter === 'C', 'period three is C', t.letters[10].letter);
  ok(t.periods === 9, '41 bars at 5 per period is 9 periods', t.periods);

  /* past Z it must WRAP, not go out of range (the classic profile bug) */
  const long = build(BARS, 0, BARS.length - 1, { bins: 12, periodBars: 5 });
  ok(long.letters.every((l) => LETTERS.includes(l.letter)),
    'every letter is in A-Z (it wraps past 26 periods)');
  const idx = long.letters.map((l) => LETTERS.indexOf(l.letter));
  ok(idx[0] === 0 && idx[150] === (Math.floor(150 / 5) % 26), 'the wrap is an exact modulo', idx[150]);
  ok(idx.some((v, i) => i > 0 && v === 0),
    'the sequence really wrapped back to A somewhere', idx.slice(0, 30));
}

console.log('\n[5] the cell grid matches the bins');
{
  const t = build(BARS, 0, 60, { bins: 16 });
  ok(t.grid.every((g) => g.binFrom >= 0 && g.binTo < t.bins && g.binFrom <= g.binTo),
    'every grid cell lands inside the bins');
  /* the cells[] occupancy must be the sum of the grid spans */
  const want = new Array(t.bins).fill(0);
  for (const g of t.grid) for (let k = g.binFrom; k <= g.binTo; k++) want[k]++;
  ok(t.cells.every((c, i) => c === want[i]), 'cells[] is the occupancy of the grid', t.cells.slice(0, 5));
  ok(t.maxCells === Math.max(...want), 'maxCells is the widest row', [t.maxCells, Math.max(...want)]);
  ok(t.maxCells > 0, 'at least one row holds letters', t.maxCells);
  /* a bar whose range spans several bins must occupy EACH of them (that is the
     difference between a TPO grid and one letter per bar) */
  ok(t.grid.some((g) => g.binTo > g.binFrom), 'a wide bar occupies several rows', t.grid.slice(0, 3));
}

console.log('\n[6] the summary and degenerate inputs');
{
  const t = build(BARS, 0, BARS.length - 1, { bins: 20 });
  const s = summary(t);
  ok(s.poc === t.poc, 'the summary reports the POC', s.poc);
  ok(s.vah != null && s.val != null && s.vah >= s.val, 'and the value area bounds', s);
  ok(summary(null).poc === null, 'summarising nothing is safe', summary(null));

  ok(build([], 0, 0, {}) === null, 'an empty feed yields null');
  ok(build(BARS, 10, 5, {}) === null, 'an inverted range yields null');
  const one = build(BARS, 5, 5, { bins: 8 });
  ok(!!one && one.letters.length === 1, 'a single-bar window still builds', one && one.letters.length);
  ok(DEFAULT_PERIOD_BARS > 0, 'the default period is positive', DEFAULT_PERIOD_BARS);
}

console.log('\n[7] it reuses the profile binner (no second implementation)');
{
  const src = readFileSync(new URL('../../src/renderer/js/chart/tpo.js', import.meta.url), 'utf8');
  ok(/from '\.\/volume-profile\.js'/.test(src), 'it imports the volume profile module');
  ok(/vpRows\(/.test(src) && /vpPoc\(/.test(src), 'it calls the shared binner and POC');
  /* the binning arithmetic must NOT be re-implemented here */
  ok(!/Math\.floor\(\(bl - lo\)/.test(src), 'the bin arithmetic is not duplicated');
  ok(!/\bdocument\./.test(src), 'the module is pure (the overlay paints)');
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
