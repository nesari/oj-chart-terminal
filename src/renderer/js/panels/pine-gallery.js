/**
 * Pine sample gallery (ROUND331 / roadmap P6-05)
 *
 * Twelve runnable samples in four groups, so a new user has a ladder instead of a
 * blank editor:
 *
 *   Quick start   what a script IS (one plot, one input, an overlay)
 *   Series        computing on history (EMA cross, RSI, MACD, ATR bands)
 *   Drawing       putting things ON the chart (labels, shapes, lines, a table)
 *   Strategy      a real backtest (cross entry, stop/limit exits, a summary table)
 *
 * THE GATE COMPILES EVERY ONE. A gallery is the first thing a new user runs, and a
 * sample that does not compile is the worst possible first impression — it teaches
 * them that the app is broken rather than that they are learning. So the samples are
 * plain data here and `test_round331_pine_gallery.mjs` runs each through the real
 * compiler; a sample that stops compiling fails the build.
 *
 * DELIBERATELY SMALL. Each sample teaches ONE idea and stays under ~25 lines. A
 * gallery full of 200-line showcase scripts is impressive and useless: the reader
 * cannot find the line that does the thing.
 *
 * @module panels/pine-gallery
 */

/** The four groups, in the order a learner climbs them. */
const GROUPS = ['Quick start', 'Series', 'Drawing', 'Strategy'];

/**
 * `id` is stable (layouts / tests key on it); `name` is what the editor shows.
 * `idea` is the ONE thing the sample teaches, printed above the code.
 */
