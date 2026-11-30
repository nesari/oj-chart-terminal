/**
 * Shareable test report (ROUND326 / roadmap P5-03)
 *
 * Two artefacts, because they answer two different needs:
 *
 *   1. A PNG of the Overview panel — for a chat message. It is the PANEL, not the
 *      whole window: a full-screen grab carries the toolbar, the tab strip and
 *      whatever the user had half-open, and the reader has to find the numbers.
 *      Only the strategy box is captured.
 *
 *   2. A SELF-CONTAINED HTML file — for "here is my strategy, look at the stats".
 *      ONE file, no assets, no network: inline CSS, inline SVG, and the panel
 *      snapshot embedded as a data URI. A report that needs the app to be installed
 *      (or that silently breaks when a CDN moves) is not shareable.
 *
 * THE HTML IS BUILT HERE AS A PURE FUNCTION so it can be tested without a DOM, and
 * so the escaping is in one place. Every value from the report goes through
 * `esc()`: a strategy TITLE is user text, and a title containing `<script>` must
 * render as text in the shared file, not execute in the recipient's browser.
 *
 * @module panels/tester-report
 */

import { perfRows, summaryOf } from './tester-csv.js';

/** HTML-escape. Every dynamic value in the report passes through this. */
function esc(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Money for a human, at a sane precision (the file is for reading, not summing —
 *  the CSV export exists for that). */
function money(v, cur) {
  if (v == null || (typeof v === 'number' && !isFinite(v))) return '—';
  const n = Number(v);
  if (!isFinite(n)) return '—';
  const a = Math.abs(n);
  const body = a >= 10000 ? (Math.round(n / 100) / 10) + 'K' : n.toFixed(2);
  return body + (cur ? ' ' + cur : '');
}

function pct(v) {
  const n = Number(v);
  return isFinite(n) ? ((Math.round(n * 100) / 100).toFixed(2) + '%') : '—';
}

const Report = {
  esc, money, pct,

  /** The headline numbers, in the order a stranger reads them. */
  headline(rep) {
    const S = summaryOf(rep);
    const r = rep || {};
    const cap = r.initialCapital || 0;
    const net = S.all.net;
    return [
      { label: 'Net Profit', value: money(net, r.currency), cls: net >= 0 ? 'pos' : 'neg' },
      { label: 'Return', value: pct(cap > 0 ? (net / cap) * 100 : 0), cls: net >= 0 ? 'pos' : 'neg' },
      { label: 'Max Drawdown', value: pct(S.shared.maxDDPct || 0), cls: 'neg' },
      { label: 'Total Trades', value: String(S.all.n), cls: '' },
      { label: 'Percent Profitable', value: pct(S.all.winPct), cls: '' },
      { label: 'Profit Factor',
        value: S.all.profitFactor === Infinity ? '∞' : (isFinite(S.all.profitFactor) ? (Math.round(S.all.profitFactor * 1000) / 1000).toFixed(3) : '—'),
        cls: '' },
    ];
  },

  /**
   * An inline SVG of the equity curve (relative PnL), so the HTML carries the
   * shape of the strategy, not only its numbers. Drawn at a fixed viewBox and
   * scaled by CSS — no JS, nothing to execute.
   */
  equitySvg(rep, opts) {
    const o = opts || {};
    const W = 640, H = 200, P = 8;
    const perf = (rep && rep.perf) || {};
    const cap = (typeof perf.capital === 'number' && isFinite(perf.capital)) ? perf.capital : 0;
    const eq = (perf.equity || [])
      .filter((p) => p && isFinite(p.t) && typeof p.v === 'number' && isFinite(p.v))
      .map((p) => ({ t: p.t, v: p.v - cap }));
    if (eq.length < 2) return '';
    let mn = Infinity, mx = -Infinity;
    for (const p of eq) { if (p.v < mn) mn = p.v; if (p.v > mx) mx = p.v; }
    if (!isFinite(mn) || !isFinite(mx)) return '';
    if (mx - mn < 1e-9) { mn -= 1; mx += 1; }
    const t0 = eq[0].t, t1 = eq[eq.length - 1].t;
    const X = (t) => P + ((t - t0) / Math.max(1e-9, t1 - t0)) * (W - 2 * P);
    const Y = (v) => P + (1 - (v - mn) / (mx - mn)) * (H - 2 * P);
    let pts = '';
    for (const p of eq) pts += (Math.round(X(p.t) * 10) / 10) + ',' + (Math.round(Y(p.v) * 10) / 10) + ' ';
    /* the zero line only when the curve crosses it, like the live chart */
    const zero = (mn < 0 && mx > 0)
      ? `<line x1="${P}" y1="${(Math.round(Y(0) * 10) / 10)}" x2="${W - P}" y2="${(Math.round(Y(0) * 10) / 10)}" stroke="#787b86" stroke-opacity=".45" stroke-width="1"/>`
      : '';
    const cls = o.dark ? '#2962ff' : '#2962ff';
    return `<svg class="eq" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Equity curve">`
      + `<rect x="0" y="0" width="${W}" height="${H}" fill="none"/>`
      + zero
      + `<polyline fill="none" stroke="${cls}" stroke-width="2" points="${pts.trim()}"/></svg>`;
  },

  /** Inline CSS. No external sheet, no font fetch — the file must open offline. */
  css(dark) {
    const t = dark
      ? { bg: '#0f0f0f', panel: '#171717', text: '#d1d4dc', dim: '#787b86', border: '#2a2a2a', pos: '#089981', neg: '#f23645' }
      : { bg: '#ffffff', panel: '#fafafa', text: '#131722', dim: '#787b86', border: '#e0e3eb', pos: '#089981', neg: '#f23645' };
    return `
body{margin:0;background:${t.bg};color:${t.text};font:13px/1.5 "Segoe UI",Arial,sans-serif}
.wrap{max-width:760px;margin:0 auto;padding:24px}
h1{font-size:17px;margin:0 0 2px}
.meta{color:${t.dim};font-size:11.5px;margin-bottom:18px}
.cards{display:flex;flex-wrap:wrap;gap:10px;margin-bottom:18px}
.card{flex:1 1 160px;background:${t.panel};border:1px solid ${t.border};border-radius:7px;padding:9px 11px}
.card .k{color:${t.dim};font-size:10.5px;text-transform:uppercase;letter-spacing:.04em}
.card .v{font-size:16px;font-weight:600;margin-top:2px;font-variant-numeric:tabular-nums}
.pos{color:${t.pos}} .neg{color:${t.neg}}
h2{font-size:12.5px;text-transform:uppercase;letter-spacing:.05em;color:${t.dim};margin:22px 0 8px;font-weight:600}
svg.eq{width:100%;height:auto;display:block;background:${t.panel};border:1px solid ${t.border};border-radius:7px}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
th,td{text-align:right;padding:4px 8px;border-bottom:1px solid ${t.border};font-size:11.5px}
th:first-child,td:first-child{text-align:left}
th{color:${t.dim};font-weight:600;font-size:10.5px;text-transform:uppercase;letter-spacing:.03em}
img.snap{max-width:100%;border:1px solid ${t.border};border-radius:7px;display:block}
.foot{margin-top:22px;color:${t.dim};font-size:10.5px}
@media print{body{background:#fff;color:#000}.card,svg.eq,img.snap{border-color:#ccc}}
`;
  },

  /**
   * The whole document, as ONE string.
   *
   * `opts.snapshot` is a PNG data URI (from the Overview capture) and is embedded
   * directly — the file stays self-contained. `opts.dark` picks the palette so the
   * shared file matches what the sender was looking at.
   */
  html(rep, opts) {
    const o = opts || {};
    const r = rep || {};
    const dark = o.dark !== false;
    const cur = r.currency || '';
    const title = String(r.title || 'Strategy');
    const from = r.fromTime != null ? new Date(r.fromTime * 1000).toISOString().slice(0, 10) : '—';
    const to = r.toTime != null ? new Date(r.toTime * 1000).toISOString().slice(0, 10) : '—';
    const cards = this.headline(rep).map((c) =>
      `<div class="card"><div class="k">${esc(c.label)}</div>` +
      `<div class="v ${c.cls}">${esc(c.value)}</div></div>`).join('');
    const svg = this.equitySvg(rep, { dark });
    const rows = perfRows(rep);
    const table = rows.map((row) =>
      `<tr><td>${esc(row.label)}</td><td class="${clip(row.ac)}">${esc(row.a)}</td>` +
      `<td class="${clip(row.lc)}">${esc(row.l)}</td><td class="${clip(row.sc)}">${esc(row.s)}</td></tr>`).join('');
    const snap = o.snapshot
      ? `<h2>Overview</h2><img class="snap" alt="Overview panel" src="${esc(o.snapshot)}">`
      : '';
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} — backtest report</title>
<style>${this.css(dark)}</style>
</head><body><div class="wrap">
<h1>${esc(title)}</h1>
<div class="meta">Backtest ${esc(from)} → ${esc(to)}${r.barCount ? ' · ' + esc(r.barCount) + ' bars' : ''}` +
      `${r.initialCapital ? ' · capital ' + esc(money(r.initialCapital, cur)) : ''}</div>
<div class="cards">${cards}</div>${snap}
<h2>Equity</h2>${svg}
<h2>Performance summary</h2>
<table><thead><tr><th>Metric</th><th>All</th><th>Long</th><th>Short</th></tr></thead>
<tbody>${table}</tbody></table>
<div class="foot">Generated by OJchart — ${esc(new Date().toISOString().slice(0, 19).replace('T', ' '))} UTC</div>
</div></body></html>`;
  },

  /** A file name that sorts and never collides. */
  fileName(title, atMs) {
    const slug = String(title || 'strategy').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'strategy';
    const d = new Date(atMs == null ? Date.now() : atMs);
    const p = (n) => String(n).padStart(2, '0');
    return 'report-' + slug + '-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) +
      '-' + p(d.getHours()) + p(d.getMinutes()) + '.html';
  },
};

/** The panel's colour classes are `tst-pos`/`tst-neg`; the report uses `pos`/`neg`. */
function clip(cls) {
  if (!cls) return '';
  return /neg|loss/.test(cls) ? 'neg' : (/pos|win/.test(cls) ? 'pos' : '');
}

export { Report };
