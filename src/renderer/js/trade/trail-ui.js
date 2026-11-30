/**
 * Trailing / break-even settings + close-by list UI (ROUND320 / P4-02, P4-03)
 *
 * The engine lives in `trailing.js`; this is what a user touches. Two blocks in
 * the Trading tab:
 *
 *   1. TRAILING + BREAK-EVEN: a master switch each, the distance in the unit the
 *      user picked, and a live count of how many stops the runner has moved.
 *   2. CLOSE-BY: the pairs the module can find, each with the volume it would
 *      close and a button. Showing the volume is the point — "close #12 against
 *      #13" without saying HOW MUCH leaves the user guessing.
 *
 * A switch that is on but moves nothing is the failure this UI must not have, so
 * the block shows the last pass's result ("3 stops moved 2s ago"), which is also
 * the cheapest possible liveness proof.
 *
 * @module trade/trail-ui
 */

import { U } from '../core/util.js';
import { icon } from '../ui/icons.js';
import { App } from '../../../core/state.js';
import { Log } from '../../../core/logger.js';
import { TrailingCfg, TrailingRunner, closeByPairs, closeByVolume, planUpdates } from './trailing.js';

const TrailUI = {
  _paintTimer: null,

  /** Where the prices and positions come from — injected by the dock. */
  wire(deps) {
    this._deps = deps || {};
  },

  init() {
    this.render();
    this.startRunner();
    /* repaint the "last pass" line twice a second; the runner itself is 1s */
    if (!this._paintTimer) this._paintTimer = setInterval(() => this.paintStatus(), 500);
    return true;
  },

  startRunner() {
    const d = this._deps || {};
    TrailingRunner.start({
      positions: d.positions || (() => []),
      prices: d.prices || (() => ({})),
      modify: d.modify || (() => null),
      log: (lvl, msg) => { try { Log.warn('trade', msg); } catch (e) {} },
    });
  },

  stopRunner() { TrailingRunner.stop(); },

  /** The status line: proof the runner is alive and what it last did. */
  paintStatus() {
    const el = document.getElementById('trail-status');
    if (!el) return;
    const cfg = TrailingCfg.load();
    if (!cfg.trailing.enabled && !cfg.breakEven.enabled) {
      el.textContent = 'Both are off — no stop is being moved.';
      el.classList.remove('ts-live');
      return;
    }
    if (!TrailingRunner.isRunning()) {
      el.textContent = 'On, but the runner is not running — nothing will move.';
      el.classList.remove('ts-live');
      return;
    }
    const plan = TrailingRunner._lastPlan || [];
    el.textContent = plan.length
      ? `${plan.length} stop${plan.length === 1 ? '' : 's'} to move`
      : 'On, nothing to move right now.';
    el.classList.add('ts-live');
  },

  render() {
    this.renderTrail();
    this.renderCloseBy();
    this.paintStatus();
  },

  renderTrail() {
    const box = document.getElementById('trail-settings');
    if (!box) return;
    const cfg = TrailingCfg.load();
    const open = TrailUI._open === true;
    U.clear(box);
    const card = U.el('div', 'al-card' + (open ? ' al-open' : ''), box);
    const head = U.el('div', 'al-head', card);
    head.innerHTML = `<span class="al-ico">${icon('shield')}</span>`
      + '<span class="al-t">Trailing stop &amp; break-even</span>'
      + `<span class="al-tag">${cfg.trailing.enabled || cfg.breakEven.enabled ? 'on' : 'off'}</span>`
      + `<span class="al-chev">${icon('chevdown')}</span>`;
    head.addEventListener('click', () => {
      TrailUI._open = !open;
      TrailUI.render();
    });
    /* ROUND320: the STATUS LINE lives outside the collapsible body. A switch that
       is on but moves nothing is the failure this UI must not have, and a proof
       you have to expand the card to see is not proof. */
    const statusOuter = U.el('div', 'trail-status', card);
    statusOuter.id = 'trail-status';
    if (!open) { this.paintStatus(); return; }
    const body = U.el('div', 'al-body', card);

    /* ---- trailing ---- */
    const trRow = U.el('label', 'pine-inp pine-check', body);
    const trOn = U.el('input', '', trRow);
    trOn.type = 'checkbox';
    trOn.checked = !!cfg.trailing.enabled;
    U.el('span', '', trRow).textContent = 'Trail the stop loss';
    trOn.addEventListener('change', () => {
      const c = TrailingCfg.load();
      c.trailing.enabled = trOn.checked;
      TrailingCfg.save(c);
      TrailUI.render();
    });

    const modeRow = U.el('div', 'trail-row', body);
    modeRow.innerHTML = '<span>Measured in</span>';
    const modeSel = U.el('select', 'trail-sel', modeRow);
    for (const [v, l] of [['points', 'Points'], ['price', 'Price'], ['atr', 'ATR ×']]) {
      const o = U.el('option', '', modeSel);
      o.value = v; o.textContent = l;
      if (cfg.trailing.mode === v) o.selected = true;
    }
    modeSel.addEventListener('change', () => {
      const c = TrailingCfg.load();
      c.trailing.mode = modeSel.value;
      TrailingCfg.save(c);
      TrailUI.render();
    });

    /* only the field for the chosen unit: three inputs for one number is noise */
    const numRow = U.el('div', 'trail-row', body);
    const label = cfg.trailing.mode === 'points' ? 'Distance (points)'
      : cfg.trailing.mode === 'price' ? 'Distance (price)' : 'ATR multiplier';
    numRow.innerHTML = `<span>${label}</span>`;
    const numInp = U.el('input', 'trail-num', numRow);
    numInp.type = 'text';
    numInp.spellcheck = false;
    numInp.value = String(cfg.trailing.mode === 'points' ? cfg.trailing.points
      : cfg.trailing.mode === 'price' ? cfg.trailing.distance : cfg.trailing.atrMult);
    numInp.addEventListener('change', () => {
      const c = TrailingCfg.load();
      const v = parseFloat(numInp.value);
      if (!isFinite(v) || v <= 0) {
        numInp.style.borderColor = '#f23645';
        return;
      }
      numInp.style.borderColor = '';
      if (c.trailing.mode === 'points') c.trailing.points = v;
      else if (c.trailing.mode === 'price') c.trailing.distance = v;
      else c.trailing.atrMult = v;
      TrailingCfg.save(c);
    });

    /* ---- break-even ---- */
    const beRow = U.el('label', 'pine-inp pine-check', body);
    const beOn = U.el('input', '', beRow);
    beOn.type = 'checkbox';
    beOn.checked = !!cfg.breakEven.enabled;
    U.el('span', '', beRow).textContent = 'Move to break-even after profit';
    beOn.addEventListener('change', () => {
      const c = TrailingCfg.load();
      c.breakEven.enabled = beOn.checked;
      TrailingCfg.save(c);
      TrailUI.render();
    });
    const beNumRow = U.el('div', 'trail-row', body);
    beNumRow.innerHTML = '<span>Trigger (points)</span>';
    const beInp = U.el('input', 'trail-num', beNumRow);
    beInp.type = 'text';
    beInp.spellcheck = false;
    beInp.value = String(cfg.breakEven.triggerPoints);
    beInp.addEventListener('change', () => {
      const c = TrailingCfg.load();
      const v = parseFloat(beInp.value);
      if (!isFinite(v) || v <= 0) { beInp.style.borderColor = '#f23645'; return; }
      beInp.style.borderColor = '';
      c.breakEven.triggerPoints = v;
      TrailingCfg.save(c);
    });

    const status = U.el('div', 'trail-status', body);
    this.paintStatus();
  },

  renderCloseBy() {
    const box = document.getElementById('closeby-list');
    if (!box) return;
    const pairs = closeByPairs((this._deps && this._deps.positions) ? this._deps.positions() : []);
    U.clear(box);
    if (!pairs.length) return;
    const card = U.el('div', 'al-card al-open', box);
    const head = U.el('div', 'al-head', card);
    head.innerHTML = `<span class="al-ico">${icon('exchange')}</span>`
      + `<span class="al-t">Hedged positions</span>`
      + `<span class="al-tag">${pairs.length}</span>`;
    const body = U.el('div', 'al-body', card);
    for (const pr of pairs) {
      const row = U.el('div', 'trail-row cb-row', body);
      const txt = U.el('span', 'cb-txt', row);
      txt.textContent = `${pr.symbol}: #${pr.buy.ticket} ↔ #${pr.sell.ticket}`;
      const vol = U.el('span', 'cb-vol', row);
      /* the volume is shown because the button's effect must be predictable */
      vol.textContent = closeByVolume(pr) + ' lots';
      const b = U.el('button', 'mini-btn cb-btn', row);
      b.type = 'button';
      b.textContent = 'Close by';
      b.title = `Close ${closeByVolume(pr)} lots of #${pr.buy.ticket} against #${pr.sell.ticket}`;
      b.addEventListener('click', () => {
        const d = this._deps || {};
        if (!d.closeBy) {
          if (U.toast) U.toast('Close-by is not available in this build', 'warn');
          return;
        }
        Promise.resolve(d.closeBy(pr))
          .then(() => { if (U.toast) U.toast('Closed by: ' + pr.symbol, 'ok'); TrailUI.render(); })
          .catch((e) => { if (U.toast) U.toast('Close-by failed: ' + ((e && e.message) || e), 'err'); });
      });
    }
  },
};

export { TrailUI };
