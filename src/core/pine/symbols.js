/**
 * Pine symbol index (ROUND328 / roadmap P6-01, P6-02)
 *
 * ONE source of truth for "what can I type here": every namespace function, its
 * PARAMETERS, and the named constants — read from the ENGINE, not written by hand.
 *
 * WHY IT READS THE ENGINE. A hand-maintained completion list is wrong the day a
 * builtin is added, renamed or gains a parameter, and nobody notices because
 * nothing fails — the editor simply stops suggesting the function that was added
 * last round. The engine already knows: each namespace is a plain object of
 * functions, and the parameters are in the source.
 *
 * THE PARAMETERS ARE RECOVERABLE, with one wrinkle that decides the design:
 * the libraries mix two declaration styles,
 *
 *     sma(site, src, len) { … }            == method shorthand
 *     floor: function (site, x) { … }      == function expression
 *
 * so `fn.toString()` must be parsed with a rule that handles BOTH. A single regex
 * for the first form silently yields "no parameters" for half the math namespace,
 * which is the sort of half-working feature that looks fine until someone needs it.
 *
 * `site` is dropped: it is the interpreter's per-call-site state, not a Pine
 * parameter, and suggesting it would teach the user something false.
 *
 * @module core/pine/symbols
 */

/** The namespaces the editor completes. Order is the popup's order. */
const NAMESPACES = [
  'ta', 'math', 'str', 'array', 'matrix', 'map', 'color', 'line', 'label',
  'box', 'table', 'request', 'strategy', 'syminfo', 'timeframe', 'session',
  'ticker', 'barstate', 'input', 'hline', 'plot', 'alert', 'chart',
];

/** Tailwind: the bare (non-namespaced) Pine functions worth completing. */
const BARE_FUNCTIONS = [
  'plot', 'plotshape', 'plotchar', 'plotcandle', 'plotbar', 'plotarrow', 'hline',
  'fill', 'bgcolor', 'barcolor', 'alertcondition', 'alert', 'input', 'input.int',
  'input.float', 'input.bool', 'input.string', 'input.color', 'input.source',
  'input.timeframe', 'input.symbol', 'input.session', 'indicator', 'strategy',
  'library', 'max_bars_back', 'time', 'na', 'nz', 'fixnan', 'tostring', 'tonumber',
  'timeframe.in_seconds', 'timeframe.period', 'timeframe.multiplier', 'timeframe.isintraday',
];

/**
 * Pull the parameter list out of a function's SOURCE TEXT.
 *
 * Handles both declaration styles the libraries use, and returns [] rather than
 * throwing for anything it cannot parse — an arrow function or a bound/builtin
 * native has no readable parameter names, and the popup should still offer the
 * symbol even when it cannot describe it.
 */
function paramsOf(fn) {
  let src = '';
  try { src = Function.prototype.toString.call(fn); } catch (e) { return []; }
  /* drop a leading `async` / `function` keyword and an optional NAME */
  let s = src.trim().replace(/^async\s+/, '');
  /* ROUND328: the interpreter wraps some constructors as `(...a) => rt._nsObjNew(...)`
     so the REAL parameters are behind the wrapper. `...a` is a rest marker, not a
     parameter name: reporting ["a"] would tell the user line.new takes something
     called `a`. A variadic wrapper means "not recoverable" -> no params, and the
     popup still offers the symbol.
     A genuine `(...args)` in hand-written code is the same situation, so the rule
     is uniform. */
  if (/^\(\s*\.\.\./.test(s)) return [];
  let m = /^function\s*\*?\s*[A-Za-z_$][\w$]*\s*\(([^)]*)\)/.exec(s);
  if (!m) m = /^function\s*\*?\s*\(([^)]*)\)/.exec(s);
  if (!m) m = /^[A-Za-z_$][\w$]*\s*\(([^)]*)\)/.exec(s);       /* method shorthand */
  if (!m) m = /^\(([^)]*)\)\s*=>/.exec(s);                      /* arrow */
  if (!m) m = /^([A-Za-z_$][\w$]*)\s*=>/.exec(s);               /* single-arg arrow */
  if (!m) return [];
  const raw = m[1].trim();
  if (!raw) return [];
  return raw.split(',')
    .map((p) => p.trim().split('=')[0].trim())      /* drop a default value */
    .map((p) => p.replace(/^\.\.\./, ''))           /* drop a rest marker */
    .filter((p) => /^[A-Za-z_$][\w$]*$/.test(p))    /* named params only */
    .filter((p) => p !== 'site');                   /* interpreter state, not Pine */
}

