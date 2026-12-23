// @vitest-environment jsdom

// Double-clicking a position marker opens an inline note editor; leaving
// the textarea commits the note through onUpdatePosition.

import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import Chart from '../Chart';

vi.mock('axios', () => ({
    default: {
        get: vi.fn(async () => ({ data: {} })),
        patch: vi.fn(async () => ({ data: {} })),
        defaults: { headers: { common: {} } },
    },
}));

vi.mock('../../engine', () => {
    const makeSeries = () => ({ applyOptions: () => {}, setData: () => {} });
    const engine = {
        size: () => ({ width: 800, height: 400 }),
        timeToX: () => 100,
        priceToY: () => 200,
        xToTime: () => 1735689600,
        yToPrice: () => 100,
        setMagnet: () => {},
        onVisibleRangeChange: () => () => {},
        onCrosshairMove: () => () => {},
        onRedraw: () => () => {},
        onClick: () => () => {},
        dispose: () => {},
        setVisibleRange: () => {},
        getVisibleRange: () => null,
        setCrosshairPosition: () => {},
        clearCrosshair: () => {},
        setCrosshairColor: () => {},
        paneCount: () => 1,
        removeLastPane: () => {},
        addPane: () => {},
        setPaneStretchFactors: () => {},
        applyPriceScaleMargins: () => {},
        setPriceSeries: () => {},
        removeSeries: () => {},
        addHistogramSeries: () => makeSeries(),
        addLineSeries: () => makeSeries(),
        fitContent: () => {},
    };
    return { createChartEngine: async () => engine };
});

const BARS = [
    { time: 1735689600, open: 100, high: 110, low: 90, close: 105, volume: 1000 },
    { time: 1735776000, open: 105, high: 115, low: 95, close: 110, volume: 1200 },
];

const POSITION = { id: 1, symbol: 'AAPL', side: 'buy', shares: 10, price: 105, opened_at: '2025-01-01T00:00:00Z', note: 'initial' };

const PROPS = {
    chartId: 'chart-1',
    data: BARS,
    chartType: 'candle',
    symbol: 'AAPL',
    provider: null,
    interval: '1d',
    indicators: [],
    drawings: [],
    setDrawings: () => {},
    setActiveTool: () => {},
    onAddAnchorIndicator: () => {},
    onRemoveIndicator: () => {},
    onDatePick: () => {},
    onViewportChange: () => {},
    onNeedHistory: () => {},
    onVisibleLogicalRangeChange: () => {},
    onCrosshairMove: () => {},
    indicatorResults: { resultsById: {}, paneIds: [] },
    positions: [POSITION],
    notes: [],
};

const mount = async (props) => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => { root.render(<Chart {...props} />); });
    await act(async () => {});
    return { container, root };
};

describe('position inline note editor', () => {
    it('opens on double-click and commits the note on blur', async () => {
        const onUpdatePosition = vi.fn();
        const { container, root } = await mount({ ...PROPS, onUpdatePosition });

        const marker = container.querySelector('.chart-marker');
        expect(marker).not.toBeNull();

        await act(async () => {
            marker.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        });
        const textarea = container.querySelector('.chart-marker-edit textarea');
        expect(textarea).not.toBeNull();
        expect(textarea.value).toBe('initial');

        textarea.value = 'added on chart';
        await act(async () => {
            // Plain Enter inserts a newline, it must not commit.
            textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        });
        expect(container.querySelector('.chart-marker-edit')).not.toBeNull();

        await act(async () => {
            // Ctrl+Enter closes the editor; the commit goes through blur.
            textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
            textarea.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
        });
        expect(onUpdatePosition).toHaveBeenCalledWith(1, { note: 'added on chart' });

        act(() => { root.unmount(); });
        container.remove();
    });
});
