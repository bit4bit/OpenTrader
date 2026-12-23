import React, { useEffect, useRef, useState } from 'react';
import { createChartEngine } from '../engine';
import { formatADLValue } from '../Indicators/adl';
import { registerChart, broadcastRange, broadcastCrosshair, isApplyingSync } from '../sync/chartSync';
import { formatCrosshairTime, crosshairLineColor } from '../chart/timeFormat';
import { priceSeriesData } from '../chart/heikinAshi';
import { priceFormatForDecimals, formatPriceValue, DEFAULT_PRICE_DECIMALS } from '../chart/priceFormat';
import { useProviderPriceDecimals } from '../hooks/useProviderPriceDecimals';
import { fillGapRows } from '../chart/gapFill';
import { buildWeekendShapes } from '../chart/weekendShapes';
import { findNearestBar } from '../chart/barSearch';
import { isDrawingTool, buildPreviewDrawing } from '../chart/drawingTools';
import { anchoredVwapInputs, erasableVwapAt } from '../chart/anchorVwap';
import { applyDrawingClick, edgeRange } from '../chart/drawingInteraction';
import { captureViewport, restoreViewport, indexOfTime } from '../chart/viewport';
import { REPLAY_RIGHT_BARS } from '../chart/replay';
import { buildLegendResults } from '../chart/crosshairLegend';
import { volumeChangeAt, volumeSplitAt, volumeSplitTotal } from '../chart/volumeInfo';
import { measureContains } from '../chart/measureStats';
import {
    computeActivePaneTypes,
    paneIndexOf as paneIndexOfType,
    paneStretchFactors,
    computeRenderableIds,
    isScriptIndicator,
    scriptPaneKey,
    sliceToWindow,
} from '../chart/paneLayout';
import { getNoteCoordinates, noteBoxOffset, updateTextNote, deleteDrawing } from '../chart/noteGeometry';
import { positionsForSymbol, positionScreenPos, positionLabelRect, buildPositionShapes, positionTime, positionColor } from '../chart/positions';
import { notesForSymbol, noteScreenPos, noteTime, buildNoteShapes, NOTE_COLOR } from '../chart/noteMarkers';
import {
    buildDrawingScene,
    buildFillShapes,
    buildVolumeProfileShapes,
} from '../chart/drawingGeometry';
import { createSvgRenderer } from '../render/svgRenderer';
import { LAYERS, SVG_LAYER_NAMES } from '../render/layers';

