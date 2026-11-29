/**
 * Average True Range (ATR) Indicator
 * Implements the Wilder's Smoothing method (Exact TradingView Logic).
 */

function isValid(val) {
    return typeof val === 'number' && isFinite(val) && val !== null;
}

/**
 * Session true range measured against the prior close: a gap up extends the
 * range down to the prior close (not the intraday low), a gap down up to it
 * (not the intraday high).
 */
export function trueRange(high, low, prevClose) {
    return Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose));
}

/**
 * Compute ATR using Wilder's Smoothing.
 *
 * @param {Array} data - Array of OHLCV objects
 * @param {Object} settings - Indicator settings: { length }
 * @returns {Array} - Array of { time, value }
 */
export function computeATR(data, settings) {
    const { length = 14 } = settings;
    if (!data || data.length < length) return [];

    const n = data.length;
    const tr = new Array(n).fill(null);
    const atr = new Array(n).fill(null);
    const results = [];

    // 1. Calculate True Range (TR)
    for (let i = 0; i < n; i++) {
        const high = data[i].high;
        const low = data[i].low;
        const prevClose = i > 0 ? data[i - 1].close : high;

        if (!isValid(high) || !isValid(low) || !isValid(data[i].close) || !isValid(prevClose)) continue;

        tr[i] = trueRange(high, low, prevClose);
    }

    // 2. Calculate initial ATR (SMA of first 'length' TR values)
    let sum = 0;
    let initialCount = 0;
    for (let i = 0; i < n && initialCount < length; i++) {
        if (tr[i] !== null) {
            sum += tr[i];
            initialCount++;
            if (initialCount === length) {
                atr[i] = sum / length;
                results.push({ time: data[i].time, value: atr[i] });
            }
        }
    }

    // 3. Wilder's Smoothing recursive formula
    // atr[i] = (atr[i-1] * (length - 1) + tr[i]) / length
    let lastAtrIdx = -1;
    for (let i = 0; i < n; i++) {
        if (atr[i] !== null) {
            lastAtrIdx = i;
            break;
        }
    }

    if (lastAtrIdx !== -1) {
        let prevAtr = atr[lastAtrIdx];
        for (let i = lastAtrIdx + 1; i < n; i++) {
            // Skip invalid bars without breaking the smoothing chain.
            if (tr[i] === null) continue;
            prevAtr = (prevAtr * (length - 1) + tr[i]) / length;
            atr[i] = prevAtr;
            results.push({ time: data[i].time, value: atr[i] });
        }
    }

    return results;
}

/**
 * ATR as a percent of the prior close, simple-averaged over the length:
 * how far a stock swings per session relative to its price. Unlike
 * computeATR the output is a percentage (a 5% swing reads as 5, not
 * 0.05) and the smoothing is an SMA, not Wilder's.
 *
 * @param {Array} data - Array of OHLCV objects
 * @param {Object} settings - Indicator settings: { length }
 * @returns {Array} - Array of { time, value } in percent
 */
export function computeATRPercent(data, settings) {
    const { length = 21 } = settings;
    if (!data || data.length <= length) return [];

    // The first bar has no prior close to measure against, so its window
    // can never produce a reading.
    const pct = data.map((bar, i) => {
        const prevClose = i > 0 ? data[i - 1].close : null;
        if (!isValid(bar.high) || !isValid(bar.low) || !isValid(prevClose) || prevClose <= 0) return null;
        return trueRange(bar.high, bar.low, prevClose) / prevClose * 100;
    });

    const results = [];
    for (let i = length - 1; i < data.length; i++) {
        const window = pct.slice(i - length + 1, i + 1);
        if (window.some(v => v === null)) continue;
        results.push({ time: data[i].time, value: window.reduce((a, b) => a + b, 0) / length });
    }
    return results;
}
