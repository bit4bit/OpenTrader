import { describe, it, expect } from 'vitest';
import { computeRelativeStrength } from '../relativeStrength';

describe('computeRelativeStrength', () => {
    it('starts at the base value on the first shared bar', () => {
        const rs = computeRelativeStrength([10, 11, 12], [5, 5, 5], 100);
        expect(rs[0]).toBeCloseTo(100);
    });

    it('rises above the base when the chart symbol outperforms', () => {
        const rs = computeRelativeStrength([10, 12], [5, 5], 100);
        // The chart gained 20% while the reference was flat.
        expect(rs[1]).toBeCloseTo(120);
    });

    it('falls below the base when the chart symbol underperforms', () => {
        const rs = computeRelativeStrength([10, 10], [5, 10], 100);
        // The reference doubled while the chart was flat: half the base.
        expect(rs[1]).toBeCloseTo(50);
    });

    it('scales the whole line by baseValue', () => {
        const rs = computeRelativeStrength([10, 12], [5, 5], 50);
        expect(rs[0]).toBeCloseTo(50);
        expect(rs[1]).toBeCloseTo(60);
    });

    it('rebases at the first bar where both series are valid', () => {
        const rs = computeRelativeStrength([10, 11, 12, 13], [null, 5, 5, 6], 100);
        expect(rs[0]).toBeNull();
        expect(rs[1]).toBeCloseTo(100);
        // Chart +9.1% vs reference +20% since the anchor: underperformance.
        expect(rs[2]).toBeCloseTo(100 * (12 / 5) / (11 / 5));
        expect(rs[3]).toBeCloseTo(100 * (13 / 6) / (11 / 5));
    });

    it('returns all nulls when the reference never aligns', () => {
        expect(computeRelativeStrength([10, 11], [null, null], 100)).toEqual([null, null]);
    });

    it('handles empty input', () => {
        expect(computeRelativeStrength([], [], 100)).toEqual([]);
    });
});
