/**
 * ROUND343 / roadmap P10-01 — Sticker / table text for drawings.
 *
 * The text engine already draws a multi-line string inside a box (`opts.text`
 * split on `\n`), so a "table" does not need a new drawing kind: it is text with
 * a CELL GRID. Keeping it that way means every existing feature — selection,
 * dragging, the Style tab, cloning, the object tree, the layout snapshot — keeps
 * working without a single new code path.
 *
 * What this module owns is the small amount of structure that makes a grid a
 * grid rather than spaces:
 *
 *  1. NORMALISATION. A pasted spreadsheet block arrives with tabs, `\r\n`, and
 *     ragged row lengths. Cells are normalised to a rectangular grid so the
 *     borders line up; a ragged table draws a crooked grid, which reads as a bug.
 *
 *  2. THE GRID LINE POSITIONS. Column edges come from the widest cell in each
 *     column, computed with the SAME character metric the painter uses, so the
 *     rules and the text cannot drift apart.
 *
 *  3. A SIZE CEILING. A table is stored inside the drawing JSON like everything
 *     else, so an accidentally pasted 50k-row spreadsheet must be refused with a
 *     message instead of filling the storage budget.
 *
 * Pure data in / data out: no canvas, no DOM, so the geometry is unit-testable.
 *
 * @module drawing/sticker
 */

/* A table the painter can show without covering the whole chart. */
export const MAX_ROWS = 30;
export const MAX_COLS = 12;
export const MAX_CELL_CHARS = 40;

/** Split a pasted block into rows of cells (tabs, commas or pipes). */
export function parse(text) {
  const raw = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
  const lines = raw.split('\n');
  const rows = [];
  for (const line of lines) {
    let cells;
    if (line.indexOf('\t') >= 0) cells = line.split('\t');
    else if (line.indexOf('|') >= 0) cells = line.split('|');
    else if (line.indexOf(',') >= 0) cells = line.split(',');
    else cells = [line];
    rows.push(cells.map((c) => c.trim()));
  }
  /* drop a single trailing empty row (a paste almost always ends with \n) */
  while (rows.length > 1 && rows[rows.length - 1].every((c) => c === '')) rows.pop();
  return rows;
}

/**
 * Normalise to a rectangle, clip to the ceilings, and report what was changed.
 * @returns {{rows: string[][], cols: number, clipped: boolean, reason: string}}
 */
export function normalize(text) {
  let rows = parse(text);
  let clipped = false;
  let reason = '';
  if (rows.length > MAX_ROWS) {
    rows = rows.slice(0, MAX_ROWS);
    clipped = true;
    reason = 'only the first ' + MAX_ROWS + ' rows are shown';
  }
  const widest = rows.reduce((m, r) => Math.max(m, r.length), 0);
  if (widest > MAX_COLS) {
    rows = rows.map((r) => r.slice(0, MAX_COLS));
    clipped = true;
    reason = reason || 'only the first ' + MAX_COLS + ' columns are shown';
  }
  const cols = rows.reduce((m, r) => Math.max(m, r.length), 0);
  /* pad every row to `cols` so the right border is straight */
  let anyLong = false;
  const rect = rows.map((r) => {
    const out = r.slice();
    while (out.length < cols) out.push('');
    return out.map((c) => {
      if (c.length > MAX_CELL_CHARS) { anyLong = true; return c.slice(0, MAX_CELL_CHARS); }
      return c;
    });
  });
  if (anyLong) {
    clipped = true;
    reason = reason || 'long cells are cut to ' + MAX_CELL_CHARS + ' characters';
  }
  return { rows: rect, cols, clipped, reason };
}

/** Render a normalised grid back to the plain text the painter draws. */
export function toText(rows) {
  return (rows || []).map((r) => r.join('\u0009')).join('\n');
}

/**
 * Column edges, in the same units the painter measures with.
 *
 * `measure(text)` must return the rendered width of a string (the caller passes
 * a canvas-backed measurer, or a character-count approximation in tests).
 * Returns absolute x offsets starting at 0, length cols+1.
 */
export function columnEdges(rows, measure, pad) {
  const cols = rows.reduce((m, r) => Math.max(m, r.length), 0);
  const p = pad == null ? 8 : pad;
  const widths = new Array(cols).fill(0);
  for (const r of rows) {
    for (let c = 0; c < cols; c++) {
      const w = measure(r[c] || '');
      if (w > widths[c]) widths[c] = w;
    }
  }
  const edges = [0];
  for (let c = 0; c < cols; c++) edges.push(edges[c] + widths[c] + 2 * p);
  return edges;
}

/** Defaults for a fresh sticker. */
export function defaultStickerOpts() {
  return {
    text: '',
    grid: false,
    gridColor: '#363a45',
    bg: true,
    bgColor: '#1b1f2b',
    textColor: '#d1d4dc',
    fillOpacity: 0.9,
    fontSize: 12,
    align: 'left',
    color: '#2962ff',
    width: 1,
    style: 'solid',
  };
}

export const Sticker = {
  MAX_ROWS,
  MAX_COLS,
  MAX_CELL_CHARS,
  parse,
  normalize,
  toText,
  columnEdges,
  defaultStickerOpts,
};

export default Sticker;
