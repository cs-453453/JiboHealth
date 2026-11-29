'use strict';

const crypto = require('crypto');
const AppleTransfer = require('./apple-transfer');
const https = require('https');
const os = require('os');
const forge = require('./vendor/forge.min.js');
const qr = require('./vendor/qrcode');
const { localDay, normalize } = require('./overview');
const { version } = require('../package.json');

const PORT = 17443;
const TTL = 180000;
const MAX_BODY = 2048;
// The vendored browser build has no Node crypto adapter. Use the OS-backed RNG
// for both RSA key generation and the randomness used to blind signatures.
forge.random.getBytesSync = count => crypto.randomBytes(count).toString('binary');
forge.random.getBytes = (count, callback) => {
    if (!callback) return forge.random.getBytesSync(count);
    crypto.randomBytes(count, (error, bytes) => callback(error, bytes && bytes.toString('binary')));
};

const hash = value => crypto.createHash('sha256').update(value).digest();

function matches(expected, value) {
    if (!expected || typeof value !== 'string') return false;
    const actual = hash(value);
    if (typeof crypto.timingSafeEqual === 'function') return crypto.timingSafeEqual(expected, actual);

    // Older Jibo runtimes lack timingSafeEqual. Compare all 32 digest bytes.
    let difference = 0;
    for (let i = 0; i < actual.length; i += 1) difference |= expected[i] ^ actual[i];
    return difference === 0;
}

function lanAddress() {
    const interfaces = os.networkInterfaces();
    const names = Object.keys(interfaces);
    names.sort((a, b) => Number(/^(wlan|eth)/.test(b)) - Number(/^(wlan|eth)/.test(a)));
    for (const name of names) {
        for (const entry of interfaces[name]) {
            if (!entry.internal && entry.family === 'IPv4' &&
                /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(entry.address)) return entry.address;
        }
    }
    return null;
}

function credentials() {
    const keys = forge.pki.rsa.generateKeyPair({
        bits: 2048,
        prng: forge.random
    });
    const cert = forge.pki.createCertificate();
    cert.publicKey = keys.publicKey;
    cert.serialNumber = '01' + crypto.randomBytes(15).toString('hex');
    cert.validity.notBefore = new Date(Date.now() - 86400000);
    cert.validity.notAfter = new Date(Date.now() + 365 * 86400000);
    const name = [{ name: 'commonName', value: 'Jibo Health' }];
    cert.setSubject(name);
    cert.setIssuer(name);
    cert.setExtensions([
        { name: 'basicConstraints', cA: true, pathLenConstraint: 0 },
        { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, keyCertSign: true },
        { name: 'extKeyUsage', serverAuth: true }
    ]);
    cert.sign(keys.privateKey, forge.md.sha256.create());
    return { cert: forge.pki.certificateToPem(cert), key: forge.pki.privateKeyToPem(keys.privateKey) };
}

function matrixFor(url) {
    const code = qr(0, 'M');
    code.addData(url);
    code.make();
    const count = code.getModuleCount();
    const rows = [];
    for (let y = 0; y < count; y += 1) {
        let row = '';
        for (let x = 0; x < count; x += 1) row += code.isDark(y, x) ? '1' : '0';
        rows.push(row);
    }
    return rows;
}

class Receiver {
    constructor(onChange) {
        this.onChange = onChange;
        this.profiles = new Map();
        this.apple = new AppleTransfer();
        this.profile = null;
    }

    select(id) {
        this.cancel();
        this.profile = null;
        if (!id) return;
        if (!this.profiles.has(id)) this.profiles.set(id, {});
        this.profile = this.profiles.get(id);
    }

    get phone() { return this.profile && this.profile.phone; }
    get snapshot() { return this.profile && this.profile.snapshot; }
    set snapshot(value) { if (this.profile) this.profile.snapshot = value; }

    importSteps(steps) { return this.importAppleOverview({ steps }); }

    importAppleOverview(reading) {
        const metrics = normalize(reading);
        if (!this.profile || !metrics) return false;
        const syncedAt = Date.now();
        this.snapshot = Object.assign(metrics, {
            provider: 'apple-health', day: localDay(new Date(syncedAt)), syncedAt
        });
        return true;
    }

    start() {
        const host = lanAddress();
        if (!host) throw new Error('Connect Jibo to a local network.');
        if (!this.credentials) this.credentials = credentials();
        const { cert, key } = this.credentials;
        const der = Buffer.from(cert.replace(/-----[^-]+-----|\s/g, ''), 'base64');
        this.pin = hash(der).toString('hex');
        this.origin = 'https://' + host + ':' + PORT;
        this.apple.start(host);
        const server = this.server = https.createServer({ cert, key, secureProtocol: 'TLSv1_2_method' },
            (req, res) => this.request(req, res));
        this.sockets = new Set();
        server.maxConnections = 12;
        server.setTimeout(7000, socket => socket.destroy());
        server.on('connection', socket => {
            this.sockets.add(socket);
            socket.on('close', () => this.sockets.delete(socket));
        });
        server.on('error', () => {
            if (this.server !== server) return;
            this.stop();
            this.onChange('Could not start direct sync. Reopen Health Overview.');
        });
        server.on('clientError', (_, socket) => {
            socket.destroy();
            if (this.pending) this.onChange('Phone connected, but its request could not be read.');
        });
        server.listen(PORT, host);
    }

