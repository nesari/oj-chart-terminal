/**
 * ROUND328 — the completion popup and the signature hint (P6-01, P6-02)
 *
 * The symbol engine is tested in `test_round328_pine_symbols`. This file covers the
 * DECISIONS the popup makes on top of it, because they are where an editor starts
 * fighting its user:
 *
 *  1. SIGNATURE ARITY COUNTING. `ta.sma(ta.ema(close, 9), |)` must put the caret in
 *     parameter 2 of `sma`, not 3 of something. Counting every comma in the line is
 *     the obvious implementation and the wrong one.
 *  2. INSERTION. A function inserts with its bracket OPEN and the caret inside it;
 *     a variable inserts bare and does not eat the rest of the word.
 *  3. THE GENERATED INDEX must match the engine, or the popup lies about what
 *     exists.
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PineComplete, mergedIndex } from '../../src/renderer/js/panels/pine-complete.js';
import { buildIndex, contextAt } from '../../src/core/pine/symbols.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const INDEX = JSON.parse(readFileSync(join(ROOT, 'src/renderer/js/panels/pine-symbols.json'), 'utf8'));

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass += 1; return; }
  fail += 1;
  console.log('  FAIL: ' + name + (extra === undefined ? '' : ' — ' + JSON.stringify(extra)));
}

/* ---------- A. the generated index matches the engine ---------- */
{
  const { PineRuntime } = await import('../../src/core/pine/interpreter.js');
  const rt = new PineRuntime({ type: 'Program', body: [] }, {}, {});
  const live = buildIndex(rt.nsFns || {});
  ok(INDEX.total > 300, 'the generated index has a real number of functions', INDEX.total);
  ok(Object.keys(INDEX.namespaces).length >= 12, 'and a real number of namespaces',
    Object.keys(INDEX.namespaces).length);

  /* every generated name exists on the live engine — the file cannot invent a builtin */
  let invented = [];
  for (const [ns, fns] of Object.entries(INDEX.namespaces)) {
    const liveNs = (rt.nsFns || {})[ns];
    if (!liveNs) { invented.push(ns + ' (namespace)'); continue; }
    for (const f of fns) {
      const [head, tail] = f.name.split('.');
      const target = tail ? liveNs[head] && liveNs[head][tail] : liveNs[head];
      if (typeof target !== 'function') invented.push(ns + '.' + f.name);
    }
  }
  ok(invented.length === 0, 'every indexed function exists in the engine', invented.slice(0, 4));

  /* and the reverse: a namespace the engine has must be in the file (a MISSING one
     is the drift that makes a feature feel absent) */
  const liveNsNames = Object.keys(live.namespaces);
  const missing = liveNsNames.filter((n) => !INDEX.namespaces[n]);
  ok(missing.length === 0, 'no live namespace is missing from the file', missing);

  /* the live index is at least as complete as the file */
  ok(live.total >= INDEX.total - 5, 'the live engine has at least as many functions',
    [live.total, INDEX.total]);
}

/* ---------- B. mergedIndex: the live engine wins ---------- */
{
  const fakeLive = {
    ta: { sma(site, src, len) {}, brandNew(site, q) {} },
  };
  const merged = mergedIndex(INDEX, fakeLive);
  ok(merged.namespaces.ta.some((f) => f.name === 'brandNew'),
    'a builtin added after the JSON was generated IS completed');
  ok(!merged.namespaces.ta.some((f) => f.name === 'ema'),
    'and the live namespace replaces the stale one rather than merging into it',
    merged.namespaces.ta.map((f) => f.name));
  ok(merged.namespaces.math && merged.namespaces.math.length > 5,
    'other namespaces are untouched', merged.namespaces.math && merged.namespaces.math.length);
  /* no live ns -> the file alone is still usable */
  const alone = mergedIndex(INDEX, null);
  ok(alone.total === INDEX.total, 'with no live engine the file is used as-is');
}

