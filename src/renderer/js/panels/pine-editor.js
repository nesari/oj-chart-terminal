/**
 * Pine Editor panel (round 74 — roadmap phase 6)
 *
 * A TradingView-style bottom panel: script list + zero-dependency code editor
 * (custom: syntax highlight overlay, line-number gutter, indentation-aware
 * Enter, Tab → spaces, Ctrl+S save, Ctrl+Enter Add to Chart) + a console
 * strip for compile/runtime errors with the official CE/RE style.
 *
 * Layout: #pine-editor lives between #main and #bottom-toolbar; the height is
 * user-resizable (drag handle) and persisted. The editor is a plain <textarea>
 * under a highlighted <pre> — no external library, mirroring the app's
 * zero-dependency renderer culture.
 *
 * @module panels/pine-editor
 */

import { U } from '../core/util.js';
import { icon } from '../ui/icons.js';
import { App } from '../../../core/state.js';
import { Manager } from '../chart/manager.js';
import { PineScriptsStore } from './pine-scripts-store.js';
import { PineUI } from '../chart/pine-ui.js';
import { Log } from '../../../core/logger.js';
import { PineComplete } from './pine-complete.js';   /* ROUND328: completion popup */
import { contextAt } from '../../../core/pine/symbols.js';
/* ROUND328: the generated symbol index. Imported as JSON so it ships with the app
   and needs no fetch (CSP: no remote origins), and so a stale file is visible in
   review rather than fetched at runtime. */
import SYMBOL_JSON from './pine-symbols.json' with { type: 'json' };
import { PineVersions } from './pine-versions.js';   /* ROUND329: version history */
import { Profile } from './pine-profile.js';         /* ROUND330: light profiler */
import { PineGallery } from './pine-gallery.js';     /* ROUND331: sample gallery */

const HEIGHT_KEY = 'mt5_pine_height';
const OPEN_KEY = 'mt5_pine_open';
const LAST_KEY = 'mt5_pine_last';

const PineEditor = {};

/* ============================ highlighting ============================ */

const PINE_KEYWORDS = new Set([
  'if', 'else', 'for', 'to', 'by', 'while', 'var', 'varip', 'switch', 'and', 'or', 'not',
  'true', 'false', 'na', 'break', 'continue', 'type', 'enum', 'method', 'import', 'export',
  'indicator', 'strategy', 'library',
]);
const NS_RE = /\b(ta|math|str|array|matrix|map|color|line|box|label|table|input|request|syminfo|timeframe|session|ticker|strategy|plot|shape|size|location|extend|xloc|barstate|barmerge|display|format|currency|adjustment|text|position|order|hline|scale|alert)\./g;

function esc(s) {
  return String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
}

/** line -> highlighted HTML (escape-safe, comment/string aware) */
function highlightLine(line) {
  let out = '';
  let i = 0;
  const n = line.length;
  const pushPlain = (txt) => {
    // keywords / namespaces / numbers inside plain text
    let rest = '';
    let k = 0;
    while (k < txt.length) {
      const ch = txt[k];
      if (/[A-Za-z_]/.test(ch)) {
        let j = k;
        while (j < txt.length && /[A-Za-z0-9_.]/.test(txt[j])) j++;
        const word = txt.slice(k, j);
        if (PINE_KEYWORDS.has(word)) rest += `<span class="pn-kw">${esc(word)}</span>`;
        else if (/^[a-z]+\.$/.test(txt.slice(k, Math.min(j + 1, k + 8))) && txt[j] === '.' === false && word.indexOf('.') > 0) rest += `<span class="pn-ns">${esc(word)}</span>`;
        else if (NS_RE.test(word + '.')) { NS_RE.lastIndex = 0; rest += `<span class="pn-ns">${esc(word)}</span>`; }
        else rest += esc(word);
        k = j;
      } else if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(txt[k + 1] || ''))) {
        let j = k;
        while (j < txt.length && /[0-9.eE]/.test(txt[j])) j++;
        rest += `<span class="pn-num">${esc(txt.slice(k, j))}</span>`;
        k = j;
      } else if (ch === '#' && /[0-9a-fA-F]/.test(txt[k + 1] || '')) {
        let j = k + 1;
        while (j < txt.length && /[0-9a-fA-F]/.test(txt[j])) j++;
        rest += `<span class="pn-color">${esc(txt.slice(k, j))}</span>`;
        k = j;
      } else if (ch === '@') {
        rest += esc(ch); k++;
      } else { rest += esc(ch); k++; }
    }
    out += rest;
  };
  while (i < n) {
    const two = line.substr(i, 2);
    if (two === '//') { out += `<span class="pn-cm">${esc(line.slice(i))}</span>`; break; }
    const q = line[i];
    if (q === '"' || q === "'") {
      let j = i + 1;
      while (j < n && line[j] !== q) { if (line[j] === '\\') j++; j++; }
      out += `<span class="pn-str">${esc(line.slice(i, Math.min(n, j + 1)))}</span>`;
      i = j + 1;
      continue;
    }
    pushPlain(q); i++;
  }
  return out || '&nbsp;';
}

