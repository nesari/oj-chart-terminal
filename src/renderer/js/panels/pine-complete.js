/**
 * Completion popup + function signature hint (ROUND328 / roadmap P6-01, P6-02)
 *
 * The DOM half of the symbol engine. The decisions live in `core/pine/symbols.js`
 * (pure, tested); this module positions a list, moves a selection, and inserts.
 *
 * WHERE THE INDEX COMES FROM, in order:
 *   1. `pine-symbols.json` — generated at build from a real runtime, checked in;
 *   2. the LIVE interpreter instance — merged on top, because the generated file
 *      cannot describe a namespace that is built per-instance and it must not be
 *      allowed to go stale when a builtin is added.
 * The live merge is also what makes a NEW builtin completable the moment it ships,
 * without regenerating the JSON.
 *
 * THE POPUP IS POSITIONED FROM THE TEXTAREA'S OWN METRICS, not from a fixed
 * character width: the editor is a monospace <textarea>, so the caret's column can
 * be measured exactly with a hidden mirror span. Guessing `charWidth` puts the
 * popup a few pixels off on a different font and a few CHARACTERS off on a long
 * line — and it slides out of view at the right edge of the panel.
 *
 * @module panels/pine-complete
 */

import { contextAt, variablesIn, suggest, insertionFor, buildIndex } from '../../../core/pine/symbols.js';

const POP_LIMIT = 60;

/**
 * The merged index. `staticIndex` is the generated JSON; `liveNs` is the running
 * interpreter's `nsFns`, which wins where it has something to say.
 */
function mergedIndex(staticIndex, liveNs) {
  if (!liveNs) return staticIndex;
  const live = buildIndex(liveNs);
  /* the live set is authoritative for any namespace it covers */
  const namespaces = Object.assign({}, (staticIndex && staticIndex.namespaces) || {});
  for (const ns of Object.keys(live.namespaces)) namespaces[ns] = live.namespaces[ns];
  return {
    namespaces,
    total: Object.values(namespaces).reduce((n, a) => n + a.length, 0),
    bare: (staticIndex && staticIndex.bare) || live.bare,
  };
}

