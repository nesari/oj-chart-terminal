/**
 * test_round308_ind_templates.mjs — indicator settings templates (roadmap P0-04).
 *
 * Drawings had templates; indicators did not, so a user who tuned RSI to length
 * 21 with a purple line retyped it for every new instance. This pins the model:
 *
 *   A. storage is PER TYPE (`mt5_ind_tpl`), so "My RSI" applies to future RSIs
 *   B. save / overwrite / remove / rename, including the refusals
 *   C. a template is a COPY — mutating the snapshot afterwards must not change it
 *   D. the dialog row: Save is always there, Apply exists only when the type has
 *      a template (an always-empty menu is a dead control), Default delegates to
 *      the existing Defaults action so there is one reset behaviour
 *
 * Run: node tests/unit/test_round308_ind_templates.mjs
 */

/* ---- DOM + storage stubs ---- */
const makeClassList = () => {
  const s = new Set();
  return {
    add: (...c) => c.forEach((x) => s.add(x)),
    remove: (...c) => c.forEach((x) => s.delete(x)),
    toggle: (c, on) => (on === undefined ? (s.has(c) ? s.delete(c) : s.add(c)) : (on ? s.add(c) : s.delete(c))),
    contains: (c) => s.has(c),
  };
};
const stubEl = (tag = 'div') => {
  const el = {
    tagName: String(tag).toUpperCase(), cls: null,
    classList: makeClassList(), style: {}, dataset: {}, children: [], parent: null,
    _attrs: {}, _events: {},
    appendChild(c) { this.children.push(c); c.parent = this; return c; },
    insertBefore(c, ref) { const i = this.children.indexOf(ref); if (i >= 0) this.children.splice(i, 0, c); else this.children.push(c); c.parent = this; return c; },
    remove() { if (this.parent) this.parent.children = this.parent.children.filter((x) => x !== this); },
    addEventListener(t, fn) { (this._events[t] = this._events[t] || []).push(fn); },
    removeEventListener(t, fn) { this._events[t] = (this._events[t] || []).filter((x) => x !== fn); },
    setAttribute(k, v) { this._attrs[k] = v; }, removeAttribute(k) { delete this._attrs[k]; },
    querySelector(sel) { return find(this, sel); },
    querySelectorAll(sel) { const out = []; walk(this, (n) => { if (n !== this && matches(n, sel)) out.push(n); }); return out; },
    getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; },
    focus() {}, blur() {}, select() {}, scrollIntoView() {},
    isConnected: true,
    set innerHTML(v) { this._html = v; }, get innerHTML() { return this._html || ''; },
    set textContent(v) { this._txt = String(v); }, get textContent() { return this._txt || ''; },
    /* `U.el` assigns `className`, not classList — a stub without this setter
       silently produced elements with no classes, so every `.find` by class
       failed. */
    set className(v) {
      this.cls = String(v || '');
      this.classList = makeClassList();
      for (const c of this.cls.split(/\s+/).filter(Boolean)) this.classList.add(c);
    },
    get className() { return this.cls || ''; },
    set value(v) { this._val = v; }, get value() { return this._val === undefined ? '' : this._val; },
    set title(v) { this._attrs.title = v; }, get title() { return this._attrs.title || ''; },
    set type(v) { this._attrs.type = v; }, get type() { return this._attrs.type || ''; },
    set id(v) { this._attrs.id = v; }, get id() { return this._attrs.id || ''; },
  };
  return el;
};
const walk = (n, fn) => { fn(n); for (const c of n.children || []) walk(c, fn); };
const matches = (n, sel) => {
  /* only the selectors this suite uses: .class, .a.b, tag, [data-x] */
  const parts = sel.split(',').map((s) => s.trim());
  return parts.some((p) => {
    if (p.startsWith('.')) {
      const cls = p.slice(1).split('.').filter(Boolean);
      return cls.every((c) => (n.cls || '').split(/\s+/).includes(c) || n.classList.contains(c));
    }
    return n.tagName === p.toUpperCase();
  });
};
const find = (root, sel) => { let hit = null; walk(root, (n) => { if (!hit && n !== root && matches(n, sel)) hit = n; }); return hit; };

const classesOf = (el) => el.cls || '';
const appendWithClass = (parent, cls, tag = 'div') => {
  const el = stubEl(tag);
  for (const c of String(cls).split(/\s+/).filter(Boolean)) el.classList.add(c);
  el.cls = cls;
  parent.appendChild(el);
  return el;
};

globalThis.document = {
  getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
  createElement: (t) => stubEl(t), addEventListener() {}, removeEventListener() {},
  body: stubEl('body'),
};
globalThis.window = { addEventListener() {}, innerWidth: 1400, innerHeight: 900 };
globalThis.prompt = () => null;
globalThis.confirm = () => true;
globalThis.localStorage = (() => {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    clear: () => m.clear(),
  };
})();

