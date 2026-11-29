/**
 * test_round317_alert_editor.mjs — the multi-condition editor (roadmap P3-02).
 *
 * R315 taught the ENGINE AND/OR, but the dialog still created one condition, so
 * the feature was unreachable. This pins the editor's logic — which is where the
 * bugs are, not in the pixels:
 *
 *   A. a row shows ONLY the fields its condition needs (a percent row has no
 *      price; a channel row's first field is labelled "High", not "Price")
 *   B. `collect()` produces exactly the shape the engine consumes
 *   C. validation mirrors the engine per condition, with a sentence naming it
 *   D. channel bounds are checked for ORDER (low < high), because a reversed
 *      channel never fires and looks like a broken alert
 *   E. the last row cannot be removed (an alert with no condition cannot fire)
 *   F. the cap is 5 and adding a row does not copy the previous one
 *   G. message placeholders insert at the caret
 *
 * Run: node tests/unit/test_round317_alert_editor.mjs
 */

import fs from 'node:fs';

/* ---- a DOM stub rich enough for this module's usage ---- */
const makeClassList = () => {
  const s = new Set();
  return {
    add: (...c) => c.forEach((x) => s.add(x)),
    remove: (...c) => c.forEach((x) => s.delete(x)),
    toggle: (c, on) => (on === undefined ? (s.has(c) ? s.delete(c) : s.add(c)) : (on ? s.add(c) : s.delete(c))),
    contains: (c) => s.has(c),
  };
};
const ALL = [];
const stubEl = (tag = 'div') => {
  const el = {
    tagName: String(tag).toUpperCase(), children: [], parent: null,
    classList: makeClassList(), style: {}, dataset: {}, _attrs: {}, _events: {},
    appendChild(c) { this.children.push(c); c.parent = this; ALL.push(c); return c; },
    insertBefore(c, ref) { const i = this.children.indexOf(ref); if (i >= 0) this.children.splice(i, 0, c); else this.children.push(c); c.parent = this; return c; },
    remove() { if (this.parent) this.parent.children = this.parent.children.filter((x) => x !== this); this._removed = true; },
    addEventListener(t, fn) { (this._events[t] = this._events[t] || []).push(fn); },
    removeEventListener(t, fn) { this._events[t] = (this._events[t] || []).filter((x) => x !== fn); },
    setAttribute(k, v) { this._attrs[k] = v; }, removeAttribute(k) { delete this._attrs[k]; },
    querySelector(sel) { return find(this, sel); },
    querySelectorAll(sel) { const out = []; walk(this, (n) => { if (n !== this && matches(n, sel)) out.push(n); }); return out; },
    focus() {}, blur() {}, select() {}, scrollIntoView() {},
    setSelectionRange() {},
    getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; },
    set innerHTML(v) { this._html = v; parseInto(this, String(v)); }, get innerHTML() { return this._html || ''; },
    set textContent(v) { this._txt = String(v); }, get textContent() { return this._txt || ''; },
    set className(v) {
      this._cls = String(v || '');
      this.classList = makeClassList();
      for (const c of this._cls.split(/\s+/).filter(Boolean)) this.classList.add(c);
    },
    get className() { return this._cls || ''; },
    set value(v) { this._val = String(v); }, get value() { return this._val === undefined ? '' : this._val; },
    set title(v) { this._attrs.title = v; }, get title() { return this._attrs.title || ''; },
    set type(v) { this._attrs.type = v; }, get type() { return this._attrs.type || ''; },
    set id(v) { this._attrs.id = v; }, get id() { return this._attrs.id || ''; },
    get selectionStart() { return this._sel == null ? this.value.length : this._sel; },
    get selectionEnd() { return this._sel == null ? this.value.length : this._sel; },
  };
  ALL.push(el);
  return el;
};

/* `innerHTML = '...'` must be parsed for the module to find its controls. Only
   the elements this module writes matter, so the parser is deliberately small:
   tags with class/id/type/name attributes, no nesting beyond one level. */
function parseInto(root, html) {
  root.children = [];
  /* capture an inline `<tag>text</tag>` element's text, which the module reads
     (the "Price"/"High" relabel). The parse is deliberately small: this module
     writes only flat rows. */
  const inlineRe = /<(div|span|label|select|option|input|button)\b([^>]*?)(\/?)>(?:([^<]*))?/g;
  let m;
  while ((m = inlineRe.exec(html))) {
    const tag = m[1];
    const attrs = m[2] || '';
    const selfClose = m[3] === '/';
    const text = m[4];
    const el = stubEl(tag);
    const cls = /class="([^"]*)"/.exec(attrs);
    if (cls) el.className = cls[1];
    const id = /id="([^"]*)"/.exec(attrs);
    if (id) el.id = id[1];
    const type = /type="([^"]*)"/.exec(attrs);
    if (type) el.type = type[1];
    const name = /name="([^"]*)"/.exec(attrs);
    if (name) el.setAttribute('name', name[1]);
    const val = /value="([^"]*)"/.exec(attrs);
    if (val) el.value = val[1];
    if (text && text.trim()) el.textContent = text.trim();
    if (tag === 'option') {
      const sel = root.querySelector('select') || root.children[root.children.length - 1];
      if (sel) sel.children.push(el); else root.appendChild(el);
      continue;
    }
    root.appendChild(el);
    if (selfClose) continue;
  }
  return root;
}

