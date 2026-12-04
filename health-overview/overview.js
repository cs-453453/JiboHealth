'use strict';

const SOURCES = { 'health-connect': 'Health Connect', 'apple-health': 'Apple Health' };
const MAX_AGE = 12 * 60 * 60 * 1000;
// In card order. `unit` is shown, `say` is the spoken sentence ({v} the value in full units);
// `glyph` is the art in art/, `emoji` the robot's own animation of it (none for weight).
const METRICS = [
    { key: 'steps', title: 'Steps today', name: 'Steps', unit: 'steps', category: 'activity',
        glyph: 'running', emoji: 'running', say: 'You took {v} steps today.', min: 0, max: 200000 },
    { key: 'restingHeartRate', title: 'Resting heart rate', name: 'Resting heart rate', unit: 'bpm', category: 'heart',
        glyph: 'heartRed', emoji: 'heartRed', say: 'Your resting heart rate is {v} beats per minute.', min: 1, max: 300 },
    { key: 'activeCalories', title: 'Active energy today', name: 'Active energy', unit: 'kcal', category: 'activity',
        glyph: 'lightningBolt', emoji: 'lightningBolt', say: 'You burned {v} active kilocalories today.', min: 0, max: 20000 },
    { key: 'sleepMinutes', title: 'Sleep today', name: 'Sleep', unit: 'min', category: 'sleep',
        glyph: 'moon', emoji: 'moon', say: 'You slept {v}.', min: 0, max: 1440 },
    { key: 'distanceKm', title: 'Distance today', name: 'Distance', unit: 'km', category: 'activity',
        glyph: 'bicycle', emoji: 'bicycle', say: 'You covered {v} kilometers today.', min: 0, max: 1000, decimals: 2 },
    { key: 'exerciseMinutes', title: 'Exercise today', name: 'Exercise', unit: 'min', category: 'activity',
        glyph: 'barbell', emoji: 'barbell', say: 'You exercised for {v} minutes today.', min: 0, max: 1440 },
    { key: 'waterLiters', title: 'Water logged today', name: 'Water', unit: 'L', category: 'water',
        glyph: 'ocean', emoji: 'ocean', say: 'You logged {v} liters of water today.', min: 0, max: 50, decimals: 2 },
    { key: 'weightKg', title: 'Weight today', name: 'Weight', unit: 'kg', category: 'body',
        glyph: 'scale', emoji: null, say: 'Your weight today is {v} kilograms.', min: 0.1, max: 1000, decimals: 1 }
];
// These share the last page with the actions (D7).
const LAST_PAGE = ['weightKg', 'bloodPressure'];
const PER_PAGE = 4;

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

function plural(count, word) {
    return count + ' ' + word + (count === 1 ? '' : 's');
}

// Value parts for the screen, [[number, unit], ...]: sleep reads "7 h 12 min".
function parts(metric, value) {
    if (metric.key === 'sleepMinutes') {
        const hours = Math.floor(value / 60), minutes = value % 60;
        if (!hours) return [[String(minutes), 'min']];
        return minutes ? [[String(hours), 'h'], [String(minutes), 'min']] : [[String(hours), 'h']];
    }
    return [[value.toLocaleString('en-US', { maximumFractionDigits: metric.decimals || 0 }), metric.unit]];
}

function spokenValue(metric, value) {
    if (metric.key !== 'sleepMinutes') return String(value);
    const hours = Math.floor(value / 60), minutes = value % 60;
    return [hours && plural(hours, 'hour'), (minutes || !hours) && plural(minutes, 'minute')]
        .filter(Boolean).join(' and ');
}

function line(metric, value, provider) {
    const appleSteps = metric.key === 'steps' && provider === 'apple-health';
    const say = appleSteps ? 'Your step samples today add up to {v} steps.' : metric.say;
    return {
        key: metric.key,
        title: appleSteps ? 'Step samples today' : metric.title,
        name: appleSteps ? 'Step samples' : metric.name,
        category: metric.category,
        glyph: metric.glyph,
        emoji: metric.emoji,
        parts: parts(metric, value),
        spoken: say.replace('{v}', spokenValue(metric, value))
    };
}

function present(snapshot, now) {
    if (!snapshot || !Number.isFinite(snapshot.syncedAt) || snapshot.syncedAt > now + 60000) return null;
    const data = normalize(snapshot);
    const synced = new Date(snapshot.syncedAt);
    const today = new Date(now);
    if (!data || now - snapshot.syncedAt >= MAX_AGE ||
        (snapshot.day || localDay(synced)) !== localDay(today)) return null;
    const lines = METRICS.filter(metric => data[metric.key] !== undefined)
        .map(metric => line(metric, data[metric.key], snapshot.provider));
    return {
        lines: lines,
        speech: lines.map(item => item.spoken).join(' '),
        time: synced.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    };
}

function pressureLine(pressure) {
    if (!pressure) return null;
    return {
        key: 'bloodPressure',
        title: 'Blood pressure',
        name: 'Blood pressure',
        category: 'heart',
        glyph: 'heartRed2',
        emoji: 'heartRed2',
        parts: [[pressure.systolic + '/' + pressure.diastolic, 'mmHg']],
        spoken: 'Your blood pressure is ' + pressure.systolic + ' over ' + pressure.diastolic +
            ' millimeters of mercury.'
    };
}

// Today's cards in pages of four; Weight and Blood pressure go on the last page, which also holds
// the actions, so there is always at least one page.
function pages(lines) {
    const main = lines.filter(item => LAST_PAGE.indexOf(item.key) < 0);
    const result = [];
    for (let i = 0; i < main.length; i += PER_PAGE) result.push(main.slice(i, i + PER_PAGE));
    result.push(lines.filter(item => LAST_PAGE.indexOf(item.key) >= 0));
    return result;
}

module.exports = { MAX_AGE, SOURCES, normalize, present, pressureLine, pages, localDay };
