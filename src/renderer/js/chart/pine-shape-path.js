/**
 * Pine shape path geometry (ROUND361 / roadmap E: polyline + linefill E2E).
 *
 * The adapter has painted `polyline.new` since ROUND136/141, and ROUND280 added
 * its Style-tab master toggle — but the geometry lived inline in the painter,
 * so the two ways a polyline is silently wrong could only be seen by eye:
 *
 *   - a `closed` polyline that never emits `closePath()` looks like an open
 *     zig-zag and its fill leaks out of the shape;
 *   - a `curved` closed polyline that loops `n-1` times instead of `n` leaves
 *     the last edge straight (or snaps), while the fill still closes.
 *
 * Both are maths, not pixels, so they live here as a pure command list the
 * painter applies and the unit gate reads. Contract: `polylineCommands()`
 * returns canvas-path commands (M/L/C/Z) in draw order; it never touches a
 * context and never invents a point.
 *
 * @module chart/pine-shape-path
 */

/** TV line styles -> canvas dash pattern (Polyline + Line share this). */
export function dashPattern(style) {
  return style === 'dashed' ? [6, 4] : style === 'dotted' ? [2, 3] : [];
}

/**
 * Path commands for a polyline.
 *
 * Straight: one L per vertex after the first. Curved: one C per SEGMENT using
 * the Catmull-Rom -> cubic-bezier conversion TV's smooth polylines use; an
 * open curve duplicates its end points (no phantom pull past the endpoints),
 * a closed curve wraps every neighbour index. `closed` always ends with Z.
 *
 * @param {Array<[number, number]>} pts  screen points (already mapped)
 * @param {{curved?: boolean, closed?: boolean}} [opts]
 * @returns {Array<Array<string|number>>} commands, e.g. [['M',x,y],['L',x,y],['Z']]
 */
export function polylineCommands(pts, opts = {}) {
  if (!Array.isArray(pts) || pts.length < 2) return [];
  const n = pts.length;
  const curved = !!opts.curved;
  const closed = !!opts.closed;
  const cmds = [['M', pts[0][0], pts[0][1]]];
  if (!curved) {
    for (let i = 1; i < n; i++) cmds.push(['L', pts[i][0], pts[i][1]]);
  } else {
    /* closed curves have one segment per vertex (the wrap); an open curve has
       one fewer (n points -> n-1 segments). */
    const cnt = closed ? n : n - 1;
    for (let i = 0; i < cnt; i++) {
      const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n], p3 = pts[(i + 2) % n];
      const q0 = (closed || i > 0) ? p0 : p1;
      const q3 = (closed || i < n - 2) ? p3 : p2;
      cmds.push(['C',
        p1[0] + (p2[0] - q0[0]) / 6, p1[1] + (p2[1] - q0[1]) / 6,
        p2[0] - (q3[0] - p1[0]) / 6, p2[1] - (q3[1] - p1[1]) / 6,
        p2[0], p2[1]]);
    }
  }
  if (closed) cmds.push(['Z']);
  return cmds;
}

/** Apply a command list to a 2D context (CSP-safe: plain canvas calls). */
export function applyCommands(ctx, cmds) {
  if (!ctx || !cmds || !cmds.length) return;
  ctx.beginPath();
  for (const c of cmds) {
    const k = c[0];
    if (k === 'M') ctx.moveTo(c[1], c[2]);
    else if (k === 'L') ctx.lineTo(c[1], c[2]);
    else if (k === 'C') ctx.bezierCurveTo(c[1], c[2], c[3], c[4], c[5], c[6]);
    else if (k === 'Z') ctx.closePath();
  }
}
