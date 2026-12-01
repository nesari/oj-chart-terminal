/**
 * ROUND329 — version history and the line diff (roadmap P6-03)
 *
 * The gate attacks four decisions:
 *
 *  1. DEDUPE. Autosave fires constantly. A snapshot per autosave would evict the
 *     edits the user made on purpose within minutes of typing, so the useful
 *     history would be gone exactly when it is needed.
 *  2. EVICTION order. The 50-version cap must drop the OLDEST, and it must do so by
 *     AGE, not by array position — a clock that filed an entry out of order must not
 *     make a newer version get evicted first.
 *  3. THE DIFF ITSELF. An LCS diff must report a pure insertion as one `add` with no
 *     phantom `del`, and identical text as all `same`. An off-by-one here shows a
 *     change on every line of a file the user did not edit.
 *  4. COLLAPSE. A one-line edit in a 400-line script must show the edit and a gap
 *     marker, not 400 lines.
 */
import { PineVersions } from '../../src/renderer/js/panels/pine-versions.js';

/* a localStorage shim, keyed and counted */
const store = new Map();
let writes = 0;
const U = {
  lsGet: (k, d) => (store.has(k) ? store.get(k) : d),
  lsSet: (k, v) => { writes++; store.set(k, v); },
};
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear(),
};

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass += 1; return; }
  fail += 1;
  console.log('  FAIL: ' + name + (extra === undefined ? '' : ' — ' + JSON.stringify(extra)));
}

const fresh = () => { store.clear(); writes = 0; };

/* ---------- A. push records a snapshot ---------- */
{
  fresh();
  const v = PineVersions.push('s1', 'plot(close)', { at: 1000, name: 'A' }, U);
  ok(v && v.source === 'plot(close)', 'a first save is recorded', v);
  ok(v.lines === 1, 'with its line count', v && v.lines);
  const list = PineVersions.list('s1', U);
  ok(list.length === 1 && list[0].at === 1000, 'and it is listed', list.length);
}

/* ---------- B. the SAME source is not stored twice ---------- */
{
  fresh();
  PineVersions.push('s1', 'a = 1', { at: 1000 }, U);
  const dup = PineVersions.push('s1', 'a = 1', { at: 2000 }, U);
  ok(dup === null, 'an unchanged autosave stores NOTHING', dup);
  ok(PineVersions.list('s1', U).length === 1, 'so the list does not churn',
    PineVersions.list('s1', U).length);
  /* a real change IS stored */
  const changed = PineVersions.push('s1', 'a = 2', { at: 3000 }, U);
  ok(changed && changed.source === 'a = 2', 'a real edit is recorded', changed);
  ok(PineVersions.list('s1', U).length === 2, 'and the list grows', 2);
  /* comparing against the NEWEST, not an arbitrary entry: an older snapshot with the
     same text must not suppress a new one */
  PineVersions.push('s1', 'a = 1', { at: 4000 }, U);   /* back to the old text */
  ok(PineVersions.list('s1', U).length === 3,
    'reverting to old text is a NEW version (it differs from the newest)',
    PineVersions.list('s1', U).length);
}

/* ---------- C. the 50-version cap evicts the OLDEST ---------- */
{
  fresh();
  for (let i = 0; i < 60; i++) PineVersions.push('s1', 'line ' + i, { at: 1000 + i * 10 }, U);
  const list = PineVersions.list('s1', U);
  ok(list.length === PineVersions.MAX_VERSIONS, 'the cap is enforced', list.length);
  ok(list[0].source === 'line 59', 'the NEWEST is kept', list[0].source);
  ok(list[list.length - 1].source === 'line 10', 'and the oldest surviving is 50 back',
    list[list.length - 1].source);
  ok(!list.some((v) => v.source === 'line 9'), 'the evicted ones are really gone');
  /* eviction is by AGE: push with a clock that jumps BACKWARDS */
  fresh();
  PineVersions.push('s1', 'new', { at: 9000 }, U);
  for (let i = 0; i < 55; i++) PineVersions.push('s1', 'old ' + i, { at: 100 + i }, U);
  const l2 = PineVersions.list('s1', U);
  ok(l2.length === PineVersions.MAX_VERSIONS, 'the cap still holds', l2.length);
  ok(l2.some((v) => v.source === 'new'),
    'a NEWER-at snapshot survives older ones despite arriving first', l2.length);
}

/* ---------- D. list is newest-first and isolates scripts ---------- */
{
  fresh();
  PineVersions.push('a', 'A1', { at: 100 }, U);
  PineVersions.push('a', 'A2', { at: 200 }, U);
  PineVersions.push('b', 'B1', { at: 150 }, U);
  const la = PineVersions.list('a', U);
  ok(la.length === 2 && la[0].at === 200, 'a script lists its own versions newest first', la.map((v) => v.at));
  ok(PineVersions.list('b', U).length === 1, 'and another script is untouched');
  ok(PineVersions.list('nope', U).length === 0, 'an unknown script has no history');
}

/* ---------- E. remove / clear ---------- */
{
  fresh();
  PineVersions.push('a', 'A1', { at: 100 }, U);
  PineVersions.push('a', 'A2', { at: 200 }, U);
  ok(PineVersions.clear('a', U) === true, 'clear runs');
  ok(PineVersions.list('a', U).length === 0, 'and empties the history');
  PineVersions.push('a', 'A3', { at: 300 }, U);
  ok(PineVersions.remove('a', U) === true, 'remove runs');
  ok(PineVersions.list('a', U).length === 0, 'and the history is gone');
  ok(PineVersions.remove('never', U) === false, 'removing an unknown script reports nothing to do');
}

