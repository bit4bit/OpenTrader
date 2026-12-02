// Display label for one indicator instance, shared by the active-indicators
// list and the per-group settings panels.
export function indicatorLabel(groupType, ind, idx) {
    switch (groupType) {
        case 'custom': return ind.name || 'Custom Script';
        case 'sma': return `SMA ${idx + 1}`;
        case 'ema': return `EMA ${idx + 1}`;
        case 'rsi': return `RSI (${ind.length})`;
        case 'macd': return 'Normalized MACD';
        case 'volume_profile': return `Volume Profile (${ind.priceBins})`;
        case 'bb': return `BB (${ind.length}, ${ind.stdDev})`;
        case 'stoch': return `Stoch (${ind.length}, ${ind.dLength})`;
        case 'supertrend': return `Supertrend (${ind.atrLength}, ${ind.factor})`;
        case 'atr': return `ATR (${ind.length})`;
        case 'atr_pct': return `ATR % (${ind.length})`;
        case 'ichimoku': return 'Ichimoku Cloud';
        case 'tsi': return `TSI (${ind.longLength}, ${ind.shortLength}, ${ind.signalLength})`;
        case 'ad': return 'Accum/Dist';
        case 'adline': return `A/D Line (${(ind.constituents || []).filter(c => c.enabled !== false).length} symbols)`;
        case 'vwap': return ind.anchor === 'session' ? 'VWAP'
            : ind.anchor === 'week' ? 'VWAP WTD'
            : ind.anchor === 'month' ? 'VWAP MTD'
            : ind.anchor === 'year' ? 'VWAP YTD'
            : ind.anchorBar > 0 ? `AVWAP ${new Date(ind.anchorBar * 1000).toISOString().slice(0, 16).replace('T', ' ')}`
            : `AVWAP ${ind.anchorDate}`;
        case 'smi': return `SMI (${(ind.constituents || []).length} symbols)`;
        case 'benchmark': return `Benchmark (${(ind.indexes || []).filter(ix => ix.enabled !== false).length} indexes)`;
        case 'relstr': return `RS (${ind.reference})`;
        case 'w52': return `52W High/Low (${ind.basis === 'close' ? 'Close' : 'Highs/Lows'})`;
        case 'price_level': return `Price Level (${ind.length} ${ind.unit})`;
        case 'volume': return 'Volume';
        case 'trading_activity': return 'Trading Activity';
        case 'vol_sma': return `Vol SMA (${ind.length})`;
        case 'vol_ema': return `Vol EMA (${ind.length})`;
        default: return 'Indicator';
    }
}