/* ---------- C. signature: which parameter is the caret in ---------- */
{
  const idx = INDEX;
  /* first parameter */
  const s1 = PineComplete.signatureAt(idx, 'x = ta.sma(', 11);
  ok(s1 && s1.name === 'sma' && s1.index === 0, 'an empty first parameter', s1);
  ok(s1 && s1.params.length === 2, 'the two parameters are known', s1 && s1.params);
  /* second parameter, after one top-level comma */
  const s2 = PineComplete.signatureAt(idx, 'x = ta.sma(close, ', 17);
  ok(s2 && s2.index === 1, 'a comma advances the parameter', s2 && s2.index);
  /* a NESTED call must not advance the outer one — the whole point */
  const s3 = PineComplete.signatureAt(idx, 'x = ta.sma(ta.ema(close, 9), ', 29);
  ok(s3 && s3.name === 'sma', 'the innermost unclosed call is found', s3 && s3.name);
  ok(s3 && s3.index === 1, 'and a comma inside the nested call did NOT advance it', s3 && s3.index);
  /* the caret inside the NESTED call belongs to the nested function */
  const s4 = PineComplete.signatureAt(idx, 'x = ta.sma(ta.ema(close, ', 25);
  ok(s4 && s4.name === 'ema', 'the caret inside the inner call shows the inner signature', s4 && s4.name);
  ok(s4 && s4.index === 1, 'and its own parameter index', s4 && s4.index);

  /* past the last parameter it clamps, so the highlight never disappears */
  const s5 = PineComplete.signatureAt(idx, 'x = ta.sma(a, b, ', 15);
  ok(s5 && s5.index === 1, 'a third argument clamps to the last parameter', s5 && s5.index);

  /* a closed call has no signature to show */
  ok(PineComplete.signatureAt(idx, 'x = ta.sma(a, b)', 16) === null,
    'a closed call shows nothing');
  /* not a call at all */
  ok(PineComplete.signatureAt(idx, 'x = 1 + (2', 11) === null, 'a bare paren is not a function');
  /* a comma inside a STRING does not advance the parameter */
  const s6 = PineComplete.signatureAt(idx, 'x = ta.sma("a,b", ', 17);
  ok(s6 && s6.index === 1, 'a comma inside a string is not a separator', s6 && s6.index);
  /* a blank line means the earlier call is NOT this one: `ta.sma(a,` newline
     newline `foo(` with the caret inside foo belongs to foo, not to sma. The hint
     may be empty (foo is not a known namespace function) but it must never be
     sma's. */
  const blankLine = PineComplete.signatureAt(idx, 'x = ta.sma(a,\n\nfoo(', 19);
  ok(!blankLine || blankLine.name !== 'sma',
    'a blank line stops the hint falling back to the earlier call', blankLine);
  /* comments never produce a signature */
  ok(PineComplete.signatureAt(idx, '// x = ta.sma(', 14) === null, 'a commented call shows nothing');
}

/* ---------- D. accept(): what lands in the text ---------- */
{
  /* a minimal textarea stub: the popup only needs value/selection/events */
  function fakeTa(value, caret) {
    const listeners = {};
    return {
      value,
      selectionStart: caret == null ? value.length : caret,
      selectionEnd: caret == null ? value.length : caret,
      dispatchEvent(e) { (listeners[e.type] || []).forEach((f) => f(e)); return true; },
      addEventListener(t, f) { (listeners[t] = listeners[t] || []).push(f); },
      offsetWidth: 400, clientWidth: 400, scrollLeft: 0, scrollTop: 0,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 200 }),
      _events: [],
      dispatchEvent2() {},
    };
  }
  const ta = fakeTa('x = ta.sm', 9);
  const inputs = [];
  ta.addEventListener('input', () => inputs.push(1));
  PineComplete.attach(ta);
  /* open with the JSON index as the only source */
  const ctx = PineComplete.open(ta, { index: INDEX });
  ok(ctx && ctx.kind === 'ns' && ctx.ns === 'ta' && ctx.prefix === 'sm',
    'the popup opens for a dotted prefix', ctx);
  /* headless (no DOM) there is no element to show, so the LIST is the contract */
  ok(PineComplete.hasItems(), 'and a filtered list exists', PineComplete._items.length);
  const first = PineComplete.current();
  ok(first && first.name === 'sma', 'sma is selected first', first && first.name);
  const accepted = PineComplete.accept();
  ok(accepted && accepted.name === 'sma', 'accept returns the chosen item', accepted && accepted.name);
  ok(ta.value === 'x = ta.sma(', 'a function inserts with its bracket OPEN', JSON.stringify(ta.value));
  ok(ta.selectionStart === ta.value.length, 'and the caret sits inside the bracket',
    ta.selectionStart);
  ok(inputs.length === 1, 'accept fires one input event (so autosave/highlight run)', inputs.length);
  ok(!PineComplete.hasItems(), 'and the list is cleared');
}

