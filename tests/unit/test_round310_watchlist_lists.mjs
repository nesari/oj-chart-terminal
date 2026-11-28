/**
 * test_round310_watchlist_lists.mjs — named watchlists (roadmap P1-01).
 *
 * The app had ONE list stored as a bare array under `mt5_watchlist`. This suite
 * pins the replacement, and above all the MIGRATION — because the migration is
 * the part that can silently destroy a user's symbols:
 *
 *   A. first run adopts the legacy array into a "My symbols" list
 *   B. `App.watchlist` mirrors the ACTIVE list, so nothing else had to change
 *   C. create / rename / delete with every refusal (duplicate name, empty name,
 *      the last list, deleting the active list moves the pointer)
 *   D. symbol operations land on the ACTIVE list only
 *   E. the legacy key stays in step, so a downgrade does not lose data
 *
 * Run: node tests/unit/test_round310_watchlist_lists.mjs
 */

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear(),
};
globalThis.document = {
  getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
  createElement: () => ({ classList: { add() {}, remove() {}, toggle() {} }, style: {}, dataset: {} }),
  addEventListener() {}, removeEventListener() {}, body: {},
};
globalThis.window = { addEventListener() {} };

const { WatchlistLists: WL, WL_STORE, DEFAULT_ID, MAX_LISTS } = await import(
  '../../src/renderer/js/panels/watchlist-lists.js');
const { App } = await import('../../src/core/state.js');

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ok ' + label); }
  else { fail++; console.log('  FAIL: ' + label + (extra === undefined ? '' : ' — ' + extra)); }
};
const reset = (initial) => {
  store.clear();
  if (initial) store.set('mt5_watchlist', JSON.stringify(initial));
  WL._reset();
};

/* ---------- A. migration ---------- */
{
  reset(['EURUSD', 'XAUUSD']);
  const st = WL.load();
  ok(st.lists.length === 1, 'first run creates exactly one list', st.lists.length);
  ok(st.lists[0].id === DEFAULT_ID, 'its id is the stable default id');
  ok(st.lists[0].name === 'My symbols', 'its name is readable', st.lists[0].name);
  ok(st.lists[0].symbols.join(',') === 'EURUSD,XAUUSD', 'it adopts the legacy symbols in order',
    st.lists[0].symbols.join(','));
  ok(st.activeId === DEFAULT_ID, 'it is active');

  /* the legacy key is LEFT IN PLACE — a downgrade must still find data */
  const legacy = JSON.parse(store.get('mt5_watchlist'));
  ok(Array.isArray(legacy) && legacy.includes('EURUSD'), 'the legacy key still holds the symbols');

  /* a fresh install (no legacy key) gets the factory list, not an empty one */
  reset(null);
  const fresh = WL.load();
  ok(fresh.lists[0].symbols.length >= 5, 'a fresh install gets the factory symbols',
    fresh.lists[0].symbols.length);
}

/* ---------- B. App.watchlist mirrors the ACTIVE list ---------- */
{
  reset(['EURUSD']);
  WL.load();
  ok(App.watchlist.join(',') === 'EURUSD', 'App.watchlist mirrors the active list',
    App.watchlist.join(','));

  const b = WL.create('Crypto', ['BTCUSD', 'ETHUSD']);
  ok(!!b, 'a second list was created');
  ok(App.watchlist.join(',') === 'EURUSD', 'creating a list does NOT steal the active slot',
    App.watchlist.join(','));

  WL.setActive(b.id);
  ok(App.watchlist.join(',') === 'BTCUSD,ETHUSD',
    'switching active re-mirrors App.watchlist (the migration hinge)',
    App.watchlist.join(','));

  /* and the mirror survives a reload of the module state */
  WL._reset();
  WL.load();
  ok(App.watchlist.join(',') === 'BTCUSD,ETHUSD', 'the active list survives a reload',
    App.watchlist.join(','));
  ok(WL.activeId() === b.id, 'the active id survives too');
}