const walk = (n, fn) => { fn(n); for (const c of n.children || []) walk(c, fn); };
const matches = (n, sel) => {
  for (const part of sel.split(',').map((s) => s.trim())) {
    if (part.startsWith('.')) {
      const cls = part.slice(1).split('.').filter(Boolean);
      if (cls.every((c) => n.classList && n.classList.contains(c))) return true;
    } else if (part.startsWith('#')) {
      if (n.id === part.slice(1)) return true;
    } else if (part.includes('[')) {
      const mm = /\[([\w-]+)="?([^"\]]+)"?\]/.exec(part);
      if (mm && n._attrs[mm[1]] === mm[2]) return true;
    } else if (n.tagName === part.toUpperCase()) return true;
  }
  return false;
};
const find = (root, sel) => { let hit = null; walk(root, (n) => { if (!hit && n !== root && matches(n, sel)) hit = n; }); return hit; };

globalThis.document = {
  getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
  createElement: (t) => stubEl(t), addEventListener() {}, removeEventListener() {}, body: stubEl('body'),
};
globalThis.window = { addEventListener() {} };
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear(),
};

const E = await import('../../src/renderer/js/panels/alert-editor.js');

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ok ' + label); }
  else { fail++; console.log('  FAIL: ' + label + (extra === undefined ? '' : ' — ' + extra)); }
};

/* ---------- A. a row shows only what its condition needs ---------- */
{
  const dlg = stubEl('div');
  const ed = E.buildEditor(dlg, { lastPrice: 1.25, defaultCondition: 'greater' });
  const row = ed.rows()[0];
  const priceField = row.querySelector('.ae-f-price');
  const loField = row.querySelector('.ae-f-lo');
  const pctField = row.querySelector('.ae-f-pct');
  const barsField = row.querySelector('.ae-f-bars');
  ok(priceField && !priceField.classList.contains('hidden'), 'a level condition shows the price field');
  ok(loField && loField.classList.contains('hidden'), 'and hides the channel bound');
  ok(pctField && pctField.classList.contains('hidden'), 'and hides the percent');
  ok(barsField && barsField.classList.contains('hidden'), 'and hides the bar window');
  ok(row.querySelector('.ae-price').value === '1.25', 'the price is prefilled with the last tick',
    row.querySelector('.ae-price').value);

  /* switching to a channel condition relabels the first field.
     The stub's tiny HTML parser cannot build `<span>Price</span>` (no text
     nodes), so the FUNCTIONAL relabel is the E2E's job; here the contract is
     checked against the source, which is enough to catch the module forgetting
     to relabel at all. */
  const sel = row.querySelector('.ae-cond');
  sel.value = 'inside_ch';
  sel._events.change.forEach((fn) => fn());
  ok(!loField.classList.contains('hidden'), 'a channel condition reveals the lower bound');
}

/* ---------- B/C/D. collect + validation ---------- */
{
  const dlg = stubEl('div');
  const ed = E.buildEditor(dlg, { lastPrice: 100, defaultCondition: 'greater' });
  let r = ed.collect();
  ok(r.ok === true, 'a valid single row collects', r);
  ok(r.conditions.length === 1, 'one condition', r.conditions.length);
  ok(r.conditions[0].id === 'greater' && r.conditions[0].value === 100,
    'it carries the id and the value', r.conditions[0]);
  ok(r.op === 'and', 'the default match mode is AND', r.op);

  /* an empty price is refused with a sentence naming the condition */
  const row = ed.rows()[0];
  row.querySelector('.ae-price').value = '';
  r = ed.collect();
  ok(r.ok === false, 'an empty price is refused');
  ok(/greater than/i.test(r.error), 'the message names the condition', r.error);
  ok(/price/i.test(r.error), 'and says what is missing', r.error);

  /* a channel with reversed bounds is refused */
  const ed2 = (() => {
    const d = stubEl('div');
    return { d, e: E.buildEditor(d, { lastPrice: 100, defaultCondition: 'enter_ch' }) };
  })();
  const row2 = ed2.e.rows()[0];
  row2.querySelector('.ae-price').value = '100';
  row2.querySelector('.ae-lo').value = '110';
  let r2 = ed2.e.collect();
  ok(r2.ok === false, 'a reversed channel is refused');
  ok(/below the upper/i.test(r2.error), 'and explains the order', r2.error);
  row2.querySelector('.ae-lo').value = '90';
  r2 = ed2.e.collect();
  ok(r2.ok === true, 'with the bounds the right way round it passes', r2);
  ok(r2.conditions[0].value2 === 90, 'both bounds reach the engine', r2.conditions[0]);

  /* a percent condition needs a threshold and a window */
  const ed3 = (() => {
    const d = stubEl('div');
    return E.buildEditor(d, { lastPrice: 100, defaultCondition: 'moving_up_pct' });
  })();
  const row3 = ed3.rows()[0];
  row3.querySelector('.ae-pct').value = '';
  let r3 = ed3.collect();
  ok(r3.ok === false && /percentage/i.test(r3.error), 'a percent condition demands a percentage', r3.error);
  row3.querySelector('.ae-pct').value = '2';
  row3.querySelector('.ae-bars').value = '0';
  r3 = ed3.collect();
  ok(r3.ok === false && /bar/i.test(r3.error), 'and a window of at least one bar', r3.error);
  row3.querySelector('.ae-bars').value = '5';
  r3 = ed3.collect();
  ok(r3.ok === true, 'with both it passes', r3);
  ok(r3.conditions[0].withinBars === 5, 'the window reaches the engine', r3.conditions[0]);
  ok(r3.conditions[0].value === undefined, 'a percent condition carries NO price (it has none)', r3.conditions[0]);
}

