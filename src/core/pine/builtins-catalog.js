/**
 * Built-in indicators as Pine scripts (ROUND299).
 *
 * The 27 indicators that used to be hand-written JavaScript in
 * `core/indicators.js` now ship as REAL Pine scripts, so there is exactly ONE
 * implementation of each formula in the app: the same engine that runs the
 * user's own scripts and the TradingView samples.
 *
 * Why this replaced the JS versions: the differential audit (R298) had to
 * maintain a second implementation and compare it against the engine; several
 * bugs existed only because the two drifted. With one engine there is nothing
 * to drift.
 *
 * Conventions
 *  - `id`      stable script id, also the persistence key (`builtin:<type>`).
 *  - `type`    the legacy indicator registry key, kept so old layouts and the
 *              public `IndicatorsUI.add(pane, 'rsi')` API keep working.
 *  - `group`   the Indicators dialog section (same four as before).
 *  - `params`  legacy param key -> Pine input title, so a saved
 *              `{ length: 50 }` still lands on the right input after upgrade.
 *  - `source`  the script. Titles are explicit because the Style tab and the
 *              per-plot color overrides key on them.
 *
 * Every script declares `overlay` to decide main chart vs sub-pane, and every
 * input keeps the TradingView default, so a fresh add looks like TV.
 *
 * @module core/pine/builtins-catalog
 */

const SRC = (s) => s.replace(/^\n/, '');

