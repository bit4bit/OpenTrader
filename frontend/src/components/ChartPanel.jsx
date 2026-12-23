import React, { useState, useCallback, useMemo, useRef, useEffect } from 'react';
import Chart from './Chart';
import ReplayBar from './ReplayBar';
import ReplaySetupModal from './ReplaySetupModal';
import { useChartData, useAdFullData, useMarketIndexData } from '../hooks/useChartData';
import { useSymbolInfo } from '../hooks/useSymbolInfo';
import { useSymbolEarnings } from '../hooks/useSymbolEarnings';
import { formatADLValue } from '../Indicators/adl';
import { computeActivePaneTypes } from '../chart/paneLayout';
import { formatPriceValue, DEFAULT_PRICE_DECIMALS } from '../chart/priceFormat';
import { useProviderPriceDecimals } from '../hooks/useProviderPriceDecimals';
import { averageVolume } from '../chart/averageVolume';
import { volumeBarTotals, volumeSmaDiffAt } from '../chart/volumeInfo';
import { visiblePriceRange } from '../chart/visiblePriceRange';
import { viewportKey, sameViewport } from '../chart/viewport';
import { priceDiffPercent, adjacentChangePercent, closeChangePercent, relativeChangePercent } from '../chart/priceDiff';
import { INTRADAY_INTERVALS } from '../chart/timeFormat';
import {
    replayTickMs,
    sliceReplayData,
    nextReplayBar,
    prevReplayTime,
    replayCursorFor,
    replayReachedStop,
    defaultReplayTime,
} from '../chart/replay';
import { SCRIPT_TYPES, isScriptPane, scriptPaneType } from '../Indicators/scripts';
import { addAnchoredVwap, removeIndicator as removeIndicatorIn } from '../Indicators/actions';
import { useIndicatorResults } from '../hooks/useIndicatorResults';
import { qoqEpsChangeAt, nextEarningsReport } from '../chart/earningsLegend';

const formatPrice = (price, decimals) => formatPriceValue(price, decimals);
const formatPercent = (val) => (val != null ? (val >= 0 ? '+' : '') + val.toFixed(4) + '%' : '');
const formatPercentPoints = (val) => (val != null ? (val >= 0 ? '+' : '') + val.toFixed(4) + 'pp' : '');
const formatVolumeValue = (val) => {
    if (val >= 1e9) return (val / 1e9).toFixed(2) + 'B';
    if (val >= 1e6) return (val / 1e6).toFixed(2) + 'M';
    if (val >= 1e3) return (val / 1e3).toFixed(2) + 'K';
    return val.toFixed(0);
};
const formatLegendValue = (val, type, ind = null, pctShares = false) => {
    if (type === 'ad') return formatADLValue(val);
    if (type === 'adline') return val.toFixed(0);
    if (type === 'volume') {
        if (ind?.pctShares) return val != null ? val.toFixed(3) + '%' : '';
        return formatVolumeValue(val);
    }
    if (type === 'vol_sma' || type === 'vol_ema') {
        if (pctShares) return val != null ? val.toFixed(3) + '%' : '';
        return formatVolumeValue(val);
    }
    if (type === 'trading_activity') return formatVolumeValue(val);
    if (type === 'atr_pct') return val != null ? val.toFixed(2) + '%' : '';
    return val.toFixed(2);
};
const formatVolumeChange = ({ delta, percent }) =>
    `${formatPercent(percent)} ${delta >= 0 ? '+' : '−'}${formatVolumeValue(Math.abs(delta))}`;
// % of shares mode re-expresses the count-scaled decorations as turnover
// percentage points so they stay meaningful next to the % bars.
const formatTurnover = (val, so) => {
    if (val == null || so == null) return '';
    return ((val / so) * 100).toFixed(3) + '%';
};
const formatVolumeChangePct = ({ delta, percent }, so) =>
    `${formatPercent(percent)} ${delta >= 0 ? '+' : '−'}${formatTurnover(Math.abs(delta), so)}`;
// Compact timestamp for the visible-range volume totals legend: date for
// daily+ intervals, date + time for intraday.
const formatWindowTime = (time, interval) => {
    const d = new Date(time * 1000);
    const date = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit', timeZone: 'UTC' });
    if (!INTRADAY_INTERVALS.includes(interval)) return date;
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const mm = String(d.getUTCMinutes()).padStart(2, '0');
    return `${date} ${hh}:${mm}`;
};

