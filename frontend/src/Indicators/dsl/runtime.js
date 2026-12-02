/**
 * Custom indicator script runtime.
 *
 * Scripts are plain JavaScript executed with shadowed globals (no window,
 * document, fetch, ...). They receive OHLCV arrays, the `ta` stdlib, typed
 * `input.*` helpers and `plot()`/`fill()` functions, and produce
 * time-aligned series that Chart.jsx renders like built-in indicators.
 *
 * Two-pass model:
 *   discoverInputs(code)  -> input schema for the settings UI
 *   runScript(code, data, values, barsBySymbol, symbolInfo) -> render descriptors
 *
 * plot(series, opts) returns a handle usable in fill(a, b, opts) to shade
 * the area between two plots. opts: { title, color, overlay=true,
 * lineWidth, style='line'|'histogram', lineStyle='solid'|'dashed',
 * colors (parallel per-bar color array for histograms) }.
 * histogram(bins, { color }) draws a horizontal price-by-volume profile on
 * the price pane (bins: [{low, high, normalizedVolume}] from
 * ta.volumeProfile). barsBySymbol feeds multi-symbol helpers like
 * ta.marketIndex. symbolInfo carries static fundamentals
 * (sharesOutstanding, marketCap) for turnover-style indicators — scripts
 * must defensively handle missing fields. visibleWindow is the visible bar
 * window ({ fromTime, toTime }, null = full data) for overlays that scale
 * relative to the visible candles.
 */
import { buildTa } from './ta';

const SHADOWED_GLOBALS = [
    'window', 'document', 'globalThis', 'self', 'top', 'parent', 'frames',
    'fetch', 'XMLHttpRequest', 'WebSocket', 'localStorage', 'sessionStorage',
    'indexedDB', 'navigator', 'location', 'alert', 'confirm', 'prompt',
    'setTimeout', 'setInterval', 'requestAnimationFrame', 'importScripts',
];

function makeInput(declaring, values, sources) {
    const declare = (type, label, def, opts = {}) => {
        const key = opts.key ?? `input_${declaring.schema.length}`;
        const { key: _ignored, ...schemaOpts } = opts;
        declaring.schema.push({ key, type, label, default: def, ...schemaOpts });
        return values && key in values ? values[key] : def;
    };
    return {
        int: (label, def = 10, opts = {}) => declare('int', label, def, opts),
        float: (label, def = 1.0, opts = {}) => declare('float', label, def, opts),
        bool: (label, def = false, opts = {}) => declare('bool', label, def, opts),
        string: (label, def = '', opts = {}) => declare('string', label, def, opts),
        date: (label, def = '', opts = {}) => declare('date', label, def, opts),
        color: (label, def = '#2962ff', opts = {}) => declare('color', label, def, opts),
        source: (label, def = 'close', opts = {}) => sources[declare('source', label, def, opts)] ?? sources.close,
        symbols: (label, def = [], opts = {}) => declare('symbols', label, def, opts),
    };
}

function buildSources(data) {
    if (!data) return new Proxy({}, { get: () => [] });
    const col = (fn) => data.map(fn);
    const volume = col(d => d.volume);
    return {
        open: col(d => d.open),
        high: col(d => d.high),
        low: col(d => d.low),
        close: col(d => d.close),
        hl2: col(d => (d.high + d.low) / 2),
        hlc3: col(d => (d.high + d.low + d.close) / 3),
        ohlc4: col(d => (d.open + d.high + d.low + d.close) / 4),
        hlcc4: col(d => (d.high + d.low + d.close * 2) / 4),
        volume,
        // In the DSL a volume MA is spelled ta.sma(volume, n); the raw
        // volume series is provided for the volume_ma source key.
        volume_ma: volume,
    };
}

function compile(code) {
    const params = [
        'open', 'high', 'low', 'close', 'volume', 'time',
        'ta', 'input', 'plot', 'fill', 'histogram', 'symbolInfo', 'visibleWindow',
        ...SHADOWED_GLOBALS,
    ];
    return new Function(...params, `'use strict';\n${code}`);
}