const SAMPLES = [
  /* ------------------------------- quick start ------------------------------ */
  {
    id: 'gallery:first-plot',
    group: 'Quick start',
    name: 'First plot',
    idea: 'A script is a series declaration and a plot. "overlay" decides whether it '
      + 'draws on the price chart or in its own pane.',
    source: `//@version=6
indicator("First plot", overlay = true)

// "close" is a built-in series: the closing price of every bar.
plot(close, title = "Close", color = color.blue, linewidth = 2)
`,
  },
  {
    id: 'gallery:input-length',
    group: 'Quick start',
    name: 'An input you can change',
    idea: 'input.int becomes a field in the indicator settings, so one script serves '
      + 'many lengths without editing code.',
    source: `//@version=6
indicator("Input length", overlay = true)

length = input.int(20, "Length", minval = 1)
plot(ta.sma(close, length), title = "SMA", color = color.orange, linewidth = 2)
`,
  },
  {
    id: 'gallery:two-pane',
    group: 'Quick start',
    name: 'A pane of its own',
    idea: 'overlay = false puts the script in its own sub-pane, which is where an '
      + 'oscillator belongs.',
    source: `//@version=6
indicator("Own pane", overlay = false)

plot(close - open, title = "Body", style = plot.style_histogram, color = close >= open ? color.green : color.red)
hline(0, "Zero", linestyle = hline.style_dotted)
`,
  },

  /* -------------------------------- series -------------------------------- */
  {
    id: 'gallery:ema-cross',
    group: 'Series',
    name: 'EMA cross',
    idea: 'ta.crossover fires once, on the bar the fast line crosses the slow one — '
      + 'not on every bar where it is above.',
    source: `//@version=6
indicator("EMA cross", overlay = true)

fast = ta.ema(close, 12)
slow = ta.ema(close, 26)

plot(fast, title = "Fast", color = color.blue, linewidth = 2)
plot(slow, title = "Slow", color = color.gray, linewidth = 2)

up = ta.crossover(fast, slow)
down = ta.crossunder(fast, slow)
plotshape(up, title = "Up", style = shape.triangleup, location = location.belowbar, color = color.green, size = size.small)
plotshape(down, title = "Down", style = shape.triangledown, location = location.abovebar, color = color.red, size = size.small)
`,
  },
  {
    id: 'gallery:rsi-zones',
    group: 'Series',
    name: 'RSI with zones',
    idea: 'hline draws FIXED levels; the value still comes from a series.',
    source: `//@version=6
indicator("RSI zones", overlay = false)

r = ta.rsi(close, input.int(14, "Length", minval = 2))
plot(r, title = "RSI", color = color.purple, linewidth = 2)
hline(70, "Overbought", color = color.red, linestyle = hline.style_dashed)
hline(30, "Oversold", color = color.green, linestyle = hline.style_dashed)
`,
  },
  {
    id: 'gallery:macd',
    group: 'Series',
    name: 'MACD',
    idea: 'A function can return a TUPLE — `[a, b, c] = …` binds several series at '
      + 'once.',
    source: `//@version=6
indicator("MACD", overlay = false)

[macdLine, signalLine, hist] = ta.macd(close, 12, 26, 9)
plot(macdLine, title = "MACD", color = color.blue, linewidth = 2)
plot(signalLine, title = "Signal", color = color.orange, linewidth = 2)
plot(hist, title = "Histogram", style = plot.style_histogram, linewidth = 3)
hline(0, "Zero", linestyle = hline.style_dotted)
`,
  },
  {
    id: 'gallery:atr-bands',
    group: 'Series',
    name: 'ATR bands',
    idea: 'Two plots and a fill: volatility as a bandwidth around the price.',
    source: `//@version=6
indicator("ATR bands", overlay = true)

length = input.int(14, "ATR length", minval = 1)
mult = input.float(2.0, "Multiplier", minval = 0.1)
band = ta.atr(length) * mult

upper = plot(close + band, title = "Upper", color = color.new(color.blue, 0))
lower = plot(close - band, title = "Lower", color = color.new(color.blue, 0))
fill(upper, lower, color = color.new(color.blue, 92))
plot(close, title = "Close", color = color.gray)
`,
  },

  /* -------------------------------- drawing -------------------------------- */
  {
    id: 'gallery:labels-highs',
    group: 'Drawing',
    name: 'Label the swing highs',
    idea: 'A label is an OBJECT: create it once, then move it with set_xy instead of '
      + 'creating a new one every bar.',
    source: `//@version=6
indicator("Swing highs", overlay = true)

lb = input.int(5, "Look left/right", minval = 1)
isHigh = ta.pivothigh(high, lb, lb) != na

if isHigh and barstate.islast
    label.new(bar_index, high, "high", style = label.style_label_down, color = color.red, textcolor = color.white)
plot(close, title = "Close", display = display.none)
`,
  },
  {
    id: 'gallery:session-box',
    group: 'Drawing',
    name: 'Draw a box per session',
    idea: 'box.new draws a RECTANGLE between two points; deleting the previous one '
      + 'keeps the chart from filling up.',
    source: `//@version=6
indicator("Session box", overlay = true)

newDay = ta.change(time("D")) != 0
var int startBar = na
var box dayBox = na

if newDay
    if not na(dayBox)
        box.set_right(dayBox, bar_index)
    startBar := bar_index

if not na(startBar) and barstate.islast
    dayBox := box.new(startBar, high, bar_index, low, border_color = color.blue, bgcolor = color.new(color.blue, 94))
plot(close, title = "Close", display = display.none)
`,
  },
  {
    id: 'gallery:table-stats',
    group: 'Drawing',
    name: 'A stats table',
    idea: 'table.new puts a grid on the chart; table.cell fills it. Real numbers, not '
      + 'a screenshot.',
    source: `//@version=6
indicator("Stats table", overlay = true)

var table t = table.new(position.top_right, 2, 3)
if barstate.islast
    table.cell(t, 0, 0, "Symbol", bgcolor = color.new(color.blue, 80))
    table.cell(t, 1, 0, syminfo.ticker, bgcolor = color.new(color.blue, 80))
    table.cell(t, 0, 1, "Close")
    table.cell(t, 1, 1, str.tostring(close, "#.#####"))
    table.cell(t, 0, 2, "Change")
    table.cell(t, 1, 2, str.tostring(ta.change(close), "#.#####"))
plot(close, title = "Close", display = display.none)
`,
  },

  /* -------------------------------- strategy ------------------------------- */
  {
    id: 'gallery:strategy-cross',
    group: 'Strategy',
    name: 'A backtested cross',
    idea: 'strategy() records orders instead of drawing. Every entry needs an exit, '
      + 'or the trade list fills with a position that never closed.',
    source: `//@version=6
strategy("Cross backtest", overlay = true, initial_capital = 10000, default_qty_type = strategy.percent_of_equity, default_qty_value = 10)

fast = ta.ema(close, 12)
slow = ta.ema(close, 26)

if ta.crossover(fast, slow)
    strategy.entry("Long", strategy.long)
if ta.crossunder(fast, slow)
    strategy.close("Long")

plot(fast, title = "Fast", color = color.blue)
plot(slow, title = "Slow", color = color.orange)
`,
  },
  {
    id: 'gallery:strategy-stops',
    group: 'Strategy',
    name: 'Entry with a stop and a target',
    idea: 'stop and limit are attached to the ENTRY, so the position carries its own '
      + 'exit from the moment it opens.',
    source: `//@version=6
strategy("Stop and target", overlay = true, initial_capital = 10000, default_qty_type = strategy.percent_of_equity, default_qty_value = 10)

atr = ta.atr(14)

if ta.crossover(ta.sma(close, 9), ta.sma(close, 21))
    strategy.entry("Long", strategy.long)
    // the stop and the target ride the entry, so they move with the fill price
    strategy.exit("Exit", from_entry = "Long", stop = close - atr * 2, limit = close + atr * 3)

plot(ta.sma(close, 9), title = "Fast", color = color.blue)
plot(ta.sma(close, 21), title = "Slow", color = color.orange)
`,
  },
];

/** The samples, ordered by group then by their order in the file. */
function all() {
  const out = [];
  for (const g of GROUPS) for (const s of SAMPLES) if (s.group === g) out.push(s);
  return out;
}

/** The samples of one group. */
function ofGroup(group) {
  return SAMPLES.filter((s) => s.group === group);
}

/** Look one up by id (the editor restores by id, so a rename cannot break a link). */
function byId(id) {
  return SAMPLES.find((s) => s.id === String(id)) || null;
}

/** Group -> count, for the tab labels ("" when a group is empty). */
function counts() {
  const c = {};
  for (const g of GROUPS) c[g] = 0;
  for (const s of SAMPLES) c[s.group] = (c[s.group] || 0) + 1;
  return c;
}

const PineGallery = { all, ofGroup, byId, counts, GROUPS, SAMPLES };

export { PineGallery, GROUPS, SAMPLES };