const ChartPanel = ({
    chart,
    isActive,
    locked,
    onToggleMaximize,
    activeTool,
    setActiveTool,
    magnetEnabled = true,
    onActivate,
    onClose,
    onUpdate,
    scriptsById,
    positions = [],
    onUpdatePosition,
    notes = [],
    onDatePick,
    refreshTick = 0,
    refreshMs = null,
}) => {
    const { symbol: chartSymbol, interval, chartType, indicators, drawings, showWeekendCandles, description, maximized, replay } = chart;
    const symbol = chartSymbol?.symbol || '';
    const provider = chartSymbol?.provider || null;
    const priceDecimals = useProviderPriceDecimals()[provider] ?? DEFAULT_PRICE_DECIMALS;
    const replayActive = replay?.active ?? false;
    const replayPlaying = replay?.playing ?? false;
    const replaySpeed = replay?.speed ?? 1;
    const replayCursorTime = replay?.cursorTime ?? null;
    const { data, loading, loadingMore, error, unsupported, handleVisibleLogicalRangeChange, loadUntil } = useChartData(symbol, provider, interval, { refreshTick, refreshMs });
    const adFullData = useAdFullData(symbol, provider, interval, indicators);
    const { data: smiData } = useMarketIndexData(indicators, interval);
    const symbolInfo = useSymbolInfo(symbol, provider);
    const earnings = useSymbolEarnings(symbol, provider);
    const [hoveredData, setHoveredData] = useState(null);
    const [showReplaySetup, setShowReplaySetup] = useState(false);
    // True while this chart's replay modal owns the armed datePick tool.
    // While it is set, the modal stays mounted but hidden so the typed
    // form survives the round trip.
    const [replayPickArmed, setReplayPickArmed] = useState(false);
    // The tool leaving datePick (Escape, another chart taking over)
    // cancels the armed pick; the modal's own Escape listener already
    // closed it. Adjusted during render — the state reset mirrors a prop
    // change, like the picked-time prefill in the modal itself.
    const [lastPickTool, setLastPickTool] = useState(activeTool);
    if (activeTool !== lastPickTool) {
        setLastPickTool(activeTool);
        if (activeTool !== 'datePick') setReplayPickArmed(false);
    }
    // A fresh object per pick so re-picking the same candle still
    // prefills the modal's date/time field.
    const [replayPick, setReplayPick] = useState(null);

    // Everything downstream — the chart, every indicator, every legend —
    // sees only the bars the replay cursor has revealed.
    const visibleData = useMemo(
        () => (replayActive ? sliceReplayData(data, replayCursorTime) : data),
        [data, replayActive, replayCursorTime],
    );

    const replayRef = useRef(replay);
    useEffect(() => { replayRef.current = replay; }, [replay]);

    // The tick reads the fetched data through a ref: polls and pagination
    // change the data identity constantly, and re-creating the tick on
    // every fetch would re-arm (and jitter) the playback clock.
    const dataRef = useRef(data);
    useEffect(() => { dataRef.current = data; }, [data]);

    const advanceReplay = useCallback(() => {
        const current = replayRef.current;
        if (!current?.active) return;
        // The cursor can sit before the loaded history while its older
        // bars load; nothing has been revealed there yet, so the clock
        // waits instead of jumping to the loaded window's first bar.
        const rows = dataRef.current;
        if (rows.length === 0 || rows[0].time > current.cursorTime) return;
        const next = nextReplayBar(rows, current.cursorTime, current.stopTime);
        // No hidden bar left: the end of the loaded history, or the
        // optional stop reached. Without a stop the clock stays armed —
        // polling keeps fetching, so new bars reveal as they form and
        // the replay continues into realtime; with one the playback
        // ends at the stop and the bars after it stay hidden.
        if (next == null) {
            if (replayReachedStop(rows, current.cursorTime, current.stopTime)) {
                onUpdate(chart.id, c => ({ replay: { ...c.replay, playing: false } }));
            }
            return;
        }
        onUpdate(chart.id, c => ({ replay: { ...c.replay, cursorTime: next } }));
    }, [chart.id, onUpdate]);

    // The playback clock: one revealed bar per tick at the chosen speed.
    // Re-armed on every revealed bar so a tick can never fire against a
    // cursor that has not committed yet (two rapid ticks would otherwise
    // both read the same stale cursor and reveal the same bar).
    useEffect(() => {
        if (!replayActive || !replayPlaying) return undefined;
        const id = setInterval(advanceReplay, replayTickMs(replaySpeed));
        return () => clearInterval(id);
    }, [replayActive, replayPlaying, replaySpeed, replayCursorTime, advanceReplay]);

    // Stepping in either direction pauses the playback clock: a step
    // while playing would fight the tick for the cursor.
    const pauseReplay = useCallback(() => {
        onUpdate(chart.id, c => ({ replay: { ...c.replay, playing: false } }));
    }, [chart.id, onUpdate]);

    const stepReplay = useCallback(() => {
        if (replayRef.current?.playing) pauseReplay();
        advanceReplay();
    }, [advanceReplay, pauseReplay]);

    const rewindReplay = useCallback(() => {
        const current = replayRef.current;
        if (!current?.active) return;
        const prev = prevReplayTime(dataRef.current, current.cursorTime);
        if (prev == null) return;
        if (current.playing) pauseReplay();
        onUpdate(chart.id, c => ({ replay: { ...c.replay, cursorTime: prev } }));
    }, [chart.id, pauseReplay, onUpdate]);

    const toggleReplayPlay = useCallback(() => {
        onUpdate(chart.id, c => ({ replay: { ...c.replay, playing: !c.replay.playing } }));
    }, [chart.id, onUpdate]);

    // Replay keyboard control on the active chart: Space play/pause,
    // arrows step one bar in either direction. Skipped while the setup
    // modal owns the keys or focus sits in an editable control.
    useEffect(() => {
        if (!replayActive || !isActive) return undefined;
        const handleKeyDown = (e) => {
            if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
            const target = e.target;
            if (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA'
                || target?.tagName === 'SELECT' || target?.isContentEditable) return;
            if (showReplaySetup) return;
            if (e.key === ' ') {
                e.preventDefault();
                toggleReplayPlay();
            } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                stepReplay();
            } else if (e.key === 'ArrowLeft') {
                e.preventDefault();
                rewindReplay();
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [replayActive, isActive, showReplaySetup, toggleReplayPlay, stepReplay, rewindReplay]);

    // A start older than the loaded window pulls the missing history in
    // until the replay start bar exists.
    useEffect(() => {
        if (!replayActive || data.length === 0) return;
        if (data[0].time > replayCursorTime) loadUntil(replayCursorTime);
    }, [replayActive, replayCursorTime, data, loadUntil]);

    const startReplay = useCallback((time, speed, stopTime = null) => {
        setShowReplaySetup(false);
        // Starting plays right away: the speed was already indicated in
        // the setup, so the chart moves from the picked point.
        onUpdate(chart.id, { replay: { active: true, cursorTime: replayCursorFor(data, time), speed, playing: true, stopTime } });
    }, [chart.id, data, onUpdate]);

    const exitReplay = useCallback(() => {
        onUpdate(chart.id, { replay: null });
    }, [chart.id, onUpdate]);

    // Pick the replay start date by clicking a candle: hide the modal,
    // make this chart active (ChartGrid binds onActivate to this chart)
    // and arm the datePick tool on it.
    const pickReplayDate = useCallback(() => {
        setShowReplaySetup(false);
        setReplayPickArmed(true);
        onActivate();
        setActiveTool('datePick');
    }, [onActivate, setActiveTool]);

    // The clicked candle's time feeds the replay modal when its pick
    // flow armed the tool; anything else goes to the global date-pick
    // flow (positions/notes modals).
    const handleDatePicked = useCallback((time) => {
        if (replayPickArmed) {
            setReplayPickArmed(false);
            setReplayPick({ time });
            setShowReplaySetup(true);
            return;
        }
        onDatePick?.(time);
    }, [replayPickArmed, onDatePick]);

    // Visible time window ({ key, fromTime, toTime }), debounced until
    // pan/zoom settles: feeds the volume pane's buy/sell bar totals legend,
    // the price-range legend, and the Benchmark Index overlay whose lines
    // are fitted into the visible candle band. Keyed by the data source so
    // a symbol/interval switch drops the stale window.
    const anchorTimerRef = useRef(null);
    const dataKey = `${symbol}-${provider}-${interval}`;
    const [visibleWindow, setVisibleWindow] = useState(null);
    useEffect(() => () => clearTimeout(anchorTimerRef.current), []);
    const onVisibleRangeChange = useCallback((range) => {
        handleVisibleLogicalRangeChange(range);
        if (!range) return;
        clearTimeout(anchorTimerRef.current);
        anchorTimerRef.current = setTimeout(() => {
            if (visibleData.length === 0) return;
            const firstVisibleIndex = Math.min(Math.max(Math.ceil(range.from), 0), visibleData.length - 1);
            const lastVisibleIndex = Math.min(Math.max(Math.floor(range.to), 0), visibleData.length - 1);
            setVisibleWindow({
                key: dataKey,
                fromTime: visibleData[firstVisibleIndex].time,
                toTime: visibleData[Math.max(firstVisibleIndex, lastVisibleIndex)].time,
            });
        }, 150);
    }, [handleVisibleLogicalRangeChange, visibleData, dataKey]);
    const overlayWindow = visibleWindow?.key === dataKey ? visibleWindow : null;

    // Persisted viewport (zoom + pan) for the chart's current symbol,
    // provider and interval; keyed so symbol switches keep their own.
    const currentViewportKey = viewportKey(symbol, provider, interval);
    const storedViewport = chart.viewports?.[currentViewportKey] || null;

    const handleViewportChange = useCallback((viewport) => {
        onUpdate(chart.id, c => {
            const existing = c.viewports?.[currentViewportKey];
            if (sameViewport(existing, viewport)) return c;
            return { viewports: { ...(c.viewports || {}), [currentViewportKey]: viewport } };
        });
    }, [chart.id, onUpdate, currentViewportKey]);

    // Older history requested while a saved viewport waits for its anchor
    // bar; loadUntil fetches one window per data change until covered.
    const handleNeedHistory = useCallback((fromTime) => {
        loadUntil(fromTime);
    }, [loadUntil]);

    const setDrawings = useCallback((updater) => {
        onUpdate(chart.id, c => ({
            drawings: typeof updater === 'function' ? updater(c.drawings) : updater,
        }));
    }, [chart.id, onUpdate]);

    const addAnchorIndicator = useCallback((inputs) => {
        onUpdate(chart.id, c => ({ indicators: addAnchoredVwap(c.indicators, inputs) }));
    }, [chart.id, onUpdate]);

    const removeIndicator = useCallback((id) => {
        onUpdate(chart.id, c => ({ indicators: removeIndicatorIn(c.indicators, id) }));
    }, [chart.id, onUpdate]);

    const avgVolume = useMemo(() => averageVolume(visibleData, interval), [visibleData, interval]);

    const priceData = hoveredData?.price;
    const pnl = priceData ? ((priceData.close - priceData.open) / priceData.open * 100) : null;
    const pnlColor = pnl >= 0 ? '#26a69a' : '#ef5350';
    const closeChange = priceData ? closeChangePercent(visibleData, priceData.time) : null;
    const closeChangeColor = closeChange >= 0 ? '#26a69a' : '#ef5350';

    const indicatorResults = useIndicatorResults(visibleData, adFullData, indicators, scriptsById, smiData, symbolInfo, earnings, overlayWindow);

    const activePaneTypes = computeActivePaneTypes(indicators, indicatorResults.paneIds);
    const isPaneType = (type) => type === 'custom' || isScriptPane(type);
    const scriptLegendIndicators = [...SCRIPT_TYPES, 'custom'];
    const volumeIndicator = indicators.find(i => i.type === 'volume' && i.visible);
    const volumePctShares = volumeIndicator?.pctShares === true;
    const extendedLegend = volumeIndicator?.extendedLegend === true;
    // Divisor that re-expresses count-based legend decorations as turnover
    // % while the volume bars are in % of shares mode.
    const turnoverDivisor = volumePctShares ? symbolInfo?.sharesOutstanding : null;
    // Buy vs sell bar totals over the visible time window, matching the
    // volume bars' own up/down coloring.
    const visibleVolumeTotals = useMemo(() => {
        if (visibleWindow?.key !== dataKey) return null;
        return volumeBarTotals(visibleData, visibleWindow.fromTime, visibleWindow.toTime);
    }, [visibleData, visibleWindow, dataKey]);
    // Visible-scale price extremes (lowest low, highest high, spread in
    // percent) for the range legend next to the OHLC readout.
    const rangeStats = useMemo(() => {
        if (visibleWindow?.key !== dataKey) return null;
        return visiblePriceRange(visibleData, visibleWindow.fromTime, visibleWindow.toTime);
    }, [visibleData, visibleWindow, dataKey]);
    const volumeUpColor = volumeIndicator?.upColor ?? '#26a69a';
    const volumeDownColor = volumeIndicator?.downColor ?? '#ef5350';
    const formatWindowVolume = (val) =>
        turnoverDivisor != null ? formatTurnover(val, turnoverDivisor) : formatVolumeValue(val);
    const paneLegendTop = (type) => {
        const idx = activePaneTypes.indexOf(type);
        if (idx === -1) return undefined;
        const total = activePaneTypes.length + 3;
        return `calc(${(((3 + idx) * 100) / total).toFixed(3)}% + 6px)`;
    };

    return (
        <div
            className={`chart-tile${isActive ? ' active' : ''}${maximized ? ' maximized' : ''}`}
            onMouseDown={onActivate}
        >
            <div className="chart-tile-header">
                <span className="chart-tile-title">{symbol}{provider ? ` · ${provider}` : ''}{description ? ` · ${description}` : ''} · {interval}{avgVolume != null ? ` · Avg Vol ${formatVolumeValue(avgVolume)}` : ''}</span>
                <div className="chart-tile-actions">
                    <button
                        className={`chart-tile-replay${replayActive ? ' active' : ''}`}
                        title="Bar replay: hide the future and step or play forward"
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={() => setShowReplaySetup(true)}
                    >
                        ⏱
                    </button>
                    <button
                        className="chart-tile-maximize"
                        title={maximized ? 'Minimize chart' : 'Maximize chart (Esc)'}
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={() => onToggleMaximize(chart.id)}
                    >
                        {maximized ? '⤡' : '⤢'}
                    </button>
                    <button
                        className="chart-tile-close"
                        title="Close chart"
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={onClose}
                    >
                        ✕
                    </button>
                </div>
            </div>
            <div className="chart-tile-body">
                {/* TOP LEGEND (Main OHLC) */}
                <div className="chart-legend-main">
                    {priceData && (
                        <div className="legend-ohlc">
                            <span className="ohlc-item"><span className="ohlc-label">O</span><span style={{ color: pnlColor }}>{formatPrice(priceData.open, priceDecimals)}</span></span>
                            <span className="ohlc-item"><span className="ohlc-label">H</span><span style={{ color: pnlColor }}>{formatPrice(priceData.high, priceDecimals)}</span></span>
                            <span className="ohlc-item"><span className="ohlc-label">L</span><span style={{ color: pnlColor }}>{formatPrice(priceData.low, priceDecimals)}</span></span>
                            <span className="ohlc-item"><span className="ohlc-label">C</span><span style={{ color: pnlColor }}>{formatPrice(priceData.close, priceDecimals)}</span></span>
                            <span style={{ color: pnlColor, fontWeight: 'bold' }}>{formatPercent(pnl)}</span>
                            {closeChange != null && (
                                <span className="ohlc-item">
                                    <span className="ohlc-label">CC</span>
                                    <span style={{ color: closeChangeColor }}>{formatPercent(closeChange)}</span>
                                </span>
                            )}
                        </div>
                    )}
                    {/* Visible-scale range: lowest/highest price in view and
                        the spread between both in percent. */}
                    {rangeStats && (
                        <div className="legend-ohlc">
                            <span className="ohlc-item"><span className="ohlc-label">L</span><span style={{ color: '#ef5350' }}>{formatPrice(rangeStats.low, priceDecimals)}</span></span>
                            <span className="ohlc-item"><span className="ohlc-label">H</span><span style={{ color: '#26a69a' }}>{formatPrice(rangeStats.high, priceDecimals)}</span></span>
                            <span className="ohlc-item"><span className="ohlc-label">Δ</span><span>{formatPercent(rangeStats.percent)}</span></span>
                        </div>
                    )}
                </div>

                {/* SCRIPT INDICATOR LEGENDS (built-ins + custom): one legend
                    item per plot, bullets/titles/values from the script. */}
                {(() => {
                    const overlayIndicators = indicators.filter(i => scriptLegendIndicators.includes(i.type) && i.visible && !isPaneType(i.type))
                        .filter(ind => indicatorResults.resultsById[ind.id]?.plots.some(p => p.overlay));
                    if (overlayIndicators.length === 0) return null;
                    return (
                        <div className="chart-legend-overlay">
                            {overlayIndicators.map(ind => {
                                const plots = hoveredData?.generic?.[ind.id] ?? [];
                                // Price vs SMA/EMA in percent at the hovered
                                // bar; volume-sourced MAs plot in volume
                                // units, so they are not comparable to the price.
                                const showsPriceDiff = (ind.type === 'sma' || ind.type === 'ema' || ind.type === 'vwap')
                                    && ind.source !== 'volume' && ind.source !== 'volume_ma';
                                // The line's own rate of change also applies to
                                // the benchmark lines: the rebased line moves
                                // proportionally to the index's own closes.
                                const showsBarChange = showsPriceDiff || ind.type === 'benchmark';
                                return (
                                    <div key={ind.id} className="chart-legend-indicators price-indicators">
                                        {plots.map((p, pi) => {
                                            const priceDiff = showsPriceDiff
                                                ? priceDiffPercent(priceData?.close, p.value)
                                                : null;
                                            // The line's own rate of change:
                                            // hovered value vs the previous
                                            // bar's value.
                                            const barChange = showsBarChange
                                                ? adjacentChangePercent(
                                                    indicatorResults.resultsById[ind.id]?.plots[pi]?.series,
                                                    hoveredData?.price?.time ?? null)
                                                : null;
                                            // The chart's own change minus this
                                            // benchmark's change on the same
                                            // bars: how much more (or less) the
                                            // chart moved than the index.
                                            const relChange = ind.type === 'benchmark'
                                                ? relativeChangePercent(closeChange, barChange)
                                                : null;
                                            return (
                                            <div key={pi} className="legend-item">
                                                <span className="legend-bullet" style={{ backgroundColor: p.color }}></span>
                                                <span className="legend-label">{p.title}</span>
                                                <span className="legend-value" style={{ color: p.color }}>
                                                    {p.value != null ? formatLegendValue(p.value, ind.type, ind) : ''}
                                                </span>
                                                {priceDiff != null && (
                                                    <span
                                                        className="legend-volume-change"
                                                        style={{ color: priceDiff >= 0 ? '#26a69a' : '#ef5350' }}
                                                    >
                                                        {formatPercent(priceDiff)}
                                                    </span>
                                                )}
                                                {barChange != null && (
                                                    <span
                                                        className="legend-volume-change"
                                                        title="Line change vs the previous bar"
                                                        style={{ color: barChange >= 0 ? '#26a69a' : '#ef5350' }}
                                                    >
                                                        Δ{formatPercent(barChange)}
                                                    </span>
                                                )}
                                                {relChange != null && (
                                                    <span
                                                        className="legend-volume-change"
                                                        title="Chart change minus this index's change vs the previous bar"
                                                        style={{ color: relChange >= 0 ? '#26a69a' : '#ef5350' }}
                                                    >
                                                        Δrel {formatPercentPoints(relChange)}
                                                    </span>
                                                )}
                                                {p.change != null && p.value != null && (
                                                    <span
                                                        className="legend-volume-change"
                                                        style={{ color: p.change >= 0 ? '#26a69a' : '#ef5350' }}
                                                    >
                                                        {formatPercent(p.change * 100)}
                                                    </span>
                                                )}
                                            </div>
                                            );
                                        })}
                                    </div>
                                );
                            })}
                        </div>
                    );
                })()}
                {activePaneTypes.filter(t => !t.startsWith('custom-')).map(type => (
                    <div key={type} className="chart-legend-indicators" style={{ top: paneLegendTop(type) }}>
                        {indicators.filter(i => scriptPaneType(i.type) === type && i.visible).map(ind => {
                            const plots = hoveredData?.generic?.[ind.id] ?? [];
                            const buyersValue = ind.type === 'trading_activity' ? plots[1]?.value : null;
                            const qoqChange = ind.type === 'earnings'
                                ? qoqEpsChangeAt(visibleData, earnings, hoveredData?.price?.time ?? null)
                                : null;
                            const nextReport = ind.type === 'earnings'
                                ? nextEarningsReport(earnings)
                                : null;
                            // Volume bar vs its moving average at the hovered
                            // bar; both plot series share the pane's units.
                            const volSmaDiff = (ind.type === 'vol_sma' || ind.type === 'vol_ema') && volumeIndicator
                                ? volumeSmaDiffAt(
                                    indicatorResults.resultsById[volumeIndicator.id]?.plots[0]?.series,
                                    indicatorResults.resultsById[ind.id]?.plots[0]?.series,
                                    hoveredData?.price?.time ?? null)
                                : null;
                            return (
                                <React.Fragment key={ind.id}>
                                    {plots.map((p, pi) => {
                                const isVolume = (ind.type === 'volume' || ind.type === 'trading_activity') && pi === 0;
                                const volumeChange = isVolume ? hoveredData?.volumeChange : null;
                                const volumeSplit = isVolume ? hoveredData?.volumeSplit : null;
                                const splitTotal = isVolume ? hoveredData?.volumeSplitTotal : null;
                                // Trading Activity's Sell Volume plot is the
                                // full-volume base bar; display the sell volume
                                // (base minus the overlaid buy volume).
                                const value = pi === 0 && buyersValue != null && p.value != null
                                    ? p.value - buyersValue
                                    : p.value;
                                return (
                                    <React.Fragment key={`${ind.id}-${pi}`}>
                                        <div className="legend-item">
                                            <span className="legend-bullet" style={{ backgroundColor: p.color }}></span>
                                            <span className="legend-label">{p.title}</span>
                                            <span className="legend-value" style={{ color: p.color }}>
                                                {value != null ? formatLegendValue(value, ind.type, ind, volumePctShares) : ''}
                                            </span>
                                            {volSmaDiff && p.value != null && (
                                                <span
                                                    className="legend-volume-change"
                                                    style={{ color: volSmaDiff.percent >= 0 ? '#26a69a' : '#ef5350' }}
                                                >
                                                    Vol {formatPercent(volSmaDiff.percent)}
                                                </span>
                                            )}
                                            {volumeChange && value != null && (
                                                <span
                                                    className="legend-volume-change"
                                                    style={{ color: volumeChange.delta >= 0 ? '#26a69a' : '#ef5350' }}
                                                >
                                                    {turnoverDivisor != null
                                                        ? formatVolumeChangePct(volumeChange, turnoverDivisor)
                                                        : formatVolumeChange(volumeChange)}
                                                </span>
                                            )}
                                        </div>
                                        {extendedLegend && volumeSplit && value != null && (
                                            <div className="legend-item">
                                                <span className="legend-label">
                                                    {turnoverDivisor != null
                                                        ? `Buy ${formatTurnover(volumeSplit.bought, turnoverDivisor)} · Sell ${formatTurnover(volumeSplit.sold, turnoverDivisor)}`
                                                        : `Buy ${formatVolumeValue(volumeSplit.bought)} · Sell ${formatVolumeValue(volumeSplit.sold)}`}
                                                </span>
                                                <span
                                                    className="legend-volume-change"
                                                    style={{ color: volumeSplit.percent >= 0 ? '#26a69a' : '#ef5350' }}
                                                >
                                                    Δ {formatPercent(volumeSplit.percent)}
                                                </span>
                                            </div>
                                        )}
                                        {extendedLegend && splitTotal && value != null && (
                                            <div className="legend-item">
                                                <span className="legend-label">
                                                    {turnoverDivisor != null
                                                        ? `Total Buy ${formatTurnover(splitTotal.bought, turnoverDivisor)} · Sell ${formatTurnover(splitTotal.sold, turnoverDivisor)}`
                                                        : `Total Buy ${formatVolumeValue(splitTotal.bought)} · Sell ${formatVolumeValue(splitTotal.sold)}`}
                                                </span>
                                                <span
                                                    className="legend-volume-change"
                                                    style={{ color: splitTotal.percent >= 0 ? '#26a69a' : '#ef5350' }}
                                                >
                                                    Δ {formatPercent(splitTotal.percent)}
                                                </span>
                                            </div>
                                        )}
                                    </React.Fragment>
                                );
                                })}
                                {qoqChange && plots.length > 0 && (
                                    <div className="legend-item">
                                        <span
                                            className="legend-bullet"
                                            style={{ backgroundColor: qoqChange.change >= 0 ? ind.beatColor : ind.missColor }}
                                        ></span>
                                        <span className="legend-label">QoQ {qoqChange.date}</span>
                                        <span
                                            className="legend-value"
                                            style={{ color: qoqChange.change >= 0 ? ind.beatColor : ind.missColor }}
                                        >
                                            {formatPercent(qoqChange.change)}
                                        </span>
                                    </div>
                                )}
                                {nextReport && plots.length > 0 && (
                                    <div className="legend-item">
                                        <span
                                            className="legend-bullet"
                                            style={{ backgroundColor: ind.estimateColor }}
                                        ></span>
                                        <span className="legend-label">Next {nextReport.date}</span>
                                        {nextReport.epsEstimate != null && (
                                            <span
                                                className="legend-value"
                                                style={{ color: ind.estimateColor }}
                                            >
                                                est {nextReport.epsEstimate.toFixed(2)}
                                            </span>
                                        )}
                                    </div>
                                )}
                                </React.Fragment>
                            );
                        })}
                        {type === 'volume' && volumeIndicator && visibleVolumeTotals && (
                            <div className="legend-item">
                                <span className="legend-label">
                                    {formatWindowTime(visibleWindow.fromTime, interval)} → {formatWindowTime(visibleWindow.toTime, interval)}
                                </span>
                                {extendedLegend && (
                                    <>
                                        <span className="legend-bullet" style={{ backgroundColor: volumeUpColor }}></span>
                                        <span className="legend-label">
                                            Buy {visibleVolumeTotals.buyBars} bars · {formatWindowVolume(visibleVolumeTotals.buyVolume)}
                                        </span>
                                        <span className="legend-bullet" style={{ backgroundColor: volumeDownColor }}></span>
                                        <span className="legend-label">
                                            Sell {visibleVolumeTotals.sellBars} bars · {formatWindowVolume(visibleVolumeTotals.sellVolume)}
                                        </span>
                                    </>
                                )}
                                <span
                                    className="legend-volume-change"
                                    style={{ color: visibleVolumeTotals.percent >= 0 ? volumeUpColor : volumeDownColor }}
                                >
                                    Δ {formatPercent(visibleVolumeTotals.percent)}
                                </span>
                            </div>
                        )}
                    </div>
                ))}
                {indicators.filter(i => i.type === 'custom' && i.visible).map(ind => {
                    const paneType = `custom-${ind.id}`;
                    if (!activePaneTypes.includes(paneType)) return null;
                    return (
                        <div key={paneType} className="chart-legend-indicators" style={{ top: paneLegendTop(paneType) }}>
                            {(hoveredData?.generic?.[ind.id] ?? []).map((p, pi) => (
                                <div key={pi} className="legend-item">
                                    <span className="legend-bullet" style={{ backgroundColor: p.color }}></span>
                                    <span className="legend-label">{p.title}</span>
                                    <span className="legend-value" style={{ color: p.color }}>
                                        {p.value != null ? p.value.toFixed(2) : ''}
                                    </span>
                                </div>
                            ))}
                        </div>
                    );
                })}

                {loading && (
                    <div className="chart-loader initial-loader">
                        Loading {symbol}...
                    </div>
                )}
                {loadingMore && (
                    <div className="chart-loader more-loader">
                        Fetching historical data...
                    </div>
                )}
                {replayActive && visibleData.length === 0 && !loading && (
                    <div className="chart-loader initial-loader">
                        Loading history for replay…
                    </div>
                )}
                {error && !loading && (
                    <div className="chart-error-overlay">
                        {error}
                        {unsupported && (
                            <button
                                className="toolbar-btn"
                                style={{ marginTop: '10px' }}
                                onClick={() => onUpdate(chart.id, { symbol: { symbol: '', provider: null } })}
                            >
                                Change symbol
                            </button>
                        )}
                    </div>
                )}
                {data.length > 0 && (
                    <Chart
                        chartId={chart.id}
                        isActive={isActive}
                        syncEnabled={locked}
                        data={visibleData}
                        chartType={chartType}
                        showWeekendCandles={showWeekendCandles}
                        symbol={symbol}
                        provider={provider}
                        interval={interval}
                        indicators={indicators}
                        drawings={drawings}
                        setDrawings={setDrawings}
                        activeTool={activeTool}
                        setActiveTool={setActiveTool}
                        onAddAnchorIndicator={addAnchorIndicator}
                        onRemoveIndicator={removeIndicator}
                        onDatePick={handleDatePicked}
                        magnetEnabled={magnetEnabled}
                        viewport={storedViewport}
                        onViewportChange={handleViewportChange}
                        onNeedHistory={handleNeedHistory}
                        onVisibleLogicalRangeChange={onVisibleRangeChange}
                        onCrosshairMove={setHoveredData}
                        indicatorResults={indicatorResults}
                        symbolInfo={symbolInfo}
                        positions={positions}
                        onUpdatePosition={onUpdatePosition}
                        notes={notes}
                        replay={replay}
                    />
                )}
                {replayActive && replay && (
                    <ReplayBar
                        replay={replay}
                        interval={interval}
                        atStart={prevReplayTime(data, replay.cursorTime) == null}
                        atEnd={nextReplayBar(data, replay.cursorTime, replay.stopTime) == null}
                        stopReached={replayReachedStop(data, replay.cursorTime, replay.stopTime)}
                        onRewind={rewindReplay}
                        onTogglePlay={toggleReplayPlay}
                        onStep={stepReplay}
                        onSetSpeed={(speed) => onUpdate(chart.id, c => ({ replay: { ...c.replay, speed } }))}
                        onExit={exitReplay}
                    />
                )}
                {(showReplaySetup || replayPickArmed) && (
                    <ReplaySetupModal
                        hidden={replayPickArmed}
                        data={data}
                        interval={interval}
                        initialTime={replayActive ? replayCursorTime : defaultReplayTime(data)}
                        initialStopTime={replayActive ? replay?.stopTime ?? null : null}
                        pickedTime={replayPick}
                        initialSpeed={replaySpeed}
                        canPickDate
                        onPickDate={pickReplayDate}
                        onStart={startReplay}
                        onClose={() => setShowReplaySetup(false)}
                    />
                )}
            </div>
        </div>
    );
};

export default ChartPanel;
