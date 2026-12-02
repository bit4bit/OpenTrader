/**
 * Built-in indicators expressed as DSL scripts.
 *
 * Every migratable indicator is defined here as a script template: a list
 * of typed fields (which drive both the settings UI and the input
 * declarations) plus a body that plots via the runtime primitives. The
 * per-indicator config in the session layout is unchanged — field keys map
 * directly to config properties, and scriptValues() resolves them into
 * runtime input values.
 *
 * This registry is also the single source of truth for CREATING indicators:
 * title (display name), singleton (one instance per chart) and config
 * (default properties) drive the search list, the panel titles and
 * addIndicators().
 */

import { SMA_COLORS } from './sma';

const SCRIPTS = {
    sma: {
        title: 'Simple Moving Average',
        singleton: false,
        fields: [
            { key: 'length', label: 'Length', type: 'int', default: 20, min: 1, max: 500 },
            { key: 'source', label: 'Source', type: 'source', default: 'close' },
            { key: 'color', label: 'Color', type: 'color', default: '#2962ff' },
        ],
        // TradingView-style: adding SMA seeds the chart with a set of
        // standard lengths, the first three visible.
        create: () => [50, 150, 200, 5, 10, 20, 100, 7, 14, 30].map((length, i) => ({
            id: `sma-${i}`,
            type: 'sma',
            length,
            source: 'close',
            visible: i < 3,
            color: SMA_COLORS[i],
        })),
        body: "plot(ta.sma(source, length), { title: 'SMA ' + length, color })",
    },
    ema: {
        title: 'Exponential Moving Average',
        singleton: false,
        fields: [
            { key: 'length', label: 'Length', type: 'int', default: 21, min: 1, max: 500 },
            { key: 'source', label: 'Source', type: 'source', default: 'close' },
            { key: 'color', label: 'Color', type: 'color', default: '#9c27b0' },
        ],
        // Like SMA: adding EMA seeds the chart with a set of standard
        // lengths, only the first (21) visible.
        create: () => [21, 8, 50, 100, 200].map((length, i) => ({
            id: `ema-${i}`,
            type: 'ema',
            length,
            source: 'close',
            visible: i === 0,
            color: '#9c27b0',
        })),
        body: "plot(ta.ema(source, length), { title: 'EMA ' + length, color })",
    },
    volume: {
        title: 'Volume',
        id: 'volume-main',
        pane: true,
        fields: [
            { key: 'upColor', label: 'Up Color', type: 'color', default: '#26a69a' },
            { key: 'downColor', label: 'Down Color', type: 'color', default: '#ef5350' },
            { key: 'pctShares', label: '% of Shares Outstanding', type: 'bool', default: false },
            { key: 'extendedLegend', label: 'Extended Buy/Sell Legend', type: 'bool', default: false },
            { key: 'missingColor', label: 'No Shares Data', type: 'color', default: 'rgba(128, 128, 128, 0.5)' },
        ],
        // % of Shares mode re-expresses each bar as turnover: volume /
        // shares outstanding * 100. Without a share count the mode falls
        // back to raw volume in gray, so the pane is never blank.
        body: [
            'const so = pctShares ? symbolInfo?.sharesOutstanding : null',
            "const upDown = close.map((c, i) => c >= open[i] ? upColor : downColor)",
            "const hasSo = so != null && so > 0",
            "const values = hasSo ? volume.map(v => v != null ? (v / so) * 100 : null) : volume.map(v => v ?? 0)",
            "const colors = hasSo ? upDown : pctShares ? volume.map(() => missingColor) : upDown",
            "const title = hasSo ? 'Volume % of Shares' : pctShares ? 'Volume (no shares data)' : 'Volume'",
            "plot(values, { title, color: upColor, style: 'histogram', overlay: false, colors, lastValueVisible: false })",
        ].join('\n'),
    },
    vol_sma: {
        title: 'Volume SMA',
        id: 'vol-sma-main',
        paneType: 'volume',
        fields: [
            { key: 'length', label: 'Length', type: 'int', default: 20, min: 1, max: 500 },
            { key: 'color', label: 'Color', type: 'color', default: 'rgba(255, 152, 0, 0.8)' },
        ],
        // Plots in the units of the Volume bars: turnover % when the volume
        // indicator is in % of shares mode (the pane y-scale demands it),
        // raw share counts otherwise.
        body: [
            'const so = symbolInfo?.volumePctShares ? symbolInfo?.sharesOutstanding : null',
            "const scaled = so > 0 ? volume.map(v => v != null ? (v / so) * 100 : null) : volume",
            "plot(ta.sma(scaled, length), { title: 'Vol SMA ' + length, color, overlay: false, lastValueVisible: false })",
        ].join('\n'),
    },
    trading_activity: {
        title: 'Trading Activity',
        id: 'trading-activity-main',
        pane: true,
        fields: [
            { key: 'mode', label: 'Bars', type: 'string', options: ['both', 'buys', 'sells'], default: 'both' },
            { key: 'buyColor', label: 'Buy Color', type: 'color', default: '#26a69a' },
            { key: 'sellColor', label: 'Sell Color', type: 'color', default: '#ef5350' },
        ],
        // Stacked split: the sell-colored base bar carries the full volume;
        // the buy-colored overlay covers the estimated buy volume, so each
        // bar totals the period's volume split into buy volume vs sell
        // volume. The Bars input narrows the pane to one side: buys plots
        // only the estimated buy volume, sells only the sold remainder.
        body: [
            'const bought = ta.buyVolume()',
            'const sold = volume.map((v, i) => v != null && bought[i] != null ? v - bought[i] : null)',
            "if (mode === 'sells') {",
            "    plot(sold, { title: '', color: sellColor, style: 'histogram', overlay: false, lastValueVisible: false })",
            '} else {',
            "    if (mode === 'both') plot(volume.map(v => v ?? 0), { title: '', color: sellColor, style: 'histogram', overlay: false, lastValueVisible: false })",
            "    plot(bought, { title: 'Buy Volume', color: buyColor, style: 'histogram', overlay: false, lastValueVisible: false })",
            '}',
        ].join('\n'),
    },
    vol_ema: {
        title: 'Volume EMA',
        id: 'vol-ema-main',
        paneType: 'volume',
        fields: [
            { key: 'length', label: 'Length', type: 'int', default: 21, min: 1, max: 500 },
            { key: 'color', label: 'Color', type: 'color', default: '#9c27b0' },
        ],
        // Same unit-matching as vol_sma: turnover % when the volume bars
        // are in % of shares mode, raw counts otherwise.
        body: [
            'const so = symbolInfo?.volumePctShares ? symbolInfo?.sharesOutstanding : null',
            "const scaled = so > 0 ? volume.map(v => v != null ? (v / so) * 100 : null) : volume",
            "plot(ta.ema(scaled, length), { title: 'Vol EMA ' + length, color, overlay: false, lastValueVisible: false })",
        ].join('\n'),
    },
    rsi: {
        title: 'Relative Strength Index',
        id: 'rsi-main',
        singleton: false,
        pane: true,
        fields: [
            { key: 'length', label: 'Length', type: 'int', default: 14, min: 1, max: 500 },
            { key: 'source', label: 'Source', type: 'source', default: 'close' },
            { key: 'smoothingLength', label: 'Smoothing', type: 'int', default: 10, min: 1, max: 500 },
            { key: 'showBB', label: 'Show Bands', type: 'bool', default: true },
            { key: 'color', label: 'Color', type: 'color', default: '#2962ff' },
            { key: 'smoothColor', label: 'Smooth Color', type: 'color', default: '#ff9800' },
            { key: 'bbColor', label: 'Bands Color', type: 'color', default: 'rgba(255, 255, 255, 0.3)' },
        ],
        body: [
            "const r = ta.rsi(source, length)",
            "const smoothed = ta.sma(r, smoothingLength)",
            "const bbBasis = ta.sma(smoothed, smoothingLength)",
            "const sd = ta.stdev(smoothed, smoothingLength)",
            "plot(r, { title: 'RSI ' + length, color, overlay: false })",
            "plot(smoothed, { title: 'MA ' + smoothingLength, color: smoothColor, overlay: false })",
            "plot(showBB ? bbBasis.map((v, i) => v != null && sd[i] != null ? v + 2 * sd[i] : null) : [], { title: 'BB Upper', color: bbColor, overlay: false, lineStyle: 'dashed' })",
            "plot(showBB ? bbBasis.map((v, i) => v != null && sd[i] != null ? v - 2 * sd[i] : null) : [], { title: 'BB Lower', color: bbColor, overlay: false, lineStyle: 'dashed' })",
            "plot(time.map(() => 70), { title: '70', color: 'rgba(255,255,255,0.1)', overlay: false })",
            "plot(time.map(() => 30), { title: '30', color: 'rgba(255,255,255,0.1)', overlay: false })",
        ].join('\n'),
    },
    macd: {
        title: 'Normalized MACD',
        id: 'macd-main',
        pane: true,
        fields: [
            { key: 'fastLength', label: 'Fast Length', type: 'int', default: 12, min: 1, max: 500 },
            { key: 'slowLength', label: 'Slow Length', type: 'int', default: 26, min: 1, max: 500 },
            { key: 'signalLength', label: 'Signal Length', type: 'int', default: 9, min: 1, max: 500 },
            { key: 'normLookback', label: 'Norm Lookback', type: 'int', default: 100, min: 1, max: 2000 },
            { key: 'color', label: 'MACD Color', type: 'color', default: '#2962ff' },
            { key: 'signalColor', label: 'Signal Color', type: 'color', default: '#ff9800' },
        ],
        body: [
            "const m = ta.macd(close, fastLength, slowLength, signalLength, normLookback)",
            "plot(m.macd, { title: 'MACD', color, overlay: false })",
            "plot(m.signal, { title: 'Signal', color: signalColor, overlay: false })",
            "plot(m.histogram, { title: 'Histogram', overlay: false, style: 'histogram' })",
            "plot(time.map(() => 0), { title: 'Zero', color: 'rgba(255,255,255,0.1)', overlay: false })",
        ].join('\n'),
    },
    bb: {
        title: 'Bollinger Bands',
        id: 'bb-main',
        fields: [
            { key: 'length', label: 'Length', type: 'int', default: 20, min: 1, max: 500 },
            { key: 'stdDev', label: 'Std Dev', type: 'float', default: 2, min: 0.1, step: 0.1 },
            { key: 'source', label: 'Source', type: 'source', default: 'close' },
            { key: 'showPriceLabels', label: 'Show Price Labels', type: 'bool', default: true },
            { key: 'basisColor', label: 'Basis Color', type: 'color', default: '#2962ff' },
            { key: 'upperColor', label: 'Upper Color', type: 'color', default: '#ff9800' },
            { key: 'lowerColor', label: 'Lower Color', type: 'color', default: '#ff9800' },
            { key: 'fillColor', label: 'Fill Color', type: 'color', default: 'rgba(41, 98, 255, 0.1)' },
        ],
        body: [
            "const b = ta.bb(source, length, stdDev)",
            "plot(b.basis, { title: 'Basis', color: basisColor, lineWidth: 1.2, lastValueVisible: showPriceLabels })",
            "const upper = plot(b.upper, { title: 'Upper', color: upperColor, lineWidth: 1, lastValueVisible: showPriceLabels })",
            "const lower = plot(b.lower, { title: 'Lower', color: lowerColor, lineWidth: 1, lastValueVisible: showPriceLabels })",
            "fill(upper, lower, { color: fillColor })",
        ].join('\n'),
    },
    stoch: {
        title: 'Stochastic Oscillator',
        id: 'stoch-main',
        pane: true,
        fields: [
            { key: 'length', label: '%K Length', type: 'int', default: 14, min: 1, max: 500 },
            { key: 'dLength', label: '%D Length', type: 'int', default: 3, min: 1, max: 500 },
            { key: 'upperLine', label: 'Upper Line', type: 'int', default: 80, min: 0, max: 100 },
            { key: 'lowerLine', label: 'Lower Line', type: 'int', default: 20, min: 0, max: 100 },
            { key: 'kColor', label: '%K Color', type: 'color', default: '#2962ff' },
            { key: 'dColor', label: '%D Color', type: 'color', default: '#ff9800' },
        ],
        body: [
            "const s = ta.stoch(high, low, close, length, dLength)",
            "plot(s.k, { title: '%K', color: kColor, overlay: false })",
            "plot(s.d, { title: '%D', color: dColor, overlay: false })",
            "plot(time.map(() => upperLine), { title: '' + upperLine, color: 'rgba(255,255,255,0.1)', overlay: false, lineStyle: 'dashed' })",
            "plot(time.map(() => lowerLine), { title: '' + lowerLine, color: 'rgba(255,255,255,0.1)', overlay: false, lineStyle: 'dashed' })",
        ].join('\n'),
    },
    supertrend: {
        title: 'SuperTrend',
        id: 'supertrend-main',
        fields: [
            { key: 'atrLength', label: 'ATR Length', type: 'int', default: 10, min: 1, max: 500 },
            { key: 'factor', label: 'Factor', type: 'float', default: 3, min: 0.1, step: 0.1 },
            { key: 'upColor', label: 'Up Color', type: 'color', default: '#26a69a' },
            { key: 'downColor', label: 'Down Color', type: 'color', default: '#ef5350' },
        ],
        body: [
            "const st = ta.supertrend(atrLength, factor)",
            "plot(st.up, { title: 'Up', color: upColor, lineWidth: 2, lastValueVisible: false, priceLineVisible: false })",
            "plot(st.down, { title: 'Down', color: downColor, lineWidth: 2, lastValueVisible: false, priceLineVisible: false })",
        ].join('\n'),
    },
    atr: {
        title: 'Average True Range',
        id: 'atr-main',
        pane: true,
        fields: [
            { key: 'length', label: 'Length', type: 'int', default: 14, min: 1, max: 500 },
            { key: 'color', label: 'Color', type: 'color', default: '#ff5252' },
        ],
        body: "plot(ta.atr(length), { title: 'ATR ' + length, color, overlay: false })",
    },
    atr_pct: {
        title: 'ATR %',
        id: 'atr-pct-main',
        pane: true,
        fields: [
            { key: 'length', label: 'Length', type: 'int', default: 21, min: 1, max: 500 },
            { key: 'showLevels', label: 'Show 5%/7% Levels', type: 'bool', default: true },
            { key: 'color', label: 'Color', type: 'color', default: '#ff5252' },
        ],
        // Percent ATR: daily true range as a percent of the prior close,
        // simple-averaged over the length. The dashed levels mark common
        // quality bands: <=5% calm, 5-7% borderline, >7% junk.
        body: [
            "plot(ta.atrPercent(length), { title: 'ATR% ' + length, color, overlay: false })",
            'if (showLevels) {',
            "    plot(time.map(() => 5), { title: '5%', color: 'rgba(255,255,255,0.1)', overlay: false, lineStyle: 'dashed' })",
            "    plot(time.map(() => 7), { title: '7%', color: 'rgba(255,255,255,0.1)', overlay: false, lineStyle: 'dashed' })",
            '}',
        ].join('\n'),
    },
    ad: {
        title: 'Accumulation/Distribution',
        id: 'ad-main',
        pane: true,
        fullData: true,
        fields: [
            { key: 'color', label: 'Color', type: 'color', default: '#2962ff' },
        ],
        body: "plot(ta.adl(), { title: 'Accum/Dist', color, overlay: false })",
    },
    adline: {
        title: 'Advance-Decline Line',
        id: 'adline-main',
        pane: true,
        // Default basket: the chart's own symbol (like every other
        // indicator, the chart it is added to defines the data), so the
        // line never starts from unrelated symbols. Extend the basket in
        // the settings to measure broader market breadth.
        seedFromChartSymbol: true,
        fields: [
            { key: 'color', label: 'Color', type: 'color', default: '#4fc3f7' },
            { key: 'constituents', label: 'Symbols', type: 'symbols', default: [] },
        ],
        body: "plot(ta.advanceDecline(constituents), { title: 'A/D Line', color, overlay: false, lineWidth: 2 })",
    },
    vwap: {
        title: 'VWAP',
        singleton: false,
        fields: [
            { key: 'anchor', label: 'Anchor', type: 'string', options: ['session', 'week', 'month', 'year', 'date'], default: 'session' },
            { key: 'anchorDate', label: 'Anchor Date', type: 'date', default: '', showIf: (v) => v?.anchor === 'date' && !(v?.anchorTime > 0) },
            { key: 'anchorBar', label: 'Anchor Time (unix)', type: 'int', default: null, showIf: (v) => v?.anchor === 'date' && v?.anchorBar > 0 },
            { key: 'source', label: 'Source', type: 'string', options: ['hlc3', 'hl2', 'ohlc4', 'hlcc4', 'close', 'open', 'high', 'low'], default: 'ohlc4' },
            { key: 'color', label: 'Color', type: 'color', default: '#2962ff' },
        ],
        // TradingView-style seeding: adding VWAP seeds the chart with
        // session/month/year anchors, only the session one visible.
        create: () => ['session', 'month', 'year'].map((anchor, i) => ({
            id: `vwap-${i}`,
            type: 'vwap',
            anchor,
            anchorDate: '',
            source: 'hlc3',
            visible: i === 0,
            color: SMA_COLORS[i],
        })),
        // String source (not input.source) so the title can name it; the
        // registry anchor 'date' turns the anchor fields into the anchorTime
        // the line starts from: anchorTime (exact bar, set by clicking a
        // candle) wins over the date-only anchorDate fallback.
        body: [
            "const at = anchor === 'date' ? (anchorBar > 0 ? anchorBar : anchorDate ? Date.parse(anchorDate + 'T00:00:00Z') / 1000 : null) : null",
            "const label = anchorBar > 0 ? new Date(anchorBar * 1000).toISOString().slice(0, 16).replace('T', ' ') : anchorDate",
            "const title = anchor === 'session' ? 'VWAP' : anchor === 'week' ? 'VWAP WTD' : anchor === 'month' ? 'VWAP MTD' : anchor === 'year' ? 'VWAP YTD' : 'AVWAP ' + label",
            "plot(ta.vwap(source, anchor, at), { title, color, lineWidth: 2 })",
        ].join('\n'),
    },
    w52: {
        title: '52 Week High/Low',
        id: 'w52-main',
        fields: [
            { key: 'basis', label: 'Basis', type: 'string', default: 'highlow', options: ['highlow', 'close'] },
            { key: 'color', label: 'Color', type: 'color', default: '#ff9800' },
        ],
        body: [
            "const r = ta.w52(basis)",
            "plot(r.high, { title: '52 Week High', color })",
            "plot(r.low, { title: '52 Week Low', color })",
        ].join('\n'),
    },
    price_level: {
        title: 'Price Level',
        singleton: false,
        fields: [
            { key: 'length', label: 'Length', type: 'int', default: 52, min: 1, max: 500 },
            { key: 'unit', label: 'Unit', type: 'string', default: 'week', options: ['day', 'week', 'month'] },
            { key: 'source', label: 'Source', type: 'string', default: 'high', options: ['open', 'close', 'high', 'low'] },
            { key: 'aggregation', label: 'Aggregation', type: 'string', default: 'max', options: ['max', 'min'] },
            { key: 'color', label: 'Color', type: 'color', default: '#ff9800' },
        ],
        body: [
            // A string input (not input.source) so the title can name the source.
            "const src = source === 'open' ? open : source === 'low' ? low : source === 'high' ? high : close",
            "const lvl = ta.priceLevel(unit, length, src, aggregation)",
            "const last = lvl.filter(v => v != null).pop()",
            "const suffix = unit === 'week' ? 'W' : unit === 'month' ? 'M' : 'D'",
            "const title = length + suffix + ' ' + source.charAt(0).toUpperCase() + source.slice(1)",
            "plot(time.map(() => last), { title, color, lineWidth: 1.5, priceLineVisible: false })",
        ].join('\n'),
    },
    tsi: {
        title: 'True Strength Index',
        id: 'tsi-main',
        pane: true,
        fields: [
            { key: 'longLength', label: 'Long Length', type: 'int', default: 25, min: 1, max: 500 },
            { key: 'shortLength', label: 'Short Length', type: 'int', default: 13, min: 1, max: 500 },
            { key: 'signalLength', label: 'Signal Length', type: 'int', default: 13, min: 1, max: 500 },
            { key: 'color', label: 'Color', type: 'color', default: '#2962ff' },
            { key: 'signalColor', label: 'Signal Color', type: 'color', default: '#ff9800' },
        ],
        body: [
            "const t = ta.tsi(longLength, shortLength, signalLength)",
            "plot(t.tsi, { title: 'TSI', color, overlay: false })",
            "plot(t.signal, { title: 'Signal', color: signalColor, overlay: false, lineWidth: 1.2 })",
            "plot(time.map(() => 0), { title: 'Zero', color: 'rgba(255,255,255,0.1)', overlay: false })",
            "plot(time.map(() => 25), { title: '25', color: 'rgba(255,255,255,0.05)', overlay: false, lineStyle: 'dashed' })",
            "plot(time.map(() => -25), { title: '-25', color: 'rgba(255,255,255,0.05)', overlay: false, lineStyle: 'dashed' })",
        ].join('\n'),
    },
    ichimoku: {
        title: 'Ichimoku Cloud',
        id: 'ichimoku-main',
        fields: [
            { key: 'conversionLength', label: 'Conversion', type: 'int', default: 9, min: 1, max: 500 },
            { key: 'baseLength', label: 'Base', type: 'int', default: 26, min: 1, max: 500 },
            { key: 'spanBLength', label: 'Span B', type: 'int', default: 52, min: 1, max: 500 },
            { key: 'laggingLength', label: 'Lagging', type: 'int', default: 26, min: 1, max: 500 },
            { key: 'tenkanColor', label: 'Tenkan Color', type: 'color', default: '#2962ff' },
            { key: 'kijunColor', label: 'Kijun Color', type: 'color', default: '#ff9800' },
            { key: 'spanAColor', label: 'Span A Color', type: 'color', default: 'rgba(38, 166, 154, 0.4)' },
            { key: 'spanBColor', label: 'Span B Color', type: 'color', default: 'rgba(239, 83, 80, 0.4)' },
            { key: 'chikouColor', label: 'Chikou Color', type: 'color', default: '#9c27b0' },
        ],
        body: [
            "const i = ta.ichimoku(conversionLength, baseLength, spanBLength, laggingLength)",
            "plot(i.tenkan, { title: 'Tenkan', color: tenkanColor, lineWidth: 1 })",
            "plot(i.kijun, { title: 'Kijun', color: kijunColor, lineWidth: 1 })",
            "const spanA = plot(i.spanA, { title: 'Span A', color: spanAColor, lineWidth: 1 })",
            "const spanB = plot(i.spanB, { title: 'Span B', color: spanBColor, lineWidth: 1 })",
            "plot(i.chikou, { title: 'Chikou', color: chikouColor, lineWidth: 1 })",
            "fill(spanA, spanB, { color: spanAColor, colorAlt: spanBColor })",
        ].join('\n'),
    },
    volume_profile: {
        title: 'Volume Profile / HD',
        id: 'vp-main',
        fields: [
            { key: 'priceBins', label: 'Bins', type: 'int', default: 40, min: 10, max: 200 },
            { key: 'color', label: 'Color', type: 'color', default: 'rgba(38, 166, 154, 0.4)' },
        ],
        body: "histogram(ta.volumeProfile(priceBins), { color })",
    },
    vp: {
        title: 'Volume Profile',
        id: 'vp-main',
        singleton: false,
        fields: [
            { key: 'priceBins', label: 'Bins', type: 'int', default: 40, min: 10, max: 200 },
            { key: 'color', label: 'Color', type: 'color', default: 'rgba(38, 166, 154, 0.2)' },
        ],
        body: "histogram(ta.volumeProfile(priceBins), { color })",
    },
    pe: {
        title: 'P/E Ratio',
        id: 'pe-main',
        pane: true,
        fields: [
            { key: 'color', label: 'Color', type: 'color', default: '#2962ff' },
        ],
        // Trailing P/E: close over trailing EPS from the symbol
        // fundamentals. EPS is a snapshot, so the line tracks how the
        // market re-rated the stock at constant earnings. Missing or
        // zero EPS (crypto, indices, no-earnings stocks) -> empty plot.
        body: [
            'const eps = symbolInfo?.trailingEps',
            'const hasEps = typeof eps === "number" && eps > 0',
            "const values = hasEps ? close.map(c => c / eps) : close.map(() => null)",
            "plot(values, { title: hasEps ? 'P/E' : 'P/E (no EPS data)', color, overlay: false, lineWidth: 2 })",
        ].join('\n'),
    },
    earnings: {
        title: 'Earnings (Quarterly EPS)',
        id: 'earnings-main',
        pane: true,
        fields: [
            { key: 'beatColor', label: 'Beat Color', type: 'color', default: '#26a69a' },
            { key: 'missColor', label: 'Miss Color', type: 'color', default: '#ef5350' },
            { key: 'estimateColor', label: 'Estimate Color', type: 'color', default: 'rgba(255, 255, 255, 0.4)' },
        ],
        // Quarterly EPS at each report date: a histogram bar per report
        // (beat/miss colored against the estimate), a dashed estimate
        // line, and a change-vs-previous-quarter histogram. Report dates
        // are snapped to the nearest chart bar because Yahoo's report
        // timestamps and chart bar times can sit in different timezones.
        // Quarterly EPS at each report date: a histogram bar per report
        // (beat/miss colored against the estimate) plus a dashed estimate
        // line. The QoQ change is shown in percent by the pane legend
        // (chart/earningsLegend.js), not as bars: percent values on the
        // EPS axis would distort the pane scale. Snapping (including the
        // drop of reports outside the loaded range) lives in
        // ta.earningsBars, shared with the legend.
        body: [
            'const e = ta.earningsBars(symbolInfo?.earnings || [], { beatColor, missColor })',
            "plot(e.actual, { title: 'EPS Actual', color: beatColor, style: 'histogram', overlay: false, colors: e.colors, lastValueVisible: false })",
            "plot(e.estimate, { title: 'EPS Estimate', color: estimateColor, overlay: false, lineStyle: 'dashed', lineWidth: 1, lastValueVisible: false, priceLineVisible: false })",
        ].join('\n'),
    },
    relstr: {
        title: 'Relative Strength',
        id: 'relstr-main',
        pane: true,
        fields: [
            { key: 'reference', label: 'Reference Symbol', type: 'string', uppercase: true, default: '^GSPC' },
            { key: 'baseValue', label: 'Base', type: 'int', default: 100, min: 1 },
            { key: 'color', label: 'Color', type: 'color', default: '#ab47bc' },
        ],
        // Chart close / reference close, rebased so the first shared bar is
        // the base: the line tracks outperformance against the reference
        // symbol (e.g. 100 = equal performance since the start). The base
        // level rides as a price line so crossings are easy to spot
        // without touching the pane's values or scale.
        body: "plot(ta.relativeStrength(reference, baseValue), { title: 'RS vs ' + reference, color, overlay: false, lineWidth: 2, baseLine: baseValue })",
    },
    smi: {
        title: 'Simple Market Index',
        id: 'smi-main',
        pane: true,
        fields: [
            { key: 'baseValue', label: 'Base', type: 'int', default: 100, min: 1 },
            { key: 'color', label: 'Color', type: 'color', default: '#4fc3f7' },
            { key: 'constituents', label: 'Constituents', type: 'symbols', default: [
                { symbol: 'AAPL', weight: 0.5, enabled: true },
                { symbol: 'MSFT', weight: 0.5, enabled: true },
            ] },
        ],
        body: "plot(ta.marketIndex(constituents, baseValue), { title: 'SMI', color, overlay: false, lineWidth: 2 })",
    },
    benchmark: {
        title: 'Benchmark Index',
        id: 'benchmark-main',
        fields: [
            { key: 'indexes', label: 'Indexes', type: 'symbols', default: [] },
        ],
        // Overlay comparison on the price scale: each index's relative
        // performance (index[k]/index[anchor]) drawn from the host's close
        // at the first visible bar, so the line traces the index's real
        // price path on the host chart. The legend shows the index's own
        // price plus its change since the anchor (plot legend metadata).
        body: [
            "const PALETTE = ['#4fc3f7', '#f4c542', '#9c27b0', '#26a69a', '#ef5350', '#ff9800', '#2962ff']",
            "const from = visibleWindow?.fromTime ?? null",
            "const to = visibleWindow?.toTime ?? null",
            "let start = 0, end = time.length - 1",
            "if (from != null) { for (let k = 0; k < time.length; k++) { if (time[k] >= from) { start = k; break } } }",
            "if (to != null) { for (let k = end; k >= 0; k--) { if (time[k] <= to) { end = k; break } } }",
            "indexes.filter(ix => ix.enabled !== false && ix.symbol).forEach((ix, i) => {",
            "    const b = ta.benchmark(ix.symbol)",
            "    const c = ta.foreignCloses(ix.symbol)",
            "    let anchor = -1",
            "    for (let k = start; k < b.length; k++) { if (b[k] != null && close[k] != null) { anchor = k; break } }",
            "    const base = anchor >= 0 ? c[anchor] : null",
            "    const legend = c.map((v, k) => base != null && k >= anchor && v != null ? v : null)",
            "    const factor = anchor >= 0 && b[anchor] != null ? close[anchor] / b[anchor] : null",
            "    const line = b.map((v, k) => (anchor >= 0 && k >= anchor && v != null && factor != null) ? v * factor : null)",
            "    plot(line, { title: ix.name || ix.symbol, color: ix.color || PALETTE[i % PALETTE.length], lineWidth: 2, priceLineVisible: false, lastValueVisible: false, legend: { values: legend, base } })",
            '})',
        ].join('\n'),
    },
};

