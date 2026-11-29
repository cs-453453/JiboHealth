'use strict';

const SOURCES = { 'health-connect': 'Health Connect', 'apple-health': 'Apple Health' };
const MAX_AGE = 12 * 60 * 60 * 1000;
const METRICS = [
    { key: 'steps', title: 'Steps today', unit: 'steps', min: 0, max: 200000 },
    { key: 'restingHeartRate', title: 'Resting heart rate', unit: 'beats per minute', min: 1, max: 300 }
];

function normalize(value) {
    if (!value || Array.isArray(value) || typeof value !== 'object') return null;
    const result = {};
    for (const metric of METRICS) {
        const n = value[metric.key];
        if (n === undefined || n === null) continue;
        if (typeof n !== 'number' || !Number.isFinite(n) || n < metric.min || n > metric.max) return null;
        result[metric.key] = Math.round(n);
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
    const lines = METRICS.map(metric => {
        const value = data[metric.key];
        return value === undefined ? null : {
            title: metric.title,
            display: value.toLocaleString('en-US'),
            spoken: metric.key === 'steps'
                ? (snapshot.provider === 'apple-health' ? 'Apple Health samples show ' + value +
                    (value === 1 ? ' step today.' : ' steps today.') :
                    'You have taken ' + value + (value === 1 ? ' step today.' : ' steps today.'))
                : 'Your latest resting heart rate today was ' + value + ' beats per minute.'
        };
    });
    return {
        lines: lines,
        speech: lines.filter(Boolean).map(line => line.spoken).join(' '),
        time: synced.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    };
}

module.exports = { MAX_AGE, SOURCES, normalize, present, localDay };
