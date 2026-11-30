/**
 * DOM -> PNG without a library (ROUND326 / roadmap P5-03)
 *
 * WHY THIS EXISTS AT ALL. `Toolbar.Snapshot` captures the CHART, and it works
 * because a chart is `<canvas>`: `drawImage` the live pixels and you are done. The
 * tester Overview is DOM — divs, spans, SVGs — and there is no canvas to copy. The
 * roadmap names `Toolbar.Snapshot` as the PATTERN (the capture-and-save
 * plumbing), not as a function that can be called on a DOM panel.
 *
 * Adding html2canvas was the obvious alternative and was rejected: it is a ~50KB
 * dependency that re-implements CSS layout, it has to be re-validated on every
 * Electron upgrade, and it silently produces WRONG output for anything it does not
 * support (a page that "exports" but loses the numbers is worse than no export).
 *
 * SO THE DRAWN CONTENT IS REBUILT FROM THE DATA. The report already knows every
 * number, every label and the colour classes; drawing them onto a canvas is
 * deterministic, testable, theme-aware and dependency-free. Text layout is the only
 * thing this module implements, and it does so with an explicit measure():
 *
 *   header   strategy title, range, capital
 *   cards    the six headline numbers (greatest drawdown, return, trades…)
 *   equity   the curve from the same series the HTML report embeds
 *   summary  the All/Long/Short table
 *
 * `layout()` is pure: it returns the ops (text, rule, polyline) and the total
 * height. `paint()` applies them to a canvas 2D context. Splitting them is what
 * lets the unit gate check the CONTENT and the GEOMETRY without a browser.
 *
 * @module panels/report-png
 */

import { perfRows } from './tester-csv.js';
import { Report } from './tester-report.js';

/** The colour palette, mirroring the report's CSS so the two artefacts match. */
function palette(dark) {
  return dark
    ? { bg: '#0f0f0f', panel: '#171717', text: '#d1d4dc', dim: '#787b86', border: '#2a2a2a', pos: '#089981', neg: '#f23645', accent: '#2962ff' }
    : { bg: '#ffffff', panel: '#fafafa', text: '#131722', dim: '#787b86', border: '#e0e3eb', pos: '#089981', neg: '#f23645', accent: '#2962ff' };
}

const W = 820;
const PAD = 22;

/**
 * Measure text. Injected so the pure layout can run without a canvas: the unit gate
 * uses a deterministic approximation (0.55em per char), the browser uses
 * `ctx.measureText`. Neither is "right"; both are consistent, which is what makes a
 * layout reproducible.
 */
function approx(ctxLike, text, size, bold) {
  if (ctxLike && typeof ctxLike === 'function') {
    try { return ctxLike(text, size, bold); } catch (e) { /* fall through */ }
  }
  return String(text).length * size * (bold ? 0.60 : 0.55);
}

/** Wrap `text` to `maxW`. Returns the lines; never truncates silently — the caller
 *  decides, because a cut-off number is worse than a wrapped one. */
function wrap(measure, text, maxW, size, bold) {
  const words = String(text == null ? '' : text).split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines = [];
  let cur = words[0];
  for (let i = 1; i < words.length; i++) {
    const next = cur + ' ' + words[i];
    if (measure(next, size, bold) <= maxW) cur = next;
    else { lines.push(cur); cur = words[i]; }
  }
  lines.push(cur);
  return lines;
}

