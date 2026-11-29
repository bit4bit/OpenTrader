/**
 * Tests for the percent ATR: true range over the prior close,
 * simple-averaged over the length.
 */
import { describe, it, expect } from 'vitest';
import { computeATRPercent, trueRange } from '../atr';

const bar = (time, open, high, low, close) => ({ time, open, high, low, close, volume: 1 });

// No gaps: every bar's range stays inside the prior close's neighborhood.
const FLAT = [
    bar(0, 100, 110, 90, 105),
    bar(1, 105, 115, 100, 110),
    bar(2, 110, 112, 108, 111),
    bar(3, 111, 120, 109, 118),
];
// Daily readings: 15/105 = 14.2857%, 4/110 = 3.6364%, 11/111 = 9.9099%.

describe('trueRange', () => {
    it('is the high-low span when the prior close sits inside it', () => {
        expect(trueRange(105, 95, 100)).toBe(10);
    });

    it('extends to the prior close on a gap up', () => {
        expect(trueRange(70, 62, 50)).toBe(20);
    });

    it('extends to the prior close on a gap down', () => {
        expect(trueRange(88, 80, 100)).toBe(20);
    });
});

describe('computeATRPercent', () => {
    it('averages the daily true-range percentages', () => {
        expect(computeATRPercent(FLAT, { length: 2 })).toEqual([
            { time: 2, value: (15 / 105 * 100 + 4 / 110 * 100) / 2 },
            { time: 3, value: (4 / 110 * 100 + 11 / 111 * 100) / 2 },
        ]);
    });

    it('reads as a percent, not a fraction', () => {
        const [first] = computeATRPercent(FLAT, { length: 2 });
        expect(first.value).toBeGreaterThan(1);
    });

    it('starts one window after the first bar (no prior close)', () => {
        const results = computeATRPercent(FLAT, { length: 1 });
        expect(results.map(r => r.time)).toEqual([1, 2, 3]);
    });

    it('defaults the length to 21', () => {
        const data = Array.from({ length: 25 }, (_, i) => bar(i, 100, 110, 90, 100));
        const results = computeATRPercent(data, {});
        expect(results).toHaveLength(4);
        expect(results[0].time).toBe(21);
        expect(computeATRPercent(data, { length: 21 })).toEqual(results);
    });

    it('uses the prior close instead of the intraday low on a gap up', () => {
        const gapped = [
            bar(0, 49, 51, 48, 50),
            bar(1, 60, 70, 62, 65),
        ];
        expect(computeATRPercent(gapped, { length: 1 })).toEqual([
            { time: 1, value: 40 },
        ]);
    });

    it('uses the prior close instead of the intraday high on a gap down', () => {
        const gapped = [
            bar(0, 99, 101, 97, 100),
            bar(1, 85, 88, 80, 82),
        ];
        expect(computeATRPercent(gapped, { length: 1 })).toEqual([
            { time: 1, value: 20 },
        ]);
    });

    it('skips windows containing an invalid bar or a non-positive prior close', () => {
        const broken = [
            bar(0, 100, 110, 90, 105),
            bar(1, 105, NaN, 100, 110),
            bar(2, 110, 112, 108, 111),
            bar(3, 111, 120, 109, 118),
        ];
        expect(computeATRPercent(broken, { length: 2 })).toEqual([
            { time: 3, value: (4 / 110 * 100 + 11 / 111 * 100) / 2 },
        ]);
        expect(computeATRPercent([
            bar(0, 0, 0, 0, 0),
            bar(1, 10, 11, 9, 10),
        ], { length: 1 })).toEqual([]);
    });

    it('returns empty for too-short data', () => {
        expect(computeATRPercent(null, { length: 21 })).toEqual([]);
        expect(computeATRPercent(FLAT.slice(0, 3), { length: 3 })).toEqual([]);
    });
});
