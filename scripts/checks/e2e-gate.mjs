#!/usr/bin/env node
/**
 * Curated browser E2E gate (ROUND283).
 *
 * `tests/archive/e2e/` holds ~136 Playwright suites covering rounds 31..256.
 * They are NOT part of `verify`: each one boots a static server, the demo
 * provider and Chromium, so running all of them would blow the gate's time
 * budget and re-test stable areas on every push.
 *
 * This gate runs a small, high-value set that exercises the paths a unit
 * suite cannot reach — a real browser, real canvas paints and the real
 * module graph:
 *
 *   round205  deleted drawing objects + forming-bar rollback
 *   round196  matrix/map engine surface through the live runtime
 *   round201  session.* on the live chart (both states, not degenerate)
 *   round203  table styling (version-correct palette)
 *   round205  deleted drawing objects + forming-bar rollback
 *   round252  Style-tab rendering controls
 *   round283  Pine -> Alerts bridge + ROUND282 pivot rendering  (new)
 *   round284  drawing-tool settings parity (dialog controls + fills)  (new)
 *   round285  drawing parity wave 2 (callout/measure/profiles/labels)  (new)
 *   round286  stale-interval crash hardening                          (new)
 *   round287  settings that had no control now work                     (new)
 *   round288  no setting may be a placebo (removed + wired)             (new)
 *   round288b session breaks (day-gap whitespace on the time axis)     (new)
 *   round289  drawing leftovers (profile scopes / band / dragged levels) (new)
 *   round290  version row + auto-update degraded mode in a browser build  (new)
 *   round294  About/version popup on the toolbar: version + manual check  (new)
 *   round299  every built-in indicator runs as a Pine script           (new)
 *   round300  Pine drawings sit exactly on their bar (pan/zoom/TF)     (new)
 *   round301  TF/symbol switch leaves no stale series rows             (new)
 *   round302  separate-pane indicators really paint + row in own pane  (new)
 *   audit_r303_indicator_math  every built-in's NUMBER, not just its DOM (new)
 *   audit_left_toolbar  every drawing tool paints, no orphans             (new)
 *   audit_core_chart_tv  chart API surface, styles, context menus          (new)
 *   audit_app_sweep     every panel/toolbar entry opens real content       (new)
 *   audit_app_deep      user flows end-to-end (alert, drawing, pine, trade) (new)
 *
 * ROUND297: the four discovery harnesses that found the R286/R287 bugs are now
 * part of the gate. They were "runnable at any time" but nothing ran them, so a
 * regression could only be found by a human remembering to look. They cost
 * ~30s on a cold runner and cover the two areas a unit suite cannot: the real
 * drawing toolbar and the real app shell.
 *
 * History: until ROUND283 every archived suite was silently broken — the move
 * into `tests/archive/e2e/` added a directory level, so `ROOT` (three
 * dirname() calls) resolved to `tests/` and the scripts could not find `src/`
 * or `provider/demo.py`. Fixing ROOT made 126 suites runnable again; this
 * gate keeps a representative sample honest on every push.
 *
 * Usage:
 *   node scripts/checks/e2e-gate.mjs              # curated set
 *   node scripts/checks/e2e-gate.mjs --all        # every archived suite
 *   node scripts/checks/e2e-gate.mjs --historical # the 101 suites no gate runs
 *   node scripts/checks/e2e-gate.mjs round252     # name substring filter
 *   node scripts/checks/e2e-gate.mjs --shard 1/2  # deterministic half
 *   node scripts/checks/e2e-gate.mjs --shard 2/2 --list   # show the split
 *
 * ROUND305: `--shard N/M` exists because the curated list was at the edge of
 * its 20-minute CI budget and the roadmap adds ~13 more suites. The suites are
 * sorted by a stable hash of the file name and dealt out round-robin, so every
 * shard gets the same number of suites (±1), the union of all shards is exactly
 * the full list, and no suite runs twice. Add `--list` to see the assignment
 * without booting anything.
 *
 * The roadmap's panel suites live in PANEL_SUITES and are gated by
 * `check:e2e:panels` (a separate CI job), so `check:e2e` keeps its own budget
 * even after all 13 phases land. A suite listed there but not written yet was
 * originally a notice; ROUND355 made every phase shipped, so a missing panel
 * file is now an error.
 *
 * ROUND355: the remaining suites in the directory are classified too —
 * HISTORICAL (green, `--historical`), STALE (known-failing, `--stale`), UNDEAD
 * (cannot start) and the shared HELPERS. `test_round355_e2e_manifest.mjs`
 * refuses an unclassified .py, so the coverage cannot go invisible again.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIR = path.join(ROOT, 'tests', 'archive', 'e2e');

const CURATED = [
  'e2e_round196_matrix_map.py',
  'e2e_round201_session.py',
  'e2e_round203_table_style.py',
  'e2e_round205_deleted.py',
  'e2e_round252_style1.py',
  'e2e_round283_alerts_pivots.py',
  'e2e_round284_drawing_settings.py',
  'e2e_round285_drawing_parity2.py',
  'e2e_round286_chart_hardening.py',
  'e2e_round287_settings_controls.py',
  'e2e_round288_effective_settings.py',
  'e2e_round288b_session_breaks.py',
  'e2e_round289_drawing_leftovers.py',
  'e2e_round290_autoupdate.py',
  'e2e_round294_about_version.py',
  /* ROUND297: the discovery harnesses are now a permanent part of the gate. */
  'audit_left_toolbar.py',
  'audit_core_chart_tv.py',
  'audit_app_sweep.py',
  'audit_app_deep.py',
  /* ROUND298: channel band fills + histogram color modes must really paint. */
  'e2e_round299_builtin_pine.py',
  /* ROUND300: a Pine drawing must sit exactly on its bar (pan/zoom/timeframes). */
  'e2e_round300_pine_alignment.py',
  /* ROUND301: switching TF/symbol must never leave stale rows in the series. */
  'e2e_round301_tf_switch.py',
  /* ROUND302: every separate-pane indicator must really paint inside its own
     pane (the shared pine canvas made a paint cycle all-or-nothing) and its
     legend row must live in that pane, not in the price legend. */
  'e2e_round302_subpane_paint.py',
  /* ROUND303: differential NUMERIC audit — every built-in's printed number is
     checked against an independent recomputation, plus the identity invariant
     (records == instances == sub-panes) that caught the instance-id collision.
     The other four harnesses only ask "does this open without throwing". */
  'audit_r303_indicator_math.py',
];

