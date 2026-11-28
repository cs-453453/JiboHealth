'use strict';

const { createServer } = require('node:https');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { MAX_AGE, normalize } = require('../health-overview/overview');
const { createPairing, fileStore, matches, parseOrigin } = require('./pairing');
const { makeGoogleHealth } = require('./google-health');

const assets = new Map([
    ['/pair', ['pair.html', 'text/html; charset=utf-8']],
    ['/pair.css', ['pair.css', 'text/css; charset=utf-8']],
    ['/pair.js', ['pair.js', 'text/javascript; charset=utf-8']]
].map(([route, [name, type]]) => [
    route, { type, content: readFileSync(path.join(__dirname, 'public', name)) }
]));

const googleOption = `<form id="google-connect" method="post" action="/pair/google/start" hidden>
        <input type="hidden" name="code">
        <input type="hidden" name="timeZone">
        <button type="submit">Connect Google Health</button>
    </form>`;
const outcomes = {
    linked: ['Google Health linked', 'Return to Jibo and tap Refresh to get today’s overview.'],
    expired: ['Pairing code expired', 'Open Health Overview on Jibo and scan a new code.'],
    canceled: ['Google Health was not linked', 'Scan a new code to try again.'],
    failed: ['Could not connect Google Health', 'Make sure your account is linked in the Google Health app, then scan a new code.']
};

function requestBody(req, form = false) {
    const type = form ? /^application\/x-www-form-urlencoded(?:\s*;|$)/i : /^application\/json(?:\s*;|$)/i;
    if (!type.test(req.headers['content-type'] || '')) {
        req.resume();
        return Promise.reject(415);
    }
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on('data', chunk => {
            size += chunk.length;
            if (size <= 2048) chunks.push(chunk);
            else reject(413);
        });
        req.on('aborted', () => reject(400));
        req.on('error', () => reject(400));
        req.on('end', () => {
            if (size > 2048) return;
            try {
                const value = Buffer.concat(chunks).toString('utf8');
                resolve(form ? new URLSearchParams(value) : JSON.parse(value));
            } catch (_) { reject(400); }
        });
    });
}

