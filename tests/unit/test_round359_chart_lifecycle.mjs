/**
 * test_round359_chart_lifecycle.mjs — the two real defects found while clearing
 * the STALE list. Both were invisible to every existing gate and both were
 * reported by users as "the chart is broken", not as a failed feature.
 *
 * A. `e2e_round145_stress` caught `Uncaught Error: Object is disposed` on a
 *    layout switch that carried an indicator sub-pane. Cause: `destroyPanes()`
 *    destroyed the sub-charts BEFORE `PineUI.dropPane()`, whose detach() calls
 *    `sub.chart.removeSeries(...)` — on a chart that was already removed. LWC
 *    throws from inside that call, so the error surfaced as an uncaught page
 *    error rather than a failed assertion anywhere useful.
 *
 * B. `e2e_round226_dynamic` caught a dynamic `request.security(sym, ...)` that
 *    NEVER fetched its data: the script stayed in the loud "no history" error
 *    state forever. Cause: the fixpoint loop calls `clearMisses()` and then
 *    `runFull()` for the discovery pass, but `runFull` RETURNS EARLY when a pass
 *    is already in flight (`if (st.running) { st.pendingRerun = true; return; }`).
 *    The discovery pass recorded nothing, the miss list had just been cleared,
 *    `collectMisses()` came back empty, and the fetch loop never ran.
 *
 * These pin the ORDERING and the WAIT, because both bugs are ordering bugs: the
 * code that was wrong still exists, one line away from being wrong again.
 *
 * Run: node tests/unit/test_round359_chart_lifecycle.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ok  ' + label); }
  else { fail++; console.log('  FAIL ' + label + (extra === undefined ? '' : ' - ' + JSON.stringify(extra))); }
};

const render = read('src/renderer/js/chart/manager/render.js');
const pane = read('src/renderer/js/chart/manager/pane.js');
const adapter = read('src/renderer/js/chart/pine-render-adapter.js');
const panel = read('src/renderer/js/chart/pine-ui/panel.js');

/* ------------------------------------------------------------------ [1] */
console.log('[1] a disposed chart is never touched during teardown');
{
  /* The ORDER inside destroyPanes is the fix. Anchor on the function body so a
     reordering elsewhere cannot satisfy this by accident. */
  const start = render.indexOf('function destroyPanes()');
  ok(start > 0, 'destroyPanes exists');
  const body = start > 0 ? render.slice(start, render.indexOf('\n  }', start)) : '';
  const iPine = body.indexOf('PineUI.dropPane(p)');
  const iSubs = body.indexOf('Manager.destroyPaneSubs(p)');
  ok(iPine > 0 && iSubs > 0, 'both teardown calls are present in destroyPanes');
  ok(iPine > 0 && iSubs > 0 && iPine < iSubs,
    'Pine teardown runs BEFORE the sub-charts are destroyed (the fix)');

  /* Belt and braces: detach() must survive a dead chart even if the order is
     ever changed again. It probes liveness with a call that throws once the
     chart is disposed, instead of assuming removeSeries is safe. */
  const dstart = adapter.indexOf('  detach()');
  ok(dstart > 0, 'PineRenderAdapter.detach exists');
  const dbody = dstart > 0 ? adapter.slice(dstart, adapter.indexOf('\n  }', dstart)) : '';
  ok(/getVisibleLogicalRange\(\)/.test(dbody),
    'detach probes the chart for liveness before touching it');
  ok(/if \(!alive\)/.test(dbody), 'and takes a no-op path when it is gone');
}