function execute(code, data, values, barsBySymbol, symbolInfo, visibleWindow, collectPlots) {
    const declaring = { schema: [] };
    const plots = [];
    const fills = [];
    const histograms = [];
    const input = makeInput(declaring, values, buildSources(data));
    const plot = collectPlots
        ? (series, opts = {}) => {
            plots.push({ series, ...opts });
            return { plotIndex: plots.length - 1 };
        }
        : () => ({ plotIndex: -1 });
    const fill = collectPlots
        ? (a, b, opts = {}) => fills.push({ a: a.plotIndex, b: b.plotIndex, ...opts })
        : () => {};
    const histogram = collectPlots
        ? (bins, opts = {}) => { if (Array.isArray(bins)) histograms.push({ bins, ...opts }); }
        : () => {};

    const fn = compile(code);
    fn(
        data?.map(d => d.open) ?? [],
        data?.map(d => d.high) ?? [],
        data?.map(d => d.low) ?? [],
        data?.map(d => d.close) ?? [],
        data?.map(d => d.volume) ?? [],
        data?.map(d => d.time) ?? [],
        buildTa(data ?? [], barsBySymbol ?? {}),
        input,
        plot,
        fill,
        histogram,
        symbolInfo ?? {},
        visibleWindow ?? null,
    );
    return { schema: declaring.schema, plots, fills, histograms };
}

function isValid(v) {
    return typeof v === 'number' && isFinite(v);
}

// Plot legend metadata -> { byTime: Map<time, value>, base }, or null.
function renderLegend(legend, times) {
    if (!legend || !Array.isArray(legend.values)) return null;
    const byTime = new Map(toBars(legend.values, times).map(b => [b.time, b.value]));
    const base = isValid(legend.base) ? legend.base : null;
    return byTime.size > 0 || base != null ? { byTime, base } : null;
}

function toBars(series, times, colors) {
    if (!Array.isArray(series)) return [];
    const bars = [];
    let lastTime = -Infinity;
    for (let i = 0; i < Math.min(series.length, times.length); i++) {
        if (isValid(series[i]) && times[i] != null && times[i] > lastTime) {
            const bar = { time: times[i], value: series[i] };
            if (Array.isArray(colors) && typeof colors[i] === 'string') bar.color = colors[i];
            bars.push(bar);
            lastTime = times[i];
        }
    }
    return bars;
}

/**
 * Run a script in schema mode against no data; returns
 * { schema: [{key, type, label, default, ...}], error }.
 */
export function discoverInputs(code) {
    try {
        const { schema } = execute(code, null, null, null, null, null, false);        return { schema, error: null };
    } catch (e) {
        return { schema: [], error: e.message };
    }
}

/**
 * Run a script against OHLCV data with resolved input values; returns
 * { plots: [{title, color, style, lineStyle, overlay, series,
 *            legend: {byTime, base} | null, baseLine}],
 *   fills: [{a, b, color, colorAlt}],  // a/b = indices into plots
 *   histograms: [{bins, color}],       // price-by-volume profiles
 *   error }.
 * A plot's optional legend metadata ({values (parallel to time), base})
 * overrides what the crosshair legend displays for that plot: values are
 * the display values keyed by bar time, base the value changes are
 * relative to.
 */
export function runScript(code, data, values = {}, barsBySymbol = {}, symbolInfo = {}, visibleWindow = null) {
    try {
        const { plots, fills, histograms } = execute(code, data, values, barsBySymbol, symbolInfo, visibleWindow, true);
        const times = data.map(d => d.time);
        const rendered = plots.map((p, i) => ({
            // An explicitly empty title means an unlabeled plot; only a
            // missing one gets the fallback name.
            title: p.title ?? `Plot ${i + 1}`,
            color: p.color || '#2962ff',
            style: p.style === 'histogram' ? 'histogram' : 'line',
            lineStyle: p.lineStyle === 'dashed' ? 2 : 0,
            lineWidth: typeof p.lineWidth === 'number' ? p.lineWidth : null,
            overlay: p.overlay !== false,
            lastValueVisible: p.lastValueVisible,
            priceLineVisible: p.priceLineVisible,
            // Horizontal level line drawn on this plot's pane (e.g. the
            // relative strength base): null = none.
            baseLine: typeof p.baseLine === 'number' ? p.baseLine : null,
            series: toBars(p.series, times, p.colors),
            legend: renderLegend(p.legend, times),
        }));
        const validFills = fills
            .filter(f => rendered[f.a]?.overlay && rendered[f.b]?.overlay)
            .map(f => ({
                a: f.a,
                b: f.b,
                color: f.color || 'rgba(41, 98, 255, 0.1)',
                colorAlt: f.colorAlt || null,
            }));
        return {
            plots: rendered,
            fills: validFills,
            histograms: histograms.map(h => ({
                bins: h.bins,
                color: h.color || 'rgba(38, 166, 154, 0.4)',
            })),
            error: null,
        };
    } catch (e) {
        return { plots: [], fills: [], histograms: [], error: e.message };
    }
}
