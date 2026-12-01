/**
 * ROUND328 — the Pine symbol index (roadmap P6-01, and the data half of P6-02)
 *
 * The gate attacks the two things that make a completion popup feel broken:
 *
 *   1. WRONG PARAMETERS. The libraries declare functions two different ways
 *      (`sma(site, src, len) {…}` and `floor: function (site, x) {…}`). A parser
 *      that only handles the first silently reports "no parameters" for half of
 *      `math.*` — a feature that works until someone needs it.
 *   2. OPENING IN THE WRONG PLACE. `// ta.` in a comment and `"ta."` in a string
 *      are prose, not code. A popup that appears there fights the user on every
 *      line of documentation inside their own script.
 *
 * It also pins that the index is BUILT FROM THE ENGINE, so it cannot list a
 * function the interpreter does not have.
 */
import {
  paramsOf, functionsOf, contextAt, variablesIn, suggest, insertionFor,
  buildIndex, NAMESPACES,
} from '../../src/core/pine/symbols.js';

/* the REAL engine namespaces — no fixtures, so a renamed builtin fails here */
const { taFns } = await import('../../src/core/pine/stdlib/ta.js');
const { mathFns } = await import('../../src/core/pine/stdlib/math.js');

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass += 1; return; }
  fail += 1;
  console.log('  FAIL: ' + name + (extra === undefined ? '' : ' — ' + JSON.stringify(extra)));
}