/**
 * ROUND305: suites produced by `docs/ROADMAP-PANELS.md`.
 *
 * Kept apart from CURATED on purpose. CURATED is what must run on every push in
 * ~10 minutes; this list grows to 13 suites (one per phase) and would double
 * that. `npm run check:e2e:panels` runs it in its own CI job.
 *
 * Entries that do not exist yet are skipped — the phase they belong to is not
 * implemented, so there is nothing to test. Adding a suite requires adding the
 * file here, otherwise it is "runnable but never run", the exact trap ROUND297
 * closed for the audit harnesses.
 */
const PANEL_SUITES = [
  'e2e_round305_command_palette.py',   /* P0-01 */
  'e2e_round307_shortcuts.py',         /* P0-03 */
  'e2e_round306_chart_menu.py',        /* P0-02 */
  'e2e_round308_ind_templates.py',     /* P0-04 */
  'e2e_round309_consistency.py',       /* P0-05 */
  'e2e_round310_watchlists.py',        /* P1 */
  'e2e_round311_watchlist_rows.py',    /* P1-02/03/04 */
  'e2e_round312_datawindow.py',        /* P2-01 */
  'e2e_round313_objects.py',           /* P2-03 */
  'e2e_round313_chart_core.py',        /* P8 */
  'e2e_round314_drawing_extra.py',      /* P10-01 */
  'e2e_round315_alerts.py',            /* P3-01/02 */
  'e2e_round315_screener.py',          /* P11 */
  'e2e_round317_alert_editor.py',      /* P3-02 UI */
  'e2e_round318_watchlist_alert.py',    /* P3-03 */
  'e2e_round319_ladder.py',             /* P4-01 */
  'e2e_round320_trailing.py',           /* P4-02/03 */
  'e2e_round321_oco.py',                /* P4-04 */
  'e2e_round322_trade_sound.py',        /* P4-05 */
  'e2e_round323_history_csv.py',        /* P4-06 */
  'e2e_round324_tester_summary_csv.py', /* P5-01 */
  'e2e_round325_equity_curve.py',       /* P5-02 */
  'e2e_round326_share_report.py',       /* P5-03 */
  'e2e_round327_strategy_compare.py',   /* P5-04 */
  'e2e_round328_pine_complete.py',      /* P6-01/02 */
  'e2e_round329_pine_versions.py',      /* P6-03 */
  'e2e_round330_pine_profile.py',       /* P6-04 */
  'e2e_round331_pine_gallery.py',       /* P6-05 */
  'e2e_round332_ts_filter.py',          /* P7-01 */
  'e2e_round333_news_filter.py',        /* P7-02 */
  'e2e_round334_news_alerts.py',        /* P7-03 */
  'e2e_round335_dividends.py',          /* P7-04 */
  'e2e_round337_chart_styles.py',       /* P8-01 */
  'e2e_round338_volume_profile.py',     /* P8-02 */
  'e2e_round339_scale_menu.py',         /* P8-03 */
  'e2e_round316_nontime.py',           /* P12 */
  'e2e_round316_tpo.py',               /* P12c */
  'e2e_round316_footprint.py',         /* P12c-02 */
  'e2e_round316_deep_backtest.py',     /* P12d */
  'e2e_round316_profiler.py',          /* P13-01 */
  'e2e_round316_help.py',              /* P13-02 */
  'e2e_round316_sweep.py',             /* P13-03 */
  'e2e_round316_delivery.py',          /* P3-04 */
  'e2e_round357_seconds_tf.py',        /* R357: seconds-timeframe stall */
  'e2e_round359_seconds_forming.py',   /* R359: the forming bar froze */
];

