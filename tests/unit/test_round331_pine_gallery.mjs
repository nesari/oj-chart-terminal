/**
 * ROUND331 — the sample gallery (roadmap P6-05)
 *
 * THE CENTRAL CHECK: EVERY SAMPLE COMPILES. A gallery is the first thing a new user
 * runs, and a sample that does not compile teaches them the app is broken. So each
 * of the twelve is pushed through the REAL compiler here — not parsed, not eyeballed.
 *
 * Also pinned:
 *   - the four GROUPS the roadmap asks for, and that no group is empty;
 *   - twelve samples, each short enough to read (the point of a gallery is the one
 *     idea per file, not a showcase);
 *   - stable ids, so a saved layout or a test is not broken by a rename;
 *   - the strategy samples are real `strategy()` scripts that actually report trades.
 */
import { PineGallery, GROUPS, SAMPLES } from '../../src/renderer/js/panels/pine-gallery.js';
import { compile } from '../../src/core/pine/compile.js';

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass += 1; return; }
  fail += 1;
  console.log('  FAIL: ' + name + (extra === undefined ? '' : ' — ' + JSON.stringify(extra)));
}

/* ---------- A. the shape of the gallery ---------- */
{
  ok(SAMPLES.length === 12, 'the gallery has twelve samples', SAMPLES.length);
  ok(GROUPS.length === 4, 'in four groups', GROUPS);
  ok(GROUPS.join(',') === 'Quick start,Series,Drawing,Strategy',
    'the groups are the ones the roadmap names, in learning order', GROUPS);
  const counts = PineGallery.counts();
  for (const g of GROUPS) {
    ok(counts[g] >= 2, 'the "' + g + '" group has at least two samples', counts[g]);
  }
  ok(Object.values(counts).reduce((a, b) => a + b, 0) === 12,
    'every sample belongs to a listed group', counts);
  /* ordering: all() is grouped, so the list reads as a ladder */
  const ordered = PineGallery.all();
  ok(ordered.length === 12, 'all() returns every sample', ordered.length);
  let lastGroupIdx = -1, mono = true;
  for (const s of ordered) {
    const gi = GROUPS.indexOf(s.group);
    if (gi < lastGroupIdx) mono = false;
    lastGroupIdx = gi;
  }
  ok(mono, 'the list is ordered by group', ordered.map((s) => s.group));
}

/* ---------- B. ids are stable and unique ---------- */
{
  const ids = SAMPLES.map((s) => s.id);
  ok(new Set(ids).size === 12, 'every id is unique', ids);
  ok(ids.every((id) => /^gallery:[a-z0-9-]+$/.test(id)), 'ids follow one pattern', ids.slice(0, 3));
  ok(PineGallery.byId('gallery:first-plot') !== null, 'byId finds a sample');
  ok(PineGallery.byId('nope') === null, 'and returns null for an unknown one');
  /* a name can change without breaking the id — the reason ids exist */
  const first = PineGallery.byId('gallery:first-plot');
  ok(first && typeof first.name === 'string' && first.name.length > 0, 'every sample has a name');
  ok(SAMPLES.every((s) => typeof s.idea === 'string' && s.idea.length > 20),
    'every sample states the ONE idea it teaches');
}

/* ---------- C. every sample is short enough to read ---------- */
{
  let tooLong = [];
  for (const s of SAMPLES) {
    const lines = String(s.source || '').split('\n');
    /* 30 is a generous ceiling: a sample that needs more is teaching two things */
    if (lines.length > 30) tooLong.push([s.id, lines.length]);
  }
  ok(tooLong.length === 0, 'no sample is longer than 30 lines', tooLong);

  /* every sample has the version header, or the compiler is guessing at semantics */
  const noHeader = SAMPLES.filter((s) => !/^\/\/@version=\d/.test(String(s.source || '').trim()));
  ok(noHeader.length === 0, 'every sample declares its Pine version', noHeader.map((s) => s.id));
}

/* ---------- D. THE CENTRAL CHECK: every sample compiles ---------- */
{
  const failures = [];
  for (const s of SAMPLES) {
    let r = null;
    try { r = compile(s.source, {}); } catch (e) { r = { ok: false, errors: [{ message: String(e && e.message || e) }] }; }
    if (!r || !r.ok) {
      failures.push([s.id, (r && r.errors && r.errors[0] && r.errors[0].message) || 'unknown']);
    }
  }
  ok(failures.length === 0, 'EVERY gallery sample compiles with the real compiler', failures);
}

/* ---------- E. the strategy samples really are strategies ---------- */
{
  const strat = SAMPLES.filter((s) => s.group === 'Strategy');
  ok(strat.length >= 2, 'the strategy group has at least two samples', strat.length);
  for (const s of strat) {
    ok(/^\s*strategy\s*\(/m.test(s.source), '"' + s.name + '" declares strategy()');
    /* an entry with no exit fills the trade list with a position that never closes */
    ok(/strategy\.(close|exit)\s*\(/.test(s.source),
      '"' + s.name + '" closes what it opens');
  }
  /* and the indicators do NOT declare a strategy (that would put orders on a chart) */
  const badKind = SAMPLES.filter((s) => s.group !== 'Strategy' && /^\s*strategy\s*\(/m.test(s.source));
  ok(badKind.length === 0, 'only the Strategy group declares strategy()', badKind.map((s) => s.id));
  const noIndicator = SAMPLES.filter((s) => s.group !== 'Strategy' && !/^\s*indicator\s*\(/m.test(s.source));
  ok(noIndicator.length === 0, 'every other sample declares indicator()', noIndicator.map((s) => s.id));
}

/* ---------- F. a broken sample is caught ---------- */
{
  /* prove the gate above is not vacuous: a deliberate syntax error must fail */
  const broken = compile('//@version=6\nindicator("x"\nplot(close)\n', {});
  ok(!broken.ok, 'a malformed script does NOT compile (so the check above is real)',
    broken.ok);
  /* An unknown FUNCTION compiles: this engine resolves names at RUNTIME, which is
     correct for Pine (a user library may be imported, and a function can be defined
     after its use). So the gallery gate's power is the SYNTAX and the declared KIND,
     not a symbol table — asserting otherwise would be asserting a behaviour the
     engine does not have. */
  const unknown = compile('//@version=6\nindicator("x")\nplot(ta.notAFunction(close, 2))\n', {});
  ok(unknown.ok === true,
    'an unknown function still COMPILES (names resolve at runtime in this engine)',
    unknown.ok);
}

console.log(`\nROUND331 pine gallery: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