export const SCRIPT_TYPES = Object.keys(SCRIPTS);

/** All indicator types (scriptable + built-in) in registry order. */
export const INDICATOR_TYPES = Object.keys(SCRIPTS);

export function indicatorTitle(type) {
    return SCRIPTS[type]?.title ?? type;
}

function inputLine(field) {
    const opts = [];
    if (field.min != null) opts.push(`min: ${field.min}`);
    if (field.max != null) opts.push(`max: ${field.max}`);
    if (field.step != null) opts.push(`step: ${field.step}`);
    opts.push(`key: ${JSON.stringify(field.key)}`);
    return `const ${field.key} = input.${field.type}(${JSON.stringify(field.label)}, ${JSON.stringify(field.default)}, { ${opts.join(', ')} })`;
}

/** Full script source for a built-in type. */
export function scriptCode(type) {
    const entry = SCRIPTS[type];
    if (!entry) return null;
    return entry.fields.map(inputLine).join('\n') + '\n' + entry.body + '\n';
}

/** Resolve an indicator config into runtime input values. */
export function scriptValues(type, ind) {
    const entry = SCRIPTS[type];
    if (!entry || !ind) return {};
    const values = {};
    entry.fields.forEach(f => {
        values[f.key] = ind[f.key] ?? f.default;
    });
    return values;
}