/* ============================ editor state ============================ */

let built = false;
let els = null; // { panel, gutter, hl, ta, status, scriptSel }
let current = null; // active script record
let dirty = false;

function compileStatus(text, kind) {
  els.status.innerHTML = text;
  els.status.className = 'pe-status ' + (kind || '');
}

/** compile the CURRENT source and surface the result in the console strip */
function runCompile(feedback) {
  if (!current) return null;
  const { compile } = require_compile();
  /* ROUND195: editor validation resolves imports from the local store too. */
  const c = compile(els.ta.value, {
    resolveImport: (p) => PineScriptsStore.resolveLibrary(p),
    listCandidates: () => PineScriptsStore.listLibraries(),
  });
  if (!c.ok) {
    if (feedback !== false) {
      const first = c.errors[0];
      const lines = c.errors.slice(0, 6).map((e) =>
        `<span class="pe-err" data-line="${e.line || 1}">${esc(e.code)}: ${esc(e.message)}${e.line ? ' (line ' + e.line + ')' : ''}</span>`
      ).join('<br>');
      compileStatus(lines || 'compile error', 'error');
    }
  } else {
    if (feedback !== false) {
      const ci = c.collectInputs({ dry: true });
      const n = ci.ok ? ci.inputs.length : 0;
      compileStatus(`<span class="pe-ok">✓ ${esc(c.meta.title)} — ${c.meta.overlay ? 'overlay' : 'pane'}${n ? ', ' + n + ' inputs' : ''}</span>`, 'ok');
    }
  }
  return c;
}

// lazy require of the core compile (module-level import would be fine too —
// kept as a function to survive future refactor churn)
import { compile as _compile } from '../../../core/pine/compile.js';
function require_compile() { return { compile: _compile }; }

/* ============================ build UI ============================ */