/* ---------- F. the diff ---------- */
{
  /* identical text -> every line is "same" */
  const s = PineVersions.diff('a\nb\nc', 'a\nb\nc');
  ok(s.length === 3 && s.every((o) => o.t === 'same'), 'identical text has no changes', s.map((o) => o.t));
  ok(s[0].a === 1 && s[0].b === 1, 'with both line numbers', s[0]);

  /* a pure INSERTION is one add and NO del */
  const ins = PineVersions.diff('a\nc', 'a\nb\nc');
  const adds = ins.filter((o) => o.t === 'add');
  const dels = ins.filter((o) => o.t === 'del');
  ok(adds.length === 1 && adds[0].text === 'b', 'one inserted line is one add', adds.map((o) => o.text));
  ok(dels.length === 0, 'and produces NO phantom deletion', dels);
  ok(adds[0].b === 2 && adds[0].a === null, 'the added line has a new-file line number only', adds[0]);

  /* a pure DELETION */
  const del = PineVersions.diff('a\nb\nc', 'a\nc');
  ok(del.filter((o) => o.t === 'del').length === 1, 'one deleted line is one del');
  ok(del.filter((o) => o.t === 'add').length === 0, 'and no phantom addition');

  /* a CHANGED line shows as del+add (never as a silent same) */
  const chg = PineVersions.diff('a\nOLD\nc', 'a\nNEW\nc');
  ok(chg.some((o) => o.t === 'del' && o.text === 'OLD'), 'the old line is deleted', chg);
  ok(chg.some((o) => o.t === 'add' && o.text === 'NEW'), 'the new line is added', chg);

  /* a trailing newline is not a change */
  const trail = PineVersions.diff('a\nb\n', 'a\nb');
  ok(trail.every((o) => o.t === 'same'), 'a trailing newline is not a change',
    trail.map((o) => o.t));

  /* the order is stable: every op's line numbers increase monotonically per side */
  const big = PineVersions.diff('1\n2\n3\n4\n5', '1\nX\n3\n4\nY\n5');
  ok(big.length > 0, 'a mixed edit produces ops');
  let lastA = 0, lastB = 0, mono = true;
  for (const op of big) {
    if (op.a != null) { if (op.a < lastA) mono = false; lastA = op.a; }
    if (op.b != null) { if (op.b < lastB) mono = false; lastB = op.b; }
  }
  ok(mono, 'line numbers only move forward within each side', big.map((o) => [o.t, o.a, o.b]));

  /* empty inputs */
  ok(PineVersions.diff('', 'a').filter((o) => o.t === 'add').length === 1,
    'adding the first line to an empty file is one add');
  ok(PineVersions.diff('', '').length === 0, 'two empty texts have no ops');
  ok(PineVersions.diff(null, null).length === 0, 'null inputs are handled');
}

/* ---------- G. stats and collapse ---------- */
{
  const ops = PineVersions.diff('a\nb\nc', 'a\nX\nc');
  const st = PineVersions.diffStats(ops);
  ok(st.add === 1 && st.del === 1, 'the stats count one add and one del', st);
  ok(st.same === 2, 'and the unchanged lines', st.same);

  /* collapse: 200 unchanged lines around one edit -> the edit plus context and a gap */
  const longA = [];
  for (let i = 0; i < 200; i++) longA.push('line ' + i);
  const longB = longA.slice();
  longB[100] = 'CHANGED';
  const collapsed = PineVersions.collapse(PineVersions.diff(longA.join('\n'), longB.join('\n')), 3);
  ok(collapsed.length < 20, 'a one-line edit in a 200-line script collapses', collapsed.length);
  ok(collapsed.some((o) => o.t === 'add' && o.text === 'CHANGED'), 'the change is present', collapsed);
  ok(collapsed.some((o) => o.t === 'gap'), 'and a gap marker marks the skipped lines', collapsed.map((o) => o.t));
  /* the gap counts what it hides, so the reader knows the size of the skip */
  const gaps = collapsed.filter((o) => o.t === 'gap');
  ok(gaps.every((g) => g.n > 0), 'every gap reports how many lines it hides', gaps);
  /* context is honoured */
  const wide = PineVersions.collapse(PineVersions.diff(longA.join('\n'), longB.join('\n')), 10);
  ok(wide.length > collapsed.length, 'a wider context keeps more lines', [wide.length, collapsed.length]);
  /* nothing to collapse when everything is a change */
  const allNew = PineVersions.collapse(PineVersions.diff('a', 'b'), 3);
  ok(!allNew.some((o) => o.t === 'gap'), 'no gap when every line is a change', allNew.map((o) => o.t));
}

/* ---------- H. the store is written only when it changes ---------- */
{
  fresh();
  PineVersions.push('s1', 'x', { at: 1 }, U);
  const afterFirst = writes;
  PineVersions.push('s1', 'x', { at: 2 }, U);          /* duplicate */
  ok(writes === afterFirst, 'a duplicate snapshot does not rewrite storage', [writes, afterFirst]);
  PineVersions.push('s1', 'y', { at: 3 }, U);
  ok(writes === afterFirst + 1, 'a real version writes once', [writes, afterFirst]);
}

console.log(`\nROUND329 pine versions: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
