/**
 * test_round355_e2e_manifest.mjs — every suite on disk belongs to exactly one list.
 *
 * The E2E directory held 198 Python files. The gate ran 74 of them. The other
 * 124 included:
 *
 *   - 101 suites that WORK and that nothing executes. Written, passing (we
 *     verified them below), and invisible. This is the "runnable but never run"
 *     trap ROUND297 closed for the audit harnesses, at ten times the scale —
 *     coverage that exists on paper and never runs on a commit.
 *   - 27 files that cannot even start: they import `e2e_helper_round31/32`,
 *     which does not exist, or hard-code a path on the old development machine
 *     (`/home/z/my-project`). Those were silently part of `--all`.
 *   - 3 helpers, which are not suites at all.
 *
 * This gate makes the manifest EXHAUSTIVE. Every .py must be named in exactly
 * one of CURATED / PANEL_SUITES / HISTORICAL / UNDEAD / HELPERS. A new suite
 * that is dropped into the directory without being classified fails here, on
 * the commit that adds it, instead of joining the invisible pile.
 *
 * It also pins the two statements the docs make about the manifest, because a
 * doc that promises coverage the manifest does not have is worse than no doc.
 *
 * Run: node tests/unit/test_round355_e2e_manifest.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const GATE = path.join(ROOT, 'scripts', 'checks', 'e2e-gate.mjs');
const DIR = path.join(ROOT, 'tests', 'archive', 'e2e');
const ROADMAP = path.join(ROOT, 'docs', 'ROADMAP-PANELS.md');

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ok  ' + label); }
  else { fail++; console.log('  FAIL ' + label + (extra === undefined ? '' : ' - ' + JSON.stringify(extra))); }
};

const gateSrc = fs.readFileSync(GATE, 'utf8').replace(/\r\n/g, '\n');

/** Read one `const NAME = [ ... ];` list out of the gate. */
function list(name) {
  const re = new RegExp('const ' + name + ' = \\[([\\s\\S]*?)\\n\\];');
  const m = re.exec(gateSrc);
  if (!m) throw new Error('list not found in the gate: ' + name);
  return [...m[1].matchAll(/'([^']+\.py)'/g)].map((x) => x[1]);
}

const LISTS = {
  CURATED: list('CURATED'),
  PANEL_SUITES: list('PANEL_SUITES'),
  HISTORICAL: list('HISTORICAL'),
  STALE: list('STALE'),
  UNDEAD: list('UNDEAD'),
  HELPERS: list('HELPERS'),
};

const onDisk = fs.readdirSync(DIR).filter((f) => f.endsWith('.py')).sort();
/* PANEL_SUITES may name a file a later phase will write; after ROUND355 every
   phase is shipped, so nothing may be pending any more. */
const panelPresent = LISTS.PANEL_SUITES.filter((f) => fs.existsSync(path.join(DIR, f)));

console.log('[1] the manifest lists exist and are well-formed');
{
  ok(LISTS.CURATED.length >= 20, 'CURATED is populated (' + LISTS.CURATED.length + ')');
  ok(LISTS.PANEL_SUITES.length >= 40, 'PANEL_SUITES is populated (' + LISTS.PANEL_SUITES.length + ')');
  ok(LISTS.HISTORICAL.length >= 70, 'HISTORICAL is populated (' + LISTS.HISTORICAL.length + ')');
  /* ROUND359: STALE is now EMPTY — every entry was fixed and moved to HISTORICAL.
     The old floor ("at least 15") only ever asserted "somebody parked failures
     here", which is not a property of a healthy tree; an empty list is the goal,
     not a regression. What must still hold is that it exists and compiles, and
     that the survey's stale count agrees with it (checked below). */
  ok(Array.isArray(LISTS.STALE), 'STALE exists and is a list',
    LISTS.STALE.length ? LISTS.STALE.length : 'empty (all fixed)');
  ok(LISTS.UNDEAD.length >= 20, 'UNDEAD is populated (' + LISTS.UNDEAD.length + ')');
  ok(LISTS.HELPERS.length === 3, 'HELPERS names the three shared modules', LISTS.HELPERS);
  for (const [name, arr] of Object.entries(LISTS)) {
    const dup = arr.filter((f, i) => arr.indexOf(f) !== i);
    ok(dup.length === 0, name + ' has no duplicate entry', dup);
  }
}