function buildPanel() {
  if (built) return;
  built = true;
  const panel = U.el('div', 'hidden');
  panel.id = 'pine-editor';
  panel.innerHTML = `
    <div class="pe-resize" title="Drag to resize"></div>
    <div class="pe-head">
      <span class="pe-logo">{ }</span>
      <span class="pe-title">Pine Editor</span>
      <div class="pe-sep"></div>
      <div class="pe-scripts-wrap">
        <select id="pe-script-sel" title="Saved scripts"></select>
      </div>
      <button class="pe-btn" id="pe-new" title="New script">${icon('plus')}</button>
      <button class="pe-btn" id="pe-gallery" title="Sample gallery">${icon('toolbox')}</button>
      <button class="pe-btn" id="pe-rename" title="Rename script">${icon('gear')}</button>
      <button class="pe-btn" id="pe-save" title="Save (Ctrl+S)">${icon('doc')}</button>
      <button class="pe-btn" id="pe-import" title="Import .pine file">${icon('locate')}</button>
      <button class="pe-btn" id="pe-export" title="Export .pine file">${icon('gotolive')}</button>
      <button class="pe-btn" id="pe-versions" title="Version history and diff">${icon('sync')}<span class="pe-vbadge" id="pe-vbadge"></span></button>
      <button class="pe-btn pe-danger" id="pe-del" title="Delete script">${icon('trash')}</button>
      <span class="pe-flex"></span>
      <button class="pe-btn pe-primary" id="pe-add" title="Add to chart (Ctrl+Enter)">Add to chart</button>
      <button class="pe-btn" id="pe-close" title="Close panel">${icon('x')}</button>
    </div>
    <div class="pe-body">
      <div class="pe-gutter" id="pe-gutter"></div>
      <div class="pe-code">
        <pre class="pe-hl" id="pe-hl" aria-hidden="true"></pre>
        <textarea class="pe-ta" id="pe-ta" spellcheck="false" autocomplete="off" autocapitalize="off"></textarea>
      </div>
    </div>
    <!-- ROUND330 (P6-04): a light profiler strip. Collapsed by default: it is a
         diagnostic, not something to read while writing code. -->
    <div class="pe-prof" id="pe-prof">
      <button class="pe-prof-toggle" id="pe-prof-toggle" type="button">
        <span class="pe-prof-ico">▸</span><span>Profiler</span>
        <span class="pe-prof-sum" id="pe-prof-sum"></span>
      </button>
      <div class="pe-prof-body hidden" id="pe-prof-body"></div>
    </div>
    <div class="pe-status" id="pe-status">Ready — pick a script, edit, then “Add to chart”.</div>
    <!-- ROUND328 (P6-02): the signature hint for the call the caret is inside. -->
    <div class="pe-sig hidden" id="pe-sig"></div>`;
  const app = document.getElementById('app');
  app.insertBefore(panel, document.getElementById('bottom-toolbar'));

  els = {
    panel,
    gutter: panel.querySelector('#pe-gutter'),
    hl: panel.querySelector('#pe-hl'),
    ta: panel.querySelector('#pe-ta'),
    status: panel.querySelector('#pe-status'),
    sig: panel.querySelector('#pe-sig'),
    prof: panel.querySelector('#pe-prof'),
    profSum: panel.querySelector('#pe-prof-sum'),
    profBody: panel.querySelector('#pe-prof-body'),
    profToggle: panel.querySelector('#pe-prof-toggle'),
    sel: panel.querySelector('#pe-script-sel'),
  };
  PineComplete.attach(els.ta);

  // ---- panel events
  panel.querySelector('#pe-close').addEventListener('click', () => PineEditor.close());
  panel.querySelector('#pe-new').addEventListener('click', async () => {
    const name = await U.promptDialog('Script name:', PineScriptsStore.uniqueName('My script'));
    if (name == null) return;
    const rec = PineScriptsStore.create(name.trim(), '//@version=6\nindicator("' + (name.trim() || 'My script') + '", overlay=true)\n\nplot(close)\n');
    refreshSel(rec.id);
    loadScript(rec.id);
  });
  /* ROUND331 (P6-05): the sample gallery. */
  const galBtn = panel.querySelector('#pe-gallery');
  if (galBtn) galBtn.addEventListener('click', () => openGallery());
  panel.querySelector('#pe-rename').addEventListener('click', async () => {
    if (!current) return;
    const name = await U.promptDialog('Rename script:', current.name);
    if (name == null || !name.trim()) return;
    PineScriptsStore.save(current.id, { name: name.trim() });
    current = PineScriptsStore.get(current.id);
    refreshSel(current.id);
    runCompile();
  });
  panel.querySelector('#pe-save').addEventListener('click', () => saveScript(true));
  panel.querySelector('#pe-del').addEventListener('click', () => {
    if (!current) return;
    if (!confirm('Delete "' + current.name + '"? Instances on charts keep working but can no longer be edited.')) return;
    PineScriptsStore.remove(current.id);
    /* ROUND329: a deleted script must not leave its history behind forever */
    try { PineVersions.remove(current.id, U); } catch (e) {}
    current = null;
    refreshSel(null);
    const first = PineScriptsStore.all()[0];
    if (first) loadScript(first.id); else { els.ta.value = ''; syncEditor(); compileStatus('No scripts — press + to create one.', ''); }
  });
  panel.querySelector('#pe-import').addEventListener('click', () => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = '.pine,.txt';
    inp.addEventListener('change', async () => {
      const f = inp.files && inp.files[0];
      if (!f) return;
      try {
        const text = await f.text();
        const base = f.name.replace(/\.(pine|txt)$/i, '') || 'Imported script';
        const rec = PineScriptsStore.create(PineScriptsStore.uniqueName(base), text);
        refreshSel(rec.id);
        loadScript(rec.id);
        U.toast && U.toast('Imported ' + base, 'ok');
      } catch (e) { U.toast && U.toast('Import failed', 'error'); }
    });
    inp.click();
  });
  panel.querySelector('#pe-export').addEventListener('click', () => {
    if (!current) return;
    const fname = current.name.replace(/[^\w\- ]+/g, '_') + '.pine';
    if (window.electronAPI && window.electronAPI.saveTextFile) {
      window.electronAPI.saveTextFile(els.ta.value, fname);
    } else {
      const blob = new Blob([els.ta.value], { type: 'text/plain' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = fname;
      a.click();
    }
  });
  panel.querySelector('#pe-add').addEventListener('click', () => addToChart());
  /* ROUND329 (P6-03): version history. The dialog lists the snapshots of the CURRENT
     script and diffs a chosen one against what is in the editor now. */
  panel.querySelector('#pe-versions').addEventListener('click', () => openVersions());
  /* ROUND330 (P6-04): the profiler expands on demand and samples on a timer while
     open — a timer that runs always would time the app, not the user's question. */
  panel.querySelector('#pe-prof-toggle').addEventListener('click', () => {
    const body = els.profBody;
    const open = body.classList.contains('hidden');
    body.classList.toggle('hidden', !open);
    const ico = els.profToggle.querySelector('.pe-prof-ico');
    if (ico) ico.textContent = open ? '▾' : '▸';
    /* paint AFTER the toggle: `paintProfile` returns early while the body is hidden,
       so sampling-then-painting in the old order left the list empty until the next
       timer tick — the panel showed "no rows" for a second on every open. */
    if (open) { paintProfile(); startProfileTimer(); } else stopProfileTimer();
  });
  els.sel.addEventListener('change', () => {
    saveScript(false);
    loadScript(els.sel.value);
  });

  // ---- editor events
  els.ta.addEventListener('input', () => {
    dirty = true;
    syncEditor();
    scheduleAutosave();
    /* ROUND328 (P6-01): completion follows typing. It only OPENS when the caret is
       in a completing position (after a dot, or inside an identifier long enough to
       be worth filtering), so ordinary prose typing does not flash a popup. */
    const ctx = contextAt(els.ta.value, els.ta.selectionStart);
    const worthIt = ctx.kind === 'ns' || (ctx.kind === 'bare' && ctx.prefix.length >= 2);
    if (worthIt) PineComplete.open(els.ta, { index: symbolIndex(), liveNs: liveNsFns() });
    else PineComplete.close();
    paintSignature();
  });
  els.ta.addEventListener('scroll', () => {
    els.hl.scrollTop = els.ta.scrollTop;
    els.hl.scrollLeft = els.ta.scrollLeft;
    els.gutter.scrollTop = els.ta.scrollTop;
    PineComplete.close();   /* a popup pinned to the old caret would float away */
  });
  els.ta.addEventListener('keydown', (e) => {
    e.stopPropagation(); // the app's global shortcuts must not fire inside the editor
    /* ROUND328: the popup owns the navigation keys while it is open — otherwise
       ArrowUp/Down move the caret behind the list and Tab indents instead of
       accepting. */
    if (PineComplete.isOpen()) {
      if (e.key === 'ArrowDown') { e.preventDefault(); PineComplete.move(1); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); PineComplete.move(-1); return; }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        PineComplete.accept();
        paintSignature();
        return;
      }
      if (e.key === 'Escape') { e.preventDefault(); PineComplete.close(); return; }
    }
    /* Ctrl+Space: the manual trigger, for when the user closed the popup or wants
       the list without having typed a prefix */
    if (e.ctrlKey && e.code === 'Space') {
      e.preventDefault();
      PineComplete.open(els.ta, { index: symbolIndex(), liveNs: liveNsFns() });
      return;
    }
    if (e.ctrlKey && !e.shiftKey && !e.altKey && e.code === 'KeyS') { e.preventDefault(); saveScript(true); return; }
    if (e.ctrlKey && !e.shiftKey && !e.altKey && e.code === 'Enter') { e.preventDefault(); addToChart(); return; }
    if (e.key === 'Tab') {
      e.preventDefault();
      insertAtCursor('    ');
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      autoIndentEnter();
      return;
    }
  });
  els.ta.addEventListener('keyup', (e) => {
    syncGutter();
    /* the caret can move without an input event (arrows, Home/End, clicks) */
    if (!PineComplete.isOpen()) paintSignature();
    else if (e.key && /^(Arrow|Home|End|Page)/.test(e.key)) {
      PineComplete.open(els.ta, { index: symbolIndex(), liveNs: liveNsFns() });
    }
  });
  els.ta.addEventListener('click', () => paintSignature());
  els.ta.addEventListener('blur', () => setTimeout(() => PineComplete.close(), 120));
  els.ta.addEventListener('focus', () => { try { Manager.setActive && null; } catch (er) {} });

  // ---- resize handle
  const grip = panel.querySelector('.pe-resize');
  grip.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = panel.offsetHeight;
    const move = (ev) => {
      const h = U.clamp(startH + (startY - ev.clientY), 120, Math.round(window.innerHeight * 0.7));
      panel.style.height = h + 'px';
      U.lsSet(HEIGHT_KEY, h);
    };
    const up = () => {
      document.removeEventListener('mousemove', move, true);
      document.removeEventListener('mouseup', up, true);
    };
    document.addEventListener('mousemove', move, true);
    document.addEventListener('mouseup', up, true);
  });

  // restore persisted height
  const h = U.lsGet(HEIGHT_KEY, 260);
  panel.style.height = U.clamp(h, 120, Math.round(window.innerHeight * 0.7)) + 'px';
}

