/**
 * ROUND350 / roadmap P12d — the deep-backtest runner (the UI side of the worker).
 *
 * Owns the worker's lifecycle and the PROGRESS/CANCEL contract. Three rules, each
 * because the alternative is a modal dialog the user cannot escape:
 *
 *  1. ONE RUN AT A TIME. A second run while one is going either queues behind the
 *     first (no feedback) or runs in parallel (twice the CPU for no gain). Starting
 *     a run that is already running is refused with a reason.
 *
 *  2. CANCEL IS A MESSAGE, NOT A KILL. The worker polls `cancelled` between chunks,
 *     so it stops at a safe boundary and still posts a report. Terminating the
 *     worker would lose the partial result and any position state.
 *
 *  3. A WORKER THAT DIES IS NOT A HANG. `onerror`/`onmessageerror` and a watchdog
 *     turn a crashed worker into an error result, so the UI never waits forever.
 *
 * The runner also OWNS THE FALLBACK: in a host without `Worker` (a Node test, an
 * old webview) it runs the SAME core inline. That keeps the feature working and,
 * more importantly, keeps the code path exercised where the worker cannot be.
 *
 * @module chart/deep-backtest-runner
 */

import { Log } from '../../../core/logger.js';
import { DeepBacktest } from './deep-backtest.js';

const WATCHDOG_MS = 120000;   // a run that produces nothing for two minutes is dead

const DeepBacktestRunner = {
  _worker: null,
  _running: false,
  _onProgress: null,
  _onDone: null,
  _watchdog: null,

  /** Is a run in flight? */
  busy() { return this._running; },

  /** Can this host use a real worker? */
  workerAvailable() {
    try { return typeof Worker === 'function' && typeof Blob === 'function' && typeof URL !== 'undefined' && !!URL.createObjectURL; }
    catch (e) { return false; }
  },

  _makeWorker() {
    if (!this.workerAvailable()) return null;
    try {
      /* the worker is a module; the app is served from src/, so the relative path
         resolves the same way the page's other imports do */
      const w = new Worker(new URL('./deep-backtest-worker.js', import.meta.url), { type: 'module' });
      return w;
    } catch (e) {
      Log.debug('chart', 'deep-backtest worker unavailable, running inline', e);
      return null;
    }
  },

  _stopWatchdog() { if (this._watchdog) { clearTimeout(this._watchdog); this._watchdog = null; } },

  _startWatchdog(onFail) {
    this._stopWatchdog();
    this._watchdog = setTimeout(() => {
      this._stopWatchdog();
      try { if (this._worker) this._worker.terminate(); } catch (e) {}
      this._worker = null;
      this._running = false;
      onFail(new Error('the deep backtest produced no output for ' + Math.round(WATCHDOG_MS / 1000) + 's'));
    }, WATCHDOG_MS);
  },

  /**
   * Run a strategy over `bars`, off the main thread when possible.
   *
   * @param {object} opts
   *   bars        the long range
   *   source      the strategy body as a string (return an order or null)
   *   chunk       bars between progress reports
   *   startEquity
   *   onProgress(done,total)
   *   onDone(report)
   *   onError(message)
   * @returns {Promise<{ok: true, report}|{ok: false, reason}>}
   */
  async start(opts) {
    const o = opts || {};
    if (this._running) return Promise.resolve({ ok: false, reason: 'a deep backtest is already running' });
    this._running = true;
    this._onProgress = typeof o.onProgress === 'function' ? o.onProgress : null;
    this._onDone = typeof o.onDone === 'function' ? o.onDone : null;
    const onError = typeof o.onError === 'function' ? o.onError : null;
    const fail = (msg) => {
      this._stopWatchdog();
      this._running = false;
      if (onError) { try { onError(String(msg)); } catch (e) {} }
    };

    const worker = this._makeWorker();
    if (!worker) {
      /* the inline fallback: same core, same callbacks, just on this thread */
      try {
        const rep = await DeepBacktest.run(o.bars, {
          step: this._compile(o.source),
          chunk: o.chunk,
          startEquity: o.startEquity,
          onProgress: (d, t) => { if (this._onProgress) this._onProgress(d, t); },
        });
        this._running = false;
        if (this._onDone) this._onDone(rep);
        return Promise.resolve({ ok: true, report: rep, inline: true });
      } catch (e) {
        const reason = String((e && e.message) || e);
        fail(reason);
        return Promise.resolve({ ok: false, reason });
      }
    }

    this._worker = worker;
    return new Promise((resolve) => {
      const finish = (result) => {
        this._stopWatchdog();
        this._running = false;
        try { worker.terminate(); } catch (e) {}
        if (this._worker === worker) this._worker = null;
        resolve(result);
      };
      worker.onmessage = (ev) => {
        const m = ev && ev.data;
        if (!m || typeof m !== 'object') return;
        this._startWatchdog((err) => { fail(err.message); finish({ ok: false, reason: err.message }); });
        if (m.type === 'progress') { if (this._onProgress) { try { this._onProgress(m.done, m.total); } catch (e) {} } return; }
        if (m.type === 'error') {
          const reason = String(m.message || 'the strategy failed');
          fail(reason);
          finish({ ok: false, reason });
          return;
        }
        if (m.type === 'done') {
          if (this._onDone) { try { this._onDone(m.report); } catch (e) {} }
          finish({ ok: true, report: m.report });
        }
      };
      worker.onerror = (ev) => {
        const reason = 'deep-backtest worker error: ' + String((ev && ev.message) || 'unknown');
        fail(reason);
        finish({ ok: false, reason });
      };
      worker.onmessageerror = () => {
        const reason = 'deep-backtest worker message could not be deserialised';
        fail(reason);
        finish({ ok: false, reason });
      };
      this._startWatchdog((err) => { fail(err.message); finish({ ok: false, reason: err.message }); });
      try {
        worker.postMessage({ type: 'run', bars: o.bars, source: o.source, chunk: o.chunk, startEquity: o.startEquity });
      } catch (e) {
        const reason = String((e && e.message) || e);
        fail(reason);
        finish({ ok: false, reason });
      }
    });
  },

  /** Ask the running backtest to stop at the next chunk boundary. */
  cancel() {
    if (!this._running) return false;
    if (this._worker) {
      try { this._worker.postMessage({ type: 'cancel' }); } catch (e) {}
      return true;
    }
    /* the inline path cannot be interrupted mid-chunk; the run finishes and the
       caller sees `cancelled: false`, which is honest about what happened */
    return false;
  },

  /** Tear the worker down (a page unload, or a test). */
  dispose() {
    this._stopWatchdog();
    if (this._worker) { try { this._worker.terminate(); } catch (e) {} this._worker = null; }
    this._running = false;
  },

  /** Compile a strategy body for the inline path (the worker compiles its own). */
  _compile(source) {
    if (typeof source !== 'string' || !source.trim()) throw new Error('the strategy source is empty');
    // eslint-disable-next-line no-new-func
    return new Function('bar', 'i', 'state', source);
  },
};

export { DeepBacktestRunner };