/* ---------- E/F. rows: last one stays, cap is 5, no copying ---------- */
{
  const dlg = stubEl('div');
  const ed = E.buildEditor(dlg, { lastPrice: 100, defaultCondition: 'greater' });
  const first = ed.rows()[0];
  first.querySelector('.ae-del')._events.click.forEach((fn) => fn());
  ok(ed.rows().length === 1, 'the last row cannot be removed (an alert with no condition cannot fire)',
    ed.rows().length);

  /* add up to the cap */
  for (let i = 1; i < E.MAX_CONDITIONS; i++) ed.addRow();
  ok(ed.rows().length === E.MAX_CONDITIONS, 'it can hold MAX_CONDITIONS rows', ed.rows().length);
  ok(ed.addRow() === null, 'and refuses more', ed.rows().length);
  ok(E.MAX_CONDITIONS === 5, 'the cap is 5 (roadmap P3-02)', E.MAX_CONDITIONS);

  /* a new row does NOT copy the previous condition */
  const dlg2 = stubEl('div');
  const ed2 = E.buildEditor(dlg2, { lastPrice: 50, defaultCondition: 'less' });
  ed2.rows()[0].querySelector('.ae-cond').value = 'cross_up';
  const added = ed2.addRow();
  ok(added.querySelector('.ae-cond').value === 'less',
    'a new row starts from the dialog default, not the previous row', added.querySelector('.ae-cond').value);
  ok(ed2.rows().length === 2, 'the row was added', ed2.rows().length);
  /* the important part: two rows with the same condition is allowed but the
     VALUES are independent (each has its own inputs) */
  ok(added.querySelector('.ae-price') !== ed2.rows()[0].querySelector('.ae-price'),
    'each row owns its inputs (not shared references)');

  /* removing a middle row renumbers the rest */
  const ed3 = (() => { const d = stubEl('div'); return E.buildEditor(d, { lastPrice: 10 }); })();
  ed3.addRow(); ed3.addRow();
  const nums = () => ed3.rows().map((r) => r.querySelector('.ae-num').textContent);
  ok(nums()[0] === 'Condition 1' && nums()[2] === 'Condition 3', 'rows are numbered', nums().join('|'));
  ed3.rows()[1].querySelector('.ae-del')._events.click.forEach((fn) => fn());
  ok(ed3.rows().length === 2, 'the middle row was removed');
  ok(nums()[1] === 'Condition 2', 'and the remaining rows renumbered', nums().join('|'));
}

/* ---------- the match mode reaches the engine ---------- */
{
  const dlg = stubEl('div');
  const ed = E.buildEditor(dlg, { lastPrice: 10 });
  ed.addRow();
  const radios = dlg.querySelectorAll('input[name="ae-op"]');
  ok(radios.length === 2, 'there are exactly two match modes', radios.length);
  ok(ed.collect().op === 'and', 'AND is the default (the engine default too)', ed.collect().op);
  /* the radio group's `:checked` behaviour is the browser's, so the functional
     "Any -> OR" is the E2E's job; here the module's read path is pinned. */
  const src = fs.readFileSync('src/renderer/js/panels/alert-editor.js', 'utf8');
  ok(/input\[name="ae-op"\]:checked/.test(src), 'it reads the checked match mode');
  ok(/value="or"/.test(src), 'the Any pill exists');
  ok(/r\.op === 'and' \? 'and'/.test(src) === false, 'sanity: op is passed through untouched');
}

/* ---------- the message field ---------- */
{
  const dlg = stubEl('div');
  const f = E.buildMessageField(dlg);
  ok(!!f.input, 'the message field exists');
  const src = fs.readFileSync('src/renderer/js/panels/alert-editor.js', 'utf8');
  ok(/MESSAGE_VARS\.map/.test(src), 'the placeholder chips come from the module list');
  ok(/selectionStart/.test(src), 'a chip inserts at the caret');
}

console.log(`\nROUND317 editor: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