const Chart = ({
    data,
    chartType,
    showWeekendCandles = false,
    symbol,
    provider = null,
    interval,
    viewport = null,
    onViewportChange,
    onNeedHistory,
    onVisibleLogicalRangeChange,
    onCrosshairMove,
    indicators = [],
    drawings = [],
    setDrawings,
    activeTool,
    setActiveTool,
    onAddAnchorIndicator,
    onRemoveIndicator,
    onDatePick,
    magnetEnabled = true,
    chartId,
    isActive = false,
    syncEnabled = false,
    indicatorResults = {},
    symbolInfo = null,
    positions = [],
    onUpdatePosition,
    notes = [],
    replay = null
}) => {
    const containerRef = useRef();
    const engineRef = useRef(null);
    const layerSurfacesRef = useRef({});
    const layerRenderersRef = useRef({});
    const [previewDrawing, setPreviewDrawing] = useState(null);
    const drawingPointsRef = useRef([]);
    const genericSeriesRef = useRef({});
    const lastPaneKey = useRef('');
    const [histogramsData, setHistogramsData] = useState([]);
    const [fillsData, setFillsData] = useState([]);
    const [chartTick, setChartTick] = useState(0);
    const [noteDrag, setNoteDrag] = useState(null);
    const [notePositions, setNotePositions] = useState({});
    const [engineReady, setEngineReady] = useState(false);
    const [hoveredMeasureId, setHoveredMeasureId] = useState(null);
    const hoveredMeasureRef = useRef(null);
    const priceDecimalsByProvider = useProviderPriceDecimals();
    const priceDecimals = priceDecimalsByProvider[provider] ?? DEFAULT_PRICE_DECIMALS;
    // Memoized: the hover-target effects below key on these arrays, so a
    // fresh identity per render would re-arm them forever (render loop).
    const chartPositions = React.useMemo(() => positionsForSymbol(positions, symbol), [positions, symbol]);
    const [positionPos, setPositionPos] = useState({});
    const [editingPositionId, setEditingPositionId] = useState(null);

    const chartNotes = React.useMemo(() => notesForSymbol(notes, symbol), [notes, symbol]);
    const [notePos, setNotePos] = useState({});
    const [engineError, setEngineError] = useState(null);
    const currentCrosshairColor = useRef('#758696');

    const updateNote = React.useCallback((id, updater) => {
        setDrawings(prev => updateTextNote(prev, id, updater));
    }, []);

    const deleteNote = (id) => {
        setDrawings(prev => deleteDrawing(prev, id));
    };

    const commitNoteText = (id, text) => {
        updateNote(id, d => ({ ...d, text, editing: false }));
    };

    // Text label: commit the inline editor; an empty label is cancelled.
    const commitLabelText = (id, text) => {
        const trimmed = text.trim();
        if (!trimmed) {
            deleteNote(id);
            return;
        }
        updateNote(id, d => ({ ...d, text: trimmed, editing: false }));
    };

    // Price rows actually displayed: gap-filled when the weekend toggle is
    // on (indicators below still run on the raw data).
    const displayPriceRows = React.useMemo(() => {
        const rows = priceSeriesData(data, chartType);
        return showWeekendCandles ? fillGapRows(rows, interval) : rows;
    }, [data, chartType, showWeekendCandles, interval]);

    const isFirstLoad = useRef(true);
    const pendingScrollRef = useRef(null);
    const lastSymbolInterval = useRef(`${symbol}-${provider}-${interval}`);
    const displayRowsRef = useRef(displayPriceRows);
    const onRangeChangeRef = useRef(onVisibleLogicalRangeChange);
    const onViewportChangeRef = useRef(onViewportChange);
    const onNeedHistoryRef = useRef(onNeedHistory);
    const viewportRef = useRef(viewport);
    const awaitingViewportRef = useRef(null);
    const viewportTimerRef = useRef(null);
    const historyRequestKeyRef = useRef('');
    const onCrosshairMoveRef = useRef(onCrosshairMove);
    const syncEnabledRef = useRef(syncEnabled);
    const dataRef = useRef(data);
    const activeToolRef = useRef(activeTool);
    const isActiveRef = useRef(isActive);
    const intervalRef = useRef(interval);
    const magnetEnabledRef = useRef(magnetEnabled);
    const drawingsRef = useRef(drawings);
    const chartIdRef = useRef(chartId);
    const replayRef = useRef(replay);
    // Previous pass's replay state and displayed rows: the replay view
    // logic in the main update loop diffs against them.
    const prevReplayRef = useRef(null);
    const prevRowsRef = useRef(null);
    useEffect(() => { drawingsRef.current = drawings; }, [drawings]);
    useEffect(() => { replayRef.current = replay; }, [replay]);
    useEffect(() => { onRangeChangeRef.current = onVisibleLogicalRangeChange; }, [onVisibleLogicalRangeChange]);
    useEffect(() => { onViewportChangeRef.current = onViewportChange; }, [onViewportChange]);
    useEffect(() => { displayRowsRef.current = displayPriceRows; }, [displayPriceRows]);
    useEffect(() => { onNeedHistoryRef.current = onNeedHistory; }, [onNeedHistory]);
    useEffect(() => { viewportRef.current = viewport; }, [viewport]);
    useEffect(() => { intervalRef.current = interval; }, [interval]);
    useEffect(() => { magnetEnabledRef.current = magnetEnabled; }, [magnetEnabled]);
    useEffect(() => { onCrosshairMoveRef.current = onCrosshairMove; }, [onCrosshairMove]);
    useEffect(() => { activeToolRef.current = activeTool; }, [activeTool]);
    useEffect(() => { isActiveRef.current = isActive; }, [isActive]);
    useEffect(() => { syncEnabledRef.current = syncEnabled; }, [syncEnabled]);
    useEffect(() => { dataRef.current = data; }, [data]);
    useEffect(() => { chartIdRef.current = chartId; }, [chartId]);

    // Converter context shared by the overlay geometry builders.
    const geometryCtx = React.useCallback(() => {
        const engine = engineRef.current;
        const { width, height } = engine.size();
        return {
            timeToX: t => engine.timeToX(t),
            priceToY: p => engine.priceToY(p),
            width,
            height,
            data: dataRef.current,
            interval: intervalRef.current,
            symbolInfo,
        };
    }, [symbolInfo]);

    // Renderer entity for a named overlay layer (see render/layers.js).
    // Each renderer owns its surface: every draw clears the layer first.
    const layerRenderer = (name) => {
        const el = layerSurfacesRef.current[name];
        if (!el) return null;
        if (!layerRenderersRef.current[name]) {
            layerRenderersRef.current[name] = createSvgRenderer(el);
        }
        return layerRenderersRef.current[name];
    };

    // Viewport (zoom + pan) changes are persisted to the layout; debounce
    // so a pan produces one save instead of one per frame. While a saved
    // viewport is still waiting for its history, keep the saved window.
    useEffect(() => () => clearTimeout(viewportTimerRef.current), []);

    // Initialize Chart
    useEffect(() => {
        let cancelled = false;
        const unsubscribers = [];

        createChartEngine(containerRef.current, {
            timeFormatter: (time) => formatCrosshairTime(time, intervalRef.current),
        }).then(engine => {
            if (cancelled) {
                engine.dispose();
                return;
            }
            engineRef.current = engine;
            setEngineReady(true);
            // The engine defaults to a magnet crosshair; apply the app-level
            // default (off) — the magnet effect ran before the engine existed.
            engine.setMagnet(magnetEnabledRef.current);

            // Sync peers see an engine-agnostic entry: logical range for
            // zoom/pan, nearest-bar snapping for the crosshair.
            const syncEntry = {
                setVisibleRange: (range) => engine.setVisibleRange(range),
                showCrosshair: (time) => {
                    const bar = time == null ? null : findNearestBar(dataRef.current, time);
                    if (bar) engine.setCrosshairPosition(bar.price, bar.time);
                    else engine.clearCrosshair();
                },
            };
            const unregister = chartId ? registerChart(chartId, syncEntry) : null;

            unsubscribers.push(
                engine.onVisibleRangeChange((range) => {
                    if (onRangeChangeRef.current) onRangeChangeRef.current(range);
                    const syncId = chartIdRef.current;
                    if (syncId && !isApplyingSync()) broadcastRange(syncId, range, syncEnabledRef.current);
                    // Persist the viewport to the layout; while a saved
                    // viewport is still waiting for its history, keep it.
                    if (awaitingViewportRef.current) return;
                    clearTimeout(viewportTimerRef.current);
                    viewportTimerRef.current = setTimeout(() => {
                        const viewport = captureViewport(range, displayRowsRef.current);
                        if (viewport) onViewportChangeRef.current?.(viewport);
                    }, 300);
                }),
                engine.onCrosshairMove((evt) => {
                    // Pointer interaction while a restore is pending ends the
                    // restore wait: keep what the user lands on.
                    awaitingViewportRef.current = null;
                    // Highlight the vertical crosshair line on weekend bars
                    if (evt?.time) {
                        const color = crosshairLineColor(evt.time);
                        if (color !== currentCrosshairColor.current) {
                            currentCrosshairColor.current = color;
                            engine.setCrosshairColor(color);
                        }
                    }

                    const currentTool = activeToolRef.current;
                    if (evt && isDrawingTool(currentTool) && drawingPointsRef.current.length > 0) {
                        setPreviewDrawing(buildPreviewDrawing(currentTool, drawingPointsRef.current, { time: evt.time, price: evt.price }));
                    }

                    // Measure legends show on hover only: track which measure
                    // rect (if any) contains the crosshair; a change re-renders
                    // the drawings layer. Overlapping rects: topmost wins.
                    let hoveredId = null;
                    if (evt) {
                        drawingsRef.current.forEach(d => {
                            if (measureContains(d, evt.time, evt.price)) hoveredId = d.id;
                        });
                    }
                    if (hoveredId !== hoveredMeasureRef.current) {
                        hoveredMeasureRef.current = hoveredId;
                        setHoveredMeasureId(hoveredId);
                    }

                    if (chartId && !isApplyingSync() && syncEnabledRef.current) {
                        broadcastCrosshair(chartId, evt?.time ?? null, evt?.price ?? null, true);
                    }

                    if (!onCrosshairMoveRef.current) return;
                    if (!evt) {
                        onCrosshairMoveRef.current(null);
                        return;
                    }

                    // Script-based indicators (built-ins + custom): one entry
                    // per plot, in plot declaration order. Values are keyed by
                    // engine handle, so reads stay engine-neutral.
                    const results = buildLegendResults(
                        evt.priceBar,
                        genericSeriesRef.current,
                        series => evt.seriesValues.get(series),
                        volumeChangeAt(dataRef.current, evt.time),
                        volumeSplitAt(dataRef.current, evt.time),
                        volumeSplitTotal(dataRef.current, evt.time),
                        evt.time
                    );

                    onCrosshairMoveRef.current(results);
                }),
                engine.onRedraw(() => setChartTick(t => t + 1)),
                () => { if (unregister) unregister(); }
            );
        }).catch((err) => {
            console.error('Chart engine failed to initialize:', err);
            if (!cancelled) setEngineError(err?.message);
        });

        return () => {
            cancelled = true;
            unsubscribers.forEach(off => off());
            engineRef.current?.dispose();
            engineRef.current = null;
            lastPaneKey.current = '';
            genericSeriesRef.current = {};
        };
    }, []); // Removed [activeTool] to prevent chart recreation

    // Magnet off: free crosshair (Normal mode) so the cursor isn't anchored to bars
    useEffect(() => {
        engineRef.current?.setMagnet(magnetEnabled);
    }, [magnetEnabled]);

    // Keyboard Shortcuts
    useEffect(() => {
        const handleKeyDown = (e) => {
            const target = e.target;
            const inEditable = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable;
            if (e.ctrlKey && e.key === 'z' && !inEditable) {
                setDrawings(prev => prev.slice(0, -1));
                drawingPointsRef.current = [];
                setPreviewDrawing(null);
                setActiveTool('cursor');
            }
            if (e.key === 'Escape') {
                setActiveTool('cursor');
                drawingPointsRef.current = [];
                setPreviewDrawing(null);
            }
            if (isActiveRef.current && (e.key === 'Home' || e.key === 'End')
                && !e.ctrlKey && !e.altKey && !e.metaKey) {
                const target = e.target;
                if (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable) return;
                const engine = engineRef.current;
                const data = dataRef.current;
                if (!engine || data.length === 0) return;
                e.preventDefault();
                // Slide the current window to the edge, preserving zoom (bar width).
                const range = engine.getVisibleRange();
                if (!range) return;
                pendingScrollRef.current = e.key === 'End' ? 'end' : 'start';
                engine.setVisibleRange(edgeRange(e.key, range.to - range.from, data.length));
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [setDrawings, setActiveTool]);

    // Handle Clicks for Drawing, the Anchored VWAP picker tool, and the
    // date picker tool (position/note datetime fields)
    useEffect(() => {
        const engine = engineRef.current;
        if (!engine || (!isDrawingTool(activeTool) && activeTool !== 'avwapAnchor' && activeTool !== 'datePick')) {
            drawingPointsRef.current = [];
            setPreviewDrawing(null);
            return;
        }

        const offClick = engine.onClick((evt) => {
            if (!evt) return;
            if (activeTool === 'avwapAnchor') {
                if (evt.time != null) onAddAnchorIndicator(anchoredVwapInputs(evt.time));
                setActiveTool('cursor');
                return;
            }
            if (activeTool === 'datePick') {
                if (evt.time != null && onDatePick) onDatePick(evt.time);
                setActiveTool('cursor');
                return;
            }
            const { drawing, pendingPoints, finished } = applyDrawingClick(
                activeTool, { time: evt.time, price: evt.price }, drawingPointsRef.current, Date.now().toString()
            );
            drawingPointsRef.current = pendingPoints;
            if (drawing) setDrawings(prev => [...prev, drawing]);
            if (finished) {
                setPreviewDrawing(null);
                setActiveTool('cursor');
            }
        });

        return offClick;
    }, [activeTool, setDrawings, setActiveTool, onAddAnchorIndicator, onDatePick]);

    // Weekend/holiday placeholder candles (gray overlay; the chart library
    // cannot color candlesticks per bar).
    useEffect(() => {
        if (!engineReady) return;
        const shapes = showWeekendCandles
            ? buildWeekendShapes(displayPriceRows, interval, geometryCtx())
            : [];
        layerRenderer('weekends')?.drawShapes(shapes);
    }, [engineReady, displayPriceRows, showWeekendCandles, interval, chartTick, geometryCtx]);

    // Script indicator fills (BB band shade, Ichimoku cloud, ...).
    useEffect(() => {
        if (!engineReady) return;
        layerRenderer('fills')?.drawShapes(buildFillShapes(fillsData, geometryCtx()));
    }, [engineReady, fillsData, indicators, data, geometryCtx]); // Redraw on data change as well to sync with timeScale

    // Script histogram overlays (Volume Profile-style price-by-volume)
    useEffect(() => {
        if (!engineReady) return;
        layerRenderer('volumeProfile')?.drawShapes(buildVolumeProfileShapes(histogramsData, geometryCtx()));
    }, [engineReady, histogramsData, indicators, geometryCtx]);

    // Render Drawings and Annotations
    useEffect(() => {
        if (!engineReady) return;
        layerRenderer('drawings')?.drawScene(
            buildDrawingScene(drawings, previewDrawing, { ...geometryCtx(), hoveredDrawingId: hoveredMeasureId })
        );
    }, [engineReady, drawings, previewDrawing, data, chartTick, hoveredMeasureId, geometryCtx]);

    // Erase single drawing: click a <g data-drawing-id> to remove it
    useEffect(() => {
        const surface = layerSurfacesRef.current.drawings;
        if (!surface) return;
        if (activeTool !== 'eraserOne') {
            surface.style.pointerEvents = 'none';
            return;
        }
        surface.style.pointerEvents = 'auto';
        const eraseAnchorVwap = (e) => {
            const engine = engineRef.current;
            if (!engine) return;
            const rect = containerRef.current.getBoundingClientRect();
            const time = engine.xToTime(e.clientX - rect.left);
            const price = engine.yToPrice(e.clientY - rect.top);
            const id = erasableVwapAt(indicators, indicatorResults.resultsById,
                { time, price }, { priceToY: p => engine.priceToY(p) });
            if (id) onRemoveIndicator(id);
        };
        const handleErase = (e) => {
            const g = e.target.closest?.('[data-drawing-id]');
            if (!g) {
                eraseAnchorVwap(e);
                return;
            }
            const id = g.getAttribute('data-drawing-id');
            setDrawings(prev => deleteDrawing(prev, id));
        };
        surface.addEventListener('click', handleErase);
        return () => {
            surface.style.pointerEvents = 'none';
            surface.removeEventListener('click', handleErase);
        };
    }, [activeTool, setDrawings, indicators, indicatorResults, onRemoveIndicator]);

    // Reset FirstLoad tracking on Symbol or Interval change
    useEffect(() => {
        const key = `${symbol}-${provider}-${interval}`;
        if (lastSymbolInterval.current !== key) {
            isFirstLoad.current = true;
            awaitingViewportRef.current = null;
            historyRequestKeyRef.current = '';
            lastSymbolInterval.current = key;
        }
    }, [symbol, provider, interval]);

    // MAIN UPDATE LOOP: Price, Volume, and Indicators
    useEffect(() => {
        const engine = engineRef.current;
        if (!engineReady || !engine || !data || data.length === 0) return;

        // Pane indicators (oscillators) each get their own dedicated pane,
        // TradingView-style, stacked in canonical order. When the active set
        // changes, extra panes are rebuilt so ordering stays deterministic.
        const activePaneTypes = computeActivePaneTypes(indicators, indicatorResults.paneIds);
        const paneKey = activePaneTypes.join(',');
        if (paneKey !== lastPaneKey.current) {
            while (engine.paneCount() > 1) {
                engine.removeLastPane();
            }
            // Drop every tracked series explicitly: series in pane 0 survive
            // pane removal, so forgetting refs here would orphan them.
            Object.values(genericSeriesRef.current).forEach(entry => {
                entry.forEach(e => engine.removeSeries(e.series));
            });
            genericSeriesRef.current = {};
            for (let i = 0; i < activePaneTypes.length; i++) engine.addPane();
            lastPaneKey.current = paneKey;
        }
        // Price pane gets 3x the height of each indicator pane so pane
        // boundaries are deterministic: share = 100 / (3 + n) percent.
        engine.setPaneStretchFactors(paneStretchFactors(engine.paneCount()));
        const paneIndexOf = (type) => paneIndexOfType(activePaneTypes, type);

        engine.applyPriceScaleMargins({ top: 0.02, bottom: 0.02 });
        engine.setPriceSeries(chartType, displayPriceRows, priceFormatForDecimals(priceDecimals));

        // Indicator Management
        // A tracked series is renderable only while its indicator is visible
        // AND has a usable script result — a deleted or broken script must
        // drop its series instead of leaving them on the chart.
        const renderableIds = computeRenderableIds(indicators, indicatorResults.resultsById);
        Object.keys(genericSeriesRef.current).forEach(id => {
            if (!renderableIds.has(id)) {
                genericSeriesRef.current[id].forEach(e => engine.removeSeries(e.series));
                delete genericSeriesRef.current[id];
            }
        });

        const nextFills = [];
        const nextHistograms = [];
        indicators.forEach(ind => {
            if (isScriptIndicator(ind) && ind.visible) {
                // All script-based indicators (built-ins from the registry
                // and user custom scripts) render through one descriptor path.
                const res = indicatorResults.resultsById[ind.id];
                if (!res || res.error) return;

                const paneKey = scriptPaneKey(ind);
                const hasPanes = res.plots.some(p => !p.overlay);
                const paneIndex = hasPanes ? paneIndexOf(paneKey) : 0;
                // Cumulative indicators run over full history; slice plots
                // back to the currently loaded window (like the old A/D path).
                const firstTime = data.length > 0 ? data[0].time : null;
                const lastTime = data.length > 0 ? data[data.length - 1].time : null;

                let existing = genericSeriesRef.current[ind.id];
                if (existing && existing.length !== res.plots.length) {
                    existing.forEach(e => engine.removeSeries(e.series));
                    existing = null;
                }
                if (!existing) {
                    existing = res.plots.map(p => {
                        const options = {
                            color: p.color,
                            lineWidth: p.lineWidth ?? 1.5,
                            lineStyle: p.lineStyle,
                            crosshairMarkerVisible: false,
                            title: p.title,
                            ...(p.lastValueVisible != null ? { lastValueVisible: p.lastValueVisible } : {}),
                            ...(p.priceLineVisible != null ? { priceLineVisible: p.priceLineVisible } : {}),
                            ...(ind.type === 'ad' ? {
                                priceFormat: { type: 'custom', minMove: 1, formatter: formatADLValue },
                            } : {}),
                        };
                        const series = p.style === 'histogram'
                            ? engine.addHistogramSeries(options, p.overlay ? 0 : paneIndex)
                            : engine.addLineSeries(options, p.overlay ? 0 : paneIndex);
                        return { series, title: p.title, color: p.color, legend: p.legend };
                    });
                    genericSeriesRef.current[ind.id] = existing;
                }

                res.plots.forEach((p, i) => {
                    const entry = existing[i];
                    entry.series.applyOptions({ color: p.color, title: p.title });
                    entry.series.setData(sliceToWindow(p.series, ind.type, firstTime, lastTime));
                    entry.title = p.title;
                    entry.color = p.color;
                    entry.legend = p.legend;
                    // Decorative base level on the plot's pane (e.g. the
                    // relative strength base). lineStyle 2 = dashed.
                    if (p.baseLine != null) {
                        const options = {
                            price: p.baseLine,
                            color: p.color,
                            lineStyle: 2,
                            lineWidth: 1,
                            axisLabelVisible: true,
                            title: '',
                        };
                        if (entry.priceLine) entry.priceLine.applyOptions(options);
                        else entry.priceLine = engine.addPriceLine(entry.series, options);
                    } else if (entry.priceLine) {
                        engine.removePriceLine(entry.series, entry.priceLine);
                        entry.priceLine = null;
                    }
                });

                if (res.fills.length > 0 && res.plots.every(p => p.overlay)) {
                    res.fills.forEach(f => nextFills.push({
                        a: res.plots[f.a].series,
                        b: res.plots[f.b].series,
                        color: f.color,
                        colorAlt: f.colorAlt,
                    }));
                }
                if (res.histograms.length > 0) {
                    nextHistograms.push(...res.histograms);
                }
            }
        });
        setHistogramsData(nextHistograms);
        setFillsData(nextFills);

        // Restore the persisted viewport (zoom + pan) on first load. The
        // window is anchored on a bar time, so if the anchor bar is older
        // than the loaded history, fetch it and retry on the next update;
        // fitContent only when nothing is persisted. Replay overrides
        // both: its cursor decides where the window sits.
        if (isFirstLoad.current && data.length > 0) {
            isFirstLoad.current = false;
            if (!replayRef.current?.active) {
                if (viewportRef.current) awaitingViewportRef.current = viewportRef.current;
                // fitContent alone covers the engine's 20-bar right offset.
                else engine.fitContent();
            }
        }
        if (awaitingViewportRef.current && displayPriceRows.length > 0) {
            const saved = awaitingViewportRef.current;
            const restored = restoreViewport(saved, displayPriceRows);
            if (restored) {
                engine.setVisibleRange(restored);
                awaitingViewportRef.current = null;
            } else {
                const requestKey = `${saved.fromTime}-${displayPriceRows[0].time}`;
                if (historyRequestKeyRef.current !== requestKey) {
                    historyRequestKeyRef.current = requestKey;
                    onNeedHistoryRef.current?.(saved.fromTime);
                }
            }
        }

        // Replay view handling. The engine never shifts the view itself
        // (shiftVisibleRangeOnNewBar is false), so this pass must:
        // - jump the window to the cursor bar when replay turns on, and
        //   again when a re-picked start moves the cursor backwards;
        // - follow the right edge as bars are revealed, but only while
        //   the window already sat at that edge (panning away during
        //   playback must stick).
        const replayState = replayRef.current;
        const prevReplay = prevReplayRef.current;
        if (replayState?.active) {
            const movedBack = prevReplay?.active && replayState.cursorTime < prevReplay.cursorTime;
            if (!prevReplay?.active || movedBack) {
                const index = indexOfTime(displayPriceRows, replayState.cursorTime);
                if (index >= 0) {
                    const range = engine.getVisibleRange();
                    const width = range ? range.to - range.from : 120;
                    engine.setVisibleRange({
                        from: index + REPLAY_RIGHT_BARS - width,
                        to: index + REPLAY_RIGHT_BARS,
                    });
                }
            } else {
                const prev = prevRowsRef.current;
                const range = engine.getVisibleRange();
                if (prev && range) {
                    const lastTime = displayPriceRows[displayPriceRows.length - 1].time;
                    if (displayPriceRows[0].time !== prev.firstTime && lastTime === prev.lastTime) {
                        // Prepended history (left-edge pagination) shifts
                        // every logical index; slide the window by the same
                        // count so it stays on the same bars — otherwise
                        // the view lands on the prepended window and the
                        // replay looks frozen.
                        const delta = indexOfTime(displayPriceRows, prev.firstTime);
                        engine.setVisibleRange({ from: range.from + delta, to: range.to + delta });
                    } else if (
                        // Growth at the right end only: the same leading
                        // bar and a new last bar. Whole-window replacements
                        // (symbol/interval switches) leave the view alone.
                        displayPriceRows.length > prev.length
                        && displayPriceRows[0].time === prev.firstTime
                        && lastTime !== prev.lastTime
                        && range.to >= prev.length - 1 + REPLAY_RIGHT_BARS - 1
                    ) {
                        // Follow the right edge as bars are revealed, but
                        // only while the window already sat at that edge
                        // (panning away during playback must stick).
                        const delta = displayPriceRows.length - prev.length;
                        engine.setVisibleRange({ from: range.from + delta, to: range.to + delta });
                    }
                }
            }
        }
        prevReplayRef.current = replayState;
        if (displayPriceRows.length > 0) {
            prevRowsRef.current = {
                length: displayPriceRows.length,
                firstTime: displayPriceRows[0].time,
                lastTime: displayPriceRows[displayPriceRows.length - 1].time,
            };
        }

        // Re-anchor edge jumps after data updates so prepended/appended
        // bars don't leave the view stranded mid-history.
        if (pendingScrollRef.current && data.length > 0) {
            const range = engine.getVisibleRange();
            if (range) {
                const width = range.to - range.from;
                if (pendingScrollRef.current === 'end') {
                    engine.setVisibleRange({ from: data.length - 1 + 20 - width, to: data.length - 1 + 20 });
                } else {
                    engine.setVisibleRange({ from: 0, to: width });
                }
            }
            pendingScrollRef.current = null;
        }
    }, [data, chartType, displayPriceRows, indicators, symbol, provider, interval, indicatorResults, engineReady, priceDecimals, priceDecimalsByProvider]);

    const updateNoteRef = useRef(updateNote);
    useEffect(() => { updateNoteRef.current = updateNote; }, [updateNote]);

    // Text note drag: move box (offset in px) or anchor (time+price).
    useEffect(() => {
        if (!noteDrag) return;
        const engine = engineRef.current;
        if (!engine) return;

        const handleMove = (e) => {
            const rect = containerRef.current.getBoundingClientRect();
            const px = e.clientX - rect.left;
            const py = e.clientY - rect.top;

            if (noteDrag.mode === 'box') {
                const { anchorX, anchorY } = noteDrag;
                updateNoteRef.current(noteDrag.id, d => ({
                    ...d,
                    boxOffset: noteBoxOffset(anchorX, anchorY, px, py)
                }));
            } else {
                const time = engine.xToTime(px);
                const price = engine.yToPrice(py);
                if (time !== null && price !== null) {
                    updateNoteRef.current(noteDrag.id, d => ({ ...d, anchor: { time, price } }));
                }
            }
        };

        const handleUp = () => setNoteDrag(null);

        window.addEventListener('pointermove', handleMove);
        window.addEventListener('pointerup', handleUp);
        return () => {
            window.removeEventListener('pointermove', handleMove);
            window.removeEventListener('pointerup', handleUp);
        };
    }, [noteDrag]);

    const startNoteAnchorDrag = (note, e) => {
        e.preventDefault();
        e.stopPropagation();
        setNoteDrag({ id: note.id, mode: 'anchor' });
    };

    // Compute note screen positions on every redraw tick (pan/zoom/data).
    useEffect(() => {
        const engine = engineRef.current;
        if (!engine) return;
        const positions = {};
        drawings.forEach(d => {
            if (d.type === 'textNote') {
                positions[d.id] = getNoteCoordinates(d, t => engine.timeToX(t), p => engine.priceToY(p));
            } else if (d.type === 'textLabel' && d.editing) {
                const x = engine.timeToX(d.p1.time);
                const y = engine.priceToY(d.p1.price);
                positions[d.id] = x === null || y === null ? null : { x, y };
            }
        });
        setNotePositions(positions);
    }, [engineReady, drawings, chartTick]);

    // Position markers: SVG circle + dashed price line on the positions
    // layer, redrawn on every pan/zoom tick. Candles come from the
    // displayed rows (heikin/gap-filled) so the marker yields to what is
    // actually drawn.
    useEffect(() => {
        if (!engineReady) return;
        layerRenderer('positions')?.drawShapes(buildPositionShapes(chartPositions, {
            ...geometryCtx(),
            candles: displayPriceRows,
            formatPrice: p => formatPriceValue(p, priceDecimals),
        }));
    }, [engineReady, chartPositions, chartTick, geometryCtx, displayPriceRows, priceDecimals]);

    // Hover targets for the position tooltips track the same redraw tick:
    // the circle (entry bar on screen) and the axis price label (always).
    useEffect(() => {
        const engine = engineRef.current;
        if (!engine) return;
        const hoverCtx = {
            timeToX: t => engine.timeToX(t),
            priceToY: pr => engine.priceToY(pr),
            width: engine.size().width,
            interval: intervalRef.current,
            formatPrice: pr => formatPriceValue(pr, priceDecimals),
            candles: displayPriceRows,
        };
        const next = {};
        chartPositions.forEach(p => {
            next[p.id] = {
                circle: positionScreenPos(p, hoverCtx),
                label: positionLabelRect(p, hoverCtx),
            };
        });
        setPositionPos(next);
    }, [engineReady, chartPositions, chartTick, priceDecimals, displayPriceRows]);

    const commitPositionNote = (id, note) => {
        setEditingPositionId(null);
        onUpdatePosition?.(id, { note });
    };

    // Note markers: SVG circle above the pinned bar on the noteMarkers
    // layer, redrawn on every pan/zoom tick. Candles come from the
    // displayed rows (heikin/gap-filled) so the pin tracks what is
    // actually drawn and weekend dates snap to the nearest bar.
    useEffect(() => {
        if (!engineReady) return;
        layerRenderer('noteMarkers')?.drawShapes(buildNoteShapes(chartNotes, {
            ...geometryCtx(),
            candles: displayPriceRows,
        }));
    }, [engineReady, chartNotes, chartTick, geometryCtx, displayPriceRows]);

    // Hover targets for the note tooltips track the same redraw tick.
    useEffect(() => {
        const engine = engineRef.current;
        if (!engine) return;
        const hoverCtx = {
            timeToX: t => engine.timeToX(t),
            priceToY: pr => engine.priceToY(pr),
            width: engine.size().width,
            interval: intervalRef.current,
            candles: displayPriceRows,
        };
        const next = {};
        chartNotes.forEach(n => {
            next[n.id] = noteScreenPos(n, hoverCtx);
        });
        setNotePos(next);
    }, [engineReady, chartNotes, chartTick, displayPriceRows]);

    const startNoteBoxDrag = (note, e) => {
        if (note.editing) return;
        e.preventDefault();
        e.stopPropagation();
        const coords = notePositions[note.id];
        if (!coords) return;
        setNoteDrag({ id: note.id, mode: 'box', anchorX: coords.anchorX, anchorY: coords.anchorY });
    };

    const renderNotes = () => {
        return drawings.filter(d => d.type === 'textNote' || d.type === 'textLabel').map(d => {
            if (d.type === 'textLabel') {
                const pos = notePositions[d.id];
                if (!d.editing || !pos) return null;
                return (
                    <input
                        key={d.id}
                        autoFocus
                        className="chart-label-input"
                        defaultValue={d.text}
                        placeholder="Label"
                        style={{ left: pos.x, top: pos.y + 10 }}
                        onBlur={(e) => commitLabelText(d.id, e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === 'Escape') e.target.blur();
                        }}
                        onPointerDown={(e) => e.stopPropagation()}
                    />
                );
            }
            const coords = notePositions[d.id];
            if (!coords) return null;
            const { anchorX, anchorY, boxX, boxY } = coords;

            return (
                <React.Fragment key={d.id}>
                    <div
                        className="chart-note-anchor"
                        style={{ left: anchorX - 5, top: anchorY - 5 }}
                        onPointerDown={(e) => startNoteAnchorDrag(d, e)}
                        title="Drag to re-anchor the note"
                    />
                    <div
                        className={`chart-note ${noteDrag?.id === d.id ? 'dragging' : ''}`}
                        style={{ left: boxX, top: boxY }}
                        onPointerDown={(e) => startNoteBoxDrag(d, e)}
                        onDoubleClick={() => updateNote(d.id, n => ({ ...n, editing: true }))}
                    >
                        {d.editing ? (
                            <textarea
                                autoFocus
                                className="chart-note-textarea"
                                defaultValue={d.text}
                                onBlur={(e) => commitNoteText(d.id, e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Escape') commitNoteText(d.id, e.target.value);
                                }}
                                onPointerDown={(e) => e.stopPropagation()}
                            />
                        ) : (
                            <>
                                <button
                                    className="chart-note-close"
                                    onClick={(e) => { e.stopPropagation(); deleteNote(d.id); }}
                                    title="Delete note"
                                >
                                    ×
                                </button>
                                <span className="chart-note-text">{d.text}</span>
                            </>
                        )}
                    </div>
                </React.Fragment>
            );
        });
    };

    const renderPositionMarkers = () => {
        return chartPositions.map(p => {
            const pos = positionPos[p.id];
            if (!pos) return null;
            const time = positionTime(p.opened_at, interval);
            const color = positionColor(p);
            const editing = editingPositionId === p.id;
            const tooltip = (
                <div className="chart-marker-tooltip" style={{ borderColor: color }}>
                    {p.note && <div className="chart-marker-note">{p.note}</div>}
                    <div className="chart-marker-meta">
                        <span style={{ color, fontWeight: 'bold' }}>{p.side === 'sell' ? 'SELL' : 'BUY'}</span>
                        {' '}{p.shares} @ {formatPriceValue(p.price, priceDecimals)}
                        {time != null ? ` · ${formatCrosshairTime(time, interval)}` : ''}
                    </div>
                </div>
            );
            const editor = editing && (
                <div className="chart-marker-edit" style={{ borderColor: color }} onPointerDown={(e) => e.stopPropagation()}>
                    <textarea
                        autoFocus
                        className="chart-note-textarea"
                        defaultValue={p.note || ''}
                        placeholder="Note"
                        onBlur={(e) => commitPositionNote(p.id, e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Escape') e.target.blur();
                            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                                e.preventDefault();
                                e.target.blur();
                            }
                        }}
                    />
                </div>
            );
            const openEditor = () => {
                if (onUpdatePosition && !editing) setEditingPositionId(p.id);
            };
            // The editor renders on one target only (circle preferred): two
            // auto-focused textareas would blur each other and commit at
            // once, closing the editor before it is usable.
            const editorOnCircle = editing && !!pos.circle;
            const targets = [];
            if (pos.circle) {
                targets.push(
                    <div
                        key={`${p.id}-circle`}
                        className={`chart-marker${editing ? ' editing' : ''}`}
                        style={{ left: pos.circle.x, top: pos.circle.y }}
                        onDoubleClick={openEditor}
                    >
                        {editorOnCircle ? editor : tooltip}
                    </div>
                );
            }
            if (pos.label) {
                targets.push(
                    <div
                        key={`${p.id}-label`}
                        className={`chart-marker at-label${editing && !editorOnCircle ? ' editing' : ''}`}
                        style={{
                            left: pos.label.x, top: pos.label.y,
                            width: pos.label.width, height: pos.label.height, margin: 0,
                        }}
                        onDoubleClick={openEditor}
                    >
                        {editing && !editorOnCircle ? editor : tooltip}
                    </div>
                );
            }
            return targets;
        });
    };

    const renderNoteMarkers = () => {
        return chartNotes.map(n => {
            const pos = notePos[n.id];
            if (!pos) return null;
            const time = noteTime(n.pinned_at, interval);
            return (
                <div key={n.id} className="chart-marker" style={{ left: pos.x, top: pos.y }}>
                    <div className="chart-marker-tooltip" style={{ borderColor: NOTE_COLOR }}>
                        {(n.tags || []).length > 0 && (
                            <div className="chart-marker-meta">{n.tags.join(' · ')}</div>
                        )}
                        <div className="chart-marker-note">{n.text}</div>
                        <div className="chart-marker-meta">
                            {n.symbol} · note{time != null ? ` · ${formatCrosshairTime(time, interval)}` : ''}
                        </div>
                    </div>
                </div>
            );
        });
    };

    if (engineError) {
        const message = engineError === 'WEBGPU_NO_ADAPTER'
            ? 'WebGPU is present but no GPU adapter was found (Vulkan driver issue on Linux). For Chrome, try launching with --enable-features=Vulkan or update GPU drivers.'
            : engineError === 'WEBGPU_UNSUPPORTED'
                ? 'WebGPU is not available in this browser. Use Chrome 113+, Edge 113+ or Safari 18+.'
                : 'Chart engine failed to start. See the browser console for details.';
        return (
            <div className="chart-engine-unavailable" style={{
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                width: '100%', height: '100%', color: '#787b86', fontSize: 13, padding: 24,
            }}>
                {message}
            </div>
        );
    }

    return (
        <div style={{ position: 'relative', zIndex: 0, width: '100%', height: '100%' }} className={`${activeTool !== 'cursor' ? 'drawing-active' : ''} ${activeTool === 'eraserOne' ? 'erase-mode' : ''}`}>
            <div ref={containerRef} style={{ width: '100%', height: '100%' }} />
            {/* Overlay layers (see render/layers.js): fills, volume profile,
                drawings as SVG surfaces; notes as interactive DOM on top. */}
            {SVG_LAYER_NAMES.map(name => (
                <svg
                    key={name}
                    ref={el => { if (el) layerSurfacesRef.current[name] = el; }}
                    style={{
                        position: 'absolute', top: 0, left: 0, width: '100%', height: '100%',
                        pointerEvents: 'none',
                        zIndex: LAYERS[name].zIndex,
                        opacity: LAYERS[name].opacity ?? 1,
                    }}
                />
            ))}
            <div className="chart-notes-overlay" style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', pointerEvents: 'none', zIndex: LAYERS.notes.zIndex }}>
                {renderNotes()}
                {renderPositionMarkers()}
                {renderNoteMarkers()}
            </div>
        </div>
    );
};

export default Chart;
