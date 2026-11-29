'use strict';

const SOURCES = { 'health-connect': 'Health Connect', 'apple-health': 'Apple Health' };
const MAX_AGE = 12 * 60 * 60 * 1000;
const METRICS = [
    { key: 'steps', title: 'Steps today', unit: 'steps', min: 0, max: 200000 },
    { key: 'restingHeartRate', title: 'Resting heart rate', unit: 'beats per minute', min: 1, max: 300 },
    { key: 'distanceKm', title: 'Distance today', unit: 'kilometers', min: 0, max: 1000, decimals: 2 },
    { key: 'activeCalories', title: 'Active energy today', unit: 'kilocalories', min: 0, max: 20000 },
    { key: 'exerciseMinutes', title: 'Exercise today', unit: 'minutes', min: 0, max: 1440 },
    { key: 'sleepMinutes', title: 'Sleep today', unit: 'minutes', min: 0, max: 1440 },
    { key: 'waterLiters', title: 'Water logged today', unit: 'liters', min: 0, max: 50, decimals: 2 },
    { key: 'weightKg', title: 'Weight today', unit: 'kilograms', min: 0.1, max: 1000, decimals: 1 }
];

function normalize(value) {
    if (!value || Array.isArray(value) || typeof value !== 'object') return null;
    const result = {};
    for (const metric of METRICS) {
        const n = value[metric.key];
        if (n === undefined || n === null) continue;
        if (typeof n !== 'number' || !Number.isFinite(n) || n < metric.min || n > metric.max) return null;
        const scale = Math.pow(10, metric.decimals || 0);
        result[metric.key] = Math.round(n * scale) / scale;
    }
    return Object.keys(result).length ? result : null;
}

function localDay(date) {
    const pad = value => value < 10 ? '0' + value : String(value);
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
}

function present(snapshot, now) {
    if (!snapshot || !Number.isFinite(snapshot.syncedAt) || snapshot.syncedAt > now + 60000) return null;
    const data = normalize(snapshot);
    const synced = new Date(snapshot.syncedAt);
    const today = new Date(now);
    if (!data || now - snapshot.syncedAt >= MAX_AGE ||
        (snapshot.day || localDay(synced)) !== localDay(today)) return null;
    const lines = METRICS.filter(metric => data[metric.key] !== undefined).map(metric => {
        const value = data[metric.key];
        const title = metric.key === 'steps' && snapshot.provider === 'apple-health' ?
            'Step samples today' : metric.title;
        return {
            title,
            unit: metric.unit,
            display: value.toLocaleString('en-US', { maximumFractionDigits: metric.decimals || 0 }),
            spoken: title + ', ' + value + ' ' + metric.unit + '.'
        };
    });
    return {
        lines: lines,
        speech: lines.map(line => line.spoken).join(' '),
        time: synced.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    };
}

module.exports = { MAX_AGE, SOURCES, normalize, present, localDay };
