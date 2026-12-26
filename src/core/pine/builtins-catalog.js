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
// TV's fixed 9-bar EMA pair on the range, summed over length bars (the 25-bar
// sum is what puts the 27 "bulge" line in range). ROUND365: this used ta.sma,
// which returned the ratio's mean (~1) and made the bulge line unreachable.
span = high - low
e1 = ta.ema(span, 9)
e2 = ta.ema(e1, 9)
plot(math.sum(e2 == 0 ? na : e1 / e2, length), "Mass Index", color = #ff9800, linewidth = 2)
hline(27, "Bulge", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
`),
  },
  {
    type: 'klinger', id: 'builtin:klinger', label: 'Klinger Oscillator', group: 'Oscillators', overlay: false,
    params: { fast: 'Fast Length', slow: 'Slow Length', signal: 'Signal Length' },
    source: SRC(`
//@version=6
indicator("Klinger Oscillator", overlay = false)
// ROUND365 (TV parity): Volume Force uses the cumulative dm measure:
//   VF = V * abs(2 * (dm/cm - 1)) * trend * 100
// with trend = +1 on a rising HLC3 and -1 otherwise, dm = high - low, and
// cm = cm[1] + dm while the trend is unchanged or dm[1] + dm on a flip.
// The previous script divided dm by (high + low), losing cm and flipping the
// scale; it also omitted the 13-period signal line.
fast      = input.int(34, "Fast Length", minval = 1)
slow      = input.int(55, "Slow Length", minval = 1)
signalLen = input.int(13, "Signal Length", minval = 1)
hlc   = hlc3
trend = hlc > hlc[1] ? 1.0 : -1.0
dm    = high - low
var float cm = 0.0
cm := trend == nz(trend[1], trend) ? nz(cm[1]) + dm : nz(dm[1], dm) + dm
vf = volume * math.abs(2 * ((cm == 0 ? na : dm / cm) - 1)) * trend * 100
ko = ta.ema(vf, fast) - ta.ema(vf, slow)
plot(ko, "Klinger", color = #2962ff, linewidth = 2)
plot(ta.ema(ko, signalLen), "Signal", color = #ff9800, linewidth = 1)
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

  /* ======================= ROUND342 / phase 9, wave 2 =====================
     20 more: the volatility/squeeze family, the % versions of the bands already
     here, and the few structural tools (order blocks, FVG, anchored VWAP bands,
     an indicator-side volume profile) that TradingView ships as scripts.

     Same rule as wave 1: every assertion in the bench is an algebraic identity
     read off the script, so a wrong NUMBER is a red gate. */

  /* --------------------------- Volatility ------------------------------ */
  {
    type: 'halftrend', id: 'builtin:halftrend', label: 'HalfTrend', group: 'Trend', overlay: true,
    params: { amplitude: 'Amplitude', length: 'Length' },
    source: SRC(`
//@version=6
indicator("HalfTrend", overlay = true)
amplitude = input.int(2, "Amplitude", minval = 1)
length    = input.int(14, "Length", minval = 1)
atr       = ta.atr(length)
highma    = ta.sma(high, length)
lowma     = ta.sma(low, length)

// Two rails and a direction that only flips when close breaks the OPPOSITE
// rail. The rail that is not being followed is re-seeded from the other one,
// which is what keeps the two lines from drifting apart.
var float up   = na
var float dn   = na
var int   dir  = 1
if dir == 1
    up := math.max(highma - amplitude * atr, nz(up[1]))
    up := na(dn[1]) or up > dn[1] ? up : dn[1]
    dn := na(dn[1]) ? up - 2 * amplitude * atr : dn[1]
    if close < dn
        dir := -1
        dn := math.min(lowma + amplitude * atr, nz(dn[1]))
        dn := na(up[1]) or dn < up[1] ? dn : up[1]
else
    dn := math.min(lowma + amplitude * atr, nz(dn[1]))
    dn := na(up[1]) or dn < up[1] ? dn : up[1]
    up := na(up[1]) ? dn + 2 * amplitude * atr : up[1]
    if close > up
        dir := 1
        up := math.max(highma - amplitude * atr, nz(up[1]))
        up := na(dn[1]) or up > dn[1] ? up : dn[1]

// Warm-up: nz(na) is 0, so on the first bars the rails are seeded from zero.
// Plotting that draws a spike down to 0 — hold na until both MAs exist.
warm = not na(highma) and not na(lowma)
plot(warm ? (dir == 1 ? up : dn) : na, "HalfTrend", color = dir == 1 ? #26a69a : #ef5350, linewidth = 2)
`),
  },
  {
    type: 'chandelier', id: 'builtin:chandelier', label: 'Chandelier Exit', group: 'Trend', overlay: true,
    params: { length: 'Length', atrLength: 'ATR Length', mult: 'Multiplier' },
    source: SRC(`
//@version=6
indicator("Chandelier Exit", overlay = true)
// ROUND365 (TV parity): the exit rails trail the HIGHEST HIGH / LOWEST LOW,
// not the highest/lowest close, and the ATR has its own length input.
length    = input.int(22, "Length", minval = 1)
atrLength = input.int(22, "ATR Length", minval = 1)
mult      = input.float(3.0, "Multiplier", minval = 0.1, maxval = 10.0, step = 0.1)
atr       = mult * ta.atr(atrLength)
longStop  = ta.highest(high, length) - atr
shortStop = ta.lowest(low, length) + atr
plot(longStop, "Long Stop", color = #26a69a, linewidth = 2, style = plot.style_linebr)
plot(shortStop, "Short Stop", color = #ef5350, linewidth = 2, style = plot.style_linebr)
`),
  },
  {
    type: 'squeeze', id: 'builtin:squeeze', label: 'Squeeze Momentum', group: 'Oscillators', overlay: false,
    params: { length: 'Length', bbMult: 'BB Mult', kcMult: 'KC Mult' },
    source: SRC(`
//@version=6
indicator("Squeeze Momentum", overlay = false)
length = input.int(20, "Length", minval = 2)
bbMult = input.float(2.0, "BB Mult", minval = 0.1, step = 0.1)
kcMult = input.float(1.5, "KC Mult", minval = 0.1, step = 0.1)
// ROUND365 (TV parity — Squeeze Momentum Indicator): BB and KC both use an SMA
// basis; the KC range is SMA(tr) (useTrueRange on); momentum is the regression
// of close minus avg(avg(highest(high), lowest(low)), sma(close)).
basis  = ta.sma(close, length)
dev    = bbMult * ta.stdev(close, length)
bbU    = basis + dev
bbL    = basis - dev
rangema = ta.sma(ta.tr, length)
kcU    = basis + rangema * kcMult
kcL    = basis - rangema * kcMult
sq  = bbU < kcU and bbL > kcL
mid = math.avg(math.avg(ta.highest(high, length), ta.lowest(low, length)), ta.sma(close, length))
mom = ta.linreg(close - mid, length, 0)
plot(mom, "Momentum", style = plot.style_columns, color = mom >= 0 ? #26a69a : #ef5350)
plot(sq ? 0 : na, "Squeeze", style = plot.style_circles, color = #ff9800)
`),
  },
  {
    type: 'atrbands', id: 'builtin:atrbands', label: 'ATR Bands', group: 'Volatility', overlay: true,
    params: { length: 'Length', atrLength: 'ATR Length', mult: 'Multiplier' },
    source: SRC(`
//@version=6
indicator("ATR Bands", overlay = true)
length    = input.int(20, "Length", minval = 1)
atrLength = input.int(14, "ATR Length", minval = 1)
mult      = input.float(2.0, "Multiplier", minval = 0.1, maxval = 10.0, step = 0.1)
basis = ta.sma(close, length)
atrv  = ta.atr(atrLength)
pU = plot(basis + mult * atrv, "Upper", color = #00bcd4, linewidth = 1)
pL = plot(basis - mult * atrv, "Lower", color = #00bcd4, linewidth = 1)
plot(basis, "Basis", color = #ff9800, linewidth = 2)
fill(pU, pL, color.new(#00bcd4, 95), "Background")
`),
  },
  {
    type: 'chop', id: 'builtin:chop', label: 'Choppiness Index', group: 'Oscillators', overlay: false,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("Choppiness Index", overlay = false)
length = input.int(14, "Length", minval = 2)
atrSum = math.sum(ta.tr, length)
rng    = ta.highest(high, length) - ta.lowest(low, length)
// 100 * log10(ATRsum / range) / log10(length). Near 100 = choppy, near 0 = trending.
chop = rng == 0 ? na : 100 * math.log10(math.max(atrSum / rng, 0.000001)) / math.log10(length)
plot(chop, "Choppiness", color = #ab47bc, linewidth = 2)
hline(61.8, "Choppy", color = color.new(#ef5350, 70), linestyle = hline.style_dashed)
hline(38.2, "Trending", color = color.new(#26a69a, 70), linestyle = hline.style_dashed)
`),
  },

  /* ----------------------- % versions of the bands --------------------- */
  {
    type: 'bbpercent', id: 'builtin:bbpercent', label: 'Bollinger %B', group: 'Oscillators', overlay: false,
    params: { length: 'Length', mult: 'Multiplier' },
    source: SRC(`
//@version=6
indicator("Bollinger %B", overlay = false)
length = input.int(20, "Length", minval = 2)
mult   = input.float(2.0, "Multiplier", minval = 0.1, maxval = 10.0, step = 0.1)
[basis, upper, lower] = ta.bb(close, length, mult)
den = upper - lower
plot(den == 0 ? na : (close - lower) / den, "BB %B", color = #2962ff, linewidth = 2)
hline(1, "Upper", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
hline(0, "Lower", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
`),
  },
  {
    type: 'bbwidth', id: 'builtin:bbwidth', label: 'Bollinger Bandwidth', group: 'Oscillators', overlay: false,
    params: { length: 'Length', mult: 'Multiplier' },
    source: SRC(`
//@version=6
indicator("Bollinger Bandwidth", overlay = false)
length = input.int(20, "Length", minval = 2)
mult   = input.float(2.0, "Multiplier", minval = 0.1, maxval = 10.0, step = 0.1)
[basis, upper, lower] = ta.bb(close, length, mult)
plot(basis == 0 ? na : (upper - lower) / basis * 100, "BB Width", color = #ff9800, linewidth = 2)
`),
  },
  {
    type: 'donchianpercent', id: 'builtin:donchianpercent', label: 'Donchian %', group: 'Oscillators', overlay: false,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("Donchian %", overlay = false)
length = input.int(20, "Length", minval = 2)
upper = ta.highest(high, length)
lower = ta.lowest(low, length)
den   = upper - lower
plot(den == 0 ? na : (close - lower) / den * 100, "Donchian %", color = #00bcd4, linewidth = 2)
hline(100, "Top", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
hline(0, "Bottom", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
`),
  },
  {
    type: 'keltnerpercent', id: 'builtin:keltnerpercent', label: 'Keltner %', group: 'Oscillators', overlay: false,
    params: { length: 'Length', mult: 'Multiplier' },
    source: SRC(`
//@version=6
indicator("Keltner %", overlay = false)
length = input.int(20, "Length", minval = 2)
mult   = input.float(2.0, "Multiplier", minval = 0.1, maxval = 10.0, step = 0.1)
width = ta.kcw(close, length, mult)
plot(width == 0 ? na : (close - ta.ema(close, length)) / (width / 2), "Keltner %", color = #ab47bc, linewidth = 2)
hline(1, "Upper", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
hline(-1, "Lower", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
`),
  },
  {
    type: 'envelopepercent', id: 'builtin:envelopepercent', label: 'Envelope %', group: 'Oscillators', overlay: false,
    params: { length: 'Length', percent: 'Percent' },
    source: SRC(`
//@version=6
indicator("Envelope %", overlay = false)
length  = input.int(20, "Length", minval = 2)
percent = input.float(2.0, "Percent", minval = 0.1, maxval = 20.0, step = 0.1)
basis = ta.sma(close, length)
band  = basis * percent / 100
// +1 = price at the upper envelope, -1 = the lower one.
plot(band == 0 ? na : (close - basis) / band, "Envelope %", color = #26a69a, linewidth = 2)
hline(1, "Upper", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
hline(-1, "Lower", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
`),
  },

  /* --------------------------- Structure ------------------------------- */
  {
    type: 'orderblocks', id: 'builtin:orderblocks', label: 'Order Blocks', group: 'Trend', overlay: true,
    params: { length: 'Swing Length' },
    source: SRC(`
//@version=6
indicator("Order Blocks", overlay = true)
length = input.int(10, "Swing Length", minval = 1)
ph = ta.pivothigh(high, length, length)
pl = ta.pivotlow(low, length, length)

// A pivot CONFIRMS 'length' bars later, so the block is the candle that formed
// the pivot: bar [length] at confirmation time. The box is redrawn on the
// confirming bar, which is exactly when a trader learns the swing existed.
var float obTop = na
var float obBot = na
var int   obDir = 0
if not na(pl)
    obTop := high[length]
    obBot := low[length]
    obDir := 1
if not na(ph)
    obTop := high[length]
    obBot := low[length]
    obDir := -1

plot(obTop, "OB Top", color = obDir == 1 ? #26a69a : #ef5350, linewidth = 2, style = plot.style_linebr)
plot(obBot, "OB Bottom", color = obDir == 1 ? #26a69a : #ef5350, linewidth = 2, style = plot.style_linebr)
`),
  },
  {
    type: 'fvg', id: 'builtin:fvg', label: 'Fair Value Gap', group: 'Trend', overlay: true,
    params: { show: 'Minimum Size (ticks)' },
    source: SRC(`
//@version=6
indicator("Fair Value Gap", overlay = true)
minTicks = input.int(1, "Minimum Size (ticks)", minval = 0)
// A gap exists when the current bar's LOW is above the high of two bars ago
// (bullish) or the HIGH is below that low (bearish) — the middle bar is the
// displacement that left the imbalance.
bull = low > high[2] + minTicks * syminfo.mintick
bear = high < low[2] - minTicks * syminfo.mintick
plotshape(bull, "Bull FVG", style = shape.triangleup, location = location.belowbar,
          color = #26a69a, size = size.tiny)
plotshape(bear, "Bear FVG", style = shape.triangledown, location = location.abovebar,
          color = #ef5350, size = size.tiny)
plot(close, "Price", color = color.new(#b2b5be, 100))
`),
  },
  {
    type: 'anchoredvwap', id: 'builtin:anchoredvwap', label: 'Anchored VWAP Bands', group: 'Volume', overlay: true,
    params: { mult: 'Band Width' },
    source: SRC(`
//@version=6
indicator("Anchored VWAP Bands", overlay = true)
mult = input.float(1.0, "Band Width", minval = 0.1, maxval = 5.0, step = 0.1)
anchor = ta.change(time("D")) != 0

// Re-anchored every session: reset all four accumulators on the anchor bar,
// then accumulate pv, volume and pv^2 so the band is the volume-weighted SD.
var float pv  = 0.0
var float vv  = 0.0
var float pv2 = 0.0
if anchor
    pv  := 0.0
    vv  := 0.0
    pv2 := 0.0
pv  := pv  + hlc3 * volume
vv  := vv  + volume
pv2 := pv2 + hlc3 * hlc3 * volume

vwap = vv == 0 ? na : pv / vv
vari = vv == 0 ? na : pv2 / vv - vwap * vwap
sd   = na(vari) ? na : vari > 0 ? math.sqrt(vari) : 0

plot(vwap, "AVWAP", color = #2962ff, linewidth = 2)
plot(vwap + mult * sd, "Upper Band", color = #2962ff, linewidth = 1)
plot(vwap - mult * sd, "Lower Band", color = #2962ff, linewidth = 1)
`),
  },

  /* ================ ROUND344 / phase 10, the auto tools ==================
     TradingView ships these as INDICATORS, not as drawing tools: they follow the
     swings themselves instead of asking the user to place three points. Building
     them on the pivot detection that phase 9 already ships means one
     implementation of "where is the last swing", used by every one of them.

     The shared decision, and the bug it fixes: only an ALTERNATING pivot
     advances the leg. Two highs in a row mean the low between them has not
     confirmed; taking the second high makes the leg zero-length and every level
     collapses onto one price. Every tool below uses the same tracker. */
  {
    type: 'autofib', id: 'builtin:autofib', label: 'Auto Fib Retracement', group: 'Trend', overlay: true,
    params: { left: 'Swing Left', right: 'Swing Right' },
    source: SRC(`
//@version=6
indicator("Auto Fib Retracement", overlay = true)
left  = input.int(5, "Swing Left", minval = 1)
right = input.int(5, "Swing Right", minval = 1)
ph = ta.pivothigh(high, left, right)
pl = ta.pivotlow(low, left, right)

// Only an ALTERNATING pivot advances the leg. Two highs in a row mean the low
// between them has not confirmed yet, and taking the second one would make the
// leg zero-length — every level would collapse onto a single price.
var float p1 = na
var float p2 = na
var float p3 = na
var int   b1 = na
var int   b2 = na
var int   b3 = na
var int   lastDir = 0
if not na(ph) and lastDir != 1
    p1 := p2
    p2 := p3
    p3 := ph
    b1 := b2
    b2 := b3
    b3 := bar_index - right
    lastDir := 1
if not na(pl) and lastDir != -1
    p1 := p2
    p2 := p3
    p3 := pl
    b1 := b2
    b2 := b3
    b3 := bar_index - right
    lastDir := -1

// The leg runs from the previous swing to the latest one; the retracement levels
// are measured INSIDE that leg, so 0 is the leg end and 100 its start.
rng = p3 - p2
plot(p3, "0", color = color.new(#787b86, 0), linewidth = 1)
plot(p2, "100", color = color.new(#787b86, 0), linewidth = 1)
plot(p3 - rng * 0.236, "23.6", color = color.new(#2962ff, 0), linewidth = 1)
plot(p3 - rng * 0.382, "38.2", color = color.new(#2962ff, 0), linewidth = 1)
plot(p3 - rng * 0.5, "50", color = color.new(#2962ff, 0), linewidth = 1)
plot(p3 - rng * 0.618, "61.8", color = color.new(#2962ff, 0), linewidth = 1)
plot(p3 - rng * 0.786, "78.6", color = color.new(#2962ff, 0), linewidth = 1)
`),
  },
  {
    type: 'autofibext', id: 'builtin:autofibext', label: 'Auto Fib Extension', group: 'Trend', overlay: true,
    params: { left: 'Swing Left', right: 'Swing Right' },
    source: SRC(`
//@version=6
indicator("Auto Fib Extension", overlay = true)
left  = input.int(5, "Swing Left", minval = 1)
right = input.int(5, "Swing Right", minval = 1)
ph = ta.pivothigh(high, left, right)
pl = ta.pivotlow(low, left, right)
var float p1 = na
var float p2 = na
var float p3 = na
var int   lastDir = 0
if not na(ph) and lastDir != 1
    p1 := p2
    p2 := p3
    p3 := ph
    lastDir := 1
if not na(pl) and lastDir != -1
    p1 := p2
    p2 := p3
    p3 := pl
    lastDir := -1

// Three alternating swings, OLDEST FIRST: cycle 1 = the impulse (A -> B) and
// cycle 2 = the retracement (B -> C, so C is the newest pivot). The projections
// extend from C by multiples of the impulse range.
//
// (The names matter: an early draft labelled the OLDEST pivot "C" and projected
// from it, which drew the extension behind the price and made every level a
// mirrored version of the right one.)
imp = math.abs(p1 - p2)
dir = math.sign(p2 - p1)
plot(p1, "A", color = color.new(#787b86, 0), linewidth = 1)
plot(p2, "B", color = color.new(#787b86, 0), linewidth = 1)
plot(p3, "C", color = color.new(#ff9800, 0), linewidth = 1)
plot(p3 + dir * imp * 1.272, "127.2", color = color.new(#2962ff, 0), linewidth = 1)
plot(p3 + dir * imp * 1.618, "161.8", color = color.new(#2962ff, 0), linewidth = 1)
plot(p3 + dir * imp * 2.618, "261.8", color = color.new(#2962ff, 0), linewidth = 1)
`),
  },
  {
    type: 'autopitchfork', id: 'builtin:autopitchfork', label: 'Auto Pitchfork', group: 'Trend', overlay: true,
    params: { left: 'Swing Left', right: 'Swing Right', mode: 'Mode' },
    source: SRC(`
//@version=6
indicator("Auto Pitchfork", overlay = true)
left  = input.int(5, "Swing Left", minval = 1)
right = input.int(5, "Swing Right", minval = 1)
mode  = input.string("Standard", "Mode", options = ["Standard", "Schiff", "Modified Schiff"])
ph = ta.pivothigh(high, left, right)
pl = ta.pivotlow(low, left, right)
var float p1 = na
var float p2 = na
var float p3 = na
var int   b1 = na
var int   b2 = na
var int   b3 = na
var int   lastDir = 0
if not na(ph) and lastDir != 1
    p1 := p2
    p2 := p3
    p3 := ph
    b1 := b2
    b2 := b3
    b3 := bar_index - right
    lastDir := 1
if not na(pl) and lastDir != -1
    p1 := p2
    p2 := p3
    p3 := pl
    b1 := b2
    b2 := b3
    b3 := bar_index - right
    lastDir := -1

// A pitchfork is a SLOPE in price-per-BAR, so the median has to be computed in
// (bar, price) space and then evaluated at the current bar. Subtracting prices
// from prices produces a number with no units (an early draft plotted 27.55 on a
// EURUSD chart).
midP = (p2 + p3) / 2
midB = (b2 + b3) / 2
anchP = mode == "Schiff" ? midP : mode == "Modified Schiff" ? (p1 + midP) / 2 : p1
anchB = mode == "Schiff" ? midB : mode == "Modified Schiff" ? (b1 + midB) / 2 : b1
slope = (midP - anchP) / math.max(1, midB - anchB)
plot(anchP + slope * (bar_index - anchB), "Median", color = color.new(#2962ff, 0), linewidth = 2)
plot(p2 + slope * (bar_index - b2), "Upper", color = color.new(#26a69a, 0), linewidth = 1)
plot(p3 + slope * (bar_index - b3), "Lower", color = color.new(#ef5350, 0), linewidth = 1)
`),
  },
  {
    type: 'autotrend', id: 'builtin:autotrend', label: 'Auto Trendlines', group: 'Trend', overlay: true,
    params: { left: 'Swing Left', right: 'Swing Right' },
    source: SRC(`
//@version=6
indicator("Auto Trendlines", overlay = true)
left  = input.int(5, "Swing Left", minval = 1)
right = input.int(5, "Swing Right", minval = 1)
ph = ta.pivothigh(high, left, right)
pl = ta.pivotlow(low, left, right)
var float p1 = na
var float p3 = na
var int   b1 = na
var int   b3 = na
var int   lastDir = 0
if not na(ph) and lastDir != 1
    p1 := p3
    p3 := ph
    b1 := b3
    b3 := bar_index - right
    lastDir := 1
if not na(pl) and lastDir != -1
    p1 := p3
    p3 := pl
    b1 := b3
    b3 := bar_index - right
    lastDir := -1

// The line joins the two most recent SAME-direction swings and is evaluated
// forward, so it extends as new bars arrive instead of stopping at the pivot.
slope = (p3 - p1) / math.max(1, b3 - b1)
plot(p1 + slope * (bar_index - b1), "Trend", color = color.new(#2962ff, 0), linewidth = 2)
plot(p3, "Last Swing", color = lastDir == 1 ? color.new(#ef5350, 0) : color.new(#26a69a, 0), linewidth = 1, style = plot.style_circles)
`),
  },
  {
    type: 'autogann', id: 'builtin:autogann', label: 'Auto Gann Fan', group: 'Trend', overlay: true,
    params: { left: 'Swing Left', right: 'Swing Right' },
    source: SRC(`
//@version=6
indicator("Auto Gann Fan", overlay = true)
left  = input.int(5, "Swing Left", minval = 1)
right = input.int(5, "Swing Right", minval = 1)
ph = ta.pivothigh(high, left, right)
pl = ta.pivotlow(low, left, right)
var float p2 = na
var float p3 = na
var int   b3 = na
var int   lastDir = 0
if not na(ph) and lastDir != 1
    p2 := p3
    p3 := ph
    b3 := bar_index - right
    lastDir := 1
if not na(pl) and lastDir != -1
    p2 := p3
    p3 := pl
    b3 := bar_index - right
    lastDir := -1

// A Gann 1x1 is ONE PRICE UNIT PER BAR. A literal 1.0 per bar is a vertical line
// on EURUSD and a flat one on an index, so the unit is the chart's own ATR per
// bar — the same shape, at a scale the instrument can show.
//
// ROUND355: the unit is captured ONCE per swing, not per bar.
//
// The original recomputed the slope every bar from the live ATR. Because the
// slope was a per-bar expression rather than a stored value, every bar of the
// rail was drawn with its OWN ATR, so the rail was a gentle curve rather than a
// line: its step changed on almost every bar.
//
// A Gann fan is one anchor and one scale; both are fixed when the swing is
// accepted. gannSlope is a var, so it keeps the value it had at the pivot.
//
// Gated by the audit's slope-change count over 60 live bars: a straight rail
// changes its step only at a pivot (measured 7-16 of 59); a per-bar scale changes
// it on nearly every bar (47-58 of 59). The 2:1 ratio cannot see this — both
// rails share the scale — which is how it survived three earlier attempts.
var float gannUnit = na
var float gannSlope = na
newSwing = (not na(ph) or not na(pl))
if newSwing
    gannUnit := ta.atr(14) / 14
    gannSlope := math.sign(nz(p3 - p2, 0)) * nz(gannUnit, 0)
slope = nz(gannSlope, 0)
dx = bar_index - b3
plot(p3 + slope * dx, "1x1", color = color.new(#2962ff, 0), linewidth = 2)
plot(p3 + slope * 2 * dx, "2x1", color = color.new(#26a69a, 0), linewidth = 1)
plot(p3 + slope * 0.5 * dx, "1x2", color = color.new(#ef5350, 0), linewidth = 1)
`),
  },
  {
    type: 'autochannel', id: 'builtin:autochannel', label: 'Auto Channel', group: 'Trend', overlay: true,
    params: { left: 'Swing Left', right: 'Swing Right' },
    source: SRC(`
//@version=6
indicator("Auto Channel", overlay = true)
left  = input.int(5, "Swing Left", minval = 1)
right = input.int(5, "Swing Right", minval = 1)
ph = ta.pivothigh(high, left, right)
pl = ta.pivotlow(low, left, right)
var float p2 = na
var float p3 = na
var int   b2 = na
var int   b3 = na
var int   lastDir = 0
if not na(ph) and lastDir != 1
    p2 := p3
    p3 := ph
    b2 := b3
    b3 := bar_index - right
    lastDir := 1
if not na(pl) and lastDir != -1
    p2 := p3
    p3 := pl
    b2 := b3
    b3 := bar_index - right
    lastDir := -1

// A parallel channel through the last two swings, offset by the swing range.
slope = (p3 - p2) / math.max(1, b3 - b2)
base = p3 + slope * (bar_index - b3)
off = math.abs(p3 - p2)
plot(base, "Median", color = color.new(#2962ff, 0), linewidth = 2)
plot(base + off, "Upper", color = color.new(#26a69a, 0), linewidth = 1)
plot(base - off, "Lower", color = color.new(#ef5350, 0), linewidth = 1)
`),
  },
  {
    type: 'volumeprofile', id: 'builtin:volumeprofile', label: 'Volume Profile (POC)', group: 'Volume', overlay: true,
    params: { length: 'Lookback', rows: 'Rows' },
    source: SRC(`
//@version=6
indicator("Volume Profile (POC)", overlay = true)
length = input.int(100, "Lookback", minval = 5)
rows   = input.int(24, "Rows", minval = 4)

// TradingView computes a session volume profile on the LAST bar only. Doing it
// every bar would be O(rows * length) per bar — quadratic over history — so
// this recomputes once and holds the value, which is what a POC line means.
//
// The window extremes MUST be read unconditionally: a ta.* call inside an IF
// block only advances its rolling window on the bars where that branch runs, so
// ta.highest(high, length) inside the islast block would see exactly one bar
// and every bin would be zero.
hh  = ta.highest(high, length)
ll  = ta.lowest(low, length)
binH = (hh - ll) / rows
var float poc = na
if barstate.islast and binH > 0
    float bestV = 0.0
    float bestP = na
    for r = 0 to rows - 1
        float lo = ll + r * binH
        float hi = lo + binH
        float v = 0.0
        for i = 0 to math.min(length, bar_index) - 1
            if close[i] >= lo and close[i] < hi
                v := v + volume[i]
        if v > bestV
            bestV := v
            bestP := (lo + hi) / 2
    poc := bestP

plot(poc, "POC", color = #ff9800, linewidth = 2, style = plot.style_linebr)
`),
  },

  /* --------------------------- Ratio/other ----------------------------- */
  {
    type: 'ehlersfisher', id: 'builtin:ehlersfisher', label: 'Ehlers Fisher Transform', group: 'Oscillators', overlay: false,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("Ehlers Fisher Transform", overlay = false)
length = input.int(9, "Length", minval = 2)
hlc = (high + low) / 2
var float v    = 0.0
var float fish = 0.0
hh = ta.highest(hlc, length)
ll = ta.lowest(hlc, length)
// Normalise hl2 into -1..1, smooth it, then map through the Fisher transform.
// ROUND365 (TV/Ehlers): the recursion is 0.67 * v[1]; the old script multiplied
// an extra 0.66 into it, damping the oscillator by a third.
v := hh == ll ? 0.66 * nz(v[1]) : 0.66 * ((hlc - ll) / (hh - ll) - 0.5) + 0.67 * nz(v[1])
// the transform is only defined on (-1, 1); clamp so a 1.0 sample cannot divide by zero
vc = math.max(math.min(v, 0.999), -0.999)
fish := 0.5 * math.log((1 + vc) / (1 - vc)) + 0.5 * nz(fish[1])
plot(fish, "Fisher", color = #2962ff, linewidth = 2)
plot(fish[1], "Trigger", color = #ff9800, linewidth = 1)
hline(0, "Zero", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
`),
  },
  {
    type: 'cog', id: 'builtin:cog', label: 'Center of Gravity', group: 'Oscillators', overlay: false,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("Center of Gravity", overlay = false)
length = input.int(10, "Length", minval = 2)
// Ehlers' COG: the weighted mean BAR INDEX of the window, subtracted from the
// last index. Plotting -ta.cog is the documented presentation.
plot(-ta.cog(close, length), "COG", color = #00bcd4, linewidth = 2)
hline(0, "Zero", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
`),
  },
  {
    type: 'correlation', id: 'builtin:correlation', label: 'Correlation', group: 'Oscillators', overlay: false,
    params: { length: 'Length' },
    source: SRC(`
//@version=6
indicator("Correlation", overlay = false)
// ROUND365 (TV parity): TradingView's Correlation Coefficient compares the
// chart with a SECOND instrument (Symbol input, default SPY on TV). The old
// script correlated close with close[1] — autocorrelation pinned near +1 that
// never said anything about the market. The default here is XAUUSD because
// MT5 broker feeds are not guaranteed to carry SPY; any broker symbol works.
sym    = input.symbol("XAUUSD", "Symbol")
length = input.int(20, "Length", minval = 2)
ref    = request.security(sym, timeframe.period, close, ignore_invalid_symbol = true)
plot(ta.correlation(close, ref, length), "Correlation", color = #ab47bc, linewidth = 2)
hline(0, "Zero", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
hline(1, "Perfect", color = color.new(#b2b5be, 85), linestyle = hline.style_dotted)
`),
  },
  {
    type: 'divergence', id: 'builtin:divergence', label: 'Divergence (RSI)', group: 'Oscillators', overlay: false,
    params: { length: 'RSI Length', pivot: 'Pivot Width' },
    source: SRC(`
//@version=6
indicator("Divergence (RSI)", overlay = false)
length = input.int(14, "RSI Length", minval = 2)
width  = input.int(3, "Pivot Width", minval = 1)
r = ta.rsi(close, length)
// A divergence is a PIVOT in the oscillator that disagrees with the pivot in
// price. Both halves are emitted so the chart shows where the swing was.
ph = ta.pivothigh(r, width, width)
pl = ta.pivotlow(r, width, width)
plot(r, "RSI", color = #ab47bc, linewidth = 2)
// The pivot values are plotted as CIRCLES on the oscillator itself: a shape-only
// marker carries no series, and a divergence nobody can audit is a legend.
plot(pl, "Osc Pivot Low", color = #26a69a, linewidth = 2, style = plot.style_circles)
plot(ph, "Osc Pivot High", color = #ef5350, linewidth = 2, style = plot.style_circles)
hline(70, "Overbought", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
hline(30, "Oversold", color = color.new(#b2b5be, 70), linestyle = hline.style_dashed)
`),
  },
  {
    type: 'supertrendai', id: 'builtin:supertrendai', label: 'SuperTrend AI', group: 'Trend', overlay: true,
    params: { length: 'ATR Length', factor: 'Factor', fast: 'Fast MA', slow: 'Slow MA' },
    source: SRC(`
//@version=6
indicator("SuperTrend AI", overlay = true)
length = input.int(10, "ATR Length", minval = 1)
factor = input.float(3.0, "Factor", minval = 0.5, maxval = 10.0, step = 0.1)
fast   = input.int(20, "Fast MA", minval = 1)
slow   = input.int(50, "Slow MA", minval = 1)
[st, dir] = ta.supertrend(factor, length)
// The "AI" part of TV's version is a confidence score: how far the fast MA has
// separated from the slow one, in ATRs. It is displayed, not used to move the
// line — moving it would make the trend ambiguous.
atrv  = ta.atr(length)
spread = (ta.sma(close, fast) - ta.sma(close, slow)) / (atrv == 0 ? na : atrv)
plot(st, "SuperTrend", color = dir < 0 ? #26a69a : #ef5350, linewidth = 2)
plot(ta.sma(close, fast), "Fast MA", color = color.new(#2962ff, 40), linewidth = 1)
plot(ta.sma(close, slow), "Slow MA", color = color.new(#ff9800, 40), linewidth = 1)
plot(spread, "Confidence", display = display.none)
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
