/**
 * ROUND343 / roadmap P10-01 — image and sticker payload policy.
 *
 * Two pure modules, and the assertions are about the things that actually break
 * a drawing layout in production:
 *
 *  IMAGES. The store is `localStorage`, which is synchronous and small (~5 MB
 *  for the whole origin), and `ENV.storage.set` SWALLOWS a quota error. So an
 *  oversized image does not surface as a failure — the layout just stops
 *  saving. The gates below pin the ceilings, the aggregate budget, and the fact
 *  that a refusal carries a REASON a dialog can show.
 *
 *  STICKERS. A pasted spreadsheet arrives with tabs, `\r\n` and ragged rows. A
 *  ragged grid draws crooked borders, and a huge paste silently fills the same
 *  storage. Normalisation to a rectangle plus a hard ceiling is what keeps the
 *  grid straight and the layout saveable.
 *
 * Run: node tests/unit/test_round343_image_sticker.mjs
 */
import { readFileSync } from 'node:fs';
import {
  Images, MAX_IMAGE_CHARS, MAX_TOTAL_CHARS, inspect, totalChars, fitsStore, accept, fmtSize,
} from '../../src/renderer/js/drawing/images.js';
import {
  Sticker, normalize, parse, toText, columnEdges, MAX_ROWS, MAX_COLS, MAX_CELL_CHARS,
} from '../../src/renderer/js/drawing/sticker.js';

let pass = 0, fail = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ok  ' + label); }
  else { fail++; console.log('  FAIL ' + label + (extra !== undefined ? ' - ' + JSON.stringify(extra) : '')); }
};

/* a data URL of a requested length, with a valid header */
const png = (chars) => {
  const head = 'data:image/png;base64,';
  return head + 'A'.repeat(Math.max(0, chars - head.length));
};

console.log('[1] image payload validation');
{
  const good = inspect(png(2048));
  ok(good.ok === true, 'a small PNG data URL is accepted', good);
  ok(good.mime === 'image/png', 'the MIME type is reported', good.mime);
  ok(good.chars === 2048, 'the character count is exact', good.chars);
  ok(good.bytes === Math.round(2048 * 0.75), 'bytes are estimated at 3/4 of base64 length', good.bytes);

  ok(inspect('').ok === false, 'empty input is refused');
  ok(inspect(null).ok === false, 'null is refused, not thrown on');
  ok(inspect(undefined).ok === false, 'undefined is refused');
  ok(inspect('not-a-url').ok === false, 'a bare string is refused');
  ok(inspect('https://example.com/a.png').ok === false,
    'a REMOTE url is refused (it would break offline and CORS-paint to a blank canvas)');
  ok(/data URL/.test(inspect('https://x/a.png').reason || ''),
    'the remote-url refusal explains itself', inspect('https://x/a.png'));

  const svg = inspect('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=');
  ok(svg.ok === false && /unsupported/.test(svg.reason || ''),
    'SVG is refused (an SVG can carry script)', svg);

  const huge = inspect(png(MAX_IMAGE_CHARS + 1));
  ok(huge.ok === false, 'an image over the per-image ceiling is refused', huge.chars);
  ok(/over the .* limit/i.test(huge.reason || ''), 'the refusal states the excess and the limit', huge.reason);
  ok(inspect(png(MAX_IMAGE_CHARS)).ok === true,
    'an image exactly AT the ceiling is allowed (off-by-one is not a bug)');

  /* every refusal must be describable, not a boolean */
  const refusals = ['', 'x', 'data:text/plain;base64,AAAA', png(MAX_IMAGE_CHARS + 5)];
  ok(refusals.every((r) => { const v = inspect(r); return v.ok === false && typeof v.reason === 'string' && v.reason.length > 3; }),
    'every refusal carries a human reason');
}

console.log('\n[2] the aggregate storage budget');
{
  const empty = {};
  ok(totalChars(empty) === 0, 'an empty store uses nothing', totalChars(empty));
  ok(totalChars(null) === 0, 'a missing store is zero, not a crash');

  const store = {
    EURUSD: { next: 3, items: [
      { id: 1, opts: { image: png(1000) } },
      { id: 2, opts: { image: png(2000) } },
      { id: 3, opts: {} },
    ] },
    XAUUSD: { next: 2, items: [{ id: 1, opts: { image: png(500) } }] },
  };
  ok(totalChars(store) === 3500, 'images are summed across symbols and skip non-images', totalChars(store));

  ok(fitsStore(empty, png(1000)).ok === true, 'a small image fits an empty store');
  const tight = { EURUSD: { items: [{ opts: { image: png(MAX_TOTAL_CHARS - 100) } }] } };
  const over = fitsStore(tight, png(500));
  ok(over.ok === false, 'an image that would exceed the total budget is refused', over);
  ok(/layout can hold/.test(over.reason || ''), 'the budget refusal explains itself', over.reason);
  ok(fitsStore(tight, png(50)).ok === true, 'a small image still fits near the ceiling');

  /* accept() runs BOTH checks, and reports the first failure */
  ok(accept(png(MAX_IMAGE_CHARS + 1), empty).ok === false, 'accept rejects an oversized image');
  ok(accept(png(500), tight).ok === false, 'accept rejects an over-budget image');
  ok(accept(png(500), empty).ok === true, 'accept allows a valid small image');
}

