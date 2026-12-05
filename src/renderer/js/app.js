/**
 * App bootstrap & wiring
 *
 * @module app
 */

/* Electron host adapter FIRST: it self-installs at module-eval time, so the
   crash net (window error/unhandledrejection) and the IPC log transport are
   active before ANY other module evaluates — the same timing the round-28
   logger had. ES-module imports evaluate depth-first in source order. */
import { installElectronHost } from '../../platform/electron/loghost.js';
import { U } from './core/util.js';
import { Log } from '../../core/logger.js';
import { AppErr } from '../../core/errors.js';
import { icon } from './ui/icons.js';
import { TZ } from '../../core/timezone.js';
import { Theme } from './core/theme.js';
import { App } from '../../core/state.js';
import { Undo } from './core/undo.js';
import { Feed } from '../../core/feed.js';
import { Settings } from './chart/settings.js';
import { Manager } from './chart/manager.js';
import { IndicatorsUI } from './chart/indicators-ui.js';
import { PineUI } from './chart/pine-ui.js';
import { PineEditor } from './panels/pine-editor.js';
import { PineScriptsStore } from './panels/pine-scripts-store.js';
import { Indicators } from '../../core/indicators.js';
import { Compare } from './chart/compare.js';
import { Snapshot, Toolbar } from './chart/toolbar.js';
import { Tabs } from './chart/tabs.js'; /* ROUND121 (user request): Windows 11 / TV-Desktop style chart tabs */
import { DrawSettings } from './drawing/settings.js';
/* ROUND243: TOOLS on the debug facade so the E2E suite can unit-check tool
   geometry live (draw/hitBody against a stub canvas) — ui.js already pulls
   this module, so no new graph edge. */
import { TOOLS as DrawTools } from './drawing/tools.js';
/* side-effect import: registers the batch-2 tools (Gann ×4, Elliott ×5,
   Patterns ×6, Long/Short Position, Regression, Vol Profile, Fib Channel/
   Circles, Pitchfork ×4, Info Line, Callout, Arrow Marks ×4, Flag Mark,
   Brush/Highlighter) on the shared TOOLS registry + their factory defaults.
   Without it every left-toolbar flyout that lists these tools renders EMPTY
   (Gann / Risk-Reward groups had zero rows). No other wiring needed. */