/* ROUND355: suites that exist and CAN run, but are gated by nothing.
 *
 * 101 real behaviour suites were sitting in tests/archive/e2e with no
 * runner: written, working, and never executed — the same "runnable but
 * never run" trap ROUND297 closed for the audit harnesses, at ten times
 * the scale. They are not in CI because each boots a provider + Chromium
 * (~8s standalone, more in sequence) and the Windows job is already at
 * 18 of its 20 minutes.
 *
 * This list makes them VISIBLE and RUNNABLE (`--historical`) instead of
 * invisible. `tests/unit/test_round355_e2e_manifest.mjs` asserts that
 * every .py in the directory belongs to exactly one list, so no suite can
 * fall through the gap again.
 */
/* ROUND355: suites that are GREEN and that no gate runs.
 *
 * 79 working behaviour suites were sitting in tests/archive/e2e with no
 * runner — the "runnable but never run" trap ROUND297 closed for the audit
 * harnesses, at twenty times the scale. Each one was verified by
 * `scripts/checks/historical-survey.py` on 2026-12-07 (79 pass / 21 broken).
 *
 * They are not in CI: each boots a provider + Chromium (~8s standalone, more
 * in sequence) and the Windows job already uses 18 of its 20 minutes.
 * `npm run check:e2e:historical` runs them on a quiet machine, and
 * `test_round355_e2e_manifest.mjs` keeps every .py in the directory classified.
 */
/* ROUND355: suites that are GREEN and that no gate runs.
 *
 * 79 working behaviour suites were sitting in tests/archive/e2e with no
 * runner — the "runnable but never run" trap ROUND297 closed for the audit
 * harnesses, at twenty times the scale. Each one was verified by
 * `scripts/checks/historical-survey.py` on 2026-12-07: of the 99 it ran,
 * 79 passed and 20 did not (plus one dead helper user, now in UNDEAD).
 *
 * They are not in CI: each boots a provider + Chromium (~8s standalone, more
 * in sequence) and the Windows job already uses 18 of its 20 minutes.
 * `npm run check:e2e:historical` runs them on a quiet machine, and
 * `test_round355_e2e_manifest.mjs` keeps every .py in the directory classified.
 */