const ReportPng = {
  W,

  /**
   * Build the drawing plan. Pure: `measure` is the only injected capability.
   * Returns `{ width, height, ops, palette }` where each op is
   * `{ k: 'text'|'rule'|'poly'|'rect', ... }`.
   */
  layout(rep, opts) {
    const o = opts || {};
    const measure = (t, s, b) => approx(o.measure, t, s, b);
    const pal = palette(o.dark !== false);
    const r = rep || {};
    const ops = [];
    let y = PAD;

    /* ---- header ---- */
    const titleLines = wrap(measure, String(r.title || 'Strategy'), W - 2 * PAD, 17, true);
    for (const line of titleLines) {
      ops.push({ k: 'text', x: PAD, y: y + 15, text: line, size: 17, bold: true, color: pal.text });
      y += 22;
    }
    const from = r.fromTime != null ? new Date(r.fromTime * 1000).toISOString().slice(0, 10) : null;
    const to = r.toTime != null ? new Date(r.toTime * 1000).toISOString().slice(0, 10) : null;
    const metaBits = [];
    if (from || to) metaBits.push(`Backtest ${from || '?'} -> ${to || '?'}`);
    if (r.barCount) metaBits.push(`${r.barCount} bars`);
    if (r.initialCapital) metaBits.push(`capital ${Report.money(r.initialCapital, r.currency || '')}`);
    if (metaBits.length) {
      ops.push({ k: 'text', x: PAD, y: y + 10, text: metaBits.join('  ·  '), size: 11, bold: false, color: pal.dim });
      y += 16;
    }
    y += 10;

    /* ---- headline cards, two per row ---- */
    const cards = Report.headline(r);
    const gap = 10;
    const cardW = (W - 2 * PAD - gap) / 2;
    const cardH = 44;
    for (let i = 0; i < cards.length; i += 2) {
      for (let j = 0; j < 2 && i + j < cards.length; j++) {
        const c = cards[i + j];
        const x = PAD + j * (cardW + gap);
        ops.push({ k: 'rect', x, y, w: cardW, h: cardH, fill: pal.panel, stroke: pal.border });
        ops.push({ k: 'text', x: x + 10, y: y + 15, text: String(c.label).toUpperCase(), size: 9.5, bold: false, color: pal.dim });
        ops.push({ k: 'text', x: x + 10, y: y + 32, text: String(c.value), size: 15, bold: true,
          color: /neg/.test(c.cls) ? pal.neg : (/pos/.test(c.cls) ? pal.pos : pal.text) });
      }
      y += cardH + gap;
    }
    y += 6;

    /* ---- equity curve ---- */
    const perf = r.perf || {};
    const cap = (typeof perf.capital === 'number' && isFinite(perf.capital)) ? perf.capital : 0;
    const eq = (perf.equity || [])
      .filter((p) => p && isFinite(p.t) && typeof p.v === 'number' && isFinite(p.v))
      .map((p) => ({ t: p.t, v: p.v - cap }));
    ops.push({ k: 'text', x: PAD, y: y + 12, text: 'EQUITY', size: 10, bold: true, color: pal.dim });
    y += 20;
    const chartH = 150;
    if (eq.length > 1) {
      let mn = Infinity, mx = -Infinity;
      for (const p of eq) { if (p.v < mn) mn = p.v; if (p.v > mx) mx = p.v; }
      if (mx - mn < 1e-9) { mn -= 1; mx += 1; }
      const t0 = eq[0].t, t1 = eq[eq.length - 1].t;
      const X = (t) => PAD + ((t - t0) / Math.max(1e-9, t1 - t0)) * (W - 2 * PAD);
      const Y = (v) => y + (1 - (v - mn) / (mx - mn)) * chartH;
      ops.push({ k: 'rect', x: PAD, y, w: W - 2 * PAD, h: chartH, fill: pal.panel, stroke: pal.border });
      if (mn < 0 && mx > 0) ops.push({ k: 'rule', x1: PAD, x2: W - PAD, y: Y(0), color: pal.border });
      ops.push({ k: 'poly', points: eq.map((p) => ({ x: X(p.t), y: Y(p.v) })), color: pal.accent, width: 2 });
      y += chartH + 14;
    }

    /* ---- the summary table ---- */
    ops.push({ k: 'text', x: PAD, y: y + 12, text: 'PERFORMANCE SUMMARY', size: 10, bold: true, color: pal.dim });
    y += 22;
    const colMetric = PAD;
    const colAll = W - PAD - 3 * 96;
    const colLong = W - PAD - 2 * 96;
    const colShort = W - PAD - 96;
    const head = (text, x) => ops.push({ k: 'text', x, y: y + 10, text, size: 9.5, bold: true, color: pal.dim, align: x === colMetric ? 'left' : 'right' });
    head('METRIC', colMetric); head('ALL', colAll); head('LONG', colLong); head('SHORT', colShort);
    y += 16;
    ops.push({ k: 'rule', x1: PAD, x2: W - PAD, y, color: pal.border });
    y += 5;
    const rows = perfRows(r);
    /* a row that does not fit is WRAPPED, not dropped: a shared report missing its
       last three rows is a report that lies by omission */
    for (const row of rows) {
      const labelLines = wrap(measure, row.label, colAll - colMetric - 10, 10.5, false);
      const lineH = 13;
      const rowH = Math.max(lineH, labelLines.length * lineH);
      for (let i = 0; i < labelLines.length; i++) {
        ops.push({ k: 'text', x: colMetric, y: y + 10 + i * lineH, text: labelLines[i], size: 10.5, bold: false, color: pal.text, align: 'left' });
      }
      const cell = (v, x, cls) => ops.push({
        k: 'text', x, y: y + 10, text: String(v), size: 10.5, bold: false, align: 'right',
        color: /neg/.test(cls || '') ? pal.neg : (/pos/.test(cls || '') ? pal.pos : pal.text),
      });
      cell(row.a, colAll, row.ac);
      cell(row.l, colLong, row.lc);
      cell(row.s, colShort, row.sc);
      y += rowH + 3;
      if (rows.indexOf(row) % 6 === 5) { /* light zebra rules keep a long table readable */
        ops.push({ k: 'rule', x1: PAD, x2: W - PAD, y, color: pal.border });
        y += 1;
      }
    }

    /* ---- footer ---- */
    y += 8;
    ops.push({ k: 'rule', x1: PAD, x2: W - PAD, y, color: pal.border });
    y += 6;
    ops.push({ k: 'text', x: PAD, y: y + 10, text: 'Generated by OJchart', size: 9, bold: false, color: pal.dim });
    y += 18 + PAD;

    return { width: W, height: Math.ceil(y), ops, palette: pal };
  },

  /**
   * Draw the plan onto a real 2D context. `scale` is the device pixel ratio: the
   * caller sets canvas.width = W*scale, then this scales the context ONCE so every
   * op keeps writing CSS pixels.
   */
  paint(ctx, plan, scale) {
    const k = Math.max(1, Number(scale) || 1);
    ctx.save();
    ctx.scale(k, k);
    ctx.fillStyle = plan.palette.bg;
    ctx.fillRect(0, 0, plan.width, plan.height);
    for (const op of plan.ops) {
      if (op.k === 'rect') {
        ctx.fillStyle = op.fill || 'transparent';
        ctx.fillRect(op.x, op.y, op.w, op.h);
        if (op.stroke) { ctx.strokeStyle = op.stroke; ctx.lineWidth = 1; ctx.strokeRect(op.x + 0.5, op.y + 0.5, op.w - 1, op.h - 1); }
      } else if (op.k === 'rule') {
        ctx.strokeStyle = op.color;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(op.x1, op.y + 0.5);
        ctx.lineTo(op.x2, op.y + 0.5);
        ctx.stroke();
      } else if (op.k === 'poly') {
        if (!op.points || op.points.length < 2) continue;
        ctx.strokeStyle = op.color;
        ctx.lineWidth = op.width || 1;
        ctx.beginPath();
        op.points.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
        ctx.stroke();
      } else if (op.k === 'text') {
        ctx.fillStyle = op.color;
        ctx.font = (op.bold ? '600 ' : '400 ') + op.size + 'px "Segoe UI", Arial, sans-serif';
        ctx.textAlign = op.align === 'right' ? 'right' : 'left';
        ctx.textBaseline = 'alphabetic';
        ctx.fillText(op.text, op.x, op.y);
      }
    }
    ctx.restore();
    return plan;
  },

  /** Compose a data URL. Returns null when there is nothing to draw. */
  render(rep, opts) {
    const o = opts || {};
    try {
      const plan = this.layout(rep, o);
      if (!plan.ops.length) return null;
      const scale = Math.max(1, Math.min(3, Number(o.scale) || (window.devicePixelRatio || 1)));
      const cv = document.createElement('canvas');
      cv.width = Math.round(plan.width * scale);
      cv.height = Math.round(plan.height * scale);
      const ctx = cv.getContext('2d');
      if (!ctx) return null;
      this.paint(ctx, plan, scale);
      return cv.toDataURL('image/png');
    } catch (e) {
      return null;
    }
  },

  /** `overview-<strategy>-<yyyyMMdd-HHmm>.png` */
  fileName(title, atMs) {
    const slug = String(title || 'strategy').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'strategy';
    const d = new Date(atMs == null ? Date.now() : atMs);
    const p = (n) => String(n).padStart(2, '0');
    return 'overview-' + slug + '-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) +
      '-' + p(d.getHours()) + p(d.getMinutes()) + '.png';
  },
};

export { ReportPng, palette };
