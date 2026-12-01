/**
 * Script version history and a line diff (ROUND329 / roadmap P6-03)
 *
 * Two separate problems, deliberately in one module because they share a key:
 *
 *   VERSIONS  every Save keeps a snapshot (max 50, oldest evicted). A "Save" that
 *             overwrites the only copy is not a save, it is a gamble — the user has
 *             no way back from a bad edit, and the editor's autosave makes that
 *             worse by committing the bad state 900ms after it is typed.
 *
 *   DIFF      a line-by-line comparison of two versions. NO LIBRARY: a diff is an
 *             LCS over lines, which is ~30 lines of code, and a dependency here
 *             would be the only one in the renderer for something this small.
 *
 * WHY THE VERSION LIST IS STORED SEPARATELY FROM THE SCRIPT. The script record is
 * read on every keystroke-driven save and written on every save; carrying 50
 * snapshots inside it would make every write O(history) for a value almost nobody
 * reads. `mt5_pine_versions` is a separate key, loaded only when the history UI
 * opens.
 *
 * THE SNAPSHOT RULE, and it is the one that matters: a version is only stored when
 * the SOURCE actually changed. Autosave fires constantly; storing a snapshot per
 * autosave would evict the useful history (the edits the user made deliberately)
 * within a few minutes of typing.
 *
 * @module panels/pine-versions
 */

const VKEY = 'mt5_pine_versions';
const MAX_VERSIONS = 50;

/** Read the whole store: `{ [scriptId]: [{ at, source, name }] }`. */
function loadAll(U) {
  try {
    const raw = U.lsGet(VKEY, null);
    if (!raw) return {};
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return (obj && typeof obj === 'object') ? obj : {};
  } catch (e) { return {}; }
}

function saveAll(U, all) {
  try { U.lsSet(VKEY, all); } catch (e) {}
}

const PineVersions = {
  MAX_VERSIONS,
  VKEY,

  /** The versions of one script, NEWEST FIRST. */
  list(scriptId, U) {
    const all = loadAll(U);
    const arr = all[String(scriptId)];
    if (!Array.isArray(arr)) return [];
    return arr.slice().sort((a, b) => (b.at || 0) - (a.at || 0));
  },

  /**
   * Record a snapshot, IF the source differs from the newest stored one.
   *
   * Returns the new entry, or null when nothing was added — which is the common
   * case (an autosave with no change) and must not be treated as an error.
   */
  push(scriptId, source, opts, U) {
    const o = opts || {};
    const id = String(scriptId);
    const all = loadAll(U);
    if (!Array.isArray(all[id])) all[id] = [];
    const list = all[id];
    const src = String(source == null ? '' : source);
    /* compare against the NEWEST, whatever order the array happens to be in */
    let newest = null;
    for (const v of list) if (!newest || (v.at || 0) > (newest.at || 0)) newest = v;
    if (newest && newest.source === src) return null;
    const entry = {
      at: o.at == null ? Date.now() : Number(o.at),
      source: src,
      name: String(o.name || ''),
      /* a one-line summary for the list; the FULL source stays for the diff */
      lines: src.split('\n').length,
    };
    list.push(entry);
    /* LRU by AGE: the oldest goes first. Sorting by `at` first means a clock skew
       that filed an entry out of order cannot evict a newer one. */
    list.sort((a, b) => (a.at || 0) - (b.at || 0));
    while (list.length > MAX_VERSIONS) list.shift();
    all[id] = list;
    saveAll(U, all);
    return entry;
  },

  /** Drop the history of a deleted script (otherwise it leaks forever). */
  remove(scriptId, U) {
    const all = loadAll(U);
    if (!all[String(scriptId)]) return false;
    delete all[String(scriptId)];
    saveAll(U, all);
    return true;
  },

  /** Clear the history of one script but keep the script. */
  clear(scriptId, U) {
    const all = loadAll(U);
    all[String(scriptId)] = [];
    saveAll(U, all);
    return true;
  },

  /**
   * A line diff between two sources, as an ordered list of ops:
   *   { t: 'same' | 'add' | 'del', a: lineNo|null, b: lineNo|null, text }
   *
   * `a` is the line number in the OLD text (null for an added line), `b` in the NEW
   * (null for a deleted line). The renderer uses both numbers to draw a gutter that
   * shows WHERE in each file the change is, which is what makes a diff readable.
   *
   * Implementation: longest common subsequence over LINES. Memory is O(n*m) for the
   * table; with the 50-version cap and a script being a few hundred lines, that is
   * a few hundred KB worst case and gone as soon as the dialog closes. A
   * linear-space algorithm would be more code than the problem deserves.
   */
  diff(oldText, newText) {
    const a = String(oldText == null ? '' : oldText).split('\n');
    const b = String(newText == null ? '' : newText).split('\n');
    /* strip a trailing empty line that only exists because the file ends in \n, so
       a no-op edit does not report a phantom change on the last line */
    if (a.length && a[a.length - 1] === '') a.pop();
    if (b.length && b[b.length - 1] === '') b.pop();
    const n = a.length, m = b.length;
    /* lcs[i][j] = length of the LCS of a[i..] and b[j..] */
    const lcs = new Array(n + 1);
    for (let i = 0; i <= n; i++) lcs[i] = new Array(m + 1).fill(0);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i][j] = (a[i] === b[j]) ? (lcs[i + 1][j + 1] + 1)
          : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
      }
    }
    const ops = [];
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) {
        ops.push({ t: 'same', a: i + 1, b: j + 1, text: a[i] });
        i++; j++;
      } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
        ops.push({ t: 'del', a: i + 1, b: null, text: a[i] });
        i++;
      } else {
        ops.push({ t: 'add', a: null, b: j + 1, text: b[j] });
        j++;
      }
    }
    while (i < n) { ops.push({ t: 'del', a: i + 1, b: null, text: a[i] }); i++; }
    while (j < m) { ops.push({ t: 'add', a: null, b: j + 1, text: b[j] }); j++; }
    return ops;
  },

  /** Counts for the dialog header: `{ add, del, same }`. */
  diffStats(ops) {
    const s = { add: 0, del: 0, same: 1 };
    for (const op of ops || []) {
      if (op.t === 'add') s.add++;
      else if (op.t === 'del') s.del++;
      else s.same++;
    }
    return { add: s.add, del: s.del, same: s.same - 1 };
  },

  /**
   * Fold unchanged runs so a 400-line script with one edit shows the edit, not 400
   * identical lines. Keeps `context` lines around each change (3, like every diff
   * tool) and inserts a `{ t:'gap' }` marker where lines were skipped.
   */
  collapse(ops, context) {
    const c = context == null ? 3 : Math.max(0, context);
    const list = ops || [];
    const keep = new Array(list.length).fill(false);
    for (let i = 0; i < list.length; i++) {
      if (list[i].t === 'same') continue;
      for (let k = Math.max(0, i - c); k <= Math.min(list.length - 1, i + c); k++) keep[k] = true;
    }
    const out = [];
    let gap = 0;
    for (let i = 0; i < list.length; i++) {
      if (keep[i]) {
        if (gap) { out.push({ t: 'gap', n: gap }); gap = 0; }
        out.push(list[i]);
      } else gap++;
    }
    if (gap) out.push({ t: 'gap', n: gap });
    return out;
  },
};

export { PineVersions, MAX_VERSIONS, VKEY };