/* the module imports U (for lsGet/lsSet/esc) and icon — both are pure enough */
const { IndTemplates, buildTemplateRow, STORE_KEY, MAX_PER_TYPE } = await import(
  '../../src/renderer/js/chart/ind-templates.js');

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ok ' + label); }
  else { fail++; console.log('  FAIL: ' + label + (extra === undefined ? '' : ' — ' + extra)); }
};
const reset = () => globalThis.localStorage.clear();

/* ---------- A. per-type storage ---------- */
{
  reset();
  ok(IndTemplates.list('rsi').length === 0, 'a fresh type has no templates');

  ok(IndTemplates.save('rsi', 'My RSI', { inputs: { length: 21 }, style: { color: 'purple' } }) === true,
    'save() reports success');
  ok(IndTemplates.list('rsi').length === 1, 'the template is stored under its TYPE');
  ok(IndTemplates.list('macd').length === 0, 'another type is untouched (per-type, not global)');

  const rec = IndTemplates.get('rsi', 'My RSI');
  ok(rec && rec.inputs.length === 21, 'the inputs were captured', rec && JSON.stringify(rec.inputs));
  ok(rec && rec.style.color === 'purple', 'the style was captured');

  const raw = JSON.parse(globalThis.localStorage.getItem(STORE_KEY) || '{}');
  ok(Array.isArray(raw.rsi) && raw.rsi[0].name === 'My RSI', 'it persists under mt5_ind_tpl',
    JSON.stringify(raw).slice(0, 120));
  ok(IndTemplates.types().includes('rsi'), 'types() lists the type that has templates');
}

/* ---------- B. overwrite / remove / rename / refusals ---------- */
{
  reset();
  IndTemplates.save('rsi', 'A', { inputs: { length: 9 } });
  IndTemplates.save('rsi', 'A', { inputs: { length: 30 } });
  ok(IndTemplates.list('rsi').length === 1, 'saving the same name overwrites, never duplicates');
  ok(IndTemplates.get('rsi', 'A').inputs.length === 30, 'the overwrite wins');

  ok(IndTemplates.save('rsi', '', {}) === false, 'an empty name is refused');
  ok(IndTemplates.save('', 'x', {}) === false, 'an empty type is refused');
  ok(IndTemplates.save('rsi', 'x'.repeat(61), {}) === false, 'an absurdly long name is refused');

  ok(IndTemplates.rename('rsi', 'A', 'B') === true, 'rename works');
  ok(IndTemplates.get('rsi', 'B'), 'the new name resolves');
  ok(!IndTemplates.get('rsi', 'A'), 'the old name is gone');

  IndTemplates.save('rsi', 'C', { inputs: {} });
  ok(IndTemplates.rename('rsi', 'C', 'B') === false, 'renaming onto a taken name is refused');
  ok(IndTemplates.get('rsi', 'C'), 'the refused rename leaves the original intact');

  ok(IndTemplates.remove('rsi', 'B') === true, 'remove works');
  ok(!IndTemplates.get('rsi', 'B'), 'the removed template is gone');
  ok(IndTemplates.remove('rsi', 'does-not-exist') === false, 'removing a missing name reports false');

  /* removing the last one drops the empty bucket, so types() stays honest */
  IndTemplates.remove('rsi', 'C');
  ok(IndTemplates.list('rsi').length === 0, 'the type is empty again');
  ok(!IndTemplates.types().includes('rsi'), 'an empty type is not reported by types()');
}

/* ---------- C. a template is a COPY ---------- */
{
  reset();
  const snap = { inputs: { length: 14 }, style: { plots: { p1: { color: '#fff' } } } };
  IndTemplates.save('rsi', 'Copy', snap);
  snap.inputs.length = 99;
  snap.style.plots.p1.color = '#000';
  const rec = IndTemplates.get('rsi', 'Copy');
  ok(rec.inputs.length === 14, 'mutating the snapshot after save does not change the template');
  ok(rec.style.plots.p1.color === '#fff', 'deep values are copied, not referenced');

  /* The storage round-trip is what actually guarantees independence: `save`
     serialises through localStorage, so even a reference-holding implementation
     would look correct in memory. This step mutates the object that was handed
     in and then RE-READS from storage — the only way the reference bug shows. */
  reset();
  const snap2 = { inputs: { length: 3 } };
  IndTemplates.save('rsi', 'R', snap2);
  snap2.inputs.length = 50;
  ok(IndTemplates.get('rsi', 'R').inputs.length === 3,
    'the STORED template is independent of the caller object (not a live reference)',
    IndTemplates.get('rsi', 'R').inputs.length);

  /* and the applied copy is also independent: changing the template must not
   * reach back into a dialog that already applied it */
  const applied = JSON.parse(JSON.stringify(IndTemplates.get('rsi', 'R')));
  IndTemplates.save('rsi', 'R', { inputs: { length: 7 } });
  ok(applied.inputs.length === 3, 'an already-applied copy is unaffected by a later save');
}