/* ------------------------------------------------------------------ [2] */
console.log('[2] a miss is never cleared before the discovery pass can record it');
{
  /* waitForIdle must exist and be awaited BEFORE collectMissing is enabled, or
     the discovery pass inherits the "already running" early return. */
  ok(/async function waitForIdle/.test(panel), 'waitForIdle is defined');
  ok(/st\.running/.test(panel.slice(panel.indexOf('async function waitForIdle'),
    panel.indexOf('async function runFull'))),
    'and it waits on the in-flight pass flag');
  const loop = panel.indexOf('for (let round = 0; round < 4; round++)');
  const seg = loop > 0 ? panel.slice(loop, loop + 1400) : '';
  const iClear = seg.indexOf('clearMisses()');
  const iWait = seg.indexOf('await waitForIdle(st)');
  const iRun = seg.indexOf('await runFull(pane, inst)');
  ok(iWait > 0, 'the fixpoint waits for the previous pass to finish');
  /* The order is load-bearing, and it is NOT the obvious one:
       collectMissing = true -> clearMisses() -> waitForIdle() -> runFull()
     The discovery pass only REPORTS a miss when env.collectMissing is set, and
     the list must be cleared before that pass so the entries are this pass's.
     Putting waitForIdle before clearMisses() silently re-broke the fetch (the
     E2E went red) — so wait-then-clear is NOT equivalent, and this pins the
     sequence that was measured green. */
  ok(iClear > 0 && iWait > iClear && iRun > iWait,
    'discovery is armed, misses cleared, THEN the in-flight pass awaited, then the run',
    { iClear, iWait, iRun });
  /* The early return itself must still exist: dropping it would let two passes
     interleave, which is the bug round298 fixed. */
  ok(/if \(st\.running\) \{ st\.pendingRerun = true; return; \}/.test(panel),
    'runFull still refuses to run two passes at once');
}

/* ------------------------------------------------------------------ [3] */
console.log('[3] the live gates that would catch these regressions still exist');
{
  const gate = read('scripts/checks/e2e-gate.mjs');
  /* round145 and round226 are now HISTORICAL, so they are not run by a gate.
     The unit checks above are the guard; this records WHERE the live proof of
     each lives, so the next reader does not have to guess. */
  ok(/e2e_round145_stress\.py/.test(gate), 'round145 is listed in the manifest');
  ok(/e2e_round226_dynamic\.py/.test(gate), 'round226 is listed in the manifest');
  ok(/subscribeVisibleLogicalRangeChange\(/.test(pane),
    'the real LWC method name is used (the "Changed" typo threw and was swallowed)');
  ok(!/subscribeVisibleLogicalRangeChanged\(/.test(pane),
    'and the non-existent "Changed" form is gone');
}

/* ------------------------------------------------------------------ [4] */
console.log('[4] a settle() must wait on an element the product actually renders');
{
  /* ROUND359: round305's suite waited twelve times on `#cmd-pop`, which does not
     exist (the palette's backdrop is `#cmd-back`). Every wait burned its full
     timeout, so the suite took 60.8s instead of 10.2s and crossed the gate's 90s
     ceiling under parallel load — reported as a FAIL with no failing assertion.
     Worse, the long waits were inadvertently masking a real focus race. */
  const cmd = read('src/renderer/js/ui/command.js');
  ok(/back\.id = 'cmd-back'/.test(cmd), "the palette's backdrop id is cmd-back");
  ok(!/cmd-pop/.test(cmd), 'and the product never renders an element called cmd-pop');
  const suite = read('tests/archive/e2e/e2e_round305_command_palette.py');
  ok(!/cmd-pop/.test(suite), 'the suite no longer waits on that non-existent id');
  ok(/cmd-back/.test(suite), 'it waits on the id the product really uses');

  /* The focus race the long waits hid: open() must focus now, not only on a
     deferred tick, so a caller in the same turn sees a usable input. */
  const openStart = cmd.indexOf('Command.open = function');
  const openBody = openStart > 0 ? cmd.slice(openStart, cmd.indexOf('\n};', openStart)) : '';
  ok(/els\.inp\.focus\(\)/.test(openBody), 'open() focuses the input synchronously');
  ok(/setTimeout\(/.test(openBody), 'and keeps the paint-safe deferred focus');
  ok(/if \(!Command\._open\) return;/.test(openBody),
    'the deferred focus is skipped if the palette closed in the same tick');
}

console.log('');
if (fail) { console.log(`round359 lifecycle: ${fail} FAILED, ${pass} passed`); process.exit(1); }
console.log(`round359 lifecycle: all green (${pass} checks)`);
