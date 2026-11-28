'use strict';

const { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } = require('node:crypto');
const { normalize } = require('../health-overview/overview');

const OAUTH = 'https://oauth2.googleapis.com/token';
const API = 'https://health.googleapis.com/v4/users/me/';
const ACTIVITY = 'https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly';
const MEASUREMENTS = 'https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly';
const SCOPES = [ACTIVITY, MEASUREMENTS];

class GoogleHealthError extends Error {
    constructor(kind, status) {
        super(kind);
        this.kind = kind;
        this.status = status;
    }
}

function calendarDate(now, timeZone) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone, calendar: 'gregory', numberingSystem: 'latn',
        year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(now);
    return Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, +part.value]));
}

function nextDate({ year, month, day }) {
    const date = new Date(Date.UTC(year, month - 1, day + 1));
    return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

function isoDay({ year, month, day }) {
    return [String(year), String(month).padStart(2, '0'), String(day).padStart(2, '0')].join('-');
}

function sameDate(a, b) {
    return a && a.year === b.year && a.month === b.month && a.day === b.day;
}

function numberValue(value, min, max) {
    if (typeof value !== 'string' && typeof value !== 'number') return undefined;
    if (typeof value === 'string' && !/^\d+$/.test(value)) return undefined;
    const number = Number(value);
    return Number.isInteger(number) && number >= min && number <= max ? number : undefined;
}

function makeGoogleHealth({ clientId, clientSecret, origin, request = fetch }) {
    const redirect = origin + '/pair/google/callback';
    const key = hkdfSync('sha256', clientSecret, 'jibo-health-google-v1', origin, 32);

    function seal(record) {
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', key, iv);
        const encrypted = Buffer.concat([cipher.update(JSON.stringify(record), 'utf8'), cipher.final()]);
        return [iv, cipher.getAuthTag(), encrypted].map(value => value.toString('base64url')).join('.');
    }

    function unseal(envelope) {
        try {
            const [iv, tag, encrypted] = envelope.split('.').map(value => Buffer.from(value, 'base64url'));
            const decipher = createDecipheriv('aes-256-gcm', key, iv);
            decipher.setAuthTag(tag);
            const record = JSON.parse(Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8'));
            if (!record.refreshToken || !Array.isArray(record.scopes)) throw new Error();
            return record;
        } catch (_) {
            throw new GoogleHealthError('google_reconnect');
        }
    }

    async function json(url, init) {
        const response = await request(url, {
            ...init, redirect: 'error', signal: AbortSignal.timeout(8000)
        });
        const value = await response.json();
        if (!response.ok) {
            throw new GoogleHealthError(value.error === 'invalid_grant' ? 'google_reconnect' : 'google_unavailable', response.status);
        }
        return value;
    }

    async function exchange(fields) {
        const value = await json(OAUTH, {
            method: 'POST',
            body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...fields })
        });
        if (typeof value.access_token !== 'string' || !value.access_token) {
            throw new GoogleHealthError('google_reconnect');
        }
        return value;
    }

    function getApi(path, token, data) {
        const headers = { Authorization: 'Bearer ' + token, Accept: 'application/json' };
        if (!data) return json(API + path, { headers });
        headers['Content-Type'] = 'application/json';
        return json(API + path, { method: 'POST', headers, body: JSON.stringify(data) });
    }

    function authorization(state) {
        const verifier = randomBytes(32).toString('base64url');
        const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
        url.search = new URLSearchParams({
            client_id: clientId,
            redirect_uri: redirect,
            response_type: 'code',
            scope: SCOPES.join(' '),
            access_type: 'offline',
            prompt: 'consent',
            state,
            code_challenge: createHash('sha256').update(verifier).digest('base64url'),
            code_challenge_method: 'S256'
        });
        return { url: url.href, verifier };
    }

    async function link(code, verifier) {
        const value = await exchange({
            code, code_verifier: verifier, redirect_uri: redirect, grant_type: 'authorization_code'
        });
        const scopes = SCOPES.filter(scope => String(value.scope || '').split(/\s+/).includes(scope));
        if (!scopes.length || typeof value.refresh_token !== 'string' || !value.refresh_token) {
            throw new GoogleHealthError('google_reconnect');
        }
        const identity = await getApi('identity', value.access_token);
        if (typeof identity.healthUserId !== 'string' || !identity.healthUserId) {
            throw new GoogleHealthError('google_profile_required');
        }
        return seal({ refreshToken: value.refresh_token, scopes });
    }

    async function read(envelope, timeZone, now) {
        const { refreshToken, scopes } = unseal(envelope);
        const { access_token: token } = await exchange({ grant_type: 'refresh_token', refresh_token: refreshToken });
        const today = calendarDate(now, timeZone);
        const tomorrow = nextDate(today);
        const civilRange = { start: { date: today, time: {} }, end: { date: tomorrow, time: {} } };
        const field = 'daily_resting_heart_rate.date';
        const filter = field + ' >= "' + isoDay(today) + '" AND ' + field + ' < "' + isoDay(tomorrow) + '"';
        const heartQuery = new URLSearchParams({ filter, pageSize: '1' });
        const requests = await Promise.allSettled([
            scopes.includes(ACTIVITY) ? getApi('dataTypes/steps/dataPoints:dailyRollUp', token, {
                range: civilRange, windowSizeDays: 1
            }) : null,
            scopes.includes(MEASUREMENTS) ? getApi(
                'dataTypes/daily-resting-heart-rate/dataPoints:reconcile?' + heartQuery, token
            ) : null
        ]);
        const [stepResponse, heartResponse] = requests.map(result => result.status === 'fulfilled' ? result.value : null);
        const stepPoint = stepResponse?.rollupDataPoints?.find(point => sameDate(point.civilStartTime?.date, today));
        const heartPoint = heartResponse?.dataPoints?.find(point => sameDate(point.dailyRestingHeartRate?.date, today));
        const data = normalize({
            steps: numberValue(stepPoint?.steps?.countSum, 0, 200000),
            restingHeartRate: numberValue(heartPoint?.dailyRestingHeartRate?.beatsPerMinute, 1, 300)
        });
        const rejected = requests.filter(result => result.status === 'rejected');
        if (!data && rejected.length) {
            if (rejected.some(result => result.reason.status === 401)) throw new GoogleHealthError('google_reconnect');
            if (rejected.some(result => result.reason.status !== 403)) throw new GoogleHealthError('google_unavailable');
        }
        return { data, day: isoDay(today) };
    }

    return { authorization, link, read };
}

module.exports = { makeGoogleHealth, GoogleHealthError };