import './drawing/tools2.js';
import { UI } from './drawing/ui.js';
import { Engine as DrawEngine } from './drawing/engine.js';
import { Images as DrawImages } from './drawing/images.js';
import { Sticker as DrawSticker } from './drawing/sticker.js';
import { Watchlist } from './panels/watchlist.js';
import { WatchlistLists as Watchlists } from './panels/watchlist-lists.js';
import * as AlertDelivery from './panels/alert-delivery.js';
import { Ladder } from './trade/ladder.js'; /* ROUND319: order ladder */
import * as TrailingApi from './trade/trailing.js'; /* ROUND320 */
import { TrailUI } from './trade/trail-ui.js';
import { Oco } from './trade/oco.js'; /* ROUND321 */
import { OcoView } from './trade/oco-view.js';
import { HistoryCsv } from './trade/history-csv.js'; /* ROUND323 */
import { Report } from './panels/tester-report.js'; /* ROUND326 */
import { ReportPng } from './panels/report-png.js';
import { Compare as TesterCompare } from './panels/tester-compare.js'; /* ROUND327 */
import { PineComplete } from './panels/pine-complete.js'; /* ROUND328 */
import { PineVersions } from './panels/pine-versions.js'; /* ROUND329 */
import { Profile } from './panels/pine-profile.js'; /* ROUND330 */
import { PineGallery } from './panels/pine-gallery.js'; /* ROUND331 */
import * as TsFilter from './panels/ts-filter.js'; /* ROUND332 */
import * as NewsFilter from './panels/news-filter.js'; /* ROUND333 */
import * as NewsAlerts from './panels/news-alerts.js'; /* ROUND334 */
import * as Dividends from './panels/dividends.js'; /* ROUND335 */
import * as ChartStyles from './chart/styles.js'; /* ROUND337 */
import { VolumeProfileOverlay } from './chart/volume-profile-overlay.js'; /* ROUND338 */
import { TpoOverlay } from './chart/tpo-overlay.js'; /* ROUND348 */
import { FootprintOverlay } from './chart/footprint-overlay.js'; /* ROUND349 */
import { DeepBacktestRunner } from './chart/deep-backtest-runner.js'; /* ROUND350 */
import { Profiler } from './panels/panel-profiler.js'; /* ROUND351 */
import { HelpSheet } from './ui/help-sheet.js'; /* ROUND352 */
import { shouldTour } from './ui/help.js'; /* ROUND352 */
import * as VolumeProfile from './chart/volume-profile.js';
import { TimeSales } from './panels/timesales.js';
import { Alerts } from './panels/alerts.js';
import { News } from './panels/news.js';
import { ObjectTree } from './panels/objects.js';
import { Tester } from './panels/tester.js';
import { StratDock } from './panels/stratdock.js';
import { Diagnostics } from './panels/diagnostics.js';
import { UpdateUI } from './panels/update-ui.js'; // ROUND290
import { AboutUI } from './panels/about-ui.js'; // ROUND294: version + check on the toolbar
import { Replay } from './panels/replay.js';
import { LoginUI } from './ui/login.js';
import { RightPanel } from './ui/rightpanel.js';
import { Command } from './ui/command.js';
import { wireSources, registerAll } from './ui/command-sources.js';
import { Shortcuts, bindDefaultHandlers } from './ui/shortcuts.js';
import { DataWindow } from './panels/datawindow.js';
import { ScreenerPanel } from './panels/screener-panel.js';
/* ROUND85 (user request): trading bridge — order execution straight to
   MetaTrader from the app, live risk/volume management, live account +
   positions/orders/history dock, and chart trade lines with draggable
   SL/TP/pending prices (trade/* modules own all of it; the rest of the
   app only hands over the boot + the (+) price-menu entry point). */
import { Trade } from './trade/state.js';
import { TradeAlerts } from './trade/alerts.js';
import { TradeTicket } from './trade/ticket.js';
import { TradeDock } from './trade/dock.js';
import { TradeOverlay } from './trade/overlay.js';
import { TradeHistory } from './trade/history.js'; /* ROUND98: MT5-style deal markers */
import { OneClick } from './trade/oneclick.js'; /* ROUND108: MT5-style one-click trading panel on the chart */
import { TradeRoute } from './trade/route.js'; /* ROUND112: the Demo/Live mode switch */
/* ROUND86 (user request): Replay trading suite — a client-side demo broker
   over the Bar Replay history (custom deposit/leverage), the Go to Date
   picker, and the Custom Session data mode (stitched daily hour windows).
   The real trading path stays untouched. */
import { ReplayTrade } from './trade/replaytrade.js';
import { GoToDate } from './panels/gotodate.js';
import { SessionRange } from './panels/session.js';
/* ROUND125 (user request): frameless TV-Desktop shell — wires the integrated
   min / max / close buttons that now live in the tab strip and on the login
   bar (the OS title bar is gone). */
import { WinControls } from './ui/wincontrols.js';