/* ---------- C. create / rename / delete refusals ---------- */
{
  reset(['EURUSD']);
  WL.load();
  WL.create('Forex');

  ok(WL.create('Forex') === null, 'a duplicate name is refused (case-insensitively)');
  ok(WL.create('forex') === null, 'the duplicate check ignores case');
  ok(WL.create('   ') === null, 'a whitespace-only name is refused');
  ok(WL.create('x'.repeat(41)) === null, 'an over-long name is refused');

  ok(WL.rename(WL.lists()[0].id, 'Main') === true, 'rename works');
  ok(WL.lists()[0].name === 'Main', 'the new name is live');
  ok(WL.rename(WL.lists()[0].id, 'Forex') === false, 'renaming onto a taken name is refused');
  ok(WL.rename('no-such-id', 'X') === false, 'renaming an unknown id reports false');
  ok(WL.rename(WL.lists()[0].id, '') === false, 'renaming to empty is refused');

  /* the last list cannot be deleted */
  const only = WL.lists()[0].id;
  WL.remove(WL.lists()[1].id);         // drop the second first
  ok(WL.lists().length === 1, 'one list remains');
  ok(WL.remove(only) === false, 'the LAST list cannot be deleted', 'a panel with no list is a dead end');

  /* deleting the ACTIVE list moves the pointer to a survivor */
  const a = WL.create('A');
  const b = WL.create('B');
  WL.setActive(b.id);
  ok(WL.remove(b.id) === true, 'the active list can be deleted when others exist');
  ok(WL.activeId() !== b.id, 'the active pointer moved away from the deleted list', WL.activeId());
  ok(WL.lists().length === 2, 'two lists remain', WL.lists().length);
  ok(!!WL.active(), 'there is still an active list');

  /* the cap */
  reset(['EURUSD']);
  WL.load();
  for (let i = 0; i < MAX_LISTS + 3; i++) WL.create('L' + i);
  ok(WL.lists().length === MAX_LISTS, 'the list cap is enforced', String(WL.lists().length));
}

/* ---------- D. symbols land on the ACTIVE list only ---------- */
{
  reset(['EURUSD']);
  WL.load();
  const b = WL.create('Metals', ['XAUUSD']);
  WL.setActive(b.id);

  ok(WL.addSymbol('XAGUSD') === true, 'addSymbol reports success');
  ok(WL.active().symbols.includes('XAGUSD'), 'it landed on the active list');
  ok(WL.lists().find((l) => l.id === DEFAULT_ID).symbols.includes('XAGUSD') === false,
    'the OTHER list is untouched (per-list isolation)');
  ok(WL.addSymbol('XAGUSD') === false, 'adding a duplicate returns false');
  ok(WL.addSymbol('xagusd') === false, 'the duplicate check is case-insensitive');
  ok(WL.addSymbol('') === false, 'an empty symbol is refused');
  ok(WL.addSymbol('eurusd') === true && WL.active().symbols.includes('EURUSD'),
    'symbols are upper-cased on insert');

  ok(WL.removeSymbol('eurusd') === true, 'removeSymbol is case-insensitive');
  ok(!WL.active().symbols.includes('EURUSD'), 'it is gone');
  ok(WL.removeSymbol('not-there') === false, 'removing a missing symbol reports false');
}

/* ---------- E. persistence + the legacy mirror ---------- */
{
  reset(['EURUSD']);
  WL.load();
  const b = WL.create('Crypto', ['BTCUSD']);
  WL.setActive(b.id);
  WL.addSymbol('ETHUSD');

  const raw = JSON.parse(store.get(WL_STORE));
  ok(Array.isArray(raw.lists) && raw.lists.length === 2, 'the store holds both lists',
    raw.lists && raw.lists.length);
  ok(raw.activeId === b.id, 'the active id is persisted');
  ok(raw.migrated === true, 'the migration is flagged');

  /* the legacy mirror follows the ACTIVE list, so a downgrade opens what the user
     was looking at — not some other list */
  const legacy = JSON.parse(store.get('mt5_watchlist'));
  ok(legacy.join(',') === 'BTCUSD,ETHUSD', 'the legacy key mirrors the active list',
    legacy.join(','));

  /* duplicate list names cannot exist in storage either (a hand-edited file) */
  store.set(WL_STORE, JSON.stringify({
    lists: [
      { id: 'a', name: 'Same', symbols: [] },
      { id: 'b', name: 'Same', symbols: [] },
    ],
    activeId: 'a',
  }));
  WL._reset();
  const loaded = WL.load();
  ok(loaded.lists.length === 2, 'a hand-edited duplicate load does not crash');
  ok(WL.create('Same') === null, 'and the guard still refuses new duplicates');
}

console.log(`\nROUND310 lists: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