const PineComplete = {
  _el: null,
  _items: [],
  _sel: 0,
  _ctx: null,

  /** Build (once) the popup element. Returns null when there is no DOM (a unit
   *  test or a main-process context) — the pure selection logic still works. */
  _ensure(doc) {
    if (this._el) return this._el;
    const d = doc || (typeof document !== 'undefined' ? document : null);
    if (!d || !d.body) return null;
    const el = d.createElement('div');
    el.className = 'pn-pop hidden';
    el.setAttribute('role', 'listbox');
    d.body.appendChild(el);
    this._el = el;
    return el;
  },

  /**
   * Where the caret is, in the textarea's own pixel space.
   *
   * A monospace mirror div carries the text up to the caret; a span mark at the end
   * gives the exact x/y. This is the only way to place a popup at a caret without
   * re-implementing the browser's line wrapping.
   */
  caretPoint(ta, doc) {
    const d = doc || (typeof document !== 'undefined' ? document : null);
    if (!d || !d.body || !ta) return { left: 0, top: 0, lineHeight: 16 };
    const style = d.defaultView.getComputedStyle(ta);
    const mirror = d.createElement('div');
    const px = (k) => style.getPropertyValue(k);
    /* copy every property that changes where the text lands */
    for (const k of ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing',
      'paddingTop', 'paddingLeft', 'paddingRight', 'borderWidth', 'whiteSpace', 'wordWrap']) {
      mirror.style[k] = px(k);
    }
    mirror.style.position = 'absolute';
    mirror.style.visibility = 'hidden';
    mirror.style.top = '0';
    mirror.style.left = '0';
    mirror.style.width = ta.clientWidth + 'px';
    mirror.style.whiteSpace = 'pre-wrap';
    mirror.style.overflowWrap = 'break-word';
    const upTo = ta.value.slice(0, ta.selectionStart);
    mirror.textContent = upTo;
    const mark = d.createElement('span');
    mark.textContent = '\u200b';
    mirror.appendChild(mark);
    d.body.appendChild(mirror);
    const r = ta.getBoundingClientRect();
    const m = mark.getBoundingClientRect();
    const mr = mirror.getBoundingClientRect();
    const point = {
      left: r.left + (m.left - mr.left) - ta.scrollLeft,
      top: r.top + (m.top - mr.top) - ta.scrollTop,
      lineHeight: m.height || parseFloat(px('lineHeight')) || 16,
    };
    mirror.remove();
    return point;
  },

  /**
   * Open the popup for the textarea's current caret.
   * Returns the context it opened for, or null when it stayed closed.
   */
  open(ta, opts) {
    const o = opts || {};
    const index = mergedIndex(o.index, o.liveNs);
    const ctx = contextAt(ta.value, ta.selectionStart);
    const variables = variablesIn(ta.value);
    const res = suggest(index, ctx, { variables, limit: POP_LIMIT });
    if (ctx.kind === 'none' || !res.items.length) { this.close(); return null; }
    this._ctx = ctx;
    this._items = res.items;
    this._sel = 0;
    this.render(o.doc);
    this.position(ta, o.doc);
    return ctx;
  },

  /** Reopen after a keystroke, keeping the same popup instance. */
  refresh(ta, opts) { return this.open(ta, opts); },

  /** Is the popup showing? Headless (no DOM) counts as "not showing". */
  isOpen() { return !!this._el && !this._el.classList.contains('hidden'); },

  close() {
    this._items = [];
    this._ctx = null;
    this._sel = 0;
    if (this._el) this._el.classList.add('hidden');
  },

  /** Move the selection. Wraps, which is what every editor does. */
  move(delta) {
    if (!this._items.length) return;
    const n = this._items.length;
    this._sel = ((this._sel + delta) % n + n) % n;
    this.render();
  },

  /** The item under the selection. */
  current() { return this._items[this._sel] || null; },

  /** Is there a filtered list? (headless-safe "open") */
  hasItems() { return this._items.length > 0; },

  render(doc) {
    const el = this._ensure(doc);
    if (!el) return;                 /* headless: selection state is all there is */
    const d = doc || document;
    el.innerHTML = '';
    el.classList.remove('hidden');
    this._items.forEach((it, i) => {
      const row = d.createElement('div');
      row.className = 'pn-pop-row' + (i === this._sel ? ' on' : '') + ' pn-kind-' + it.kind;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', i === this._sel ? 'true' : 'false');
      const nm = d.createElement('span');
      nm.className = 'pn-pop-name';
      nm.textContent = it.name;
      row.appendChild(nm);
      if (it.kind === 'fn') {
        const sig = d.createElement('span');
        sig.className = 'pn-pop-sig';
        /* the signature IS the feature: showing the name alone leaves the user to
           guess the arity they were just helped to type */
        sig.textContent = '(' + (it.params || []).join(', ') + ')';
        row.appendChild(sig);
      } else if (it.kind === 'var') {
        const tag = d.createElement('span');
        tag.className = 'pn-pop-tag';
        tag.textContent = 'var';
        row.appendChild(tag);
      } else if (it.kind === 'ns') {
        const tag = d.createElement('span');
        tag.className = 'pn-pop-tag';
        tag.textContent = 'ns';
        row.appendChild(tag);
      }
      row.addEventListener('mousedown', (ev) => { ev.preventDefault(); this._sel = i; this.accept(d); });
      el.appendChild(row);
    });
    const cur = el.querySelector('.pn-pop-row.on');
    if (cur && cur.scrollIntoView) { try { cur.scrollIntoView({ block: 'nearest' }); } catch (e) {} }
  },

  /**
   * Place the popup at the caret. Flips ABOVE when there is no room below, so a
   * popup at the bottom of the editor does not open off-screen.
   */
  position(ta, doc) {
    const el = this._el;
    if (!el) return;
    const p = this.caretPoint(ta, doc);
    const w = el.offsetWidth || 220;
    const h = el.offsetHeight || 160;
    const vw = window.innerWidth || 1200;
    const vh = window.innerHeight || 800;
    let left = p.left;
    let top = p.top + p.lineHeight;
    if (left + w > vw - 8) left = Math.max(8, vw - w - 8);
    if (top + h > vh - 8) top = Math.max(8, p.top - h - 2);
    el.style.left = Math.round(left) + 'px';
    el.style.top = Math.round(top) + 'px';
  },

  /**
   * Insert the selected item at the caret, replacing the partial word.
   *
   * A function leaves the caret INSIDE the parentheses — the user is about to type
   * arguments, and closing the bracket for them would put the caret after it.
   */
  accept(doc) {
    const ta = this._ta;
    const item = this.current();
    if (!ta || !item || !this._ctx) { this.close(); return null; }
    const text = insertionFor(item);
    const start = this._ctx.start;
    const end = ta.selectionStart;
    ta.value = ta.value.slice(0, start) + text + ta.value.slice(end);
    ta.selectionStart = ta.selectionEnd = start + text.length;
    this.close();
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return item;
  },

  /** Bind the textarea this popup serves (accept() needs it). */
  attach(ta) { this._ta = ta; },

  /**
   * The signature helper for the caret inside a CALL: `ta.sma(|)`.
   *
   * Returns `{ ns, name, params, index }` where `index` is which parameter the
   * caret is in, or null. Counts top-level commas only, so a nested call
   * (`ta.sma(ta.ema(close, 9), |)`) does not advance the outer parameter.
   */
  signatureAt(index, text, caret) {
    const t = String(text == null ? '' : text);
    const pos = Math.max(0, Math.min(t.length, caret == null ? t.length : caret));
    /* walk backwards to the innermost unclosed '(' */
    let depth = 0;
    let open = -1;
    let inStr = null;
    for (let i = pos - 1; i >= 0; i--) {
      const ch = t[i];
      if (inStr) { if (ch === inStr) inStr = null; continue; }
      if (ch === '"' || ch === "'") { inStr = ch; continue; }
      if (ch === ')') { depth++; continue; }
      if (ch === '(') {
        if (depth === 0) {
          /* skip a `//` comment that swallowed the paren */
          if (t.lastIndexOf('//', i) > t.lastIndexOf('\n', i)) return null;
          open = i; break;
        }
        depth--;
      }
      /* ROUND328: a BLANK LINE between the caret and the callee means this is not
         one call any more — `ta.sma(a,` newline newline `foo(` belongs to `foo`, and
         showing sma's signature there is a lie. A single newline inside a call is
         normal (arguments can wrap); a blank line is the boundary. */
      if (ch === '\n' && depth === 0 && /\n[ \t]*\n/.test(t.slice(i, pos))) return null;
    }
    if (open < 0) return null;
    /* the callee immediately before the paren: `name` or `ns.name` */
    const before = t.slice(0, open);
    const m = /([A-Za-z_$][\w$]*)(?:\.([A-Za-z_$][\w$]*))?$/.exec(before);
    if (!m) return null;
    const ns = m[2] ? m[1] : null;
    const name = m[2] || m[1];
    let params = [];
    if (ns) {
      const fns = (index && index.namespaces && index.namespaces[ns]) || [];
      const hit = fns.find((f) => f.name === name);
      if (hit) params = hit.params || [];
    }
    /* how many top-level commas come before the caret, inside this call.
       ROUND328: a NESTED '(' raises the depth, so a comma inside `ta.ema(close, 9)`
       belongs to the inner call and must not advance the outer parameter. The first
       version counted the commas without tracking that depth, which reported
       parameter 1 for `ta.sma(ta.ema(close, 9), |)` — the exact case this function
       exists to get right. */
    let commas = 0, d2 = 0, str = null;
    for (let i = open + 1; i < pos; i++) {
      const ch = t[i];
      if (str) { if (ch === str) str = null; continue; }
      if (ch === '"' || ch === "'") { str = ch; continue; }
      if (ch === '(' || ch === '[' || ch === '{') d2++;
      else if (ch === ')' || ch === ']' || ch === '}') { if (d2 > 0) d2--; }
      else if (ch === ',' && d2 === 0) commas++;
      if (d2 > 0 && ch === ',') { /* inner call: not our separator */ }
    }
    return { ns, name, params, index: params.length ? Math.min(commas, params.length - 1) : null };
  },
};

export { PineComplete, mergedIndex, POP_LIMIT };