/** Every function of a namespace object, as `{ name, params }`. */
function functionsOf(ns) {
  const out = [];
  if (!ns || typeof ns !== 'object') return out;
  for (const key of Object.keys(ns)) {
    const v = ns[key];
    if (typeof v === 'function') {
      out.push({ name: key, params: paramsOf(v) });
    } else if (v && typeof v === 'object') {
      /* one level of nesting: `request.security`, `input.int`, `strategy.risk` … */
      for (const sub of Object.keys(v)) {
        if (typeof v[sub] !== 'function') continue;
        out.push({ name: key + '.' + sub, params: paramsOf(v[sub]) });
      }
    }
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

/**
 * Build the whole index from live namespace objects.
 *
 * `nsObjects` is `{ ta: taFns, math: mathFns, … }` — exactly what the interpreter
 * registers, so the index cannot describe a function the engine does not have.
 */
function buildIndex(nsObjects) {
  const namespaces = {};
  let total = 0;
  for (const [ns, obj] of Object.entries(nsObjects || {})) {
    if (!NAMESPACES.includes(ns)) continue;
    const fns = functionsOf(obj);
    if (!fns.length) continue;
    namespaces[ns] = fns;
    total += fns.length;
  }
  return { namespaces, total, bare: BARE_FUNCTIONS.slice() };
}

/**
 * Which symbol the caret is in, plus the prefix already typed.
 *
 * Returns `{ kind, ns, prefix, start }`:
 *   kind    'ns'   after `ta.`  (ns = 'ta',  prefix = what follows the dot)
 *           'bare' no dot       (prefix = the identifier being typed)
 *           'none' not a word position (inside a string/comment/number)
 *
 * `start` is the absolute index where the replacement should begin — the popup
 * needs it to substitute the whole identifier, not just append.
 *
 * COMMENT/STRING AWARENESS is not decoration: `// ta.` must not open a completion
 * popup, and neither must `"ta."` inside a string literal, or the editor fights
 * the user on every line of prose.
 */
function contextAt(text, caret) {
  const t = String(text == null ? '' : text);
  const pos = Math.max(0, Math.min(t.length, caret == null ? t.length : caret));
  const lineStart = t.lastIndexOf('\n', pos - 1) + 1;
  const before = t.slice(lineStart, pos);

  /* inside a line comment? */
  if (before.includes('//')) return { kind: 'none', ns: null, prefix: '', start: pos };
  /* inside a string literal on this line? an ODD number of quotes before the
     caret means we are inside one (quotes cannot span lines in Pine) */
  const dq = (before.match(/"/g) || []).length;
  const sq = (before.match(/'/g) || []).length;
  if (dq % 2 === 1 || sq % 2 === 1) return { kind: 'none', ns: null, prefix: '', start: pos };
  /* a number we are in the middle of is not an identifier. `1.5` yes, but a
     TRAILING dot is the namespace separator (`ta.`), so it must not be caught
     here — that single character was rejecting every empty namespace prefix. */
  if (/\d\.\d*$/.test(before) || (/\d$/.test(before) && !/[A-Za-z_]$/.test(before))) {
    return { kind: 'none', ns: null, prefix: '', start: pos };
  }

  /* `ns.prefix` — take the identifier before the caret, then look for a dot */
  const wordM = /[A-Za-z_$][\w$]*$/.exec(before);
  const word = wordM ? wordM[0] : '';
  const wordStart = pos - word.length;
  const beforeWord = before.slice(0, before.length - word.length);
  const dotM = /([A-Za-z_$][\w$]*)\.$/.exec(beforeWord);
  if (dotM) {
    return { kind: 'ns', ns: dotM[1], prefix: word, start: wordStart };
  }
  /* a trailing dot with nothing typed yet: `ta.` + caret */
  const tailDot = /([A-Za-z_$][\w$]*)\.$/.exec(before);
  if (tailDot) {
    return { kind: 'ns', ns: tailDot[1], prefix: '', start: pos };
  }
  if (!word) return { kind: 'none', ns: null, prefix: '', start: pos };
  return { kind: 'bare', ns: null, prefix: word, start: wordStart };
}

/**
 * Variable names declared in the script, so completion can offer them too.
 *
 * A deliberately SIMPLE scope rule, and the reason is honest: real scope analysis
 * needs the parser, which the editor does not run on every keystroke. What this
 * does find is what a user actually types — `length = input.int(20)`, `myVar = …`,
 * `var x = …`, `[a, b] = …` — plus function parameters of `f(x) =>`. It scans the
 * WHOLE document, so a name declared later is still offered; presenting a name from
 * a scope you cannot use yet is a minor annoyance, presenting nothing for the
 * variable three lines above is a broken feature.
 */
function variablesIn(text) {
  const out = new Set();
  const src = String(text == null ? '' : text);
  const lines = src.split('\n');
  for (const raw of lines) {
    const line = raw.replace(/\/\/.*$/, '');          /* ignore the comment tail */
    /* `name = …` / `name := …` / `var name = …` / `varip name = …` */
    let m = /^\s*(?:var|varip|const)?\s*([A-Za-z_$][\w$]*)\s*(?::=|=(?!=))/.exec(line);
    if (m && !/^(if|else|for|while|switch)$/.test(m[1])) out.add(m[1]);
    /* tuple destructuring: `[a, b] = …` */
    m = /^\s*\[([^\]]+)\]\s*=/.exec(line);
    if (m) {
      for (const part of m[1].split(',')) {
        const nm = part.trim();
        if (/^[A-Za-z_$][\w$]*$/.test(nm)) out.add(nm);
      }
    }
    /* function parameters: `f(x, len) =>` */
    m = /^\s*[A-Za-z_$][\w$]*\s*\(([^)]*)\)\s*=>/.exec(line);
    if (m) {
      for (const part of m[1].split(',')) {
        const nm = part.trim().split('=')[0].trim();
        if (/^[A-Za-z_$][\w$]*$/.test(nm)) out.add(nm);
      }
    }
    /* loop variable: `for i = 0 to n` */
    m = /^\s*for\s+([A-Za-z_$][\w$]*)\s*=/.exec(line);
    if (m) out.add(m[1]);
  }
  return Array.from(out).sort((a, b) => a.localeCompare(b));
}

/**
 * Rank candidates for a prefix. Case-insensitive, and an EXACT prefix beats a
 * mid-word match: someone typing `sma` wants `sma` first, not `sum` before it
 * because `s` matched earlier in the string.
 */
function score(name, prefix) {
  if (!prefix) return 1;
  const n = name.toLowerCase(), p = prefix.toLowerCase();
  if (n === p) return 3;
  if (n.startsWith(p)) return 2;
  if (n.includes(p)) return 1;
  return 0;
}

/**
 * Filter an index for a context. Returns `{ items, insert }`:
 *   items  `[{ name, params, kind }]` best-first, capped
 *   insert what replacing `context.start..caret` with the chosen name does
 *
 * `ns` completions are the namespace's own functions; `bare` completes variables
 * first (they are what a user types most), then the bare functions, then the
 * namespace NAMES themselves (so `ta` can be completed before the dot exists).
 */
function suggest(index, ctx, opts) {
  const o = opts || {};
  const limit = o.limit || 60;
  const prefix = String((ctx && ctx.prefix) || '');
  const items = [];
  if (!ctx) return { items, insert: '' };
  if (ctx.kind === 'ns') {
    const fns = (index && index.namespaces && index.namespaces[ctx.ns]) || [];
    for (const f of fns) {
      const s = score(f.name, prefix);
      if (!s) continue;
      items.push({ name: f.name, params: f.params, kind: 'fn', score: s });
    }
  } else if (ctx.kind === 'bare') {
    for (const v of (o.variables || [])) {
      const s = score(v, prefix);
      if (s) items.push({ name: v, params: [], kind: 'var', score: s });
    }
    for (const f of (index && index.bare) || []) {
      const s = score(f, prefix);
      if (s) items.push({ name: f, params: [], kind: 'fn', score: s });
    }
    for (const ns of Object.keys((index && index.namespaces) || {})) {
      const s = score(ns, prefix);
      if (s) items.push({ name: ns, params: [], kind: 'ns', score: s });
    }
  }
  /* stable sort by score, then kind (variables before functions before namespaces),
     then name — so the list does not reshuffle while the user is reading it */
  const KIND_ORDER = { var: 0, fn: 1, ns: 2 };
  items.sort((a, b) => (b.score - a.score) ||
    ((KIND_ORDER[a.kind] || 0) - (KIND_ORDER[b.kind] || 0)) ||
    a.name.localeCompare(b.name));
  return { items: items.slice(0, limit), insert: String((ctx && ctx.prefix) || '') };
}

/**
 * The text to insert for a chosen candidate.
 *
 * A function gets `name(` and the caret lands INSIDE the parentheses — the single
 * most useful thing completion can do, and the reason Tab must not also close the
 * bracket. A variable or namespace is inserted bare.
 */
function insertionFor(item) {
  if (!item) return '';
  if (item.kind === 'fn') return item.name + '(';
  return item.name;
}

export {
  buildIndex, paramsOf, functionsOf, contextAt, variablesIn, suggest,
  insertionFor, score, NAMESPACES, BARE_FUNCTIONS,
};