function handler({ readToken, writeToken, origin, store, google, now = Date.now }) {
    const publicOrigin = parseOrigin(origin);
    const pairing = createPairing({ origin: publicOrigin, store, now });
    let latest = null;
    let expiry;
    let googleFlow = null;
    let googleRefresh = null;
    function clearSnapshot() {
        latest = null;
        clearTimeout(expiry);
    }

    function saveSnapshot(data, provider, day) {
        clearSnapshot();
        if (!data) return;
        latest = Object.assign(data, { syncedAt: now(), provider });
        if (day !== undefined) latest.day = day;
        expiry = setTimeout(clearSnapshot, MAX_AGE);
        expiry.unref();
    }

    async function refreshGoogle(connection) {
        if (!google) return 'google_setup';
        if (googleRefresh && googleRefresh.id === connection.id) return googleRefresh.operation;
        const operation = (async () => {
            try {
                const { data, day } = await google.read(connection.grant, connection.timeZone, now());
                if (pairing.googleConnection() === connection) saveSnapshot(data, 'google-health', day);
                return null;
            } catch (error) {
                if (pairing.googleConnection() !== connection) return null;
                if (error.kind === 'google_reconnect') {
                    clearSnapshot();
                    return 'google_reconnect';
                }
                return 'google_unavailable';
            }
        })();
        const pending = googleRefresh = { id: connection.id, operation };
        try { return await operation; }
        finally { if (googleRefresh === pending) googleRefresh = null; }
    }

    return async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'no-referrer');
        function send(code, data) {
            if (res.destroyed) return;
            res.writeHead(code, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(data));
        }

        function pageHeaders() {
            res.setHeader('Content-Security-Policy',
                "default-src 'none'; script-src 'self'; style-src 'self'; form-action 'self' https://accounts.google.com; frame-ancestors 'none'; base-uri 'none'");
        }

        function redirect(location) {
            res.writeHead(303, { Location: location });
            res.end();
        }

        const route = req.url.split('?')[0];
        const asset = assets.get(route);
        if (asset && req.method === 'GET') {
            pageHeaders();
            res.writeHead(200, { 'Content-Type': asset.type });
            res.end(route === '/pair' && google
                ? asset.content.toString().replace('<!--google-option-->', googleOption) : asset.content);
            return;
        }

        const outcome = route.startsWith('/pair/result/') && outcomes[route.slice('/pair/result/'.length)];
        if (Array.isArray(outcome) && req.method === 'GET') {
            pageHeaders();
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
                '<title>Jibo Health</title><link rel="stylesheet" href="/pair.css"><main><h1>' +
                outcome[0] + '</h1><p>' + outcome[1] + '</p></main></html>');
            return;
        }

        const authorization = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization || '');
        const credential = authorization ? authorization[1] : '';
        const robot = matches(credential, readToken);
        if (latest && now() - latest.syncedAt >= MAX_AGE) clearSnapshot();

        try {
            switch (req.method + ' ' + route) {
                case 'POST /pair/google/start': {
                    if (!google) return send(404, { error: 'not_found' });
                    if (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') {
                        return send(403, { error: 'invalid_origin' });
                    }
                    const form = await requestBody(req, true);
                    const timeZone = form.get('timeZone');
                    if (!timeZone || timeZone.length > 80) return send(400, { error: 'invalid_time_zone' });
                    try { new Intl.DateTimeFormat('en', { timeZone }); }
                    catch (_) { return send(400, { error: 'invalid_time_zone' }); }
                    const reserved = pairing.reserveGoogle(form.get('code'));
                    if (!reserved) return redirect('/pair/result/expired');
                    const state = randomBytes(32).toString('hex');
                    const browser = randomBytes(32).toString('hex');
                    const authorization = google.authorization(state);
                    googleFlow = { ...reserved, state, browser, verifier: authorization.verifier, timeZone };
                    const lifetime = Math.max(1, Math.ceil((reserved.expiresAt - now()) / 1000));
                    res.setHeader('Set-Cookie', '__Host-jibo_google=' + browser +
                        '; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=' + lifetime);
                    return redirect(authorization.url);
                }
                case 'GET /pair/google/callback': {
                    if (!google) return send(404, { error: 'not_found' });
                    const query = new URL(req.url, publicOrigin).searchParams;
                    const flow = googleFlow;
                    const cookie = /(?:^|;\s*)__Host-jibo_google=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '');
                    if (!flow || flow.expiresAt <= now() || !cookie ||
                        !matches(query.get('state'), flow.state) || !matches(cookie[1], flow.browser)) {
                        return redirect('/pair/result/expired');
                    }
                    googleFlow = null;
                    res.setHeader('Set-Cookie', '__Host-jibo_google=; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
                    const code = query.get('code');
                    if (query.has('error') || !code || code.length > 2048) {
                        pairing.cancel(flow.id);
                        return redirect('/pair/result/canceled');
                    }
                    try {
                        const grant = await google.link(code, flow.verifier);
                        if (!pairing.linkGoogle(flow.id, grant, flow.timeZone)) return redirect('/pair/result/expired');
                        clearSnapshot();
                        return redirect('/pair/result/linked');
                    } catch (_) {
                        pairing.cancel(flow.id);
                        return redirect('/pair/result/failed');
                    }
                }
                case 'POST /v1/google/refresh': {
                    if (!robot) return send(401, { error: 'unauthorized' });
                    const connection = pairing.googleConnection();
                    const issue = connection && await refreshGoogle(connection);
                    return send(200, { phone: pairing.status(), snapshot: latest, googleError: issue });
                }
                case 'POST /v1/claim': {
                    const body = await requestBody(req);
                    const claimed = body && pairing.claim(body.code, body.provider);
                    if (!claimed) return send(410, { error: 'pairing_expired_or_invalid' });
                    return send(200, claimed);
                }
                case 'POST /v1/confirm': {
                    const result = pairing.confirm(credential);
                    if (!result) return send(410, { error: 'pairing_expired_or_invalid' });
                    if (result === 'linked') clearSnapshot();
                    return send(200, { linked: true });
                }
                case 'POST /v1/pairing':
                    if (!robot) return send(401, { error: 'unauthorized' });
                    googleFlow = null;
                    return send(200, pairing.start());
                case 'DELETE /v1/pairing': {
                    if (!robot) return send(401, { error: 'unauthorized' });
                    const body = await requestBody(req);
                    if (body) {
                        pairing.cancel(body.id);
                        if (googleFlow && googleFlow.id === body.id) googleFlow = null;
                    }
                    return send(200, { canceled: true });
                }
                case 'DELETE /v1/phone':
                    if (!robot) return send(401, { error: 'unauthorized' });
                    pairing.disconnect();
                    googleFlow = null;
                    clearSnapshot();
                    return send(200, { disconnected: true });
                case 'GET /v1/state':
                    if (!robot) return send(401, { error: 'unauthorized' });
                    return send(200, { phone: pairing.status(), snapshot: latest });
                case 'GET /v1/overview':
                    if (!robot) return send(401, { error: 'unauthorized' });
                    return send(200, latest);
                case 'POST /v1/overview': {
                    const authorize = () => pairing.authorize(credential) ||
                        (!pairing.status() && matches(credential, writeToken) ? 'apple-health' : null);
                    const provider = authorize();
                    if (!provider) return send(401, { error: 'unauthorized' });
                    const body = await requestBody(req);
                    const data = normalize(body);
                    const day = body && body.day;
                    if (!data || (day !== undefined && (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day))) ||
                        (day === undefined && !matches(credential, writeToken))) {
                        return send(400, { error: 'invalid_metrics' });
                    }
                    // A replacement may claim the pairing while the old phone's body streams in.
                    if (!authorize()) return send(401, { error: 'unauthorized' });
                    saveSnapshot(data, provider, day);
                    return send(200, { syncedAt: latest.syncedAt });
                }
                default:
                    return send(404, { error: 'not_found' });
            }
        } catch (error) {
            if (error === 400) return send(400, { error: 'invalid_json' });
            if (error === 413) return send(413, { error: 'body_too_large' });
            if (error === 415) return send(415, { error: 'expected_json' });
            return send(500, { error: 'bridge_error' });
        }
    };
}