const HISTORICAL = [
  'e2e_pine75.py',
  'e2e_pine76.py',
  'e2e_pine77.py',
  'e2e_pine78.py',
  'e2e_pine79.py',
  'e2e_pine80.py',
  'e2e_round114.py',
  'e2e_round115.py',
  'e2e_round116.py',
  'e2e_round117.py',
  'e2e_round119.py',
  'e2e_round125_frameless.py',
  'e2e_round126_perf_security.py',
  'e2e_round129_notify.py',
  'e2e_round133_pine_v6.py',
  'e2e_round133b_tv_templates.py',
  'e2e_round134_render_parity.py',
  'e2e_round141_multi_pine.py',
  'e2e_round143_pine_style.py',
  'e2e_round146_lower_mtf.py',
  'e2e_round157_corpus.py',
  'e2e_round161_enum_dialog.py',
  'e2e_round165_levels.py',
  'e2e_round166_style.py',
  'e2e_round167_plotstyle.py',
  'e2e_round168_xsym.py',
  'e2e_round169_xhtf.py',
  'e2e_round170_xdyn.py',
  'e2e_round173_tester.py',
  'e2e_round175_tester.py',
  'e2e_round176_perf.py',
  'e2e_round177_groups.py',
  'e2e_round178_style.py',
  'e2e_round180_chart.py',
  'e2e_round182_zoom.py',
  'e2e_round183_analysis.py',
  'e2e_round184_marks.py',
  'e2e_round192_magnifier.py',
  'e2e_round194_summary.py',
  'e2e_round195_library.py',
  'e2e_round200_box_extend.py',
  'e2e_round202_heikinashi.py',
  'e2e_round204_timefn.py',
  'e2e_round206_gaps.py',
  'e2e_round207_synth.py',
  'e2e_round208_named.py',
  'e2e_round209_methods.py',
  'e2e_round210_xsym_ticker.py',
  'e2e_round211_session_flags.py',
  'e2e_round212_closefill.py',
  'e2e_round213_margin.py',
  'e2e_round215_point_fields.py',
  'e2e_round217_overlay.py',
  'e2e_round218_killzones.py',
  'e2e_round219_table_trim.py',
  'e2e_round220_textarea.py',
  'e2e_round221_pine_errors.py',
  'e2e_round222_forwardcompat.py',
  'e2e_round222a_v4.py',
  'e2e_round223_force_overlay.py',
  'e2e_round224_v6.py',
  'e2e_round225_strategy.py',
  'e2e_round227_leftovers.py',
  'e2e_round229_account.py',
  'e2e_round230_feed.py',
  'e2e_round232_exit.py',
  'e2e_round235_exitdir.py',
  'e2e_round236_dynamicflag.py',
  'e2e_round237_range.py',
  'e2e_round238_udtfield.py',
  'e2e_round239_addgrowth.py',
  'e2e_round241_stratlist.py',
  'e2e_round245_fibs.py',
  'e2e_round247_forks.py',
  'e2e_round248_emoji.py',
  'e2e_round249_polish.py',
  'e2e_round253_icons.py',
  'e2e_round255_style3.py',
  'e2e_round256_style4.py',
  /* ROUND359: measured green with `npm run check:e2e:stale` and moved out of
     STALE — the manifest gate refuses a stale entry that has started passing. */
  'e2e_round155_tables.py',
  'e2e_round193_logs.py',
  'e2e_round197_intdiv.py',
  'e2e_round198_tickmodel.py',
  'e2e_round231_period.py',
  'e2e_round233_nzbool.py',
  'e2e_round234_offset.py',
  /* ROUND359(b): the rest of the STALE list, each fixed or re-pinned against the
     behaviour that actually ships now. Three were REAL product bugs
     (round145's disposed chart, round226's dead discovery pass, plus the
     layoutSwitch teardown order); the others pinned UI that had legitimately
     grown (a 3rd dock tab, an Alerts column, a 7th annotation tool, a scroll
     chevron, a renamed control). */
  'e2e_round127_click_drag.py',
  'e2e_round130_alerts_ui.py',
  'e2e_round131_tv_ui.py',
  'e2e_round132_replay_topbar.py',
  'e2e_round145_stress.py',
  'e2e_round179_dock.py',
  'e2e_round181_tooltip.py',
  'e2e_round226_dynamic.py',
  'e2e_round242_toolbar.py',
  'e2e_round243_lines.py',
  'e2e_round244_elliott.py',
  'e2e_round246_ux.py',
  'e2e_round254_style2.py',
];

/* The survey that split HISTORICAL from STALE (scripts/checks/historical-survey.py,
 * 2026-12-07). Kept as data, not prose, so the manifest gate can compare the
 * recorded result with the lists instead of trusting a comment in a document. */
const HISTORICAL_SURVEY = {
  date: '2026-12-09',
  ran: 100,
  green: 99,
  broken: 1,
  /* one of the 21 was a dead helper user, moved to UNDEAD rather than parked */
  stale: 0,
  /* ROUND359: the ENTIRE stale list was re-measured and fixed — 7 green on the
     first pass (155/193/197/198/231/233/234), the remaining 13 green after the
     round359 fixes. `broken: 1` is the UNDEAD entry that cannot even start, not a
     behaviour failure, which is why STALE is now empty. */
};

/* Suites that no longer pass. EMPTY as of ROUND359: every entry was fixed and
 * moved to HISTORICAL. The list stays (with its rule) because the next stale
 * measurement needs somewhere to park a failure that nobody has triaged yet —
 * deleting it would make the manifest gate call such a suite "unknown file"
 * instead of naming it.
 *
 * A stale test is a specification of a behaviour someone once cared about, and
 * deleting one is the action that makes the regression unfindable. To revive
 * an entry: fix it, then move it to HISTORICAL — `test_round355_e2e_manifest`
 * refuses a stale entry that has started passing, so the move cannot be
 * forgotten.
 */
const STALE = [
  /* intentionally empty — see the note above */
];