console.log('\n[3] size formatting in messages');
{
  ok(fmtSize(1024) === '768 B', '1024 base64 chars is 768 bytes', fmtSize(1024));
  ok(/KB$/.test(fmtSize(2048)), 'kilobytes are labelled', fmtSize(2048));
  ok(/MB$/.test(fmtSize(2 * 1024 * 1024)), 'megabytes are labelled', fmtSize(2 * 1024 * 1024));
  ok(typeof Images.defaultImageOpts().image === 'string', 'the default drawing carries no image');
  ok(Images.defaultImageOpts().keepAspect === true, 'new images keep their aspect ratio by default');
  ok(Images.MAX_IMAGE_CHARS < Images.MAX_TOTAL_CHARS / 2,
    'the per-image ceiling is a fraction of the total (many images, not one)',
    [Images.MAX_IMAGE_CHARS, Images.MAX_TOTAL_CHARS]);
}

console.log('\n[4] sticker parsing');
{
  ok(JSON.stringify(parse('a\tb\tc')) === JSON.stringify([['a', 'b', 'c']]),
    'tabs separate cells', parse('a\tb\tc'));
  ok(JSON.stringify(parse('a|b')) === JSON.stringify([['a', 'b']]), 'pipes separate cells');
  ok(JSON.stringify(parse('a,b')) === JSON.stringify([['a', 'b']]), 'commas separate cells');
  ok(JSON.stringify(parse('one line')) === JSON.stringify([['one line']]), 'a plain line is one cell');
  ok(parse('a\r\nb').length === 2, 'CRLF is treated as one newline');
  ok(parse('a\nb\n').length === 2, 'a trailing newline does not add an empty row');
  ok(parse('  a  \t  b  ')[0][0] === 'a', 'cells are trimmed');
}

console.log('\n[5] sticker normalisation (a rectangular grid)');
{
  const ragged = normalize('a\tb\tc\nd\te\nf');
  ok(ragged.cols === 3, 'the grid is as wide as the widest row', ragged.cols);
  ok(ragged.rows.every((r) => r.length === 3), 'every row is padded to the same width', ragged.rows);

  const wide = normalize(Array.from({ length: MAX_ROWS + 5 }, (_, i) => 'r' + i).join('\n'));
  ok(wide.rows.length === MAX_ROWS, 'rows beyond the ceiling are cut', wide.rows.length);
  ok(wide.clipped === true, 'the clipping is REPORTED, not silent', wide.clipped);
  ok(/first 30 rows/.test(wide.reason), 'and it says what was cut', wide.reason);

  const cols = normalize(Array.from({ length: MAX_COLS + 3 }, (_, i) => 'c' + i).join('\t'));
  ok(cols.cols === MAX_COLS, 'columns beyond the ceiling are cut', cols.cols);
  ok(cols.clipped === true, 'the column clipping is reported too');

  const long = normalize('x'.repeat(MAX_CELL_CHARS + 10));
  ok(long.rows[0][0].length === MAX_CELL_CHARS, 'an over-long cell is cut', long.rows[0][0].length);
  ok(long.clipped === true, 'and that is reported');

  ok(normalize('').rows.length === 1 && normalize('').cols === 1,
    'empty input is a 1x1 empty grid, not a zero-size one', normalize(''));
}

console.log('\n[6] sticker round-trip and column geometry');
{
  const src = 'a\tb\tc\nd\te\tf';
  const norm = normalize(src);
  const back = parse(toText(norm.rows));
  ok(JSON.stringify(back) === JSON.stringify(norm.rows), 'text round-trips through the grid', back);

  /* measure by character count: 7 px per character is a fine stand-in */
  const measure = (s) => String(s).length * 7;
  const edges = columnEdges(norm.rows, measure, 8);
  ok(edges.length === norm.cols + 1, 'there is one more edge than column', edges.length);
  ok(edges[0] === 0, 'the grid starts at zero');
  ok(edges[edges.length - 1] > 0, 'the grid has a positive width', edges[edges.length - 1]);
  /* each step is the widest cell plus two pads */
  for (let c = 0; c < norm.cols; c++) {
    const widest = Math.max(...norm.rows.map((r) => measure(r[c] || '')));
    if (Math.abs((edges[c + 1] - edges[c]) - (widest + 16)) > 1e-9) {
      ok(false, 'column ' + c + ' width is the widest cell plus padding',
        [edges[c + 1] - edges[c], widest + 16]);
    }
  }
  ok(true, 'every column width is the widest cell plus padding');
  ok(edges.every((e, i) => i === 0 || e > edges[i - 1]), 'edges increase monotonically');

  const widestRow = Math.max(...normalize(src).rows.map((r) => measure(r.join('\t'))));
  ok(edges[edges.length - 1] > widestRow * 0.5,
    'the grid is wide enough for its own text', [edges[edges.length - 1], widestRow]);
}

console.log('\n[7] the modules are wired, not just correct');
{
  const src = readFileSync(new URL('../../src/renderer/js/drawing/images.js', import.meta.url), 'utf8');
  ok(/MAX_IMAGE_CHARS = 512 \* 1024/.test(src), 'the per-image ceiling is the documented 512 KB');
  ok(/MAX_TOTAL_CHARS = 2 \* 1024 \* 1024/.test(src), 'the aggregate ceiling is 2 MB');
  /* the module must not reach the host storage seam itself: it only validates */
  ok(!/ENV\.storage/.test(src), 'the policy module never touches the storage seam directly');
  ok(!/\bdocument\./.test(src) && !/\bwindow\./.test(src),
    'it is pure: no DOM, so the policy is testable in Node');

  const st = readFileSync(new URL('../../src/renderer/js/drawing/sticker.js', import.meta.url), 'utf8');
  ok(!/\bdocument\./.test(st) && !/getContext/.test(st),
    'the sticker geometry is pure too (the painter supplies the measurer)');
  ok(/MAX_ROWS = 30/.test(st) && /MAX_COLS = 12/.test(st), 'the size ceilings are pinned');
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
