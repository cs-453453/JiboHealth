'use strict';

const crypto = require('crypto');
const https = require('https');
const os = require('os');
const forge = require('./vendor/forge.min.js');
const qr = require('./vendor/qrcode');
const { normalize } = require('./overview');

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
    return !!expected && typeof value === 'string' && crypto.timingSafeEqual(expected, hash(value));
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
    }

    start() {
        const host = lanAddress();
        if (!host) throw new Error('Connect Jibo to a local network.');
        if (!this.credentials) this.credentials = credentials();
        const { cert, key } = this.credentials;
        const der = Buffer.from(cert.replace(/-----[^-]+-----|\s/g, ''), 'base64');
        this.pin = hash(der).toString('hex');
        this.origin = 'https://' + host + ':' + PORT;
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
        server.listen(PORT, host);
    }

    stop() {
        this.pending = null;
        this.snapshot = null;
        if (!this.server) return;
        const server = this.server;
        this.server = null;
        server.close();
        this.sockets.forEach(socket => socket.destroy());
    }

    beginPairing() {
        if (!this.server || !this.server.listening) return null;
        const code = crypto.randomBytes(16).toString('hex');
        const expiresAt = Date.now() + TTL;
        const url = 'jibohealth://pair?origin=' + encodeURIComponent(this.origin) +
            '&code=' + code + '&pin=' + this.pin;
        const matrix = matrixFor(url);
        this.pending = { codeHash: hash(code), expiresAt };
        return { matrix, expiresAt };
    }

    cancel() { this.pending = null; }

    disconnect() {
        this.cancel();
        this.phone = null;
        this.snapshot = null;
    }

    request(req, res) {
        const send = (status, value) => {
            res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Connection: 'close' });
            res.end(JSON.stringify(value));
        };
        const reject = status => send(status, { error: status });
        if (req.method !== 'POST') return reject(405);
        const token = (req.headers.authorization || '').match(/^Bearer ([0-9a-f]{64})$/);
        const credential = token && token[1];
        if (req.url === '/v1/confirm') {
            if (this.phone && matches(this.phone.tokenHash, credential)) return send(200, { linked: true });
            const pending = this.pending;
            if (!pending || pending.expiresAt <= Date.now() || !matches(pending.tokenHash, credential)) return reject(410);
            this.phone = { tokenHash: pending.tokenHash, provider: pending.provider };
            this.pending = null;
            this.snapshot = null;
            send(200, { linked: true });
            this.onChange('Phone linked. Tap Sync now on your phone.', true);
            return;
        }
        const claim = req.url === '/v1/claim';
        if (!claim && req.url !== '/v1/overview') return reject(404);
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return reject(415);
        if (!claim && !(this.phone && matches(this.phone.tokenHash, credential))) return reject(401);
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
            if (claim) {
                const pending = this.pending;
                if (!pending || pending.expiresAt <= Date.now() || !matches(pending.codeHash, body.code) ||
                    (body.provider !== 'apple-health' && body.provider !== 'health-connect')) return reject(410);
                const next = crypto.randomBytes(32).toString('hex');
                this.pending = { tokenHash: hash(next), provider: body.provider, expiresAt: pending.expiresAt };
                return send(200, { token: next });
            }
            if (!(this.phone && matches(this.phone.tokenHash, credential))) return reject(401);
            const metrics = normalize(body);
            if (!metrics || typeof body.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.day)) return reject(400);
            const syncedAt = Date.now();
            this.snapshot = Object.assign(metrics, { provider: this.phone.provider, day: body.day, syncedAt });
            send(200, { syncedAt });
            this.onChange();
        });
    }
}

module.exports = Receiver;