/* Cannot even start: they import `e2e_helper_round31/32`, which does not
 * exist, read a sibling checkout that only ever existed on the old
 * development machine (<parent>/mt5-roundNN), or hard-code a path on it
 * (/home/z/my-project). Kept as an explicit list rather than deleted so the
 * manifest gate can name them instead of failing on "unknown file". */
const UNDEAD = [
  'verify_round41.py',
  'verify_round41_on42.py',
  'verify_round41_on43.py',
  'verify_round42.py',
  'verify_round42_on43.py',
  'verify_round42_on44.py',
  'verify_round42_on45.py',
  'verify_round43.py',
  'verify_round43_on44.py',
  'verify_round43_on45.py',
  'verify_round44.py',
  'verify_round44_on45.py',
  'verify_round45.py',
  'verify_round46.py',
  'verify_round47.py',
  'verify_round48.py',
  'verify_round49.py',
  'verify_round50.py',
  'verify_round51.py',
  'verify_round52.py',
  'verify_round53.py',
  'verify_round54.py',
  'verify_round55.py',
  'verify_round56.py',
  'verify_round57.py',
  'verify_round58.py',
  'verify_round59.py',
  'verify_round60.py',
  'verify_round61.py',
];

/* Shared modules, not suites. */
const HELPERS = [
  'e2e_helper_round31.py',
  'e2e_helper_round32.py',
  'e2e_teardown.py',
];


/* Per attempt. A cold Windows runner needs ~30s for a heavy suite; the retry
   path may therefore take up to twice this. */
let TIME_LIMIT_MS = 90_000;
/* ROUND349: the numeric audit now walks 77 indicators and stacks 44 of them into
   one host, which takes ~90s on its own — exactly on the old ceiling, so it was
   reported as "FAIL 90414ms" with no failing assertion. A heavy suite gets its own
   budget rather than a raised global one, so a genuinely hung light suite still
   fails quickly. */
const TIME_LIMIT_OVERRIDES = {
  'audit_r303_indicator_math.py': 240_000,
};
const timeLimitFor = (file) => TIME_LIMIT_OVERRIDES[file] || TIME_LIMIT_MS;

function findPython() {
  for (const cmd of ['python', 'python3', 'py']) {
    const args = cmd === 'py' ? ['-3'] : [];
    const r = spawnSync(cmd, [...args, '-c', 'import sys;print(sys.version_info[0])'], { encoding: 'utf8' });
    if (r.status === 0 && String(r.stdout).trim() === '3') return { cmd, prefix: args };
  }
  return null;
}

/* Kill a suite AND everything it spawned.

   ROUND290: this used `child.kill('SIGKILL')`, which on Windows terminates only
   the Python process. Every suite starts a static HTTP server, the demo
   provider and Chromium as children; those survived the timeout and kept
   holding their ports and CPU, so the NEXT suite fought a machine that was
   already saturated and it too timed out. That is exactly the chain seen on CI
   (round287 timed out, then round288 timed out right behind it).

   `kill_proc` in tests/archive/e2e/e2e_teardown.py solves the same problem with
   `taskkill /T /F`; the gate needs its own copy because it owns the process. */
function killTree(child) {
  if (!child || child.killed) return;
  const pid = child.pid;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      /* Signal the whole group first (the child is spawned detached, so it is
         its own leader). If that throws — older Node, a platform without
         groups, or a child that already left the group — fall back to killing
         the direct child AND its descendants discovered via `pkill -P`. */
      let done = false;
      try { process.kill(-pid, 'SIGKILL'); done = true; } catch (e) { done = false; }
      if (!done) {
        try { spawnSync('pkill', ['-P', String(pid)], { stdio: 'ignore' }); } catch (e) {}
        try { child.kill('SIGKILL'); } catch (e) {}
      }
    }
  } catch (e) {
    try { child.kill('SIGKILL'); } catch (e2) {}
  }
}

