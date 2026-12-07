import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

/* Reproduce the CI checkout: git on Windows with core.autocrlf=true writes text
   files with CRLF. The tests read those files with regexes anchored on `^` and
   on `\n`, so a file that is LF here and CRLF there is a CI-only failure — which
   is exactly what happened to test_round355 in run 47879146962.

   This script converts the read targets to CRLF, runs the two suites, and
   restores the originals no matter what. It is a dev tool, not part of the gate. */
const targets = [
  '.github/workflows/ci.yml',
  'scripts/checks/e2e-gate.mjs',
  'docs/HANDOFF-CURRENT.md',
  'docs/ROADMAP-PANELS.md',
  'tests/archive/e2e/e2e_teardown.py',
  'tests/archive/e2e/e2e_round311_watchlist_rows.py',
  'tests/archive/e2e/e2e_round305_command_palette.py',
  'tests/archive/e2e/e2e_round307_shortcuts.py',
  'tests/archive/e2e/e2e_round306_chart_menu.py',
  'tests/archive/e2e/e2e_round312_datawindow.py',
  'tests/archive/e2e/e2e_round319_ladder.py',
  'tests/archive/e2e/e2e_round310_watchlists.py',
  'tests/archive/e2e/e2e_round313_chart_core.py',
  'tests/archive/e2e/e2e_round338_volume_profile.py',
  'src/renderer/js/panels/datawindow.js',
  'src/renderer/js/trade/ladder.js',
  'src/renderer/index.html',
  'src/renderer/css/panels.css',
];

const backup = new Map();
for (const f of targets) {
  if (!fs.existsSync(f)) continue;
  const buf = fs.readFileSync(f);
  backup.set(f, buf);
  const text = buf.toString('utf8');
  fs.writeFileSync(f, text.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n'));
}
console.log('converted', backup.size, 'file(s) to CRLF');

let failed = false;
for (const suite of ['tests/unit/test_round354_e2e_wait_discipline.mjs', 'tests/unit/test_round355_e2e_manifest.mjs', 'tests/unit/test_round355_datawindow_columns.mjs']) {
  try {
    const out = execFileSync(process.execPath, [suite], { encoding: 'utf8' });
    const line = out.trim().split('\n').filter((l) => /passed,/.test(l)).pop();
    console.log('  PASS ' + suite.split('/').pop() + '  ' + (line || '').trim());
  } catch (e) {
    failed = true;
    const out = ((e.stdout || '') + (e.stderr || ''));
    console.log('  FAIL ' + suite.split('/').pop());
    for (const l of out.split('\n').filter((l) => l.includes('FAIL'))) console.log('        ' + l.trim());
  }
}
for (const [f, buf] of backup) fs.writeFileSync(f, buf);
console.log('restored', backup.size, 'file(s)');
process.exit(failed ? 1 : 0);