let _autosaveTimer = null;
function scheduleAutosave() {
  clearTimeout(_autosaveTimer);
  _autosaveTimer = setTimeout(() => saveScript(false), 900);
}

function insertAtCursor(text) {
  const ta = els.ta;
  const s = ta.selectionStart, e = ta.selectionEnd;
  ta.value = ta.value.slice(0, s) + text + ta.value.slice(e);
  ta.selectionStart = ta.selectionEnd = s + text.length;
  syncEditor();
  dirty = true;
  scheduleAutosave();
}

/** Pine-style Enter: copy the previous line's indent; +4 after => / block openers */
function autoIndentEnter() {
  const ta = els.ta;
  const pos = ta.selectionStart;
  const before = ta.value.slice(0, pos);
  const lineStart = before.lastIndexOf('\n') + 1;
  const curLine = before.slice(lineStart);
  const indent = (curLine.match(/^ */) || [''])[0];
  const opensBlock = /(=>|^\s*(if|else|for|while|switch)\b.*)$/.test(curLine.trimEnd()) && !/^\s*else\b.*=>/.test('');
  const extra = (curLine.trimEnd().endsWith('=>') || /^(if|else|for|while|switch)\b/.test(curLine.trim())) ? '    ' : '';
  insertAtCursor('\n' + indent + extra);
}

function syncEditor() {
  const ta = els.ta;
  const text = ta.value;
  const lines = text.split('\n');
  let html = '';
  for (const l of lines) html += highlightLine(l) + '\n';
  els.hl.innerHTML = html;
  syncGutter();
}

