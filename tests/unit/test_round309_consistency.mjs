/**
 * test_round309_consistency.mjs — panel/ dialog consistency (roadmap P0-05).
 *
 * Two behaviours used to differ per panel, which is what "inconsistent" means to
 * a user even when each one is individually correct:
 *
 *   1. EMPTY STATES. Five panels each invented a class for "there is nothing
 *      here" (.alert-empty, .obj-empty, .news-empty, .tst-empty, …) and THREE of
 *      those classes had no CSS at all, so the same situation rendered as
 *      unstyled text in some tabs and a centred block in others. datawindow and
 *      timesales had no empty state at all — a blank box reads as "broken".
 *
 *   2. TAB IN DIALOGS. Only the Pine editor trapped Tab (in its textarea). Every
 *      other dialog let Tab walk out of the modal into the toolbar behind it,
 *      which then stole the next keystroke.
 *
 * Both now have one implementation. This suite pins that the panels USE it and
 * that the shared pieces behave, because "implemented but not adopted" is the
 * failure mode that looks finished.
 *
 * Run: node tests/unit/test_round309_consistency.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ok ' + label); }
  else { fail++; console.log('  FAIL: ' + label + (extra === undefined ? '' : ' — ' + extra)); }
};

/* ---------- A. the shared module exists and is complete ---------- */
{
  const es = read('src/renderer/js/ui/empty-state.js');
  ok(/const EmptyState = \{/.test(es), 'the shared empty-state module exists');
  ok(/render\(box, opts\)/.test(es), 'it exposes render()');
  ok(/showing\(box\)/.test(es), 'it exposes showing() so a caller can avoid re-rendering');
  ok(/const COPY = \{/.test(es), 'the copy for every tab lives in one place');

  /* every tab in the right-panel rail must have copy or it will fall back to the
     generic title — and a generic title in a specific panel is the thing this
     task removes */
  const html = read('src/renderer/index.html');
  const tabs = [...html.matchAll(/class="rt-btn"\s+data-tab="([^"]+)"/g)].map((m) => m[1]);
  ok(tabs.length === 10, 'the rail has 10 tabs', String(tabs.length));
  const missing = tabs.filter((t) => !new RegExp('^\\s*' + t + ':', 'm').test(es));
  ok(missing.length === 0, 'every tab has its own copy (no generic fallback)', missing.join(','));

  /* the copy must be actionable: a title alone leaves the user stuck. Entries
     are single-line objects today; the matcher tolerates the `compact: true`
     variant (no trailing comma assumptions). */
  const copyBlock = /const COPY = \{([\s\S]*?)\n\};/.exec(es)[1];
  const entries = [...copyBlock.matchAll(/^\s*([a-z]+):\s*\{([^}]+)\}/gm)];
  ok(entries.length === tabs.length, 'one COPY entry per tab', `${entries.length} vs ${tabs.length}`);
  /* `matchAll` yields [full, key, body]; the destructure must take index 2 for
     the body (index 1 is the key, which has no `hint:` in it). */
  const noHint = entries.filter((m) => !/hint:/.test(m[2])).map((m) => m[1]);
  ok(noHint.length === 0, 'every entry carries a hint (the next step)', noHint.join(','));
  const noTitle = entries.filter((m) => !/title:/.test(m[2])).map((m) => m[1]);
  ok(noTitle.length === 0, 'every entry carries a title', noTitle.join(','));
}

/* ---------- B. the panels actually USE it ---------- */
{
  const users = {
    'src/renderer/js/panels/alerts.js': 'COPY.alerts',
    'src/renderer/js/panels/objects.js': 'COPY.objects',
    'src/renderer/js/panels/news.js': 'COPY.news',
    'src/renderer/js/panels/timesales.js': 'COPY.timesales',
    'src/renderer/js/panels/datawindow.js': 'COPY.datawindow',
  };
  for (const [file, token] of Object.entries(users)) {
    const s = read(file);
    ok(/import \{ EmptyState, COPY \} from '\.\.\/ui\/empty-state\.js';/.test(s),
      `${path.basename(file)} imports the shared module`);
    ok(s.includes(token), `${path.basename(file)} uses its own copy entry`, token);
  }

  /* the old per-panel classes must be GONE from the panels — leaving them means
     two shapes exist and the swap was partial */
  const legacy = [
    ['src/renderer/js/panels/alerts.js', 'alert-empty'],
    ['src/renderer/js/panels/objects.js', 'obj-empty'],
    ['src/renderer/js/panels/news.js', 'news-empty'],
  ];
  for (const [file, cls] of legacy) {
    ok(!read(file).includes(cls), `${path.basename(file)} no longer uses .${cls}`);
  }

  /* datawindow and timesales had NO empty state before this round */
  ok(/COPY\.datawindow/.test(read('src/renderer/js/panels/datawindow.js')),
    'the data window now has an empty state (it had none)');
  ok(/COPY\.timesales/.test(read('src/renderer/js/panels/timesales.js')),
    'Time & Sales now has an empty state (it had none)');
}

/* ---------- C. one CSS shape ---------- */
{
  const css = read('src/renderer/css/app.css');
  ok(/\.rt-empty \{/.test(css), 'the shared empty state is styled');
  ok(/\.rt-empty-title/.test(css) && /\.rt-empty-hint/.test(css), 'title and hint are styled');
  ok(/\.rt-empty-act/.test(css), 'the action button is styled');
  ok(/\.rt-empty-compact/.test(css), 'the narrow-column variant exists');
  ok(/body\.theme-light \.rt-empty/.test(css), 'it has a light-theme rule');

  /* the three classes that had NO css must not be the only thing the panels use;
     they may still be styled for back-compat but must not be introduced anew */
  const unstyled = ['alert-empty', 'news-empty', 'tst-empty'];
  const stillUsed = unstyled.filter((c) => {
    const files = ['alerts', 'news', 'tester'].map((p) => read(`src/renderer/js/panels/${p}.js`));
    return files.some((s) => s.includes('class="' + c) || s.includes("'" + c + "'"));
  });
  ok(!stillUsed.includes('alert-empty') && !stillUsed.includes('news-empty'),
    'the two unstyled panel classes are not emitted by their panels any more',
    stillUsed.join(','));
}

/* ---------- D. Tab trapping ---------- */
{
  const util = read('src/renderer/js/core/util.js');
  ok(/trapTab: function \(root, onCycle\)/.test(util), 'U.trapTab exists');
  ok(/if \(e\.key !== 'Tab'\) return;/.test(util), 'it only handles Tab');
  ok(/!root\.contains\(active\)/.test(util), 'it pulls focus back when it escaped the dialog');
  ok(/e\.shiftKey && active === first/.test(util), 'Shift+Tab from the first control wraps to the last');
  ok(/!e\.shiftKey && active === last/.test(util), 'Tab from the last control wraps to the first');
  ok(/return \(\) => document\.removeEventListener\('keydown', handler, true\);/.test(util),
    'it returns a release function (no leaked listeners per dialog)');

  /* the dialogs must actually call it AND release it */
  const dialogs = [
    'src/renderer/js/chart/pine-ui/templates.js',
    'src/renderer/js/chart/indicators-ui.js',
    'src/renderer/js/ui/shortcuts.js',
  ];
  for (const f of dialogs) {
    const s = read(f);
    ok(/U\.trapTab\(/.test(s), `${path.basename(f)} traps Tab`);
    ok(/releaseTab\(\)/.test(s), `${path.basename(f)} releases the trap when it closes`);
  }

  /* the palette handles Tab itself (it moves the selection) — that is a
     different, deliberate behaviour and must stay */
  const cmd = read('src/renderer/js/ui/command.js');
  ok(/case 'Tab': e\.preventDefault\(\); move\(/.test(cmd),
    'the command palette keeps its own Tab-to-move-selection behaviour');
}

/* ---------- E. panel chrome is uniform ---------- */
{
  const html = read('src/renderer/index.html');
  /* every tab uses .rhead for its header; a tab with a bespoke header is the
     "heights and headers differ" complaint in the roadmap */
  const tabBodies = [...html.matchAll(/<div class="rtab[^"]*" id="tab-([a-z]+)">([\s\S]*?)(?=<div class="rtab|<div class="rp-split|<\/div>\s*<\/div>\s*<\/div>)/g)];
  ok(tabBodies.length >= 8, 'the rail tabs were located', String(tabBodies.length));
  const noHead = tabBodies.filter(([, , body]) => !/class="[^"]*\brhead\b/.test(body)).map(([, id]) => id);
  ok(noHead.length === 0, 'every tab uses the shared .rhead header', noHead.join(','));

  /* every tab has a close button — a panel a user cannot close is a trap */
  const noClose = tabBodies.filter(([, , body]) => !/rt-close/.test(body)).map(([, id]) => id);
  ok(noClose.length === 0, 'every tab has a close button', noClose.join(','));
}

console.log(`\nROUND309 consistency: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