/* ---------- D. the dialog row ---------- */
{
  reset();
  const snapshots = [];
  const ctx = {
    type: 'rsi',
    snapshot: () => ({ inputs: { length: 21 }, style: { color: 'red' } }),
    onApply: (s) => snapshots.push(s),
    onDefault: () => snapshots.push('default'),
    toast: () => {},
  };
  const row = buildTemplateRow(ctx);
  ok(!!row, 'the row builds');
  const saveBtn = row.querySelector('.ind-tpl-save');
  const defBtn = row.querySelector('.ind-tpl-default');
  ok(!!saveBtn, 'Save as… is always present');
  ok(!!defBtn, 'Default is present');
  ok(!row.querySelector('.ind-tpl-apply'),
    'Apply template is ABSENT when the type has no templates (no dead menu)');

  /* after one template exists, Apply appears */
  IndTemplates.save('rsi', 'One', { inputs: { length: 5 } });
  const row2 = buildTemplateRow(ctx);
  ok(!!row2.querySelector('.ind-tpl-apply'),
    'Apply template appears once the type has a template');

  /* Save as… with a name captures the CURRENT snapshot.
     ROUND357: the button opens the app's own prompt dialog (window.prompt does
     not exist in Electron). The harness therefore stubs U.promptDialog — the
     same function the product calls — and waits for the promise it returns. */
  const { U } = await import('../../src/renderer/js/core/util.js');
  const realPromptDialog = U.promptDialog;
  U.promptDialog = () => Promise.resolve('Fresh');
  const row3 = buildTemplateRow(ctx);
  row3.querySelector('.ind-tpl-save')._events.click[0]();
  await new Promise((r) => setTimeout(r, 0));
  U.promptDialog = realPromptDialog;
  const fresh = IndTemplates.get('rsi', 'Fresh');
  ok(!!fresh, 'Save as… created the template');
  ok(fresh && fresh.inputs.length === 21, 'it captured the snapshot the dialog handed over',
    fresh && JSON.stringify(fresh.inputs));

  /* a cancelled dialog creates nothing */
  U.promptDialog = () => Promise.resolve(null);
  const before = IndTemplates.list('rsi').length;
  buildTemplateRow(ctx).querySelector('.ind-tpl-save')._events.click[0]();
  await new Promise((r) => setTimeout(r, 0));
  U.promptDialog = realPromptDialog;
  ok(IndTemplates.list('rsi').length === before, 'cancelling the prompt saves nothing');

  /* Default delegates — one reset behaviour, not two */
  row3.querySelector('.ind-tpl-default')._events.click[0]();
  ok(snapshots.includes('default'), 'Default delegates to the caller\'s reset');

  /* the cap */
  reset();
  for (let i = 0; i < MAX_PER_TYPE + 5; i++) IndTemplates.save('rsi', 't' + i, { inputs: {} });
  ok(IndTemplates.list('rsi').length === MAX_PER_TYPE, 'the per-type cap is enforced',
    String(IndTemplates.list('rsi').length));
  ok(IndTemplates.get('rsi', 't' + (MAX_PER_TYPE + 4)), 'the NEWEST templates survive the cap');
  ok(!IndTemplates.get('rsi', 't0'), 'the oldest are dropped');
}

/* ---------- E. the dialog actually wires it ---------- */
{
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const tpl = fs.readFileSync(path.join(ROOT, 'src/renderer/js/chart/pine-ui/templates.js'), 'utf8');
  ok(/buildTemplateRow\(/.test(tpl), 'the settings dialog calls buildTemplateRow');
  ok(/dlgActions && tplRow/.test(tpl), 'the row is inserted above the action bar');
  ok(/onApply:\s*\(snap\)/.test(tpl), 'the dialog handles Apply');
  ok(/onDefault:\s*\(\)/.test(tpl) && /ist-defaults/.test(tpl),
    'Default reuses the existing Defaults button (one reset path)');
  ok(/renderInputsTab\(\);/.test(tpl) && /renderStyleTab\(\);/.test(tpl),
    'Apply re-renders the tabs so the controls show the new values');
  ok(/scriptId \|\| inst\.type/.test(tpl), 'templates key off the script id (per type, not per instance)');
}

console.log(`\nROUND308 templates: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