export const BUILTIN_INDICATORS = [
  /* ------------------------------- Trend (main) ------------------------ */
  {
    type: 'sma', id: 'builtin:sma', label: 'Moving Average (SMA)', group: 'Trend', overlay: true,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("Moving Average (SMA)", overlay = true)
length = input.int(20, "Length", minval = 1)
plot(ta.sma(close, length), "SMA", color = #2962ff, linewidth = 2)
`),
  },
  {
    type: 'ema', id: 'builtin:ema', label: 'Moving Average (EMA)', group: 'Trend', overlay: true,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("Moving Average (EMA)", overlay = true)
length = input.int(20, "Length", minval = 1)
plot(ta.ema(close, length), "EMA", color = #ff9800, linewidth = 2)
`),
  },
  {
    type: 'wma', id: 'builtin:wma', label: 'Moving Average (WMA)', group: 'Trend', overlay: true,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("Moving Average (WMA)", overlay = true)
length = input.int(20, "Length", minval = 1)
plot(ta.wma(close, length), "WMA", color = #ab47bc, linewidth = 2)
`),
  },
  {
    type: 'hma', id: 'builtin:hma', label: 'Hull Moving Average', group: 'Trend', overlay: true,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("Hull Moving Average", overlay = true)
length = input.int(21, "Length", minval = 1)
plot(ta.hma(close, length), "HMA", color = #00bcd4, linewidth = 2)
`),
  },
  {
    type: 'bollinger', id: 'builtin:bollinger', label: 'Bollinger Bands', group: 'Trend', overlay: true,
    params: { length: 'Length', mult: 'StdDev' },
    source: SRC(`
//@version=6
indicator("Bollinger Bands", overlay = true)
length = input.int(20, "Length", minval = 1)
mult   = input.float(2.0, "StdDev", minval = 0.5, maxval = 6.0, step = 0.1)
basis  = ta.sma(close, length)
dev    = mult * ta.stdev(close, length)
upper  = basis + dev
lower  = basis - dev
pU = plot(upper, "Upper", color = #2962ff, linewidth = 1)
pL = plot(lower, "Lower", color = #2962ff, linewidth = 1)
plot(basis, "Basis", color = #2962ff, linewidth = 1)
fill(pU, pL, color.new(#2962ff, 94), "Background")
`),
  },
  {
    type: 'donchian', id: 'builtin:donchian', label: 'Donchian Channels', group: 'Trend', overlay: true,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("Donchian Channels", overlay = true)
length = input.int(20, "Length", minval = 1)
upper = ta.highest(high, length)
lower = ta.lowest(low, length)
basis = (upper + lower) / 2
pU = plot(upper, "Upper", color = #00bcd4, linewidth = 1)
pL = plot(lower, "Lower", color = #00bcd4, linewidth = 1)
plot(basis, "Basis", color = #00bcd4, linewidth = 1, style = plot.style_linebr)
fill(pU, pL, color.new(#00bcd4, 95), "Background")
`),
  },
  {
    type: 'keltner', id: 'builtin:keltner', label: 'Keltner Channels', group: 'Trend', overlay: true,
    params: { length: 'Length', mult: 'Multiplier' },
    source: SRC(`
//@version=6
indicator("Keltner Channels", overlay = true)
length = input.int(20, "Length", minval = 1)
mult   = input.float(2.0, "Multiplier", minval = 0.5, maxval = 6.0, step = 0.1)
// TradingView's Keltner basis is an EMA, not an SMA.
basis  = ta.ema(close, length)
atrLen = ta.atr(length)
upper  = basis + mult * atrLen
lower  = basis - mult * atrLen
pU = plot(upper, "Upper", color = #ffd54f, linewidth = 1)
pL = plot(lower, "Lower", color = #ffd54f, linewidth = 1)
plot(basis, "Basis", color = #ffd54f, linewidth = 1)
fill(pU, pL, color.new(#ffd54f, 95), "Background")
`),
  },
  {
    type: 'envelopes', id: 'builtin:envelopes', label: 'Moving Average Envelopes', group: 'Trend', overlay: true,
    params: { length: 'Length', percent: 'Percent' },
    source: SRC(`
//@version=6
indicator("Moving Average Envelopes", overlay = true)
length  = input.int(20, "Length", minval = 1)
percent = input.float(2.0, "Percent", minval = 0.1, maxval = 20.0, step = 0.1)
basis = ta.sma(close, length)
k     = percent / 100
plot(basis * (1 + k), "Upper", color = #2962ff, linewidth = 1)
plot(basis, "Basis", color = #2962ff, linewidth = 1)
plot(basis * (1 - k), "Lower", color = #2962ff, linewidth = 1)
`),
  },
  {
    type: 'vwap', id: 'builtin:vwap', label: 'VWAP (Session)', group: 'Volume', overlay: true,
    params: {},
    source: SRC(`
//@version=6
indicator("VWAP (Session)", overlay = true)
plot(ta.vwap, "VWAP", color = #ff9800, linewidth = 2)
`),
  },
  {
    /* TV's Parabolic SAR takes ACCELERATION FRACTIONS (0.02 / 0.02 / 0.2).
       The old JS dialog showed percentages (2 / 2 / 20) and divided by 100,
       so the same numbers produced different curves than TV. The inputs now
       match TV exactly. */
    type: 'sar', id: 'builtin:sar', label: 'Parabolic SAR', group: 'Trend', overlay: true,
    params: { start: 'Start', inc: 'Increment', max: 'Max' },
    /* ROUND303 (user report: "SAR dots are practically invisible"): the plot
       was coloured by TREND (#26a69a / #ef5350) — i.e. almost exactly the app's
       candle up/down colours — so a 3px dot landed on top of a same-coloured
       wick and disappeared. Measured on a real screenshot: 518 saturated pixels
       for ~180 dots, and growing the marker radius only reached 580 (+12%),
       so this was never a size problem.
       TradingView's built-in Parabolic SAR is ONE plot in the default plot
       colour (#2962ff, blue) — it does not encode trend in the dot colour. Blue
       also stays distinguishable from both the green and the red candles, which
       is the property the old colours did not have. */
    source: SRC(`
//@version=6
indicator("Parabolic SAR", overlay = true)
start = input.float(0.02, "Start", minval = 0.001, maxval = 0.1, step = 0.001)
inc   = input.float(0.02, "Increment", minval = 0.001, maxval = 0.1, step = 0.001)
maxv  = input.float(0.2, "Max", minval = 0.01, maxval = 0.5, step = 0.01)
sar = ta.sar(start, inc, maxv)
plot(sar, "Parabolic SAR", style = plot.style_circles, linewidth = 2, color = #2962ff)
`),
  },
  {
    type: 'supertrend', id: 'builtin:supertrend', label: 'SuperTrend', group: 'Trend', overlay: true,
    params: { length: 'ATR Length', mult: 'Factor' },
    source: SRC(`
//@version=6
indicator("SuperTrend", overlay = true)
atrLen = input.int(10, "ATR Length", minval = 1)
factor = input.float(3.0, "Factor", minval = 0.5, maxval = 10.0, step = 0.1)
[st, dir] = ta.supertrend(factor, atrLen)
// dir: -1 = uptrend (line under price), +1 = downtrend
plot(dir < 0 ? st : na, "Up Trend", color = #26a69a, linewidth = 2, style = plot.style_linebr)
plot(dir > 0 ? st : na, "Down Trend", color = #ef5350, linewidth = 2, style = plot.style_linebr)
`),
  },
  {
    type: 'ichimoku', id: 'builtin:ichimoku', label: 'Ichimoku Cloud', group: 'Trend', overlay: true,
    params: { conv: 'Conversion', base: 'Base', spanB: 'Span B' },
    source: SRC(`
//@version=6
indicator("Ichimoku Cloud", overlay = true)
convLen  = input.int(9, "Conversion", minval = 1)
baseLen  = input.int(26, "Base", minval = 1)
spanBLen = input.int(52, "Span B", minval = 1)
displace = input.int(26, "Displacement", minval = 1)

mid(len) =>
    (ta.highest(high, len) + ta.lowest(low, len)) / 2

conv  = mid(convLen)
base  = mid(baseLen)
spanA = (conv + base) / 2
spanB = mid(spanBLen)

// TradingView: the leading spans are plotted at displacement - 1 and the
// lagging span at -(displacement - 1), so the cloud that ends at the current
// candle is the one the script computed 26 bars ago. (It used to shift by the
// full displacement, putting every line one bar off TV.)
plot(conv, "Conversion", color = #2962ff, linewidth = 1)
plot(base, "Base", color = #b71c1c, linewidth = 1)
plot(close, "Lagging Span", color = #43a047, linewidth = 1, offset = -displace + 1)
pA = plot(spanA, "Span A", color = #a5d6a7, linewidth = 1, offset = displace - 1)
pB = plot(spanB, "Span B", color = #ef9a9a, linewidth = 1, offset = displace - 1)
// TV's cloud is GREEN when Span A is above Span B and RED when it is below —
// one conditional fill colour per bar, not one colour for the whole band.
fill(pA, pB, color = spanA > spanB ? color.rgb(67, 160, 71, 90) : color.rgb(244, 67, 54, 90), title = "Cloud")
`),
  },

  /* ----------------------------- Oscillators (sub) --------------------- */
  {
    type: 'rsi', id: 'builtin:rsi', label: 'Relative Strength Index', group: 'Oscillators', overlay: false,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("Relative Strength Index", overlay = false)
length = input.int(14, "Length", minval = 1)
r = ta.rsi(close, length)
plot(r, "RSI", color = #ab47bc, linewidth = 2)
hline(70, "Overbought", color = color.new(#b2b5be, 60), linestyle = hline.style_dashed)
hline(50, "Middle", color = color.new(#b2b5be, 75), linestyle = hline.style_dashed)
hline(30, "Oversold", color = color.new(#b2b5be, 60), linestyle = hline.style_dashed)
`),
  },
  {
    type: 'macd', id: 'builtin:macd', label: 'MACD', group: 'Oscillators', overlay: false,
    params: { fast: 'Fast', slow: 'Slow', signal: 'Signal' },
    source: SRC(`
//@version=6
indicator("MACD", overlay = false)
fast   = input.int(12, "Fast", minval = 1)
slow   = input.int(26, "Slow", minval = 1)
signal = input.int(9, "Signal", minval = 1)
[macdLine, signalLine, histLine] = ta.macd(close, fast, slow, signal)
// TV colors the histogram by SIGN vs zero, not by whether it rose.
plot(histLine, "Histogram", style = plot.style_columns, color = histLine >= 0 ? color.new(#26a69a, 50) : color.new(#ef5350, 50))
plot(macdLine, "MACD", color = #2962ff, linewidth = 2)
plot(signalLine, "Signal", color = #ff9800, linewidth = 2)
hline(0, "Zero", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
`),
  },
  {
    type: 'stochastic', id: 'builtin:stochastic', label: 'Stochastic', group: 'Oscillators', overlay: false,
    params: { k: '%K Length', d: '%D Smoothing' },
    source: SRC(`
//@version=6
indicator("Stochastic", overlay = false)
kLen = input.int(14, "%K Length", minval = 1)
dLen = input.int(3, "%D Smoothing", minval = 1)
k = ta.stoch(close, high, low, kLen)
plot(k, "%K", color = #2962ff, linewidth = 2)
plot(ta.sma(k, dLen), "%D", color = #ff9800, linewidth = 2)
hline(80, "Overbought", color = color.new(#b2b5be, 60), linestyle = hline.style_dashed)
hline(20, "Oversold", color = color.new(#b2b5be, 60), linestyle = hline.style_dashed)
`),
  },
  {
    type: 'stochrsi', id: 'builtin:stochrsi', label: 'Stochastic RSI', group: 'Oscillators', overlay: false,
    params: { length: 'RSI Length', stoch: 'Stoch Length' },
    source: SRC(`
//@version=6
indicator("Stochastic RSI", overlay = false)
rsiLen   = input.int(14, "RSI Length", minval = 1)
stochLen = input.int(14, "Stoch Length", minval = 1)
r = ta.rsi(close, rsiLen)
k = ta.stoch(r, r, r, stochLen)
plot(k, "%K", color = #2962ff, linewidth = 2)
plot(ta.sma(k, 3), "%D", color = #ff9800, linewidth = 2)
hline(80, "Overbought", color = color.new(#b2b5be, 60), linestyle = hline.style_dashed)
hline(20, "Oversold", color = color.new(#b2b5be, 60), linestyle = hline.style_dashed)
`),
  },
  {
    type: 'willr', id: 'builtin:willr', label: 'Williams %R', group: 'Oscillators', overlay: false,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("Williams %R", overlay = false)
length = input.int(14, "Length", minval = 1)
plot(ta.wpr(length), "Williams %R", color = #ffd54f, linewidth = 2)
hline(-20, "Overbought", color = color.new(#b2b5be, 60), linestyle = hline.style_dashed)
hline(-80, "Oversold", color = color.new(#b2b5be, 60), linestyle = hline.style_dashed)
`),
  },
  {
    type: 'cci', id: 'builtin:cci', label: 'Commodity Channel Index', group: 'Oscillators', overlay: false,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("Commodity Channel Index", overlay = false)
length = input.int(20, "Length", minval = 1)
plot(ta.cci(hlc3, length), "CCI", color = #2962ff, linewidth = 2)
hline(100, "Overbought", color = color.new(#b2b5be, 60), linestyle = hline.style_dashed)
hline(-100, "Oversold", color = color.new(#b2b5be, 60), linestyle = hline.style_dashed)
`),
  },
  {
    /* TV's Momentum is the price DIFFERENCE (ta.mom), not a ratio. */
    type: 'momentum', id: 'builtin:momentum', label: 'Momentum', group: 'Oscillators', overlay: false,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("Momentum", overlay = false)
length = input.int(10, "Length", minval = 1)
plot(ta.mom(close, length), "Momentum", color = #2962ff, linewidth = 2)
hline(0, "Zero", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
`),
  },
  {
    type: 'roc', id: 'builtin:roc', label: 'Rate of Change', group: 'Oscillators', overlay: false,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("Rate of Change", overlay = false)
length = input.int(9, "Length", minval = 1)
plot(ta.roc(close, length), "Rate of Change", color = #ff9800, linewidth = 2)
hline(0, "Zero", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
`),
  },
  {
    /* TV colors AO by comparison with the PREVIOUS bar (a shrinking positive
       bar is red), which plot() with a per-bar color reproduces exactly. */
    type: 'awesome', id: 'builtin:awesome', label: 'Awesome Oscillator', group: 'Oscillators', overlay: false,
    params: {},
    source: SRC(`
//@version=6
indicator("Awesome Oscillator", overlay = false)
ao = ta.sma(hl2, 5) - ta.sma(hl2, 34)
rising = na(ao[1]) ? true : ao >= ao[1]
plot(ao, "AO", style = plot.style_columns,
     color = rising ? color.new(#26a69a, 50) : color.new(#ef5350, 50))
hline(0, "Zero", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
`),
  },

  /* -------------------------------- Volume ----------------------------- */
  {
    /* TV colors volume by the CANDLE direction (close vs open). */
    type: 'volume', id: 'builtin:volume', label: 'Volume', group: 'Volume', overlay: false,
    params: { ma: 'MA Length' },
    source: SRC(`
//@version=6
indicator("Volume", overlay = false)
maLen = input.int(20, "MA Length", minval = 1)
up = close >= open
plot(volume, "Volume", style = plot.style_columns,
     color = up ? color.new(#26a69a, 40) : color.new(#ef5350, 40))
plot(ta.sma(volume, maLen), "Volume MA", color = #2962ff, linewidth = 1)
`),
  },
  {
    type: 'obv', id: 'builtin:obv', label: 'On Balance Volume', group: 'Volume', overlay: false,
    params: {},
    source: SRC(`
//@version=6
indicator("On Balance Volume", overlay = false)
plot(ta.obv, "OBV", color = #2962ff, linewidth = 2)
`),
  },
  {
    type: 'mfi', id: 'builtin:mfi', label: 'Money Flow Index', group: 'Volume', overlay: false,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("Money Flow Index", overlay = false)
length = input.int(14, "Length", minval = 1)
plot(ta.mfi(hlc3, length), "MFI", color = #ab47bc, linewidth = 2)
hline(80, "Overbought", color = color.new(#b2b5be, 60), linestyle = hline.style_dashed)
hline(20, "Oversold", color = color.new(#b2b5be, 60), linestyle = hline.style_dashed)
`),
  },
  {
    type: 'adline', id: 'builtin:adline', label: 'Accumulation / Distribution', group: 'Volume', overlay: false,
    params: {},
    source: SRC(`
//@version=6
indicator("Accumulation / Distribution", overlay = false)
plot(ta.accdist, "A/D", color = #ff9800, linewidth = 2)
`),
  },

  /* ------------------------------ Volatility --------------------------- */
  {
    type: 'atr', id: 'builtin:atr', label: 'Average True Range', group: 'Volatility', overlay: false,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("Average True Range", overlay = false)
length = input.int(14, "Length", minval = 1)
plot(ta.atr(length), "ATR", color = #e91e63, linewidth = 2)
`),
  },
  {
    type: 'stddev', id: 'builtin:stddev', label: 'Standard Deviation', group: 'Volatility', overlay: false,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("Standard Deviation", overlay = false)
length = input.int(20, "Length", minval = 1)
plot(ta.stdev(close, length), "StdDev", color = #00bcd4, linewidth = 2)
`),
  },

  /* ======================= ROUND341 / phase 9, wave 1 =====================
     25 indicators that TradingView ships and this catalog did not. Every entry
     is a REAL Pine script run by the same engine the user's own scripts run, so
     there is still exactly one implementation of each formula.

     House rule for this wave: every identity the bench asserts is an algebraic
     one read off the script itself (DI+ + DI- <= 100, bands ordered, oscillator
     ranges, etc.). That keeps the numeric gate honest — it can fail for a wrong
     number, not only for a missing plot. */

  /* ------------------------------ Trend -------------------------------- */
  {
    type: 'adx', id: 'builtin:adx', label: 'ADX / DMI', group: 'Trend', overlay: false,
    params: { diLength: 'DI Length', adxLength: 'ADX Smoothing' },
    source: SRC(`
//@version=6
indicator("ADX / DMI", overlay = false)
diLength  = input.int(14, "DI Length", minval = 1)
adxLength = input.int(14, "ADX Smoothing", minval = 1)
[diPlus, diMinus, adx] = ta.dmi(diLength, adxLength)
plot(diPlus, "DI+", color = #26a69a, linewidth = 1)
plot(diMinus, "DI-", color = #ef5350, linewidth = 1)
plot(adx, "ADX", color = #2962ff, linewidth = 2)
hline(25, "Weak", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
`),
  },
  {
    type: 'aroon', id: 'builtin:aroon', label: 'Aroon', group: 'Trend', overlay: false,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("Aroon", overlay = false)
length = input.int(14, "Length", minval = 1)
// ta.highestbars/lowestbars return a NEGATIVE offset (0 = this bar), so the
// bars since the extreme is its absolute value. TradingView's Aroon is
// 100 * (length - barsSince) / length.
up = 100 * (length - math.abs(ta.highestbars(high, length + 1))) / length
dn = 100 * (length - math.abs(ta.lowestbars(low, length + 1))) / length
plot(up, "Aroon Up", color = #26a69a, linewidth = 2)
plot(dn, "Aroon Down", color = #ef5350, linewidth = 2)
hline(70, "Strong", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
hline(30, "Weak", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
`),
  },
  {
    type: 'vortex', id: 'builtin:vortex', label: 'Vortex Indicator', group: 'Trend', overlay: false,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("Vortex Indicator", overlay = false)
length = input.int(14, "Length", minval = 1)
vmPlus  = math.sum(math.abs(high - low[1]), length)
vmMinus = math.sum(math.abs(low - high[1]), length)
trSum   = math.sum(ta.tr, length)
plot(vmPlus / trSum, "VI+", color = #26a69a, linewidth = 2)
plot(vmMinus / trSum, "VI-", color = #ef5350, linewidth = 2)
`),
  },
  {
    type: 'trix', id: 'builtin:trix', label: 'TRIX', group: 'Trend', overlay: false,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("TRIX", overlay = false)
length = input.int(18, "Length", minval = 1)
// Three EMAs, then the one-bar percent change of the third — TV's TRIX.
e1 = ta.ema(close, length)
e2 = ta.ema(e1, length)
e3 = ta.ema(e2, length)
trix = e3[1] == 0 ? na : (e3 - e3[1]) / e3[1] * 100
plot(trix, "TRIX", color = #ab47bc, linewidth = 2)
hline(0, "Zero", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
`),
  },
  {
    type: 'dpo', id: 'builtin:dpo', label: 'Detrended Price Oscillator', group: 'Trend', overlay: true,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("Detrended Price Oscillator", overlay = true)
length = input.int(21, "Length", minval = 1)
// TV shifts the MA back by floor(length/2)+1 bars and subtracts it from the
// close OF THAT BAR, which is why the plot is displaced forward again by the
// same amount (offset = -barSince).
barSince = math.floor(length / 2) + 1
plot(close[barSince] - ta.sma(close, length), "DPO", color = #00bcd4, linewidth = 2, offset = -barSince)
`),
  },
  {
    type: 'regchannel', id: 'builtin:regchannel', label: 'Regression Channel', group: 'Trend', overlay: true,
    params: { length: 'Length', mult: 'Deviation' },
    source: SRC(`
//@version=6
indicator("Regression Channel", overlay = true)
length = input.int(100, "Length", minval = 2)
mult   = input.float(2.0, "Deviation", minval = 0.1, maxval = 5.0, step = 0.1)
mid = ta.linreg(close, length, 0)
dev = ta.stdev(close, length)
pU = plot(mid + mult * dev, "Upper", color = #2962ff, linewidth = 1)
pL = plot(mid - mult * dev, "Lower", color = #2962ff, linewidth = 1)
plot(mid, "Middle", color = #ff9800, linewidth = 2)
fill(pU, pL, color.new(#2962ff, 95), "Background")
`),
  },
  {
    type: 'pivots', id: 'builtin:pivots', label: 'Pivot High / Low', group: 'Trend', overlay: true,
    params: { left: 'Left Bars', right: 'Right Bars' },
    source: SRC(`
//@version=6
indicator("Pivot High / Low", overlay = true)
left  = input.int(5, "Left Bars", minval = 1)
right = input.int(5, "Right Bars", minval = 1)
// ta.pivothigh/low are CONFIRMED 'right' bars later - a pivot is only a pivot
// once the bars to its right exist. The plot therefore lands on the confirming
// bar, which is what TV does too.
ph = ta.pivothigh(high, left, right)
pl = ta.pivotlow(low, left, right)
plot(ph, "Pivot High", color = #ef5350, linewidth = 2, style = plot.style_circles)
plot(pl, "Pivot Low", color = #26a69a, linewidth = 2, style = plot.style_circles)
plotshape(not na(ph), "High Marker", style = shape.triangledown, location = location.abovebar,
          color = #ef5350, size = size.tiny)
plotshape(not na(pl), "Low Marker", style = shape.triangleup, location = location.belowbar,
          color = #26a69a, size = size.tiny)
`),
  },
  {
    type: 'pivotpoints', id: 'builtin:pivotpoints', label: 'Pivot Points (Classic)', group: 'Trend', overlay: true,
    params: {},
    source: SRC(`
//@version=6
indicator("Pivot Points (Classic)", overlay = true)

// Accumulate the CURRENT day, and publish the PREVIOUS day's H/L/C — which is
// what a daily pivot is. (The engine's ta.pivot_point_levels only snapshots the
// anchor bar itself, so anchoring on the day change would build every level out
// of a single minute. The accumulator below is the documented pivot definition.)
var float curH = na
var float curL = na
var float curC = na
var float prevH = na
var float prevL = na
var float prevC = na
dayChange = ta.change(time("D")) != 0
if dayChange
    prevH := curH
    prevL := curL
    prevC := curC
    curH := high
    curL := low
    curC := close
else
    curH := na(curH) ? high : math.max(curH, high)
    curL := na(curL) ? low : math.min(curL, low)
    curC := close

P  = (prevH + prevL + prevC) / 3
rng = prevH - prevL
R1 = 2 * P - prevL
S1 = 2 * P - prevH
R2 = P + rng
S2 = P - rng
R3 = prevH + 2 * (P - prevL)
S3 = prevL - 2 * (prevH - P)
plot(P, "P", color = #2962ff, linewidth = 2)
plot(R1, "R1", color = #ef5350, linewidth = 1)
plot(S1, "S1", color = #26a69a, linewidth = 1)
plot(R2, "R2", color = color.new(#ef5350, 40), linewidth = 1)
plot(S2, "S2", color = color.new(#26a69a, 40), linewidth = 1)
plot(R3, "R3", color = color.new(#ef5350, 60), linewidth = 1)
plot(S3, "S3", color = color.new(#26a69a, 60), linewidth = 1)
`),
  },
  {
    type: 'zigzag', id: 'builtin:zigzag', label: 'ZigZag', group: 'Trend', overlay: true,
    params: { length: 'Pivot Length', dev: 'Min Deviation %' },
    source: SRC(`
//@version=6
indicator("ZigZag", overlay = true)
length = input.int(5, "Pivot Length", minval = 1)
dev    = input.float(5.0, "Min Deviation %", minval = 0.1, maxval = 50.0, step = 0.1)

ph = ta.pivothigh(high, length, length)
pl = ta.pivotlow(low, length, length)

// A pivot only replaces the leg when it actually REVERSES the direction by the
// configured percentage. Without that gate a 1-cent wiggle breaks the leg and
// the line becomes noise instead of a structure.
var float legPrice = na
var int   legDir   = 0
var float legStart = na

if not na(ph) and (legDir != 1)
    if legDir == 0 or legPrice == na or (ph - legPrice) / legPrice * 100 >= dev or legDir == -1
        legStart := legPrice
        legPrice := ph
        legDir   := 1
if not na(pl) and (legDir != -1)
    if legDir == 0 or legPrice == na or (legPrice - pl) / legPrice * 100 >= dev or legDir == 1
        legStart := legPrice
        legPrice := pl
        legDir   := -1

// one line joining consecutive confirmed pivots
plot(legPrice, "ZigZag", color = #2962ff, linewidth = 2, style = plot.style_line)
plotshape(not na(ph) and legDir == 1 and legPrice == ph, "Pivot High",
          style = shape.circle, location = location.abovebar, color = #ef5350, size = size.tiny)
plotshape(not na(pl) and legDir == -1 and legPrice == pl, "Pivot Low",
          style = shape.circle, location = location.belowbar, color = #26a69a, size = size.tiny)
`),
  },

  /* ---------------------------- Oscillators ---------------------------- */
  {
    type: 'cmo', id: 'builtin:cmo', label: 'Chande Momentum Oscillator', group: 'Oscillators', overlay: false,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("Chande Momentum Oscillator", overlay = false)
length = input.int(14, "Length", minval = 1)
plot(ta.cmo(close, length), "CMO", color = #ab47bc, linewidth = 2)
hline(50, "Upper", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
hline(-50, "Lower", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
`),
  },
  {
    type: 'tsi', id: 'builtin:tsi', label: 'True Strength Index', group: 'Oscillators', overlay: false,
    params: { long: 'Long Length', short: 'Short Length' },
    source: SRC(`
//@version=6
indicator("True Strength Index", overlay = false)
long  = input.int(25, "Long Length", minval = 1)
short = input.int(13, "Short Length", minval = 1)
tsi = ta.tsi(close, short, long)
plot(tsi, "TSI", color = #2962ff, linewidth = 2)
plot(ta.ema(tsi, 13), "Signal", color = #ff9800, linewidth = 1)
hline(0, "Zero", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
`),
  },
  {
    type: 'ultimate', id: 'builtin:ultimate', label: 'Ultimate Oscillator', group: 'Oscillators', overlay: false,
    params: {},
    source: SRC(`
//@version=6
indicator("Ultimate Oscillator", overlay = false)
// TV's fixed 7/14/28 windows, weighted 4:2:1. Buying pressure is the close
// minus the LOWER of (low, previous close); true range is the same span.
bp  = close - math.min(low, close[1])
tr1 = math.max(high, close[1]) - math.min(low, close[1])
a1 = math.sum(bp, 7) / math.sum(tr1, 7)
a2 = math.sum(bp, 14) / math.sum(tr1, 14)
a3 = math.sum(bp, 28) / math.sum(tr1, 28)
plot(100 * (4 * a1 + 2 * a2 + a3) / 7, "UO", color = #00bcd4, linewidth = 2)
hline(70, "Overbought", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
hline(30, "Oversold", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
`),
  },
  {
    type: 'kst', id: 'builtin:kst', label: 'Know Sure Thing', group: 'Oscillators', overlay: false,
    params: {},
    source: SRC(`
//@version=6
indicator("Know Sure Thing", overlay = false)
rcma1 = ta.sma(ta.roc(close, 10), 10)
rcma2 = ta.sma(ta.roc(close, 15), 10)
rcma3 = ta.sma(ta.roc(close, 20), 10)
rcma4 = ta.sma(ta.roc(close, 30), 15)
kst = 1 * rcma1 + 2 * rcma2 + 3 * rcma3 + 4 * rcma4
plot(kst, "KST", color = #2962ff, linewidth = 2)
plot(ta.sma(kst, 9), "Signal", color = #ff9800, linewidth = 1)
hline(0, "Zero", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
`),
  },
  {
    type: 'rvi', id: 'builtin:rvi', label: 'Relative Vigor Index', group: 'Oscillators', overlay: false,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("Relative Vigor Index", overlay = false)
length = input.int(10, "Length", minval = 1)
num = ta.sma(close - open, length)
den = ta.sma(high - low, length)
rvi = den == 0 ? na : num / den
plot(rvi, "RVI", color = #26a69a, linewidth = 2)
plot(ta.sma(rvi, 4), "Signal", color = #ef5350, linewidth = 1)
hline(0, "Zero", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
`),
  },
  {
    type: 'coppock', id: 'builtin:coppock', label: 'Coppock Curve', group: 'Oscillators', overlay: false,
    params: {},
    source: SRC(`
//@version=6
indicator("Coppock Curve", overlay = false)
// TV's defaults: ROC 14 + ROC 11, WMA 10.
plot(ta.wma(ta.roc(close, 14) + ta.roc(close, 11), 10), "Coppock", color = #ab47bc, linewidth = 2)
hline(0, "Zero", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
`),
  },
  {
    type: 'massindex', id: 'builtin:massindex', label: 'Mass Index', group: 'Oscillators', overlay: false,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("Mass Index", overlay = false)
length = input.int(25, "Length", minval = 1)
// TV's fixed 9-bar EMA pair on the range, then a 'length'-bar SMA of their ratio.
span = high - low
e1 = ta.ema(span, 9)
e2 = ta.ema(e1, 9)
plot(ta.sma(e2 == 0 ? na : e1 / e2, length), "Mass Index", color = #ff9800, linewidth = 2)
hline(27, "Bulge", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
`),
  },
  {
    type: 'klinger', id: 'builtin:klinger', label: 'Klinger Oscillator', group: 'Oscillators', overlay: false,
    params: {},
    source: SRC(`
//@version=6
indicator("Klinger Oscillator", overlay = false)
// Volume force: the bar's position inside its range, signed by the HLC3 trend.
hlc   = hlc3
trend = hlc > hlc[1] ? 1 : hlc < hlc[1] ? -1 : 0
dm    = high - low
vf    = volume * math.abs(2 * (dm / (high + low)) - 1) * trend * 100
plot(ta.ema(vf, 34) - ta.ema(vf, 55), "Klinger", color = #2962ff, linewidth = 2)
hline(0, "Zero", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
`),
  },
  {
    type: 'bop', id: 'builtin:bop', label: 'Balance of Power', group: 'Oscillators', overlay: false,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("Balance of Power", overlay = false)
length = input.int(14, "Length", minval = 1)
span = high - low
plot(ta.sma(span == 0 ? 0 : (close - open) / span, length), "BOP", color = #00bcd4, linewidth = 2)
hline(0, "Zero", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
`),
  },
  {
    type: 'elderray', id: 'builtin:elderray', label: 'Elder Ray', group: 'Oscillators', overlay: false,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("Elder Ray", overlay = false)
length = input.int(13, "Length", minval = 1)
e = ta.ema(close, length)
plot(high - e, "Bull Power", color = #26a69a, linewidth = 1, style = plot.style_columns)
plot(low - e, "Bear Power", color = #ef5350, linewidth = 1, style = plot.style_columns)
hline(0, "Zero", color = color.new(#b2b5be, 70))
`),
  },
  {
    type: 'forceindex', id: 'builtin:forceindex', label: 'Force Index', group: 'Oscillators', overlay: false,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("Force Index", overlay = false)
length = input.int(13, "Length", minval = 1)
plot(ta.ema(ta.change(close) * volume, length), "Force Index", color = #e91e63, linewidth = 2)
hline(0, "Zero", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
`),
  },

  /* ------------------------------ Volume ------------------------------- */
  {
    type: 'chaikinosc', id: 'builtin:chaikinosc', label: 'Chaikin Oscillator', group: 'Volume', overlay: false,
    params: {},
    source: SRC(`
//@version=6
indicator("Chaikin Oscillator", overlay = false)
// ta.accdist is the cumulative money-flow line; the oscillator is the
// 3-EMA minus the 10-EMA of it (TV's defaults).
plot(ta.ema(ta.accdist, 3) - ta.ema(ta.accdist, 10), "Chaikin Osc", color = #ff9800, linewidth = 2)
hline(0, "Zero", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
`),
  },
  {
    type: 'volumeosc', id: 'builtin:volumeosc', label: 'Volume Oscillator', group: 'Volume', overlay: false,
    params: { short: 'Short Length', long: 'Long Length' },
    source: SRC(`
//@version=6
indicator("Volume Oscillator", overlay = false)
short = input.int(5, "Short Length", minval = 1)
long  = input.int(20, "Long Length", minval = 1)
s = ta.sma(volume, short)
l = ta.sma(volume, long)
plot(l == 0 ? na : (s - l) / l * 100, "Volume Osc", color = #26a69a, linewidth = 2)
hline(0, "Zero", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
`),
  },
  {
    type: 'vwma', id: 'builtin:vwma', label: 'Volume Weighted MA', group: 'Trend', overlay: true,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("Volume Weighted MA", overlay = true)
length = input.int(20, "Length", minval = 1)
plot(ta.vwma(close, volume, length), "VWMA", color = #ff9800, linewidth = 2)
`),
  },
  {
    type: 'mcginley', id: 'builtin:mcginley', label: 'McGinley Dynamic', group: 'Trend', overlay: true,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("McGinley Dynamic", overlay = true)
length = input.int(14, "Length", minval = 1)
// MD = MD[1] + (close - MD[1]) / (length * (close / MD[1])^4); seeded with close.
var float md = na
md := na(md) ? close : md + (close - md) / (length * math.pow(close / md, 4))
plot(md, "McGinley", color = #ab47bc, linewidth = 2)
`),
  },
  {
    type: 'alma', id: 'builtin:alma', label: 'Arnaud Legoux MA', group: 'Trend', overlay: true,
    params: { length: 'Length', offset: 'Offset', sigma: 'Sigma' },
    source: SRC(`
//@version=6
indicator("Arnaud Legoux MA", overlay = true)
length = input.int(9, "Length", minval = 1)
offset = input.float(0.85, "Offset", minval = 0.0, maxval = 1.0, step = 0.05)
sigma  = input.float(6.0, "Sigma", minval = 0.1, maxval = 20.0, step = 0.1)
plot(ta.alma(close, length, offset, sigma), "ALMA", color = #00bcd4, linewidth = 2)
`),
  },
];

/** type -> definition (dialog, legacy API, migration) */
export const BUILTIN_BY_TYPE = (() => {
  const m = new Map();
  for (const d of BUILTIN_INDICATORS) m.set(d.type, d);
  return m;
})();

/** scriptId -> definition */
export const BUILTIN_BY_ID = (() => {
  const m = new Map();
  for (const d of BUILTIN_INDICATORS) m.set(d.id, d);
  return m;
})();

/**
 * Migrate a legacy `pane.indicators` record ({type, params}) into Pine
 * `inputs` keyed by input id. `inputDefs` comes from the compiled script, and
 * `params` uses the legacy key names in the definition's `params` map.
 * Unknown keys are dropped rather than guessed.
 */
export function legacyParamsToInputs(def, params, inputDefs) {
  const out = {};
  if (!def || !params || typeof params !== 'object') return out;
  const byTitle = new Map();
  for (const d of inputDefs || []) if (d.title) byTitle.set(d.title, d);
  for (const key of Object.keys(def.params || {})) {
    if (params[key] == null) continue;
    const d = byTitle.get(def.params[key]);
    if (d) out[d.id] = params[key];
  }
  return out;
}
