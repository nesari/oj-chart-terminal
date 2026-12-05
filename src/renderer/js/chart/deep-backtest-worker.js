/**
 * ROUND350 / roadmap P12d — the deep-backtest WORKER.
 *
 * The whole point of this file is the thread. `chart/deep-backtest.js` is the
 * scheduler and the report; a long run on the main thread FREEZES the chart (not
 * slow — frozen), which is the problem the roadmap names. So the run happens here,
 * in a dedicated worker, and the page talks to it through `deep-backtest-runner.js`.
 *
 * THE STRATEGY CROSSES THE BOUNDARY AS SOURCE. A function cannot be structured-
 * cloned, so the caller sends the strategy BODY as a string and this worker rebuilds
 * it with `new Function`. That is a real capability, so it is bounded: the worker
 * runs in its own scope with no DOM and no imports, and a strategy that fails
 * to compile is reported as an error message rather than taking the worker down.
 *
 * MESSAGES
 *   in : { type: 'run', bars, source, chunk, startEquity }
 *        { type: 'cancel' }
 *   out: { type: 'progress', done, total }
 *        { type: 'done', report }
 *        { type: 'error', message }
 */

import { run, report } from './deep-backtest.js';

let cancelled = false;

/** Rebuild the strategy from its source. Kept in one place so a failure is loud. */
function compileStep(source) {
  if (typeof source !== 'string' || !source.trim()) {
    throw new Error('deep-backtest worker: the strategy source is empty');
  }
  /* the body must RETURN the order (or null); `bar`, `i` and `state` are its args */
  // eslint-disable-next-line no-new-func
  const fn = new Function('bar', 'i', 'state', source);
  if (typeof fn !== 'function') throw new Error('deep-backtest worker: source did not compile to a function');
  return fn;
}

self.onmessage = async (ev) => {
  const msg = ev && ev.data;
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'cancel') { cancelled = true; return; }
  if (msg.type !== 'run') return;
  cancelled = false;
  let step = null;
  try {
    step = compileStep(msg.source);
  } catch (e) {
    self.postMessage({ type: 'error', message: String((e && e.message) || e) });
    return;
  }
  try {
    const rep = await run(msg.bars || [], {
      step: (bar, i, state) => step(bar, i, state),
      chunk: msg.chunk,
      startEquity: msg.startEquity,
      onProgress: (done, total) => self.postMessage({ type: 'progress', done, total }),
      cancelled: () => cancelled,
    });
    self.postMessage({ type: 'done', report: rep });
  } catch (e) {
    self.postMessage({ type: 'error', message: String((e && e.message) || e) });
  }
};
