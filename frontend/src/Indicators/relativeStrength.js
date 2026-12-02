/**
 * Relative strength line: the chart symbol's close divided by a reference
 * symbol's close, rebased so the first shared bar equals baseValue.
 * Values above the base mean the chart symbol outperformed the reference
 * since that bar; below, it underperformed.
 */

function isValid(v) {
    return typeof v === 'number' && isFinite(v);
}

/**
 * @param {Array} closes - chart symbol's aligned closes, (number | null)[]
 * @param {Array} refCloses - reference symbol's aligned closes, same length
 * @param {number} baseValue - anchor value at the first shared bar
 * @returns {Array} - (number | null)[] of length closes.length
 */
export function computeRelativeStrength(closes, refCloses, baseValue = 100) {
    const out = new Array(closes.length).fill(null);
    let anchor = null;
    for (let i = 0; i < closes.length; i++) {
        if (!isValid(closes[i]) || !isValid(refCloses[i])) continue;
        const ratio = closes[i] / refCloses[i];
        if (anchor === null) anchor = ratio;
        out[i] = baseValue * ratio / anchor;
    }
    return out;
}