/** Field schema for the settings UI (labels, types, bounds). */
export function scriptFields(type) {
    return SCRIPTS[type]?.fields ?? null;
}

export function isScriptPane(type) {
    return !!SCRIPTS[type]?.pane || !!SCRIPTS[type]?.paneType;
}

/** Pane a script renders into: its own type unless it shares one (paneType). */
export function scriptPaneType(type) {
    return SCRIPTS[type]?.paneType ?? type;
}

export function needsFullData(type) {
    return !!SCRIPTS[type]?.fullData;
}

/** Default creation config for an indicator type (field defaults applied).
 *
 * `context.chartSymbol` seeds symbol-basket types with the selected chart's
 * own symbol, so the indicator starts on the chart it was added to:
 */
export function createIndicator(type, context = {}) {
    const entry = SCRIPTS[type];
    if (!entry) return null;
    if (entry.create) return entry.create();
    const config = { visible: true, ...(entry.config ?? {}) };
    (entry.fields ?? []).forEach(f => {
        if (config[f.key] === undefined) config[f.key] = f.default;
    });
    if (context.chartSymbol && entry.seedFromChartSymbol) {
        config.constituents = [{ symbol: context.chartSymbol, enabled: true }];
    }
    return {
        id: entry.id ?? `${type}-${Math.random().toString(36).slice(2, 8)}`,
        type,
        ...config,
    };
}

export function isSingleton(type) {
    const entry = SCRIPTS[type];
    return !!entry && entry.singleton !== false;
}