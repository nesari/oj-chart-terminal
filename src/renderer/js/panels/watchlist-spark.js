/**
 * Watchlist sparkline geometry (ROUND360 / roadmap P1-03).
 *
 * The panel used to have no per-row history view, so a symbol's trend was
 * invisible until you opened its chart. This module turns the last 30 daily
 * closes into a polyline the panel draws on a 60x16 canvas.
 *
 * It is a PURE module on purpose: the maths (even x spacing, inverted y,
 * direction colour, degenerate series) is unit-tested without a DOM, and the
 * panel only paints the points it returns. A sparkline that silently paints
 * the wrong direction is worse than none, so the contract lives here.
 *
 * @module panels/watchlist-spark
 */

export const SPARK_BARS = 30;
export const SPARK_W = 60;
export const SPARK_H = 16;
export const SPARK_UP = '#26a69a';
export const SPARK_DOWN = '#ef5350';

/** Keep only finite numbers, most recent `n` values. */
export function sparkCloses(closes, n = SPARK_BARS) {
  if (!Array.isArray(closes)) return [];
  const out = closes.filter((v) => typeof v === 'number' && isFinite(v));
  return n > 0 ? out.slice(-n) : out;
}

/** TV colours the spark by the SESSION direction: up = green, down = red. */
export function sparkColor(closes) {
  const c = sparkCloses(closes);
  if (c.length < 2) return SPARK_UP;
  return c[c.length - 1] >= c[0] ? SPARK_UP : SPARK_DOWN;
}

/**
 * Polyline points in CSS pixels plus the direction colour.
 * Returns null when there is nothing to draw (a dash is the honest cell).
 */
export function sparkGeometry(closes, w = SPARK_W, h = SPARK_H) {
  const c = sparkCloses(closes);
  if (c.length < 2) return null;
  const min = Math.min(...c);
  const max = Math.max(...c);
  const pad = 1;
  const span = max - min;
  const dx = (w - 1) / (c.length - 1);
  const pts = c.map((v, i) => ({
    /* x runs from the CENTRE of the first pixel to the centre of the last
       (0.5 .. w-0.5): a butt cap on the edge lands half-outside and the first
       and last columns can end up with almost no ink. */
    x: 0.5 + i * dx,
    /* y grows downward: the highest close must be the TOP of the spark.
       A flat series is one line through the middle, not a divide-by-zero. */
    y: span > 0 ? pad + (1 - (v - min) / span) * (h - 2 * pad) : h / 2,
  }));
  return { pts, min, max, color: sparkColor(c) };
}