function syncGutter() {
  const count = els.ta.value.split('\n').length;
  let html = '';
  for (let i = 1; i <= Math.max(count, 12); i++) html += i + '\n';
  els.gutter.textContent = html;
  els.gutter.scrollTop = els.ta.scrollTop;
}

/* ===================== ROUND328: completion + signature =====================
   The static index is the generated JSON (checked in, no build at runtime); the
   live interpreter's namespaces are merged on top so a builtin added after the
   file was generated is still completed. */
let _staticIndex = null;
function symbolIndex() {
  if (_staticIndex) return _staticIndex;
  try { _staticIndex = SYMBOL_JSON; } catch (e) { _staticIndex = { namespaces: {}, bare: [] }; }
  return _staticIndex;
}

/** The running interpreter's namespace objects, or null when none is loaded yet
 *  (the editor still works from the static index).
 *
 *  ROUND328: reached through `PineUI.debug(pane)`, which already exposes `rt` for
 *  diagnostics — the same door the drawing tests use. A second accessor would be
 *  another thing to keep in sync with the runtime map. */
function liveNsFns() {
  try {
    const pane = App.activePane || App.panes[0];
    if (!pane || !PineUI.debug) return null;
    const states = PineUI.debug(pane) || [];
    for (const st of states) {
      if (st && st.rt && st.rt.nsFns) return st.rt.nsFns;
    }
    return null;
  } catch (e) { return null; }
}

/* ===================== ROUND329: version history + diff =====================
   One dialog: the list of snapshots on the left, a line diff of the chosen one
   against the CURRENT editor text on the right. "What changed since" is the only
   question this feature has to answer. */

/** The count badge on the history button — cheap proof there IS a history. */
function refreshVersionBadge() {
  const b = document.getElementById('pe-vbadge');
  if (!b) return;
  const n = current ? PineVersions.list(current.id, U).length : 0;
  b.textContent = n ? String(n) : '';
  b.classList.toggle('on', n > 0);
}

function fmtVerTime(at) {
  try {
    const d = new Date(Number(at) || 0);
    const p = (n) => String(n).padStart(2, '0');
    return p(d.getMonth() + 1) + '/' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  } catch (e) { return '—'; }
}

