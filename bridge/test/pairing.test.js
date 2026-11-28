'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { after, before, test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const jsQR = require('jsqr');
const handler = require('../server');
const { makeGoogleHealth } = require('../google-health');
const { fileStore } = require('../pairing');
const { localDay, present, MAX_AGE } = require('../../health-overview/overview');

const robot = 'a'.repeat(64);
const legacy = 'b'.repeat(64);
const day = '2026-05-09';
const date = new Date(2026, 4, 9, 10);
let keys;
let temporary;

before(() => {
    temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'jibo-health-test-'));
    const key = path.join(temporary, 'key.pem');
    const cert = path.join(temporary, 'cert.pem');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
        '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-keyout', key, '-out', cert], { stdio: 'ignore' });
    keys = { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
});
after(() => fs.rmSync(temporary, { recursive: true, force: true }));

async function start(t, options = {}) {
    let phone = null;
    const store = options.store || {
        load: () => phone,
        save: value => { phone = value; }
    };
    let now = options.now === undefined ? +date : options.now;
    const server = https.createServer(keys);
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    t.after(() => new Promise(resolve => server.close(resolve)));
    const port = server.address().port;
    const origin = 'https://localhost:' + port;
    server.on('request', handler({
        readToken: robot, writeToken: options.writeToken, origin, store,
        google: options.google && options.google(origin), now: () => now
    }));

    function send(method, route, token, body, contentType = 'application/json', extraHeaders) {
        return new Promise((resolve, reject) => {
            const payload = body instanceof URLSearchParams ? String(body)
                : body === undefined ? undefined : JSON.stringify(body);
            const headers = { ...extraHeaders };
            if (payload !== undefined) {
                headers['Content-Type'] = contentType;
                headers['Content-Length'] = Buffer.byteLength(payload);
            }
            if (token) headers.Authorization = 'Bearer ' + token;
            const req = https.request({
                hostname: '127.0.0.1', port, servername: 'localhost', ca: keys.cert, agent: false, method, path: route, headers
            }, res => {
                const chunks = [];
                res.on('data', chunk => chunks.push(chunk));
                res.on('end', () => {
                    const text = Buffer.concat(chunks).toString();
                    resolve({
                        status: res.statusCode, headers: res.headers,
                        data: (res.headers['content-type'] || '').startsWith('application/json') ? JSON.parse(text) : text
                    });
                });
            });
            req.on('error', reject);
            req.end(payload);
        });
    }

    return { origin, send, advance: milliseconds => { now += milliseconds; } };
}

function decode(matrix) {
    const moduleSize = 5;
    const size = (matrix.length + 8) * moduleSize;
    const pixels = new Uint8ClampedArray(size * size * 4).fill(255);
    for (let y = 4 * moduleSize; y < size - 4 * moduleSize; y += 1) {
        for (let x = 4 * moduleSize; x < size - 4 * moduleSize; x += 1) {
            if (matrix[Math.floor(y / moduleSize) - 4][Math.floor(x / moduleSize) - 4] !== '1') continue;
            const index = (y * size + x) * 4;
            pixels[index] = pixels[index + 1] = pixels[index + 2] = 0;
        }
    }
    const result = jsQR(pixels, size, size);
    assert.ok(result, 'The rendered QR must be readable by an independent decoder');
    return new URL(result.data);
}