console.log('[2] every file on disk is classified exactly once');
{
  const seen = new Map();          /* file -> list name */
  const clashes = [];
  for (const [name, arr] of Object.entries(LISTS)) {
    for (const f of arr) {
      if (seen.has(f)) clashes.push(f + ' (' + seen.get(f) + ' + ' + name + ')');
      else seen.set(f, name);
    }
  }
  ok(clashes.length === 0, 'no file is named by two lists', clashes);

  const unclassified = onDisk.filter((f) => !seen.has(f));
  ok(unclassified.length === 0,
    'every .py in tests/archive/e2e is classified (' + onDisk.length + ' files)', unclassified);

  /* and nothing may be listed that is not there, except the pending phase
     suites, which are already reported by the gate itself */
  const missing = [];
  for (const [name, arr] of Object.entries(LISTS)) {
    for (const f of arr) {
      if (fs.existsSync(path.join(DIR, f))) continue;
      /* PANEL_SUITES deliberately names suites a later phase will write */
      if (name === 'PANEL_SUITES') continue;
      missing.push(name + '/' + f);
    }
  }
  ok(missing.length === 0, 'no list names a file that is gone', missing);
}

console.log('[3] the HISTORICAL suites are real, runnable files');
{
  for (const f of LISTS.HISTORICAL) {
    const p = path.join(DIR, f);
    if (!fs.existsSync(p)) { ok(false, f + ' exists'); continue; }
    const s = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
    /* a suite that a gate can run must boot on its own or through a main() */
    const runnable = /if __name__ == ['"]__main__['"]/.test(s) || /^def main\(/m.test(s);
    ok(runnable, f + ' has an entry point');
    /* and it must not reach for a dead helper / old machine / sibling checkout */
    ok(!/\/home\/z\/my-project/.test(s), f + ' has no old-machine path');
    ok(!/(?:^|\n)\s*(?:from|import)\s+e2e_helper_round3[12]/.test(s),
      f + ' does not import a missing helper');
    ok(!/mt5-round\d+/.test(s), f + ' does not read a sibling checkout');
  }
}

console.log('[4] the UNDEAD are dead for a stated reason');
{
  /* a file is dead if it reaches for something this repo does not contain:
     the old machine's absolute path, a shared helper that never existed here
     (imported anywhere in the file, not just at the top), or a sibling checkout
     (<parent>/mt5-roundNN) */
  const DEAD_MARK = [
    /\/home\/z\/my-project/,
    /(?:^|\n)\s*(?:from|import)\s+e2e_helper_round3[12]/,
    /mt5-round\d+/,
  ];
  const isDead = (s) => DEAD_MARK.some((re) => re.test(s));

  for (const f of LISTS.UNDEAD) {
    const s = fs.readFileSync(path.join(DIR, f), 'utf8').replace(/\r\n/g, '\n');
    ok(isDead(s), f + ' is still dead (that is why it is here)');
  }
  /* an UNDEAD that becomes runnable must move to HISTORICAL, not linger */
  for (const f of LISTS.UNDEAD) {
    const s = fs.readFileSync(path.join(DIR, f), 'utf8').replace(/\r\n/g, '\n');
    ok(isDead(s), f + ' has been repaired - move it to HISTORICAL');
  }
}

console.log('[5] the gate can actually run the historical list');
{
  ok(/--historical|argv\.includes\('--historical'\)/.test(gateSrc),
    'the gate accepts --historical');
  ok(/HISTORICAL\.filter/.test(gateSrc),
    'and filters it to files that exist');
  /* the flag must select HISTORICAL, not silently fall through to CURATED */
  const body = /else if \(historical\) \{[\s\S]*?\n  \} else if \(stale\)/.exec(gateSrc);
  ok(!!body, 'the --historical branch sits before --stale');
  ok(!!body && /files = HISTORICAL/.test(body[0]), 'and assigns HISTORICAL');
  /* STALE is listable but must never be selected by --historical */
  const staleBody = /else if \(stale\) \{[\s\S]*?\n  \} else if \(panels\)/.exec(gateSrc);
  ok(!!staleBody, 'the --stale branch exists');
  ok(!!staleBody && /files = STALE/.test(staleBody[0]), 'and assigns STALE');
  ok(!/HISTORICAL[\s\S]{0,80}STALE\.concat|STALE[\s\S]{0,80}HISTORICAL\.concat/.test(gateSrc),
    'the two lists are never concatenated into one run');
}

console.log('[5b] the split is honest: HISTORICAL is green, STALE is not');
{
  /* The survey is the source of truth. It is not re-run here (80+ minutes) but
     its RESULT is recorded, and this pins the two properties that matter:
       1. a suite the survey found passing must be in HISTORICAL;
       2. a suite it found failing must NOT be in HISTORICAL — running a known
          failure in the "these are the good ones" list is how a gate loses trust.
     The recorded result lives in the comment on each list, and the counts must
     match the survey. */
  const surveyPath = path.join(ROOT, 'scripts', 'checks', 'historical-survey.py');
  ok(fs.existsSync(surveyPath), 'the survey tool exists (it is how this list was measured)');
  /* the machine-readable record, right next to the lists */
  const rec = /const HISTORICAL_SURVEY = \{([\s\S]*?)\n\};/.exec(gateSrc);
  ok(!!rec, 'the gate records the survey result as data, not prose');
  if (rec) {
    const num = (k) => {
      const mm = new RegExp(k + ':\\s*(\\d+)').exec(rec[1]);
      return mm ? Number(mm[1]) : null;
    };
    ok(num('green') === LISTS.HISTORICAL.length,
      'the recorded green count matches HISTORICAL (' + num('green') + ' vs ' + LISTS.HISTORICAL.length + ')');
    ok(num('stale') === LISTS.STALE.length,
      'the recorded stale count matches STALE (' + num('stale') + ' vs ' + LISTS.STALE.length + ')');
    ok(num('green') + num('broken') === num('ran'),
      'the recorded parts add up to the recorded total');
  }

  /* the two lists are disjoint */
  const overlap = LISTS.HISTORICAL.filter((f) => LISTS.STALE.includes(f));
  ok(overlap.length === 0, 'no suite is both green and stale', overlap);
}

console.log('[6] the roadmap no longer points at suites that do not exist');
{
  const doc = fs.readFileSync(ROADMAP, 'utf8').replace(/\r\n/g, '\n');
  /* §5's gate map and the phase-6 gate line used to name phantom files. The doc
     may still MENTION a phantom while explaining that it was removed — what it
     must not do is present one as the gate of a phase. So the check is on a
     line that looks like a gate claim: `**گیت:** ... \`file.py\`` without the
     "never written" caveat on the same line. */
  const phantom = [
    'e2e_round306_watchlist.py',
    'e2e_round307_datawindow_objects.py',
    'e2e_round308_alerts.py',
    'e2e_round309_trading.py',
    'e2e_round310_tester.py',
    'e2e_round311_pine_editor.py',
    'e2e_round312_ts_news.py',
  ];
  const lines = doc.split(/\r?\n/);
  const claims = [];
  for (const f of phantom) {
    for (const line of lines) {
      if (!line.includes(f)) continue;
      /* a "gate:" line, or a §5 table row, that names the file as a gate */
      const isGateClaim = /گیت/.test(line) || /^\|\s*\d+\s*\|/.test(line);
      const isCaveat = /هرگز نوشته نشد|حذف/.test(line) || /پیش از راند/.test(line);
      if (isGateClaim && !isCaveat) claims.push(f + ': ' + line.trim().slice(0, 80));
    }
  }
  ok(claims.length === 0, 'the roadmap does not present a phantom suite as a gate', claims);

  /* the suites that actually cover those phases are named in the doc */
  ok(doc.includes('e2e_round319_ladder.py'), 'the trading phase names its real gate');
  ok(doc.includes('e2e_round324_tester_summary_csv.py'), 'the tester phase names its real gate');
  ok(doc.includes('e2e_round328_pine_complete.py'), 'the editor phase names its real gate');
  ok(doc.includes('e2e_round332_ts_filter.py'), 'the T&S phase names its real gate');
}

console.log('[7] the gate list is free of phantom files');
{
  ok(panelPresent.length === LISTS.PANEL_SUITES.length,
    'every PANEL_SUITES entry exists (' + panelPresent.length + '/' + LISTS.PANEL_SUITES.length + ')',
    LISTS.PANEL_SUITES.filter((f) => !fs.existsSync(path.join(DIR, f))));
}

console.log('[8] the panel gate runs in its own CI job, not inside the verify job');
{
  /* ROUND355: the panels step sat inside the Windows job, which then measured
     18m23s one run and was killed at 20m the next. The gate's own docs said the
     panel suites "live in their own job"; this pins that to the workflow. */
  const wf = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8')
    .replace(/\r\n/g, '\n');
  ok(/^  panels:$/m.test(wf), 'the workflow has a panels job');
  /* the panels job must run check:e2e:panels */
  const job = /^  panels:\n([\s\S]*?)(?=^  [a-z]+:$)/m.exec(wf);
  ok(!!job, 'the panels job has a body');
  ok(!!job && /check:e2e:panels/.test(job[1]), 'and it runs check:e2e:panels');
  /* and the windows job must NOT — that is the regression this exists for */
  const win = /^  windows:\n([\s\S]*?)(?=^  [a-z]+:$)/m.exec(wf);
  ok(!!win, 'the windows job exists');
  ok(!!win && !/check:e2e:panels/.test(win[1]),
    'the windows verify job does NOT run the panel gate inline');
}

console.log('[8b] the counts the docs state are the counts the manifest has');
{
  const handoff = fs.readFileSync(path.join(ROOT, 'docs', 'HANDOFF-CURRENT.md'), 'utf8').replace(/\r\n/g, '\n');
  /* The status TABLE row is the authoritative place; the changelog lines further
     down record historical sizes (24/24, 31/31 …) and must not be matched. */
  const m = /\|\s*E2E panels gate\s*\|\s*[^|]*?(\d+)\/(\d+)/.exec(handoff);
  ok(!!m, 'the handoff status table states the panel gate size');
  if (m) {
    ok(Number(m[1]) === panelPresent.length && Number(m[2]) === LISTS.PANEL_SUITES.length,
      'and it matches the manifest (' + panelPresent.length + '/' + LISTS.PANEL_SUITES.length + ')',
      m[0]);
  }
  /* and the header blurb must agree with it, not with an old run */
  const head = handoff.slice(0, 400);
  const h = /check:e2e:panels`?\s*\*\*(\d+)\/(\d+)\*\*/.exec(head);
  ok(!!h, 'the header blurb states the panel gate size');
  if (h) {
    ok(Number(h[1]) === panelPresent.length && Number(h[2]) === LISTS.PANEL_SUITES.length,
      'and the header agrees with the manifest', h[0]);
  }
}

console.log('[8c] the release job cannot silently skip on a tag');
{
  /* ROUND355: v1.9.282 built the Windows and Linux installers, then published
     NOTHING because the macOS job reported `cancelled` (runner never assigned)
     and the release condition only accepted success/failure. That fix added
     `cancelled` to the whitelist — and ROUND359 hit it AGAIN with the exact same
     signature, so the whitelist was never the fix. Enumerating needs.* outcomes
     is a losing game: GitHub keeps adding ways for a job to not-succeed, and
     each new one re-opens the hole. The condition must state only what it means
     (on a tag, always run); "always runs" is then paired with a hard failure in
     the collection step when NO platform produced anything, so an empty release
     is impossible instead of silent. */
  const wf = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'package.yml'), 'utf8')
    .replace(/\r\n/g, '\n');
  const cond = /if: \|\n([\s\S]*?)\n    steps:/.exec(wf);
  ok(!!cond, 'the release job has an explicit condition');
  const c = cond ? cond[1] : '';
  ok(/always\(\)/.test(c), 'it is not skipped by upstream failure');
  ok(/startsWith\(github\.ref, 'refs\/tags\/v'\)/.test(c), 'and it only runs on a version tag');
  /* The actual regression: ANY enumeration of needs.package.result outcomes.
     A `success ||` list is exactly the shape that skipped v1.9.282 and v1.9.287. */
  ok(!/needs\.package\.result\s*==/.test(c),
    'it does NOT whitelist needs.package.result outcomes (that is what skipped two releases)',
    c.trim());
  /* "Always runs" is only safe with a guard against publishing nothing. */
  const collect = /name: Collect release files\n([\s\S]*?)\n      - name:/.exec(wf);
  ok(!!collect, 'the release has a collect step');
  ok(!!collect && /no installer assets were produced/.test(collect[1]),
    'and it fails loudly when no platform produced an installer');
  ok(!!collect && /exit 1/.test(collect[1]), 'with a non-zero exit, not a warning');
  /* ROUND359b: the guard must NOT be `ls *.exe *.dmg *.AppImage`. That exits
     non-zero when ANY glob is unmatched, so a good Windows+Linux release was
     rejected because macOS was cancelled and there was no *.dmg. `nullglob`
     makes an unmatched glob vanish, so "empty" means genuinely empty. */
  const collectBody = collect ? collect[1] : '';
  /* comments explain the old shape; only CODE is pinned */
  const collectCode = collectBody.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  ok(/shopt -s nullglob/.test(collectCode),
    'the empty check uses nullglob (an unmatched glob must not count as "no installers")');
  ok(!/ls \*\.exe/.test(collectCode),
    'and does not test the installers with a multi-glob ls');
}

console.log('[8d] the macOS runner is not a blocker for the Windows/Linux gate');
{
  /* ROUND356: it already blocked a release (1.9.282) and then a green tag run
     (1.9.283) with 'The job was not acquired by Runner of type hosted'. The fix
     is a separate workflow, NOT continue-on-error - that would hide a real
     macOS test failure, which is the exact opposite of this project's rule. */
  const ci = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8')
    .replace(/\r\n/g, '\n');
  ok(!/macos-latest/.test(ci), 'ci.yml does not run a macOS job');
  ok(!/continue-on-error/.test(ci),
    'and does not silence failures with continue-on-error');
  const files = fs.readdirSync(path.join(ROOT, '.github', 'workflows'));
  ok(files.includes('ci-macos.yml'), 'the macOS job has its own workflow');
  const mac = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci-macos.yml'), 'utf8')
    .replace(/\r\n/g, '\n');
  ok(/runs-on:\s*macos-latest/.test(mac), 'which targets macOS');
  ok(/npm run verify/.test(mac), 'and runs the same full gate');
  ok(!/continue-on-error/.test(mac),
    'a real macOS failure is still a failed run');
  /* ROUND359: the tag run duplicates the branch run of the same commit and is
     the one that keeps dying on arm64 capacity (1.9.288: main green, tag never
     acquired a runner). It is excluded so a release is not marked red by
     infrastructure; a branch push still verifies every commit on macOS. */
  ok(/tags-ignore:\s*\n\s*- '\*\*'/.test(mac),
    'a redundant tag run is excluded (the same commit ran on the branch)');
  ok(/^  push:/m.test(mac), 'branch pushes still run the macOS gate');
}

console.log('[8e] HISTORICAL is actually RUN by a gate, not just named');
{
  /* ROUND359: HISTORICAL meant "measured green, run by nothing" — 99 suites
     nobody executed. The STALE list showed the cost of that arrangement: three
     real product bugs sat behind it for a month. An entry that no gate runs is a
     comment, not a test, so the list must be wired to a real workflow.
     It lives in its OWN scheduled workflow rather than in ci.yml: the first
     attempt ran four parallel Chromium shards beside Windows/Linux/panels and the
     runner starved (round127 failed one run, round312 the next, each green 3/3
     alone). A gate that flakes becomes noise, so it runs nightly with the CPU to
     itself. */
  const files = fs.readdirSync(path.join(ROOT, '.github', 'workflows'));
  ok(files.includes('historical-e2e.yml'), 'the historical list has its own workflow');
  const hist = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'historical-e2e.yml'), 'utf8')
    .replace(/\r\n/g, '\n');
  ok(/check:e2e:historical/.test(hist), 'and that workflow runs check:e2e:historical');
  ok(/--shard \$\{\{ matrix\.shard \}\}\//.test(hist),
    'it shards the list through the deterministic N/M partition');
  ok(/matrix:\s*\n\s*shard:\s*\[[0-9, ]+\]/.test(hist),
    'the shard count is a matrix, so the shards run in parallel');
  ok(/fail-fast: false/.test(hist), 'one slow shard does not cancel its sibling');
  ok(/^  schedule:$/m.test(hist) && /cron:/.test(hist),
    'it runs on a schedule (a gate nobody schedules is the bug being fixed)');
  ok(/workflow_dispatch:/.test(hist), 'and can be run by hand');

  /* And ci.yml must NOT also run it — that is what starved the runner. */
  const ci = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8')
    .replace(/\r\n/g, '\n');
  ok(!/check:e2e:historical/.test(ci),
    'the merge gate does not run the archived list inline (that caused load flakes)');
  ok(/check:e2e:panels/.test(ci), 'but the panel gate still runs there');
}

console.log('[9] every STALE suite can still be identified and revived deliberately');
{
  /* A stale suite must be a real file with a real entry point: it is a
     specification of behaviour, and one that cannot run at all is a note, not a
     test. This does not RUN them (they are known to fail) — it checks that the
     reason they are parked is "wrong assertion", not "broken file". */
  for (const f of LISTS.STALE) {
    const p = path.join(DIR, f);
    ok(fs.existsSync(p), f + ' exists');
    if (!fs.existsSync(p)) continue;
    const s = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
    ok(/if __name__ == ['"]__main__['"]/.test(s) || /^def main\(/m.test(s),
      f + ' has an entry point (it is a test, not a fragment)');
    /* and it must not be dead for the mechanical reasons UNDEAD covers */
    ok(!/\/home\/z\/my-project/.test(s) && !/mt5-round\d+/.test(s),
      f + ' is not dead for a mechanical reason (that would be UNDEAD)');
  }
}

console.log(`\nROUND355 E2E manifest: ${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