function openVersions() {
  if (!current) { compileStatus('No script selected.', 'error'); return; }
  const scriptId = current.id;
  const versions = PineVersions.list(scriptId, U);

  const back = U.el('div', 'pev-backdrop', document.body);
  const dlg = U.el('div', 'pev-dlg', back);
  const head = U.el('div', 'pev-head', dlg);
  U.el('span', 'pev-title', head).textContent = 'Version history — ' + current.name;
  const x = U.el('button', 'pev-x', head);
  x.type = 'button'; x.textContent = '×'; x.title = 'Close (Esc)';
  const close = () => { try { back.remove(); } catch (e) {} };
  x.addEventListener('click', close);

  const body = U.el('div', 'pev-body', dlg);
  const listCol = U.el('div', 'pev-list', body);
  const diffCol = U.el('div', 'pev-diff', body);

  if (!versions.length) {
    const none = U.el('div', 'pev-none', listCol);
    none.textContent = 'No earlier versions yet. Each save keeps the previous text (up to '
      + PineVersions.MAX_VERSIONS + ').';
  }

  const showDiff = (ver, cmpSource, cmpLabel) => {
    U.clear(diffCol);
    const ops = PineVersions.diff(ver.source, cmpSource);
    const st = PineVersions.diffStats(ops);
    const bar = U.el('div', 'pev-bar', diffCol);
    const t = U.el('span', '', bar);
    t.textContent = fmtVerTime(ver.at) + '  →  ' + cmpLabel;
    const add = U.el('span', 'pev-add', bar); add.textContent = '+' + st.add;
    const del = U.el('span', 'pev-del', bar); del.textContent = '−' + st.del;
    const restore = U.el('button', 'mini-btn', bar);
    restore.type = 'button';
    restore.textContent = 'Restore this version';
    restore.title = 'Put this text into the editor (you can review it before saving)';
    restore.addEventListener('click', () => {
      /* restore into the EDITOR, not straight to disk: the user must see what they
         are about to go back to, and a restore that silently overwrites the current
         text would be a second way to lose work */
      PineVersions.push(scriptId, els.ta.value, { name: current.name }, U);
      els.ta.value = ver.source;
      dirty = true;
      syncEditor();
      scheduleAutosave();
      close();
      U.toast && U.toast('Version restored into the editor', 'ok');
    });

    const rows = U.el('div', 'pev-rows', diffCol);
    const shown = PineVersions.collapse(ops, 3);
    for (const op of shown) {
      if (op.t === 'gap') {
        const g = U.el('div', 'pev-row pev-gap', rows);
        g.textContent = '⋯ ' + op.n + ' unchanged line' + (op.n === 1 ? '' : 's');
        continue;
      }
      const r = U.el('div', 'pev-row pev-' + op.t, rows);
      const na = U.el('span', 'pev-n', r); na.textContent = op.a == null ? '' : String(op.a);
      const nb = U.el('span', 'pev-n', r); nb.textContent = op.b == null ? '' : String(op.b);
      const sign = U.el('span', 'pev-sign', r);
      sign.textContent = op.t === 'add' ? '+' : (op.t === 'del' ? '−' : ' ');
      const tx = U.el('span', 'pev-text', r);
      tx.textContent = op.text;
    }
  };

  versions.forEach((ver, i) => {
    const row = U.el('button', 'pev-item', listCol);
    row.type = 'button';
    const t = U.el('span', 'pev-itime', row);
    t.textContent = fmtVerTime(ver.at);
    const l = U.el('span', 'pev-ilines', row);
    l.textContent = ver.lines + ' lines';
    row.addEventListener('click', () => {
      for (const r of listCol.querySelectorAll('.pev-item.on')) r.classList.remove('on');
      row.classList.add('on');
      showDiff(ver, els.ta.value, 'current');
    });
    if (i === 0) {
      row.classList.add('on');
      showDiff(ver, els.ta.value, 'current');
    }
  });

  const onKey = (ev) => { if (ev.key === 'Escape') { ev.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  back.addEventListener('mousedown', (ev) => { if (ev.target === back) close(); });
  const obs = new MutationObserver(() => {
    if (!document.body.contains(back)) { document.removeEventListener('keydown', onKey, true); obs.disconnect(); }
  });
  obs.observe(document.body, { childList: true });
  return back;
}

/* ===================== ROUND331: the sample gallery =====================
   A grouped picker. Opening a sample creates a COPY in the user's script list, not a
   shared record: editing a gallery item must never rewrite the sample everyone else
   starts from, and the gallery is meant to be a starting point, not a library. */
function openGallery() {
  const back = U.el('div', 'peg-backdrop', document.body);
  const dlg = U.el('div', 'peg-dlg', back);
  const head = U.el('div', 'peg-head', dlg);
  U.el('span', 'peg-title', head).textContent = 'Sample gallery';
  U.el('span', 'peg-hint', head).textContent = 'Pick a starting point — it opens as a copy you own.';
  const x = U.el('button', 'peg-x', head);
  x.type = 'button'; x.textContent = '×'; x.title = 'Close (Esc)';
  const close = () => { try { back.remove(); } catch (e) {} };
  x.addEventListener('click', close);

  const body = U.el('div', 'peg-body', dlg);
  const nav = U.el('div', 'peg-nav', body);
  const list = U.el('div', 'peg-list', body);

  const paint = (group) => {
    U.clear(list);
    for (const s of PineGallery.ofGroup(group)) {
      const card = U.el('div', 'peg-card', list);
      const t = U.el('div', 'peg-card-t', card);
      t.textContent = s.name;
      const idea = U.el('div', 'peg-card-i', card);
      idea.textContent = s.idea;
      const use = U.el('button', 'mini-btn peg-use', card);
      use.type = 'button';
      use.textContent = 'Open';
      use.addEventListener('click', () => {
        const rec = PineScriptsStore.create(PineScriptsStore.uniqueName(s.name), s.source);
        refreshSel(rec.id);
        loadScript(rec.id);
        close();
        compileStatus(`<span class="pe-ok">Opened "${esc(s.name)}" as a copy you own</span>`, 'ok');
      });
    }
  };

  const counts = PineGallery.counts();
  PineGallery.GROUPS.forEach((g, i) => {
    const b = U.el('button', 'peg-tab' + (i === 0 ? ' on' : ''), nav);
    b.type = 'button';
    b.textContent = g + ' (' + (counts[g] || 0) + ')';
    b.addEventListener('click', () => {
      for (const o of nav.querySelectorAll('.peg-tab')) o.classList.remove('on');
      b.classList.add('on');
      paint(g);
    });
  });
  paint(PineGallery.GROUPS[0]);

  const onKey = (ev) => { if (ev.key === 'Escape') { ev.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  back.addEventListener('mousedown', (ev) => { if (ev.target === back) close(); });
  const obs = new MutationObserver(() => {
    if (!document.body.contains(back)) { document.removeEventListener('keydown', onKey, true); obs.disconnect(); }
  });
  obs.observe(document.body, { childList: true });
  return back;
}

/* ===================== ROUND330: the light profiler =====================
   Samples every Pine instance on the pane from `PineUI.debug`, which already exposes
   `lastRunMs`/`lastRunBars`. The DERIVED numbers (rate, slow flag, ranking) live in
   pine-profile.js; this only reads and paints.

   WHY IT ONLY SAMPLES NEW PASSES: `lastRunMs` is a single value that does not change
   between passes, so a 1s timer would push the SAME sample twenty times a second and
   the ring would be full of one number — a median of duplicates is not a median. */
const _profStates = new Map();   // instKey -> raw state
const _profSeen = new Map();     // instKey -> 'ms|bars' of the last recorded pass
let _profTimer = null;

function profileKey(st, i) {
  const inst = st && st.rt && st.rt.meta ? (st.rt.meta.title || '') : '';
  return String(inst || ('inst' + i));
}

/** Read the instances once and record any NEW pass. Returns the view rows. */
function sampleProfile() {
  const pane = App.activePane || App.panes[0];
  const rows = [];
  if (!pane) return rows;
  let states = [];
  try { states = (PineUI.debug && PineUI.debug(pane)) || []; } catch (e) { states = []; }
  states.forEach((st, i) => {
    if (!st) return;
    const key = profileKey(st, i) + '#' + i;
    const ms = st.lastRunMs;
    /* ROUND330: `debug()` exposes the RUN time and the TOTAL bar count (`bars`), not
       `lastRunBars` — reading a field the API does not publish silently produced
       zero rows in the panel. Use what the door actually provides, and fall back to
       the pane's own count when the runtime has not reported one. */
    const bars = st.lastRunBars || st.bars || 0;
    if (ms == null || ms < 0 || !bars) return;
    const sig = ms + '|' + bars;
    if (_profSeen.get(key) !== sig) {
      _profSeen.set(key, sig);
      _profStates.set(key, Profile.record(_profStates.get(key) || Profile.init(), ms, bars, st.lastRunAt || Date.now()));
    }
    const v = Profile.view(_profStates.get(key));
    rows.push(Object.assign({ name: key.replace(/#\d+$/, ''), key }, v));
  });
  return rows;
}

function paintProfile() {
  if (!els.prof || !els.profBody) return;
  const rows = Profile.rank(sampleProfile());
  /* the summary line is visible while collapsed: the ONE number that matters */
  const worst = rows.find((r) => r.slow) || rows[0];
  if (els.profSum) {
    els.profSum.textContent = !rows.length ? 'no runs yet'
      : (worst.slow ? 'SLOW · ' + worst.note : worst.note) + (rows.length > 1 ? '  (+' + (rows.length - 1) + ')' : '');
    els.profSum.classList.toggle('slow', !!rows.some((r) => r.slow));
  }
  if (els.profBody.classList.contains('hidden')) return;
  U.clear(els.profBody);
  if (!rows.length) {
    const e = U.el('div', 'pe-prof-none', els.profBody);
    e.textContent = 'No Pine script has run on this chart yet.';
    return;
  }
  const head = U.el('div', 'pe-prof-row pe-prof-h', els.profBody);
  for (const h of ['Script', 'Last', 'Bars', 'Throughput', 'Median', 'Runs']) {
    U.el('span', '', head).textContent = h;
  }
  for (const r of rows) {
    const row = U.el('div', 'pe-prof-row' + (r.slow ? ' pe-prof-slow' : ''), els.profBody);
    row.dataset.pk = r.key;
    U.el('span', 'pe-prof-name', row).textContent = r.name;
    U.el('span', '', row).textContent = r.last == null ? '—' : (r.last + ' ms');
    U.el('span', '', row).textContent = String(r.lastBars || 0);
    U.el('span', '', row).textContent = r.barsPerSec ? (r.barsPerSec >= 1000
      ? (Math.round(r.barsPerSec / 100) / 10) + 'k/s' : r.barsPerSec + '/s') : '—';
    U.el('span', '', row).textContent = r.median + ' ms';
    U.el('span', '', row).textContent = String(r.runs);
  }
}

function startProfileTimer() {
  stopProfileTimer();
  _profTimer = setInterval(() => { try { paintProfile(); } catch (e) {} }, 1000);
}

function stopProfileTimer() {
  if (_profTimer) clearInterval(_profTimer);
  _profTimer = null;
}

/** Paint (or hide) the signature line for the call the caret is inside. */
function paintSignature() {
  const el = els.sig;
  if (!el) return;
  const sig = PineComplete.signatureAt(symbolIndex(), els.ta.value, els.ta.selectionStart);
  if (!sig || (!sig.params.length && !sig.ns)) { el.classList.add('hidden'); el.textContent = ''; return; }
  el.classList.remove('hidden');
  el.innerHTML = '';
  const nm = U.el('span', 'pe-sig-name', el);
  nm.textContent = (sig.ns ? sig.ns + '.' : '') + sig.name + '(';
  sig.params.forEach((p, i) => {
    if (i) U.el('span', 'pe-sig-comma', el).textContent = ', ';
    const s = U.el('span', 'pe-sig-param' + (i === sig.index ? ' on' : ''), el);
    s.textContent = p;
  });
  U.el('span', 'pe-sig-close', el).textContent = ')';
}

function refreshSel(selectedId) {
  U.clear(els.sel);
  for (const s of PineScriptsStore.all()) {
    const o = U.el('option', '', els.sel);
    o.value = s.id;
    o.textContent = s.name;
  }
  if (selectedId) els.sel.value = selectedId;
}

function loadScript(id) {
  saveScript(false);
  const rec = PineScriptsStore.get(id);
  if (!rec) return;
  current = rec;
  els.ta.value = rec.source;
  dirty = false;
  U.lsSet(LAST_KEY, id);
  syncEditor();
  els.hl.scrollTop = 0; els.ta.scrollTop = 0;
  runCompile();
  refreshVersionBadge();
}

function saveScript(explicit) {
  if (!current) return;
  if (!dirty && !explicit) return;
  /* ROUND329 (P6-03): snapshot the PREVIOUS source before overwriting it. Recording
     the new text instead would mean the version list never contains the state the
     user just left — and that state is exactly what they come back for after a bad
     edit. The push itself de-dupes, so an autosave with no change stores nothing. */
  try {
    const prev = current.source != null ? current.source : '';
    if (prev !== els.ta.value) PineVersions.push(current.id, prev, { name: current.name }, U);
  } catch (e) { Log.debug('pine', 'version snapshot failed', e) }
  PineScriptsStore.save(current.id, { source: els.ta.value });
  current = PineScriptsStore.get(current.id);
  dirty = false;
  runCompile();
  // live-refresh instances that use this script
  for (const pane of App.panes) {
    const mine = (pane.pineScripts || []).filter((i) => i.scriptId === current.id);
    for (const inst of mine) PineUI.recomputePine(pane);
  }
  refreshVersionBadge();
}

/* ============================ add to chart ============================ */

function addToChart() {
  if (!current) { compileStatus('No script selected — create one with + first.', 'error'); return; }
  saveScript(true);
  const c = runCompile(false);
  if (!c.ok) {
    const first = c.errors[0];
    compileStatus(`<span class="pe-err">${esc(first.code)}: ${esc(first.message)}${first.line ? ' (line ' + first.line + ')' : ''}</span>`, 'error');
    return;
  }
  const pane = App.activePane || App.panes[0];
  if (!pane) { compileStatus('No chart available.', 'error'); return; }
  PineUI.add(pane, current.id, {});
  const title = c.meta.title;
  compileStatus(`<span class="pe-ok">✓ "${esc(title)}" added to the ${esc(pane.symbol)} chart</span>`, 'ok');
  try { Log && Log.info('pine', 'script added to chart', { script: current.name, pane: pane.symbol, tf: pane.tf }); } catch (e) {}
}

/* ============================ open / close ============================ */

PineEditor.open = function () {
  buildPanel();
  els.panel.classList.remove('hidden');
  U.lsSet(OPEN_KEY, true);
  if (!els.ta.value) {
    const last = U.lsGet(LAST_KEY, null);
    const first = (last && PineScriptsStore.get(last)) || PineScriptsStore.all()[0];
    if (first) { refreshSel(first.id); loadScript(first.id); }
    else refreshSel(null);
  }
  setTimeout(() => els.ta.focus(), 40);
};

PineEditor.close = function () {
  if (!built) return;
  saveScript(false);
  els.panel.classList.add('hidden');
  U.lsSet(OPEN_KEY, false);
};

PineEditor.toggle = function () {
  if (built && !els.panel.classList.contains('hidden')) PineEditor.close();
  else PineEditor.open();
};

/* ROUND84 (My scripts in the Indicators dialog): open the editor directly on
   one stored script — the dialog's "edit code" action lands here. */
PineEditor.openScript = function (id) {
  buildPanel();
  els.panel.classList.remove('hidden');
  U.lsSet(OPEN_KEY, true);
  const rec = PineScriptsStore.get(id);
  if (rec) {
    refreshSel(rec.id);
    loadScript(rec.id);
  }
  setTimeout(() => els.ta.focus(), 40);
};

PineEditor.init = function () {
  buildPanel();
  refreshSel(null);
  // NOTE: the #pine-btn top-bar wiring lives in chart/toolbar.js (single
  // owner — double wiring here would toggle the panel twice per click).
  if (U.lsGet(OPEN_KEY, false)) PineEditor.open();
};

PineEditor.highlightLine = highlightLine; // tests

/* ROUND329 (P6-03): introspection for the version-history gate — the CURRENT script
   record (so the e2e can ask which id it is saving against) and the dialog opener. */
PineEditor.currentScript = function () {
  return current ? { id: current.id, name: current.name } : null;
};
PineEditor.openVersions = function () { try { return openVersions(); } catch (e) { return null; } };
PineEditor.versionCount = function () {
  if (!current) return 0;
  try { return PineVersions.list(current.id, U).length; } catch (e) { return 0; }
};
/* ROUND330 (P6-04): the profiler's read/paint entry points, for the panel toggle and
   for the E2E (which drives a real run and then reads the row). */
PineEditor.profile = function () {
  try { paintProfile(); return sampleProfile(); } catch (e) { return []; }
};
PineEditor.openGallery = function () { try { return openGallery(); } catch (e) { return null; } };
PineEditor.profileSummary = function () {
  try { paintProfile(); } catch (e) {}
  return els && els.profSum ? els.profSum.textContent : '';
};
export { PineEditor };