function runSuite(py, file, envExtra) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(py.cmd, [...py.prefix, path.join(DIR, file)], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      /* a port-collision retry passes an alternate pair (only the suites that read
         MT5_HTTP_PORT/MT5_WS_PORT can honour it) */
      env: Object.assign({}, process.env, { PYTHONUNBUFFERED: '1' }, envExtra || {}),
      /* POSIX: a new process group so a timeout can signal the whole tree */
      detached: process.platform !== 'win32',
    });
    let out = '';
    let err = '';
    /* ROUND354: remember the last few lines the child PRINTED, not just the whole
       string. When the child is killed for running over its budget, `out` is
       still useful — but if the suite buffered its output, the buffer never
       reaches us and the gate reports a bare "FAIL 82700ms" with no reason at
       all. Keeping a rolling tail as data arrives, and setting PYTHONUNBUFFERED
       above, means a killed suite still explains itself. */
    const this_tail = [];
    let pendingOut = '';
    const keepTail = (s) => {
      const lines = s.split(/\r?\n/).filter((l) => l.length);
      this_tail.push(...lines);
      if (this_tail.length > 40) this_tail.splice(0, this_tail.length - 40);
    };
    const timer = setTimeout(() => {
      killTree(child);
      resolve({ file, ok: false, ms: Date.now() - started, out, err: err + '\n(timed out)',
                tail: this_tail.slice(-20) });
    }, timeLimitFor(file));
    child.stdout.on('data', (d) => {
      out += d;
      pendingOut += d;
      /* split on complete lines only, so a message is not cut in half */
      const idx = pendingOut.lastIndexOf('\n');
      if (idx >= 0) { keepTail(pendingOut.slice(0, idx)); pendingOut = pendingOut.slice(idx + 1); }
    });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (pendingOut) keepTail(pendingOut);
      resolve({ file, ok: code === 0, ms: Date.now() - started, out, err,
                tail: this_tail.slice(-20) });
    });
  });
}

/* A cold CI runner occasionally needs longer than the suites' own boot window
   before the demo provider + WebSocket handshake settle. On a 2-vCPU runner
   running a dozen Electron-free but still browser-heavy suites back to back,
   Chromium itself can stall for tens of seconds. That is environmental, not a
   code defect (ROUND266 made the same call for the liveness probe), so:
     - the suites allow 45s for boot,
     - this gate retries up to THREE times,
     - and it gives the machine a short cooldown between attempts so the OS
       can reap the dead Chromium/provider processes first. A genuine failure
       still fails every attempt. */
function looksLikeBootTimeout(r) {
  /* Only a failure to REACH the app counts. A suite that booted and then
     failed an assertion must never be retried (that would hide a real bug).

     The signature is the app never becoming visible: Playwright's
     "Page.wait_for_selector: Timeout" on '#app:not(.hidden)'. A suite that
     DID reach the app and then failed prints its own "FAIL <name>" lines,
     which is the signal that it must not be retried. */
  const out = (r.out || '') + '\n' + (r.err || '');
  const bootTimeout = /Page\.wait_for_selector: Timeout|wait_for_selector.*Timeout \d+ms exceeded|ERR_CONNECTION_REFUSED|ECONNREFUSED|Target page, context or browser has been closed/i.test(out);
  if (!bootTimeout) return false;
  /* the suite got far enough to run its own assertions -> real failure */
  return !/^\s+(FAIL|  FAIL)/m.test(r.out || '');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Deterministic partition key for `--shard N/M` (ROUND305).
 *
 * FNV-1a over the file name. The requirements are unusual for a hash: the
 * mapping must be STABLE (a suite never changes shard because an unrelated
 * suite was added), SPREAD (24 suites over 2 shards must not be 23/1) and
 * CHEAP. FNV-1a satisfies all three and needs no dependency.
 */
function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/* A suite whose port is already taken by ANOTHER PROGRAM on this machine cannot
   start at all — `WinError 10013` on bind. That is the environment, not the code,
   and it must not be reported as a failing gate. 120 of the older suites bind a
   hard-coded port; the newer ones read MT5_HTTP_PORT/MT5_WS_PORT. Retrying with an
   override only helps the newer ones, so the retry reports the collision either
   way instead of silently "passing". */
function looksLikePortCollision(r) {
  const out = (r.out || '') + '\n' + (r.err || '');
  return /WinError 10013|PermissionError.*10013|Address already in use|EADDRINUSE|http\/provider did not come up/i.test(out)
    && !/^\s+(FAIL|  FAIL)/m.test(r.out || '');
}

async function runWithRetry(py, file) {
  let last = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) {
      process.stdout.write(`(boot timeout, retry ${attempt}/3) `);
      /* let the OS reap the previous Chromium/provider before relaunching —
         ROUND290: killTree() above already signalled the tree, this grace
         period is the time those processes need to release their ports. */
      await sleep(3000 * attempt);
    }
    last = await runSuite(py, file);
    if (last.ok) { last.retried = attempt > 0; return last; }
    if (looksLikePortCollision(last)) {
      /* a DIFFERENT pair, offset from the base the suite chose, for the suites
         that honour the env override */
      const alt = 9200 + (attempt * 7);
      last = await runSuite(py, file, { MT5_HTTP_PORT: String(alt), MT5_WS_PORT: String(alt + 2) });
      if (last.ok) { last.retried = true; last.portRetry = true; return last; }
      if (!looksLikeBootTimeout(last) && !looksLikePortCollision(last)) return last;
      continue;
    }
    if (!looksLikeBootTimeout(last)) return last;
  }
  last.retried = true;
  return last;
}