    stop() {
        this.select(null);
        this.apple.stop();
        if (!this.server) return;
        const server = this.server;
        this.server = null;
        server.close();
        this.sockets.forEach(socket => socket.destroy());
    }

    beginPairing() {
        this.cancel();
        if (!this.profile || !this.server || !this.server.listening) return null;
        const code = crypto.randomBytes(16).toString('hex');
        const expiresAt = Date.now() + TTL;
        const url = 'jibohealth://pair?origin=' + encodeURIComponent(this.origin) +
            '&code=' + code + '&pin=' + this.pin;
        const matrix = matrixFor(url);
        this.pending = { codeHash: hash(code), expiresAt };
        return { matrix, expiresAt };
    }

    beginAppleSync() {
        this.cancel();
        const profile = this.profile;
        if (!profile) return null;
        const transfer = this.apple.begin(reading => {
            if (this.profile !== profile || !this.importAppleOverview(reading)) return false;
            this.onChange('Apple Health overview received.', true);
            return true;
        });
        return transfer && { matrix: matrixFor(transfer.url), expiresAt: transfer.expiresAt };
    }

    cancel() {
        this.pending = null;
        this.apple.cancel();
    }

    disconnect() {
        this.cancel();
        if (this.profile) this.profile.phone = null;
        this.snapshot = null;
    }

    request(req, res) {
        const send = (status, value) => {
            const payload = JSON.stringify(value);
            res.writeHead(status, {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(payload),
                'X-JiboHealth-Version': version,
                'Cache-Control': 'no-store',
                Connection: 'close'
            });
            res.end(payload);
        };
        const reject = status => send(status, { error: status });
        const profile = this.profile;
        if (!profile) return reject(401);
        if (req.method !== 'POST') return reject(405);
        const token = (req.headers.authorization || '').match(/^Bearer ([0-9a-f]{64})$/);
        const credential = token && token[1];
        if (req.url === '/v1/confirm') {
            if (this.phone && matches(this.phone.tokenHash, credential)) return send(200, { linked: true });
            const pending = this.pending;
            if (this.profile !== profile || !pending || pending.expiresAt <= Date.now() || !matches(pending.tokenHash, credential)) return reject(410);
            profile.phone = { tokenHash: pending.tokenHash, provider: pending.provider };
            this.pending = null;
            this.snapshot = null;
            send(200, { linked: true });
            this.onChange('Phone linked. Tap Sync now on your phone.', true);
            return;
        }
        const claim = req.url === '/v1/claim';
        if (!claim && req.url !== '/v1/overview') return reject(404);
        const handleClaim = (code, provider) => {
            const pending = this.pending;
            if (this.profile !== profile || !pending || pending.expiresAt <= Date.now() || !matches(pending.codeHash, code) ||
                provider !== 'health-connect') return reject(410);
            const next = crypto.randomBytes(32).toString('hex');
            this.pending = { tokenHash: hash(next), provider, expiresAt: pending.expiresAt };
            send(200, { token: next });
            this.onChange('Code accepted. Waiting for the phone to confirm…');
        };
        const handleOverview = body => {
            if (this.profile !== profile || !(profile.phone && matches(profile.phone.tokenHash, credential))) return reject(401);
            const metrics = normalize(body);
            if (!metrics || typeof body.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.day)) return reject(400);
            const syncedAt = Date.now();
            this.snapshot = Object.assign(metrics, { provider: this.phone.provider, day: body.day, syncedAt });
            send(200, { syncedAt });
            this.onChange();
        };

        // The mobile clients send small messages in headers so an incomplete
        // request body cannot prevent the skill from processing them.
        if (claim && /^JiboPairAndroid /.test(req.headers.authorization || '')) {
            const pairing = req.headers.authorization.match(/^JiboPairAndroid ([0-9a-f]{32})$/);
            return pairing ? handleClaim(pairing[1], 'health-connect') : reject(410);
        }
        if (!claim && !(this.phone && matches(this.phone.tokenHash, credential))) return reject(401);
        const encodedOverview = req.headers['jibo-overview'];
        if (!claim && encodedOverview !== undefined) {
            if (typeof encodedOverview !== 'string' || encodedOverview.length > 512 ||
                !/^[A-Za-z0-9+/]+={0,2}$/.test(encodedOverview)) return reject(400);
            let body;
            try { body = JSON.parse(Buffer.from(encodedOverview, 'base64').toString('utf8')); }
            catch (_) { return reject(400); }
            return handleOverview(body);
        }
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return reject(415);
        let chunks = [];
        let size = 0;
        req.on('error', () => { chunks = null; });
        req.on('data', chunk => {
            if (!chunks) return;
            size += chunk.length;
            if (size > MAX_BODY) {
                chunks = null;
                reject(413);
            } else chunks.push(chunk);
        });
        req.on('end', () => {
            if (!chunks || !this.server) return;
            let body;
            try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
            catch (_) { return reject(400); }
            if (!body) return reject(400);
            if (claim) return handleClaim(body.code, body.provider);
            return handleOverview(body);
        });
    }
}

module.exports = Receiver;
module.exports.matrixFor = matrixFor;