function boot() {
    /* ROUND122: detached-window (solo) mode — index.html#solo=<id>. The shell
       boots identically EXCEPT the trade stack: the demo ledger lives in the
       shared localStorage, so a second broker engine would corrupt it; live
       order surfaces would also double-fire against one provider. Charts,
       indicators, drawings, alerts, watchlist stay fully functional. */
    const SOLO_MODE = /solo=[\w-]+/.test(location.hash || '');
    if (SOLO_MODE) { try { document.body.classList.add('solo'); } catch (e) { Log.debug('app', 'solo shell class failed', e) } }

    /* ROUND125 (user request): TradingView-Desktop window shell — the OS
       title bar no longer exists (main.js boots frame:false), so these are
       THE window buttons of this window (host or detached alike). Booting
       them FIRST keeps the shell usable even if a later module throws. */
    WinControls.init();

    App.feed = App.feed || new Feed((/^ws\d*=(.+)$/.exec((location.search || '').slice(1)) || [])[1] && 'ws://' + (/^ws\d*=(.+)$/.exec((location.search || '').slice(1)))[1]);
    (App.onTickHooks || []).forEach((f) => App.feed.onTick.push(f));
    /* ROUND319 (roadmap P4-01): the ladder listens to the same tick stream. It
       throttles its own paint, so an unopened ladder costs one function call per
       tick (accumulating into a Map), not forty DOM writes. */
    App.feed.onTick.push((symbol, price, time, volume, bid, ask) => {
      try {
        if (!Ladder.isOpen()) return;
        if (App.activePane && App.activePane.symbol !== symbol) return;
        Ladder._tickDirty = true;
        Ladder.tick(price, volume, bid, ask);
      } catch (e) {}
    });

    // right panel: the icon rail is FIXED at the far right edge (TV); clicking
    // a rail icon opens its panel to the LEFT of the rail (the chart + its
    // price scale shift left). Clicking the active icon again closes the panel
    // — the rail itself never hides. (rounds 17/18)
    const tabs = document.querySelectorAll('#right-tabs .rt-btn[data-tab]');
    const icons = { watchlist: 'bookmark', alerts: 'bell', trade: 'exchange', tester: 'grid', datawindow: 'doc', objects: 'tree2', timesales: 'timesales', diagnostics: 'info', news: 'news', screener: 'grid' }; /* ROUND131: TV-parity icons; ROUND345: screener */
    tabs.forEach((b) => {
      b.innerHTML = icon(icons[b.dataset.tab]);
      b.addEventListener('click', () => RightPanel.showTab(b.dataset.tab));
    });
    document.querySelectorAll('#right-content .rt-close').forEach((b) => {
      b.innerHTML = icon('x');
      b.addEventListener('click', () => RightPanel.close());
    });

    Toolbar.init();
    Settings.init();
    if (Undo) { Undo.init(); App.undo = Undo; };
    UI.buildLeftToolbar();
    UI.renderFavFloat();
    Watchlist.init();
    Alerts.init();
    News.init();
    ObjectTree.init();
    if (Tester) Tester.init(); // ROUND173 (phase 2c): Strategy Tester panel
    if (StratDock) StratDock.init(); // ROUND179: strategy bottom dock (tabs + sticky toolbar)
    if (Diagnostics) Diagnostics.init(); // round 28: logging/monitoring panel
    if (UpdateUI) UpdateUI.init(); // ROUND290: version row + auto-update check
    if (AboutUI) AboutUI.init(); // ROUND294: toolbar button — version + manual check

    /* ROUND305 (roadmap P0-01): the command palette. Wired AFTER every other
       panel so its sources can read their real state, and re-registered after
       the chart stack boots so the symbol/timeframe/style lists are populated
       rather than read from an empty app. */
    try {
      wireSources({
        Manager, Toolbar, Settings, Theme, Undo, Compare, GoToDate,
        PineEditor, Replay, DrawSettings, RightPanel,
        /* ROUND305: these two keys are spelled differently on purpose, because
           the modules are: the FACADE is `Indicators` (the catalog) and the
           `IndicatorsUI` is the dialog/driver. The source reads
           `deps.indicators` (lowercase), so passing `Indicators` here silently
           produced ZERO indicator commands — the palette opened, showed 148
           commands and none of the 27 indicators. The E2E caught it; the unit
           suite could not, because it injects its own fakes. */
        indicators: Indicators,
        /* `UI` is the drawing facade (drawing/ui.js). It was missing from this
           call at first, so every one of the 86 "Draw …" commands armed nothing
           while reporting success — the palette looked complete. */
        UI,
        IndicatorsUI,
        /* `App.tf` is the live timeframe list (core/state.js) — it includes
           user-created custom intervals, which is the point of reading it
           instead of a constant. */
        timeframes: () => App.tf || [],
        panelTabs: () => [...document.querySelectorAll('#right-tabs .rt-btn[data-tab]')].map((b) => b.dataset.tab),
        drawGroups: () => UI.GROUPS || [],
        toolName: (id) => (DrawTools[id] && DrawTools[id].name) || id,
        /* ROUND307: lets the palette open the shortcut editor */
        shortcuts: Shortcuts,
      });
      Command.init();
      registerAll();
    } catch (e) { Log.warn('app', 'command palette failed to initialise', e) }

    /* ROUND307 (roadmap P0-03): the shortcut registry. Initialised BEFORE the
       keydown handler above needs it, and bound to the same buttons the old
       inline code called — so the ten existing shortcuts keep working, but are
       now listed in a dialog (`?`) and rebindable. */
    try {
      Shortcuts.init();
      bindDefaultHandlers({ Toolbar, IndicatorsUI, UI });
      /* ROUND352 / P13-02: `?` opens the read-only sheet.
         The tour does NOT auto-open. An initial version popped it 2.5s after boot
         and 13 E2E suites went red: a modal appearing over the app on its own is a
         blocked first action, and for automation it is a wall. It is offered ONCE
         as a quiet, dismissible strip instead — the user asks for the tour, the
         app never takes the screen from them. */
      try {
        Shortcuts.onHelp = () => HelpSheet.open();
        /* NO automatic offer. A strip that appears over the chart 2.5s after boot
           intercepted the first keystrokes — e2e_round307 lost "Ctrl+S opens Save
           Layout" and "the new chord arms Rectangle" to it. Onboarding that takes
           input on the user's behalf is worse than no onboarding; the sheet is
           reachable from `?` and from the About button, which is enough. */
        void shouldTour;
      } catch (e) { Log.debug('app', 'help sheet init failed', e); }
    } catch (e) { Log.warn('app', 'shortcut registry failed to initialise', e) }

    /* the fine print for CI: an unbound action is a shortcut that does nothing */
    try {
      for (const a of Shortcuts.actions()) {
        if (!Shortcuts._handlers.has(a.id)) Log.warn('app', 'shortcut has no handler: ' + a.id);
      }
    } catch (e) {}
    if (TimeSales) TimeSales.init();
    if (DataWindow && DataWindow.init) DataWindow.init(); /* ROUND314: copy buttons */
    if (Compare) Compare.init();
    Manager.init();
    /* ROUND299: built-in indicators are Pine scripts now, so the Indicators UI
       drives PineUI. The two modules form an import cycle, so the link is made
       here at boot rather than at module evaluation (TDZ safety). */
    try { IndicatorsUI.wirePine(PineUI); } catch (e) { Log.debug('app', 'indicator/Pine wiring failed', e) }
    Manager.applyTimezone();
    /* ROUND121 (user request): the tab strip restores/adopts AFTER the chart
       stack boots — first run adopts the live chart as tab 1 (zero behaviour
       change), saved runs restore the last active tab (which may rebuild the
       grid with a different symbol/layout through Manager.setLayout). */
    Tabs.init();
    Settings.applyAll();
    /* ROUND 74: Pine Editor panel + top-bar button (icons wired inside init) */
    if (PineEditor) PineEditor.init();
    LoginUI.init();

    /* ROUND85 (user request): trading bridge boot. Init AFTER the chart
       stack so the overlay can walk App.panes on its first tick. The chart
       (+) price menu ("Buy limit / Sell stop / Add order…") is re-wired to
       the REAL order ticket by overriding Toolbar.openOrderTicket here —
       toolbar.js keeps its demo stub untouched, the override wins.
       ROUND122: NOT booted in a detached (solo) window — see the note above. */
    if (!SOLO_MODE) {
      Trade.init();
      TradeAlerts.init(); /* ROUND85E: trade alerts arm after every state poll */
      TradeTicket.init();
      TradeDock.init();
      TradeOverlay.init();
      /* ROUND338 (P8-02): the automatic volume profile registers as a mark painter,
         so it must be in place before the first render pass. */
      try { VolumeProfileOverlay.init(); } catch (e) { Log.debug('chart', 'volume profile init failed', e); }
      try { TpoOverlay.init(); } catch (e) { Log.debug('chart', 'TPO init failed', e); }
      try { FootprintOverlay.init(); } catch (e) { Log.debug('chart', 'footprint init failed', e); }
      OneClick.init(); /* ROUND108: the per-chart Buy/Sell one-click widget */
      TradeHistory.init(); /* ROUND98 (user request): trade history on the chart + right-click toggle */
      /* ROUND86 (user request): Replay trading suite boot — AFTER the chart
         stack and the real trade stack so the demo overlay's cursor arbiter
         registers last and both overlays coexist safely */
      ReplayTrade.init();
      /* ROUND112: the Demo/Live switch — the demo broker becomes the route's
         delegate, the persisted mode paints the merged tab + panel badge */
      TradeRoute.setDemoDelegate(ReplayTrade);
      TradeRoute.init();
      Toolbar.openOrderTicket = function (pane, presetPrice, preset) {
        TradeTicket.openTicket(pane, presetPrice, preset);
      };
    } else {
      /* ROUND124 (user report "undocking a new tab strips the float Trade
         panel"): the chart-side float panel — trade management + risk
         management — now boots in DETACHED windows too, under the SAME
         per-symbol rules as the host (OneClick._designated: the first pane
         holding a symbol carries the panel, so same-symbol tabs/charts share
         one panel and a different symbol always gets its own).
         What boots here is the chart SURFACE only:
           · Trade          — the live bridge state (1.2s read-only state
                              polls + quotes + specs; the provider is one
                              process, so a second window polls it exactly
                              like a second terminal on the same account),
           · TradeOverlay   — entry/SL/TP lines for open positions,
           · OneClick       — THE FLOAT PANEL itself,
           · ReplayTrade    — the demo engine: positions/orders are
                              window-local (memory-only), and the shared
                              balance/history ledger is now written by a
                              MERGING saveAcct (trade/replaytrade.js) so two
                              windows can never stomp each other's ledger,
           · TradeRoute     — the Demo/Live facade (+ refreshMode watcher:
                              a switch flipped in the main window reaches
                              detached windows within seconds).
         Still HOST-ONLY (their surfaces live in the right panel / bottom
         dock, which a solo window does not show): TradeAlerts, TradeTicket,
         TradeDock, TradeHistory. */
      Trade.init();
      TradeOverlay.init();
      OneClick.init();
      ReplayTrade.init();
      TradeRoute.setDemoDelegate(ReplayTrade);
      TradeRoute.init();
      /* the persisted Demo/Live switch is global — a detached window adopts
         a mode flip made in the main window (silent, no toast) */
      setInterval(() => { try { TradeRoute.refreshMode(); } catch (e) { Log.debug('trade', 'trade mode refresh failed', e) } }, 2500);
    }
    GoToDate.init();
    SessionRange.init();

    /* dark/light theme: ROUND 62 (user request) — the app ALWAYS OPENS in
       dark mode. The toggle itself still works for the running session (and
       still persists), but the persisted mode is no longer restored at boot:
       every launch starts from the dark factory default. */
    Theme.apply('dark');
    document.getElementById('theme-btn').addEventListener('click', () => Theme.toggle());

    // restore the persisted right-panel tab (TV keeps the panel open);
    // ROUND112: the old 'replaytrade' tab merged into 'trade';
    // ROUND122: a detached window has no trade stack — fall back to watchlist
    RightPanel.initResize(); // ROUND40: drag the panel's left edge to resize (persists)
    const savedTabRaw = U.lsGet('mt5_rp_tab', 'watchlist');
    const savedTab = savedTabRaw === 'replaytrade' ? 'trade' : savedTabRaw;
    const effTab = SOLO_MODE && savedTab === 'trade' ? 'watchlist' : savedTab;
    if (effTab && effTab !== 'closed') {
      const btn = document.querySelector('#right-tabs .rt-btn[data-tab="' + effTab + '"]');
      if (btn) RightPanel.showTab(effTab); else RightPanel.close();
    } else {
      RightPanel.close();
    }

    // timezone button label
    document.getElementById('tz-label').textContent = TZ.shortLabel(App.tz);

    // bottom-bar clock: current time in the selected timezone (TV style), 1 Hz
    const clockTick = () => {
      const c = document.getElementById('tz-clock');
      if (c) c.textContent = TZ.nowLabel(App.tz);
    };
    clockTick();
    setInterval(clockTick, 1000);

    // the provider re-measured the broker timezone offset (login/bars/tick):
    // every time display (axis, crosshair, data window, clock) must re-render
    App.feed.onBrokerOff.push(() => {
      try { Manager.applyTimezone(); } catch (e) { Log.warn('chart', 'timezone apply failed', e) }
    });

    // Alt bypasses Magnet Mode while held (TV behaviour); reset on window blur
    const altTrack = (e) => { App.altDown = !!e.altKey; };
    document.addEventListener('keydown', altTrack, true);
    document.addEventListener('keyup', altTrack, true);
    window.addEventListener('blur', () => { App.altDown = false; });

    // global keyboard
    document.addEventListener('keydown', (e) => {
      // modal dialogs own the keyboard (tool settings / save layout)
      if (document.getElementById('draw-settings-dialog') || document.getElementById('save-layout-dialog')) return;
      /* ROUND103 BUGFIX — the chart shortcuts below used to fire while the
         user was typing. Only `/` and Alt+Shift+R checked the target, so:
           · Delete, pressed to erase a character in ANY input (the ticket's
             volume box, the dock's inline SL/TP editor, an alert price, a
             symbol search), DELETED THE SELECTED DRAWING instead — silent
             and, with Undo not always reachable, effectively destructive.
           · Ctrl+Z / Ctrl+Y in an input undid a chart DRAWING rather than
             the text edit under the caret.
           · Ctrl+S opened Save Layout on top of whatever was being typed.
         The Pine editor was immune only because its textarea calls
         stopPropagation(); the app's other ~35 inputs were not. One guard
         now covers every text surface, and the browser keeps its native
         text undo/redo because we return BEFORE preventDefault(). */
      const typing = U.isTyping(e.target);
      /* ROUND260: a modal/floating dialog is a text-edit surface too. Chart
         shortcuts (Delete / Ctrl+Z / Ctrl+S / timeframe digits) must not act on
         the chart behind it just because focus sits on a button instead of an
         input. Escape is left to the dialog's own handler.
         ROUND307 BUGFIX: `:not(.hidden)` was missing. Every dialog that is built
         at boot and merely hidden (the shortcut editor, among others) counted as
         "open", so this line returned for EVERY key press and the whole shortcut
         registry — including the ten that used to work — became dead. Caught by
         the E2E: "the NEW chord arms Rectangle - None". */
      const modalOpen = !!document.querySelector('.dialog-backdrop:not(.hidden), .ds-dialog:not(.hidden)');
      if (modalOpen && e.key !== 'Escape') return;
      /* ROUND307 (roadmap P0-03): the ten shortcuts that used to be inline
         below are now ONE table in `ui/shortcuts.js`, so they can be listed,
         rebound and conflict-checked. The guards above still run first — the
         registry must not become a second path around `typing`/`modalOpen`. */
      if (!typing && Shortcuts.handle(e)) return;
      if (Toolbar.onKey(e)) return;
    });

    // reconnect on provider loss — single-flight, indefinite retry with a
    // capped backoff. The old handler could start overlapping reconnect loops,
    // gave up permanently after ~27s (so a longer outage never healed), and
    // always sent a DEMO login after reconnect, which was wrong for MT5
    // accounts. Feed.connect() itself is also single-flight, so both layers
    // are safe against races.
    let reconnectRunning = false;
    App.feed.onClose.push(async () => {
      if (reconnectRunning) return;
      const acc = App.currentAcc;
      if (!acc) return; // never logged in (nothing to restore)
      reconnectRunning = true;
      try {
        const lab = document.getElementById('conn-label');
        const dot = document.querySelector('#conn-status .dot');
        if (lab) lab.textContent = 'Reconnecting…';
        if (dot) dot.className = 'dot yellow';
        let delay = 1000;
        for (let attempt = 1; ; attempt++) {
          await new Promise((r) => setTimeout(r, delay));
          delay = Math.min(30000, delay * 2); // 1s,2s,4s… capped at 30s forever
          /* the user switched account / logged out while we waited — the
             reload owns the next session, this loop must not log in again */
          if (App.currentAcc !== acc) return;
          if (sessionStorage.getItem('mt5Logout') === '1') return;
          /* a frozen provider (loop wedged, port still open) can never be
             healed by reconnecting — after ~30s of failures ask main to
             respawn it, then repeat rarely so a long broker outage doesn't
             restart Python every few seconds */
          if (attempt === 5 || (attempt > 5 && attempt % 15 === 0)) {
            try { await LoginUI.restartProvider(acc); } catch (e) { Log.debug('feed', 'provider restart request failed', e) }
            if (App.currentAcc !== acc) return;
          }
          try {
            await App.feed.connect();
            if (acc.mode === 'mt5' && acc.login) await App.feed.login('mt5', acc);
            else await App.feed.login('demo', {});
            if (lab) lab.textContent = acc.label || 'Connected';
            if (dot) dot.className = 'dot green';
            /* provider subscriptions are per socket — re-issue them before
               reloading bars so live ticking resumes with the new socket */
            if (Manager.resubscribeAll) Manager.resubscribeAll();
            else for (const s of App.watchlist) App.feed.subscribe(s);
            for (const p of App.panes) Manager.loadBars(p);
            return;
          } catch (e) {
            try { Log && Log.warn('feed', 'reconnect attempt failed', { attempt, error: String(e && e.message || e) }); } catch (er) {}
          }
        }
      } finally {
        reconnectRunning = false;
      }
    });

    // MT5 terminal watchdog (provider relaunches a closed terminal behind a
    // LIVE websocket): surface the state on the connection chip + heal history
    App.feed.onStatus.push((m) => {
      const lab = document.getElementById('conn-label');
      const dot = document.querySelector('#conn-status .dot');
      if (m.state === 'reconnecting') {
        if (lab) lab.textContent = 'Reconnecting…';
        if (dot) dot.className = 'dot yellow';
        /* AUDIT FIX: the provider-side watch_loop fires this same event for
           a closed terminal AND for a lost connection (e.g. the user's
           internet dropping) — mt5.terminal_info().connected goes false in
           both cases. The old copy only mentioned "terminal closed", which
           was misleading during a plain network outage. */
        if (UI && UI.toast) UI.toast('Connection to MT5 lost (terminal closed or no internet) — retrying automatically…');
      } else if (m.state === 'ok') {
        if (lab) lab.textContent = (App.currentAcc && App.currentAcc.label) || 'Connected';
        if (dot) dot.className = 'dot green';
        if (UI && UI.toast) UI.toast('MT5 terminal reconnected', 'ok');
        // history may have gaps from the dead window — refresh every chart
        // (skipped during Bar Replay so the session stays intact)
        if (Replay && Replay.isActive && Replay.isActive()) return;
        for (const p of App.panes) Manager.loadBars(p);
      }
    });

    window.addEventListener('beforeunload', () => {
      /* Drawings are saved through a 250ms debounce; flush the pending change
         so closing the app right after a drag/add cannot lose it. */
      try { App.drawings.saveNow(); } catch (e) { Log.debug('drawing', 'final drawing flush failed', e) }
      try { App.feed.close(); } catch (e) { Log.debug('feed', 'feed close on unload failed', e) }
    });

    // expose for tests / debugging — the SANCTIONED debug facade: everything
    // the E2E suite and the console ever need (no more window.* globals)
    window.__app = {
      App, Manager, Toolbar, Snapshot, Tabs, UI, Watchlist, Alerts, TimeSales, Replay,
      Settings, ObjectTree, DataWindow, Diagnostics, Compare, IndicatorsUI,
      Indicators, DrawSettings, DrawTools, Log, AppErr, TZ, Theme, Undo, Feed, U, icon, RightPanel,      /* ROUND287: `Alerts` and `Replay` used to be listed twice (harmless at
         runtime, but it hid which entries are actually intended). */
      News, PineUI, PineEditor, PineScriptsStore,
      Trade, TradeAlerts, TradeTicket, TradeDock, TradeOverlay, OneClick,
      TradeRoute, ReplayTrade, GoToDate, SessionRange,
      /* ROUND287: the Strategy Tester + its bottom dock were initialized in
         boot() but never exposed on the app facade, so no caller (tests,
         diagnostics, plugins) could reach them. */
      Tester, StratDock,
      /* ROUND290: the auto-update status row is inspectable from the facade so
         a test can assert "no update without a click". */
      UpdateUI,
      /* ROUND294: the About popup - the user-facing entry point for
         "what version is this?" and "check now". */
      AboutUI,
      /* ROUND305: the command palette registry + popup (Ctrl+K). Exposed so the
         E2E can assert which commands exist and that running one changed the
         app, instead of clicking through a popup blindly. */
      Command,
      /* ROUND307: the shortcut table — lets the E2E read the live bindings and
         assert that an override really applies, instead of guessing at keys. */
      Shortcuts,
      /* ROUND310: the named watchlists, so the E2E can drive them directly. */
      Watchlists,
      /* ROUND343 / P10-01: the drawing engine + the two new payload modules.
         Exposed so the E2E can insert an image, read the storage policy and
         normalise a pasted table without reaching into module internals. */
      Drawing: { Engine: DrawEngine, Images: DrawImages, Sticker: DrawSticker, TOOLS: DrawTools },
      /* ROUND345 / P11-02: the screener panel, so the E2E can drive a scan and
         read the table without clicking through a select box. */
      ScreenerPanel,
      /* ROUND316: the delivery channels (webhook/telegram/desktop). */
      alertDelivery: AlertDelivery,
      /* ROUND319: the order ladder, so the E2E can drive it. */
      Ladder,
      /* ROUND321: OCO / bracket orders, for the E2E and the context menus. */
      ocoApi: Oco,
      OcoView,
      /* ROUND323: history CSV export, for the E2E and the History tab. */
      HistoryCsv,
      /* ROUND326: the shareable report builders, for the E2E (the buttons live on
         the tester dock and call Tester.sharePng/shareHtml). */
      Report,
      ReportPng,
      /* ROUND327: the two-strategy comparison, for the E2E. Named apart from the
         chart-overlay Compare that already lives on this facade. */
      TesterCompare,
      PineComplete,
      PineVersions,
      Profile,
      PineGallery,
      TsFilter,
      NewsFilter,
      NewsAlerts,
      Dividends,
      ChartStyles,
      VolumeProfileOverlay,
      TpoOverlay,
      FootprintOverlay,
      DeepBacktestRunner,
      Profiler,
      HelpSheet,
      VolumeProfile,
      /* ROUND320: trailing / break-even / close-by, same reason. */
      trailingApi: TrailingApi,
      TrailUI,
    };
  }

export function onAppReady() {
    // called after successful login
    for (const p of App.panes) Manager.loadBars(p);
    News.load(); // ROUND39: the boot-time attempt runs pre-connect and is a no-op — fetch the calendar once the feed is live
  };

  document.addEventListener('DOMContentLoaded', boot);