/**
 * ROUND358: which lines a red suite must print, so the log explains the failure.
 *
 * A Python traceback is the only explanation a crashing suite gives, and its
 * frames name the failing line. The previous filter kept just lines containing
 * FAIL/Error/Traceback — the header plus the final message — and threw away every
 * `File "<x>", line N` frame. The 1.9.284 tag run failed with
 * `Cannot read properties of undefined (reading 'open')` and no way to tell which
 * statement produced it. Keep the whole traceback (bounded), then fall back to
 * FAIL-shaped lines, then to the rolling tail.
 */
export function failureTail(all, rolling) {
  const lines = all || [];
  const tb = lines.findIndex((l) => l.includes('Traceback (most recent call last)'));
  if (tb >= 0) return lines.slice(tb, tb + 16).filter((l) => l.trim().length);
  const shaped = lines.filter((l) => l.includes('FAIL') || l.includes('Error')).slice(0, 8);
  if (shaped.length) return shaped;
  if (rolling && rolling.length) return rolling.slice(-10);
  return lines.slice(-10);
}

async function main() {
  const argv = process.argv.slice(2);
  const all = argv.includes('--all');
  const panels = argv.includes('--panels');
  const historical = argv.includes('--historical');
  const stale = argv.includes('--stale');
  const wantList = argv.includes('--list');
  const shardArg = (() => {
    const i = argv.indexOf('--shard');
    if (i < 0) return null;
    const raw = argv[i + 1];
    const m = /^(\d+)\/(\d+)$/.exec(String(raw || ''));
    if (!m) {
      console.error('[e2e] --shard needs N/M, e.g. --shard 1/2');
      process.exit(2);
    }
    const index = Number(m[1]), total = Number(m[2]);
    if (index < 1 || total < 1 || index > total) {
      console.error(`[e2e] --shard ${raw}: N must be 1..M`);
      process.exit(2);
    }
    return { index, total };
  })();
  /* `--shard 1/2` also carries positional args; strip the flag and its value so
     the substring filter below does not treat "1/2" as a suite name. */
  const filters = argv.filter((a, i) => !a.startsWith('-') && !(shardArg && i === argv.indexOf('--shard') + 1));

  if (!fs.existsSync(DIR)) {
    console.error('[e2e] no archived suites at ' + DIR);
    process.exit(1);
  }

  let files;
  if (all) files = fs.readdirSync(DIR).filter((f) => f.endsWith('.py')).sort();
  else if (filters.length) files = fs.readdirSync(DIR).filter((f) => f.endsWith('.py') && filters.some((s) => f.includes(s))).sort();
  else if (historical) {
    /* ROUND355: the suites nobody has run since they were written. Not in CI —
       they are here so the coverage can be checked and measured on demand, and
       so a regression in one of them can be found without `--all` (which also
       picks up the UNDEAD that cannot start at all). */
    files = HISTORICAL.filter((f) => fs.existsSync(path.join(DIR, f)));
    if (!files.length) {
      console.error('[e2e] no historical suites found');
      process.exit(1);
    }
  } else if (stale) {
    /* list-only: these are known to fail, so running them is a diagnostic, not a
       gate. `--list` is the honest way to see what is parked. */
    files = STALE.filter((f) => fs.existsSync(path.join(DIR, f)));
    if (!files.length) {
      console.error('[e2e] no stale suites found');
      process.exit(1);
    }
  } else if (panels) {
    const present = PANEL_SUITES.filter((f) => fs.existsSync(path.join(DIR, f)));
    const missing = PANEL_SUITES.filter((f) => !fs.existsSync(path.join(DIR, f)));
    if (missing.length) {
      /* ROUND355: this used to be a notice because a phase's suite could still
         be unwritten. Every phase is shipped and every entry is checked to exist
         by `test_round355_e2e_manifest.mjs`, so a missing file here means the
         directory and the list have drifted apart — a real failure, not a
         pending phase. */
      console.error(`[e2e] ${missing.length}/${PANEL_SUITES.length} panel suite(s) are listed but absent:`);
      for (const f of missing) console.error('  ' + f);
      console.error('[e2e] the manifest and the directory have drifted apart');
      process.exit(1);
    }
    files = present;
    if (!files.length) {
      console.log('[e2e] no panel suites yet — nothing to run (see docs/ROADMAP-PANELS.md)');
      return;
    }
  } else files = CURATED.filter((f) => fs.existsSync(path.join(DIR, f)));

  if (!files.length) {
    console.error('[e2e] no suite matched');
    process.exit(1);
  }

  /* ROUND305 (roadmap P0-00): deterministic sharding.
     Sort the suites by a stable hash of the file name, then hand them out
     round-robin. That gives two properties the CI depends on:
       - the union of every shard is exactly the full list, never a duplicate;
       - the sizes differ by at most one (24 suites over 2 shards is 12/12, not
         23/1 as `hash % M` produced — a 15/9 split spends 70% of the budget in
         one job while the other half idles).
     Hashing first (instead of trusting the alphabetical order) keeps the split
     unrelated to suite names, so a batch of `round3xx` additions does not all
     land in the same shard. */
  if (shardArg) {
    const ranked = files
      .map((f) => ({ f, k: fnv1a(f) }))
      .sort((a, b) => (a.k - b.k) || a.f.localeCompare(b.f))
      .map((x) => x.f);
    files = ranked.filter((_, i) => (i % shardArg.total) === shardArg.index - 1);
    if (!files.length) {
      console.error(`[e2e] shard ${shardArg.index}/${shardArg.total} is empty`);
      process.exit(1);
    }
  }

  if (wantList) {
    console.log(`[e2e] ${files.length} suite(s)${shardArg ? ` in shard ${shardArg.index}/${shardArg.total}` : ''}:`);
    for (const f of files) console.log('  ' + f);
    return;
  }

  const py = findPython();
  if (!py) {
    console.error('[e2e] no Python 3 interpreter found');
    process.exit(1);
  }
  /* Playwright is an optional local dependency: skip (do not fail) when it is
   * not installed, so `verify` and the curated gate stay usable in a plain
   * checkout. CI installs it and therefore runs the real thing. */
  const probe = spawnSync(py.cmd, [...py.prefix, '-c', 'import playwright'], { encoding: 'utf8' });
  if (probe.status !== 0) {
    console.log('[e2e] Playwright is not installed — skipping the browser gate');
    console.log('[e2e] install with: python -m pip install playwright && python -m playwright install chromium');
    process.exit(0);
  }

  console.log(`[e2e] running ${files.length} suite(s)${shardArg ? ` (shard ${shardArg.index}/${shardArg.total})` : ''}`);
  const results = [];
  for (const f of files) {
    /* ROUND349: a HEAVY suite that ran to ~90s leaves the machine hot — the next
       suite's first assertion sees a browser competing with the previous run's
       Chromium teardown and fails on timing, then passes standalone. Give the OS
       a moment to reap after a heavy suite specifically, not after every one. */
    if (results.length && TIME_LIMIT_OVERRIDES[results[results.length - 1].file]) {
      /* proportional to how long that suite ran: a 90s suite needs more than a
         5s suite's teardown. 8s after a heavy run was measured to be enough. */
      await sleep(8000);
    }
    process.stdout.write(`[e2e] ${f} ... `);
    const r = await runWithRetry(py, f);
    results.push(r);
    const summary = (r.out.split(/\r?\n/).reverse().find((l) => /all green|failed|FAIL/.test(l)) || '').trim();
    console.log(r.ok ? 'ok' : 'FAIL', `${r.ms}ms${r.retried ? ' (retried)' : ''}${summary ? ' — ' + summary : ''}`);
    if (!r.ok) {
      /* ROUND354: print the TAIL, not just lines that happen to contain "FAIL".
         A suite that dies on a Python traceback, or prints its own summary in a
         shape the filter does not know, was failing with no reason in the log at
         all — a red gate nobody can act on. The rolling tail survives even when
         the child was killed for running over its budget. */
      const all = (r.out + '\n' + r.err).split(/\r?\n/);
      /* ROUND358: a Python traceback is the ONLY explanation a crashing suite
         gives, and its frames say which line died — but the old filter kept just
         the lines matching FAIL/Error/Traceback, i.e. the header and the final
         message, and dropped every `File "...", line N` frame. That is why the
         1.9.284 tag run went red with "reading 'open'" and no line number to fix. */
      for (const l of failureTail(all, r.tail)) console.log('      ' + l.trim());
    }
  }

  const bad = results.filter((r) => !r.ok);
  console.log(`\n[e2e] ${results.length - bad.length}/${results.length} suites green`);
  if (bad.length) {
    console.error('[e2e] FAILED: ' + bad.map((r) => r.file).join(', '));
    process.exit(1);
  }
}

/* Importable: the unit gate loads `failureTail` without launching browsers. */
const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main().catch((e) => { console.error('[e2e] ' + (e.stack || e)); process.exit(1); });