if (require.main === module) {
    const { HEALTH_READ_TOKEN, HEALTH_WRITE_TOKEN, HEALTH_TLS_CERT, HEALTH_TLS_KEY, HEALTH_PUBLIC_ORIGIN,
        GOOGLE_HEALTH_CLIENT_ID, GOOGLE_HEALTH_CLIENT_SECRET } = process.env;
    if (Boolean(GOOGLE_HEALTH_CLIENT_ID) !== Boolean(GOOGLE_HEALTH_CLIENT_SECRET)) {
        throw new Error('Set both Google Health OAuth client settings, or leave both unset.');
    }
    const validToken = value => /^[0-9a-f]{64}$/.test(value || '');
    if (!validToken(HEALTH_READ_TOKEN) ||
        (HEALTH_WRITE_TOKEN && (!validToken(HEALTH_WRITE_TOKEN) || HEALTH_READ_TOKEN === HEALTH_WRITE_TOKEN)) ||
        !HEALTH_TLS_CERT || !HEALTH_TLS_KEY || !HEALTH_PUBLIC_ORIGIN) {
        throw new Error('Set the robot read token, HTTPS origin, and TLS certificate and key paths.');
    }
    const origin = parseOrigin(HEALTH_PUBLIC_ORIGIN);
    const google = GOOGLE_HEALTH_CLIENT_ID && makeGoogleHealth({
        clientId: GOOGLE_HEALTH_CLIENT_ID, clientSecret: GOOGLE_HEALTH_CLIENT_SECRET, origin
    });
    const server = createServer({
        cert: readFileSync(HEALTH_TLS_CERT),
        key: readFileSync(HEALTH_TLS_KEY)
    }, handler({
        readToken: HEALTH_READ_TOKEN,
        writeToken: HEALTH_WRITE_TOKEN,
        origin,
        google,
        store: fileStore(path.resolve(process.env.HEALTH_PHONE_FILE || '.jibo-health-phone.json'))
    }));
    server.requestTimeout = 10000;
    server.headersTimeout = 10000;
    server.listen(Number(process.env.HEALTH_PORT || 8443), process.env.HEALTH_BIND || '127.0.0.1');
}

module.exports = handler;