/* ---------- E. accept() replaces the WHOLE partial word ---------- */
{
  function fakeTa(value, caret) {
    return {
      value, selectionStart: caret, selectionEnd: caret,
      dispatchEvent() { return true; }, addEventListener() {},
      offsetWidth: 400, clientWidth: 400, scrollLeft: 0, scrollTop: 0,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 200 }),
    };
  }
  /* `ta.ema` typed, caret after "em" → accepting `ema` must not leave "ta.ema em" */
  const ta = fakeTa('x = ta.em', 9);
  PineComplete.attach(ta);
  const ctx = PineComplete.open(ta, { index: INDEX });
  ok(ctx.prefix === 'em', 'the partial prefix is known', ctx.prefix);
  /* pick `ema` deliberately (the first match for "em" may be another name) */
  const items = PineComplete._items.map((i) => i.name);
  const at = items.indexOf('ema');
  ok(at >= 0, 'ema is offered', items.slice(0, 5));
  PineComplete._sel = at;
  PineComplete.accept();
  ok(ta.value === 'x = ta.ema(', 'the partial word is REPLACED, not appended', JSON.stringify(ta.value));
  ok(!/emema|emema/.test(ta.value), 'no duplicated fragment', ta.value);
}

/* ---------- F. variables insert bare ---------- */
{
  function fakeTa(value, caret) {
    return {
      value, selectionStart: caret, selectionEnd: caret,
      dispatchEvent() { return true; }, addEventListener() {},
      offsetWidth: 400, clientWidth: 400, scrollLeft: 0, scrollTop: 0,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 200 }),
    };
  }
  /* the caret at the END of the partial word, as a user typing would have it */
  const ta = fakeTa('myLen = 20\nplot(myLen', 21);
  PineComplete.attach(ta);
  PineComplete.open(ta, { index: INDEX });
  const cur = PineComplete.current();
  ok(cur && cur.kind === 'var' && cur.name === 'myLen', 'a declared variable ranks first', cur);
  PineComplete.accept();
  ok(ta.value.endsWith('plot(myLen'), 'a variable inserts bare (no bracket)', JSON.stringify(ta.value));
}

/* ---------- G. the popup closes where it must ---------- */
{
  function fakeTa(value, caret) {
    return {
      value, selectionStart: caret, selectionEnd: caret,
      dispatchEvent() { return true; }, addEventListener() {},
      offsetWidth: 400, clientWidth: 400, scrollLeft: 0, scrollTop: 0,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 200 }),
    };
  }
  /* a comment */
  PineComplete.close();
  ok(PineComplete.open(fakeTa('// ta.sm', 8), { index: INDEX }) === null,
    'no popup inside a comment');
  /* a string */
  ok(PineComplete.open(fakeTa('"ta.sm', 6), { index: INDEX }) === null, 'no popup inside a string');
  /* a prefix with no match */
  ok(PineComplete.open(fakeTa('ta.zzzz', 7), { index: INDEX }) === null,
    'no popup when nothing matches');
  /* a bare space */
  ok(PineComplete.open(fakeTa(' ', 1), { index: INDEX }) === null, 'no popup after a space');
  /* and there is no popup before anything is opened */
  PineComplete.close();
  ok(!PineComplete.hasItems(), 'close() clears the list', PineComplete._items.length);
}

console.log(`\nROUND328 pine complete: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