/* ---------- A. parameter recovery, BOTH declaration styles ---------- */
{
  /* method shorthand — the ta.* style */
  const shorthand = { sma(site, src, len) { return 0; } };
  ok(JSON.stringify(paramsOf(shorthand.sma)) === '["src","len"]',
    'method shorthand: params recovered, `site` dropped', paramsOf(shorthand.sma));

  /* function expression — the math.* style */
  const expr = { floor: function (site, x) { return 0; } };
  ok(JSON.stringify(paramsOf(expr.floor)) === '["x"]',
    'function expression: params recovered too (the style a one-regex parser misses)',
    paramsOf(expr.floor));

  /* NAMED function expression — a THIRD shape, and the one that proves the parser
     is not just falling through to another rule. If only the named form is handled,
     the anonymous form above reports [] and this file fails. */
  const named = { f: function myFn(site, a, b) { return 0; } };
  ok(JSON.stringify(paramsOf(named.f)) === '["a","b"]',
    'NAMED function expression: params recovered', paramsOf(named.f));
  /* and the anonymous form is verified to be DIFFERENT source, so the two tests
     cannot pass through the same rule by accident */
  ok(/^function\s*\(/.test(Function.prototype.toString.call(expr.floor)) &&
    /^function\s+myFn\s*\(/.test(Function.prototype.toString.call(named.f)),
    'the two expression styles really are distinguishable source', [
      Function.prototype.toString.call(expr.floor).slice(0, 18),
      Function.prototype.toString.call(named.f).slice(0, 22),
    ]);

  /* arrow, single-arg arrow, default values, rest */
  ok(JSON.stringify(paramsOf((a, b = 2) => a)) === '["a","b"]',
    'arrow with a default: the default is dropped', paramsOf((a, b = 2) => a));
  ok(JSON.stringify(paramsOf((x) => x)) === '["x"]', 'single-arg arrow');
  ok(JSON.stringify(paramsOf((...args) => args)) === '[]',
    'a variadic wrapper reports NO params (["args"] would be a lie)', paramsOf((...args) => args));
  ok(JSON.stringify(paramsOf(() => 1)) === '[]', 'no params');
  /* a native/bound function has no source to read: [] not a throw */
  ok(JSON.stringify(paramsOf(Math.max)) === '[]',
    'a native function yields [] instead of throwing', paramsOf(Math.max));

  /* THE POINT: both styles come out of the REAL engine, not a fixture */
  ok(JSON.stringify(paramsOf(taFns.sma)) === '["src","len"]',
    'ta.sma real params are (src, len)', paramsOf(taFns.sma));
  ok(JSON.stringify(paramsOf(mathFns.floor)) === '["x"]',
    'math.floor real params are (x) — the style the naive parser drops', paramsOf(mathFns.floor));
  ok(paramsOf(taFns.ema).includes('len'), 'ta.ema exposes its length parameter', paramsOf(taFns.ema));

  /* a proxy-wrapped constructor must not invent a parameter called "a" */
  const { PineRuntime } = await import('../../src/core/pine/interpreter.js');
  const rt = new PineRuntime({ type: 'Program', body: [] }, {}, {});
  ok(JSON.stringify(paramsOf(rt.nsFns.line.new)) === '[]',
    'a `(...a)` proxy wrapper reports no params instead of ["a"]',
    paramsOf(rt.nsFns.line.new));
}

/* ---------- B. the index is built from the engine ---------- */
{
  const idx = buildIndex({ ta: taFns, math: mathFns, notANamespace: { x: () => 1 } });
  ok(!!idx.namespaces.ta && idx.namespaces.ta.length > 20,
    'ta is indexed with a real number of functions', idx.namespaces.ta && idx.namespaces.ta.length);
  ok(!!idx.namespaces.math && idx.namespaces.math.length > 10, 'math is indexed too');
  ok(!idx.namespaces.notANamespace, 'a namespace outside the completion list is skipped');
  ok(idx.total === idx.namespaces.ta.length + idx.namespaces.math.length,
    'the total counts what is indexed', idx.total);
  /* every indexed name really exists on the namespace object */
  const missing = idx.namespaces.ta.filter((f) => typeof taFns[f.name] !== 'function');
  ok(missing.length === 0, 'every indexed ta entry exists in the engine', missing.map((m) => m.name).slice(0, 3));
  ok(idx.namespaces.ta.some((f) => f.name === 'sma' && f.params.length === 2),
    'sma is indexed WITH its two parameters', idx.namespaces.ta.find((f) => f.name === 'sma'));
  /* sorted, so the popup's order is stable */
  const names = idx.namespaces.ta.map((f) => f.name);
  ok(JSON.stringify(names) === JSON.stringify(names.slice().sort((a, b) => a.localeCompare(b))),
    'each namespace is sorted by name');
  /* the declared namespace list is what the editor offers */
  ok(NAMESPACES.includes('ta') && NAMESPACES.includes('strategy'), 'the namespace list is the editor contract');
}

/* ---------- C. the caret context ---------- */
{
  /* `ta.sm` with the caret at the end */
  const c1 = contextAt('x = ta.sm', 9);
  ok(c1.kind === 'ns' && c1.ns === 'ta' && c1.prefix === 'sm', 'a dotted prefix is recognised', c1);
  ok(c1.start === 7, 'and it knows where the replacement starts', c1.start);
  /* a bare trailing dot: `ta.` with nothing typed */
  const c2 = contextAt('plot(ta.', 8);
  ok(c2.kind === 'ns' && c2.ns === 'ta' && c2.prefix === '', 'a trailing dot opens the namespace', c2);
  /* a bare identifier */
  const c3 = contextAt('val = clo', 9);
  ok(c3.kind === 'bare' && c3.prefix === 'clo', 'a bare identifier', c3);
  ok(c3.start === 6, 'with its start position', c3.start);

  /* NOT in a comment */
  ok(contextAt('// ta.sm', 8).kind === 'none', 'a line comment never opens a popup');
  ok(contextAt('plot(close) // ta.', 18).kind === 'none', 'even after real code');
  /* NOT in a string */
  ok(contextAt('title = "ta.sm', 14).kind === 'none', 'a string literal never opens a popup');
  ok(contextAt("s = 'ta.", 8).kind === 'none', 'single quotes too');
  /* an even number of quotes means the caret is OUTSIDE the string */
  ok(contextAt('t = "x" + ta.sm', 15).kind === 'ns', 'after a closed string the code resumes', contextAt('t = "x" + ta.sm', 15));
  /* a number is not an identifier */
  ok(contextAt('x = 1.5', 7).kind === 'none', 'a number is not completed');
  /* an empty position */
  ok(contextAt('', 0).kind === 'none', 'an empty line has no context');
  /* out-of-range caret is clamped, never throws */
  ok(contextAt('abc', 99).kind === 'bare', 'a caret past the end is clamped');
  ok(contextAt(null, 0).kind === 'none', 'null text is handled');
}

/* ---------- D. variables in the script ---------- */
{
  const src = [
    '//@version=6',
    'length = input.int(20)',
    'var counter = 0',
    'varip fast = true',
    'myLen := 5',
    '[lo, hi] = [1, 2]',
    'f(a, b = 2) => a + b',
    'for i = 0 to 3',
    '    total = i',
    '// sig = notAVariable',
  ].join('\n');
  const vars = variablesIn(src);
  for (const want of ['length', 'counter', 'fast', 'myLen', 'lo', 'hi', 'a', 'b', 'i', 'total']) {
    ok(vars.includes(want), `finds "${want}"`, vars);
  }
  ok(!vars.includes('sig'), 'a name inside a comment is NOT a variable', vars);
  ok(!vars.includes('if') && !vars.includes('for'), 'keywords are not variables', vars);
  ok(new Set(vars).size === vars.length, 'no duplicates');
  ok(JSON.stringify(vars) === JSON.stringify(vars.slice().sort((a, b) => a.localeCompare(b))),
    'sorted, so the popup order is stable');
}

/* ---------- E. ranking and insertion ---------- */
{
  const idx = buildIndex({ ta: taFns });
  /* an exact prefix ranks first */
  const s1 = suggest(idx, contextAt('ta.sma', 6));
  ok(s1.items.length > 0 && s1.items[0].name === 'sma',
    'typing "sma" puts sma first', s1.items.slice(0, 3).map((i) => i.name));
  ok(s1.items[0].params.length === 2, 'the top hit carries its parameters', s1.items[0].params);
  /* a mid-word match still appears, below a prefix match */
  const s2 = suggest(idx, contextAt('ta.ma', 5));
  ok(s2.items.length > 1, 'a mid-word match is not dropped', s2.items.length);
  ok(s2.items.some((i) => i.name.indexOf('ma') > 0),
    'including a name where the prefix is not at the start', s2.items.map((i) => i.name).slice(0, 5));
  /* no match -> nothing, rather than everything */
  ok(suggest(idx, contextAt('ta.zzzz', 7)).items.length === 0, 'a prefix with no match suggests nothing');
  /* an empty prefix after the dot lists the namespace */
  ok(suggest(idx, contextAt('ta.', 3)).items.length > 10, 'an empty prefix lists the namespace');

  /* variables beat namespaces for a bare prefix */
  const s3 = suggest(idx, contextAt('le', 2), { variables: ['length', 'left'] });
  ok(s3.items[0].kind === 'var', 'a variable ranks above a namespace for a bare prefix', s3.items[0]);
  ok(s3.items.filter((i) => i.kind === 'var').length === 2, 'both variables are offered', s3.items.length);

  /* a namespace NAME completes before the dot exists */
  const s4 = suggest(idx, contextAt('t', 1));
  ok(s4.items.some((i) => i.name === 'ta' && i.kind === 'ns'), 'the namespace name itself completes', s4.items.slice(0, 3));

  /* insertion: a function opens a bracket, a variable does not */
  ok(insertionFor({ name: 'sma', kind: 'fn' }) === 'sma(', 'a function inserts an open bracket');
  ok(insertionFor({ name: 'length', kind: 'var' }) === 'length', 'a variable inserts bare');
  ok(insertionFor({ name: 'ta', kind: 'ns' }) === 'ta', 'a namespace inserts bare');
  ok(insertionFor(null) === '', 'nothing inserts nothing');
}

/* ---------- F. the limit keeps the popup bounded ---------- */
{
  const idx = buildIndex({ ta: taFns });
  const all = suggest(idx, contextAt('ta.', 3), { limit: 1000 });
  const capped = suggest(idx, contextAt('ta.', 3), { limit: 5 });
  ok(all.items.length > 5, 'the namespace has more than five entries', all.items.length);
  ok(capped.items.length === 5, 'the limit is honoured', capped.items.length);
  ok(capped.items[0].name === all.items[0].name, 'and the FIRST entries are the ones kept');
}

console.log(`\nROUND328 pine symbols: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