async function newPairing(bridge) {
    const { status, data } = await bridge.send('POST', '/v1/pairing', robot);
    assert.equal(status, 200);
    const url = decode(data.matrix);
    assert.equal(url.origin, bridge.origin);
    assert.equal(url.pathname, '/pair');
    assert.equal(url.search, '');
    assert.match(url.hash, /^#[a-f0-9]{32}$/);
    return { id: data.id, code: url.hash.slice(1) };
}

const readings = { steps: 0, restingHeartRate: 63, day };

test('QR onboarding pairs once, syncs steps and resting heart rate, and proves credential separation', async t => {
    const bridge = await start(t);
    assert.equal((await bridge.send('POST', '/v1/pairing')).status, 401);
    assert.equal((await bridge.send('GET', '/v1/state')).status, 401);
    assert.deepEqual((await bridge.send('GET', '/v1/state', robot)).data, { phone: null, snapshot: null });
    const pair = await newPairing(bridge);
    const page = await bridge.send('GET', '/pair');
    assert.match(page.data, /Open Jibo Health/);
    assert.match(page.headers['content-security-policy'], /default-src 'none'/);
    assert.equal(page.headers['referrer-policy'], 'no-referrer');
    assert.equal(page.headers['cache-control'], 'no-store');
    assert.ok(!page.data.includes(pair.code));
    const claim = { provider: 'health-connect', code: pair.code };
    assert.equal((await bridge.send('POST', '/v1/claim', null, claim, 'text/plain')).status, 415);
    const phone = await bridge.send('POST', '/v1/claim', null, claim);
    assert.equal(phone.status, 200);
    assert.equal(phone.data.provider, 'health-connect');
    assert.equal((await bridge.send('POST', '/v1/claim', null, claim)).status, 410);
    assert.equal((await bridge.send('POST', '/v1/overview', phone.data.token, readings)).status, 401);
    assert.equal((await bridge.send('POST', '/v1/confirm', phone.data.token)).status, 200);
    assert.equal((await bridge.send('GET', '/v1/state', phone.data.token)).status, 401);
    assert.equal((await bridge.send('POST', '/v1/overview', robot, readings)).status, 401);
    assert.equal((await bridge.send('POST', '/v1/overview', phone.data.token, { steps: '99', day })).status, 400);
    assert.equal((await bridge.send('POST', '/v1/overview', phone.data.token, { steps: 1 })).status, 400);
    assert.equal((await bridge.send('POST', '/v1/overview', phone.data.token, readings)).status, 200);
    assert.equal((await bridge.send('POST', '/v1/confirm', phone.data.token)).status, 200);
    const state = (await bridge.send('GET', '/v1/state', robot)).data;
    assert.deepEqual(state.phone, { id: pair.id, provider: 'health-connect' });
    assert.deepEqual(state.snapshot, { ...readings, provider: 'health-connect', syncedAt: +date });
    assert.equal(present(state.snapshot, +date).speech,
        'You have taken 0 steps today. Your latest resting heart rate today was 63 beats per minute.');
    assert.equal(present(state.snapshot, +new Date(2026, 4, 10, 1)), null);
    assert.notEqual(localDay(new Date(2026, 4, 10)), day);
    bridge.advance(MAX_AGE);
    assert.equal((await bridge.send('GET', '/v1/state', robot)).data.snapshot, null);
});

test('codes expire and rotate, and replacing or disconnecting the phone revokes sync access', async t => {
    const bridge = await start(t);
    const expired = await newPairing(bridge);
    bridge.advance(3 * 60 * 1000);
    assert.equal((await bridge.send('POST', '/v1/claim', null,
        { provider: 'apple-health', code: expired.code })).status, 410);
    const canceled = await newPairing(bridge);
    assert.equal((await bridge.send('DELETE', '/v1/pairing', robot, { id: canceled.id })).status, 200);
    assert.equal((await bridge.send('POST', '/v1/claim', null,
        { provider: 'apple-health', code: canceled.code })).status, 410);
    const previous = await newPairing(bridge);
    const next = await newPairing(bridge);
    assert.equal((await bridge.send('POST', '/v1/claim', null,
        { provider: 'apple-health', code: previous.code })).status, 410);
    const first = (await bridge.send('POST', '/v1/claim', null,
        { provider: 'apple-health', code: next.code })).data.token;
    assert.equal((await bridge.send('POST', '/v1/confirm', first)).status, 200);
    assert.equal((await bridge.send('POST', '/v1/overview', first, { steps: 1200, day })).status, 200);
    const replacement = await newPairing(bridge);
    const second = (await bridge.send('POST', '/v1/claim', null,
        { provider: 'health-connect', code: replacement.code })).data.token;
    assert.equal((await bridge.send('GET', '/v1/state', robot)).data.snapshot.steps, 1200);
    assert.equal((await bridge.send('POST', '/v1/confirm', second)).status, 200);
    assert.equal((await bridge.send('GET', '/v1/state', robot)).data.snapshot, null);
    assert.equal((await bridge.send('POST', '/v1/overview', first, readings)).status, 401);
    assert.equal((await bridge.send('POST', '/v1/overview', second, readings)).status, 200);
    assert.equal((await bridge.send('DELETE', '/v1/phone', second)).status, 401);
    assert.equal((await bridge.send('DELETE', '/v1/phone', robot)).status, 200);
    assert.deepEqual((await bridge.send('GET', '/v1/state', robot)).data, { phone: null, snapshot: null });
    assert.equal((await bridge.send('POST', '/v1/overview', second, readings)).status, 401);
});

test('production pairing storage retains the link across restarts with no health data or raw credential', async t => {
    const stateFile = path.join(temporary, 'phone.json');
    const first = await start(t, { store: fileStore(stateFile), writeToken: legacy });
    assert.equal((await first.send('POST', '/v1/overview', legacy, { steps: 200 })).status, 200);
    const pair = await newPairing(first);
    const claimed = await first.send('POST', '/v1/claim', null, { provider: 'apple-health', code: pair.code });
    assert.equal((await first.send('POST', '/v1/confirm', claimed.data.token)).status, 200);
    assert.equal((await first.send('POST', '/v1/overview', legacy, { steps: 200 })).status, 401);
    assert.equal((await first.send('POST', '/v1/overview', claimed.data.token, readings)).status, 200);
    const saved = fs.readFileSync(stateFile, 'utf8');
    assert.ok(!saved.includes(claimed.data.token));
    assert.deepEqual(Object.keys(JSON.parse(saved)).sort(), ['id', 'provider', 'tokenHash']);
    assert.equal(fs.statSync(stateFile).mode & 0o777, 0o600);
    const second = await start(t, { store: fileStore(stateFile) });
    assert.deepEqual((await second.send('GET', '/v1/state', robot)).data, {
        phone: { provider: 'apple-health', id: pair.id }, snapshot: null
    });
    assert.equal((await second.send('POST', '/v1/overview', claimed.data.token, { restingHeartRate: 50, day })).status, 200);
});

test('Jibo renders a scannable QR, displays a phone sync, speaks it, and closes cleanly', async t => {
    const bridge = await start(t, { now: Date.now() });
    const certificate = https.globalAgent.options.ca;
    https.globalAgent.options.ca = keys.cert;
    t.after(() => {
        if (certificate === undefined) delete https.globalAgent.options.ca;
        else https.globalAgent.options.ca = certificate;
    });

    function until(testCondition) {
        return (async () => {
            for (let attempt = 0; attempt < 150; attempt += 1) {
                if (testCondition()) return;
                await delay(10);
            }
            assert.fail('The Jibo view did not reach the expected state');
        })();
    }

    let spoken;
    let components;
    class Graphics {
        constructor() { this.clear(); }
        clear() { this.rectangles = []; }
        beginFill(color) { this.fill = color; }
        endFill() {}
        drawRect(x, y, width, height) { this.rectangles.push({ fill: this.fill, x, y, width, height }); }
    }
    const pixi = global.PIXI;
    global.PIXI = { Graphics };
    t.after(() => { global.PIXI = pixi; });

    const stage = [];
    const views = {
        ActionData: { CALLBACK: 'callback' }, GESTURE: { SWIPE_DOWN: 'swipe' }, TRANSITION: {},
        createView(_type, cfg) {
            components = Object.fromEntries(cfg.componentConfigs.map(component => [
                component.id, Object.assign(component, {
                    display: {},
                    lockInput(value) { this.locked = value; }
                })
            ]));
            return {
                stage: { addChildAt(item, index) { stage[index] = item; } },
                getComponentById: id => components[id],
                addAction() {}
            };
        },
        changeView({ addView, remove }, done, _error, decorate) {
            if (remove) {
                this.currentView.state = 'destroyed';
                this.currentView = null;
            } else {
                this.currentView = addView;
                decorate();
            }
            done();
        }
    };
    const tts = { speak(text) { spoken = text; }, stop() {} };
    const skillPath = require.resolve('../../health-overview/index');
    const load = Module._load;
    Module._load = function (name, parent, isMain) {
        if (parent && parent.filename === skillPath) {
            if (name === 'jibo') return { face: { views }, tts };
            if (name === '@be/be-framework') {
                return { BeSkill: class { exit() { this.close(); } } };
            }
            if (name === 'fs') {
                return { readFileSync: () => JSON.stringify({ url: bridge.origin, token: robot }) };
            }
        }
        return load.call(this, name, parent, isMain);
    };
    let Skill;
    try { Skill = require(skillPath); }
    finally { Module._load = load; }

    const skill = new Skill();
    t.after(() => new Promise(resolve => skill.close(resolve)));
    skill.open();
    await until(() => /Pair a phone/.test(components.status.text));
    components.pair.action.data.callback();
    await until(() => stage[1].rectangles.length > 1);

    const [border, ...modules] = stage[1].rectangles;
    assert.equal(border.fill, 0xFFFFFF);
    assert.ok(border.y + border.height < 465, 'The QR must fit above the setup buttons');
    const pixels = new Uint8ClampedArray(border.width * border.height * 4).fill(255);
    for (const square of modules) {
        assert.equal(square.fill, 0);
        for (let y = square.y - border.y; y < square.y - border.y + square.height; y += 1) {
            for (let x = square.x - border.x; x < square.x - border.x + square.width; x += 1) {
                const index = (y * border.width + x) * 4;
                pixels[index] = pixels[index + 1] = pixels[index + 2] = 0;
            }
        }
    }
    const result = jsQR(pixels, border.width, border.height);
    assert.ok(result, 'The QR drawn by the Jibo face view must be scannable');
    const code = new URL(result.data).hash.slice(1);
    const claimed = await bridge.send('POST', '/v1/claim', null, { code, provider: 'health-connect' });
    assert.equal(claimed.status, 200);
    assert.equal((await bridge.send('POST', '/v1/confirm', claimed.data.token)).status, 200);
    skill.refresh(false);
    await until(() => components.source.text === 'Health Connect');

    const synced = await bridge.send('POST', '/v1/overview', claimed.data.token, {
        day: localDay(new Date()), steps: 2048, restingHeartRate: 61
    });
    assert.equal(synced.status, 200);
    components.refresh.action.data.callback();
    await until(() => components.stepsValue.text === '2,048');
    assert.equal(components.heartValue.text, '61');
    assert.equal(components.speak.locked, false);
    components.speak.action.data.callback();
    assert.match(spoken, /2048 steps today.*61 beats per minute/);
    components.done.action.data.callback();
    assert.equal(skill.view, null);
    assert.equal(views.currentView, null);
});

test('Google Health QR uses browser-bound OAuth with PKCE and reads the v4 daily metrics', async t => {
    const activity = 'https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly';
    const measurements = 'https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly';
    const civil = { year: 2026, month: 5, day: 9 };
    let challenge;
    let revoked = false;
    let oauthCalls = 0;
    let healthCalls = 0;
    let persisted;
    const bridge = await start(t, {
        now: Date.UTC(2026, 4, 9, 16),
        store: { load: () => null, save: value => { persisted = value; } },
        google: origin => makeGoogleHealth({
            clientId: 'test-client-id', clientSecret: 'test-client-secret', origin,
            request: async (url, options) => {
                assert.equal(options.redirect, 'error');
                const endpoint = new URL(url);
                if (endpoint.origin === 'https://oauth2.googleapis.com') {
                    oauthCalls += 1;
                    assert.equal(endpoint.pathname, '/token');
                    assert.equal(options.body.get('client_secret'), 'test-client-secret');
                    if (options.body.get('grant_type') === 'authorization_code') {
                        assert.equal(options.body.get('code'), 'stub-code');
                        assert.equal(options.body.get('redirect_uri'), origin + '/pair/google/callback');
                        assert.equal(createHash('sha256').update(options.body.get('code_verifier')).digest('base64url'), challenge);
                        return Response.json({
                            access_token: 'stub-access', refresh_token: 'stub-refresh', scope: activity + ' ' + measurements
                        });
                    }
                    assert.equal(options.body.get('grant_type'), 'refresh_token');
                    assert.equal(options.body.get('refresh_token'), 'stub-refresh');
                    if (revoked) return Response.json({ error: 'invalid_grant' }, { status: 400 });
                    return Response.json({ access_token: 'stub-refreshed' });
                }
                assert.equal(endpoint.origin, 'https://health.googleapis.com');
                healthCalls += 1;
                if (endpoint.pathname === '/v4/users/me/identity') {
                    assert.equal(options.headers.Authorization, 'Bearer stub-access');
                    return Response.json({ healthUserId: 'test-id' });
                }
                assert.equal(options.headers.Authorization, 'Bearer stub-refreshed');
                if (endpoint.pathname.endsWith('steps/dataPoints:dailyRollUp')) {
                    assert.deepEqual(JSON.parse(options.body), {
                        range: { start: { date: civil, time: {} }, end: { date: { ...civil, day: 10 }, time: {} } },
                        windowSizeDays: 1
                    });
                    return Response.json({
                        rollupDataPoints: [{ civilStartTime: { date: civil }, steps: { countSum: '0' } }]
                    });
                }
                assert.equal(endpoint.pathname, '/v4/users/me/dataTypes/daily-resting-heart-rate/dataPoints:reconcile');
                assert.equal(endpoint.searchParams.get('filter'),
                    'daily_resting_heart_rate.date >= "2026-05-09" AND daily_resting_heart_rate.date < "2026-05-10"');
                return Response.json({ dataPoints: [{ dailyRestingHeartRate: { date: civil, beatsPerMinute: '58' } }] });
            }
        })
    });
    const pair = await newPairing(bridge);
    assert.match((await bridge.send('GET', '/pair')).data, /Connect Google Health/);
    const form = new URLSearchParams({ code: pair.code, timeZone: 'America/Los_Angeles' });
    const auth = await bridge.send('POST', '/pair/google/start', null, form,
        'application/x-www-form-urlencoded', { 'Sec-Fetch-Site': 'same-origin' });
    assert.equal(auth.status, 303);
    const oauth = new URL(auth.headers.location);
    challenge = oauth.searchParams.get('code_challenge');
    assert.equal(oauth.origin, 'https://accounts.google.com');
    assert.equal(oauth.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(oauth.searchParams.get('scope'), activity + ' ' + measurements);
    assert.equal(oauth.searchParams.get('access_type'), 'offline');
    assert.equal(oauth.searchParams.get('redirect_uri'), bridge.origin + '/pair/google/callback');
    assert.equal((await bridge.send('POST', '/v1/claim', null, { code: pair.code, provider: 'apple-health' })).status, 410);

    const cookie = auth.headers['set-cookie'][0];
    assert.match(cookie, /Secure; HttpOnly; SameSite=Lax; Path=\/; Max-Age=600/);
    bridge.advance(3 * 60 * 1000);
    const state = oauth.searchParams.get('state');
    const callback = '/pair/google/callback?code=stub-code&state=' + state;
    const resultPath = async (route, headers) => {
        const result = await bridge.send('GET', route, null, undefined, undefined, headers);
        assert.equal(result.status, 303);
        return result.headers.location;
    };
    assert.equal(await resultPath(callback), '/pair/result/expired');
    assert.equal(await resultPath(callback + 'x', { Cookie: cookie.split(';')[0] }), '/pair/result/expired');
    assert.equal(oauthCalls, 0);
    assert.equal(await resultPath(callback, { Cookie: cookie.split(';')[0] }), '/pair/result/linked');
    assert.equal(await resultPath(callback, { Cookie: cookie.split(';')[0] }), '/pair/result/expired');
    assert.equal(oauthCalls, 1);
    assert.equal(healthCalls, 1);
    assert.match((await bridge.send('GET', '/pair/result/linked')).data, /Google Health linked/);
    assert.equal(persisted.provider, 'google-health');
    assert.equal(persisted.id, pair.id);
    assert.doesNotMatch(JSON.stringify(persisted), /stub-refresh|stub-access|test-id/);
    assert.equal((await bridge.send('POST', '/v1/google/refresh')).status, 401);
    const result = await bridge.send('POST', '/v1/google/refresh', robot);
    assert.equal(result.status, 200);
    assert.deepEqual(result.data, {
        phone: { provider: 'google-health', id: pair.id },
        snapshot: { steps: 0, restingHeartRate: 58, day, provider: 'google-health', syncedAt: Date.UTC(2026, 4, 9, 16, 3) },
        googleError: null
    });
    assert.equal(healthCalls, 3);
    revoked = true;
    const disconnected = await bridge.send('POST', '/v1/google/refresh', robot);
    assert.equal(disconnected.data.googleError, 'google_reconnect');
    assert.equal(disconnected.data.snapshot, null);
});

test('disconnect stops an in-flight Google Health refresh from restoring readings', async t => {
    const cloud = {
        provider: 'google-health', id: 'c'.repeat(32), grant: 'encrypted-grant', timeZone: 'UTC'
    };
    let startRead;
    let finishRead;
    const started = new Promise(resolve => { startRead = resolve; });
    const response = new Promise(resolve => { finishRead = resolve; });
    const bridge = await start(t, {
        store: { load: () => cloud, save() {} },
        google: () => ({ read: () => { startRead(); return response; } })
    });
    const inFlight = bridge.send('POST', '/v1/google/refresh', robot);
    await started;
    try {
        assert.equal((await bridge.send('DELETE', '/v1/phone', robot)).status, 200);
    } finally {
        finishRead({ data: { steps: 8000 }, day });
    }
    assert.deepEqual((await inFlight).data, { phone: null, snapshot: null, googleError: null });
    assert.deepEqual((await bridge.send('GET', '/v1/state', robot)).data, { phone: null, snapshot: null });
});
