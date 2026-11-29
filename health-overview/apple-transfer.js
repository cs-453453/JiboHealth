'use strict';

const crypto = require('crypto');
const http = require('http');

const PORT = 17444;
const MAX_STEPS = 200000;
const SUMMARY_MARKER = 1000000000;

function decodeReading(value) {
    if (!Number.isSafeInteger(value) || value < 0) return null;
    if (value <= MAX_STEPS) return { steps: value };
    if (value < SUMMARY_MARKER) return null;
    const packed = value - SUMMARY_MARKER;
    const steps = Math.floor(packed / 1000);
    const restingHeartRate = packed % 1000;
    if (steps > MAX_STEPS || restingHeartRate > 300) return null;
    return restingHeartRate ? { steps, restingHeartRate } : { steps };
}

function digest(value, key) {
    // The shortcut hashes the exact masked-count text followed by a one-use secret.
    // The accepted number format excludes colons, so the boundary is unambiguous.
    return crypto.createHash('sha256').update(value + ':' + key).digest();
}

class AppleTransfer {
    start(host) {
        this.host = host;
        const server = this.server = http.createServer((req, res) => this.handle(req, res));
        this.sockets = new Set();
        server.maxConnections = 8;
        server.setTimeout(5000, socket => socket.destroy());
        server.on('connection', socket => {
            this.sockets.add(socket);
            socket.on('close', () => this.sockets.delete(socket));
        });
        server.on('error', () => this.stop());
        server.listen(PORT, host);
    }

    begin(accept) {
        if (!this.server || !this.server.listening) return null;
        const mask = crypto.randomBytes(6).readUIntBE(0, 6);
        const key = crypto.randomBytes(32).toString('hex');
        const expiresAt = Date.now() + 180000;
        this.pending = { mask, key, expiresAt, accept };
        const input = 'http://' + this.host + ':' + PORT + '/v1/apple|' + mask + ':' + key;
        const url = 'shortcuts://run-shortcut?name=JiboHealth%20Apple%20Health&input=text&text=' + encodeURIComponent(input);
        return { url, expiresAt };
    }

    cancel() { this.pending = null; }

    stop() {
        this.cancel();
        if (!this.server) return;
        this.server.close();
        this.sockets.forEach(socket => socket.destroy());
        this.server = null;
    }

    handle(req, res) {
        const send = (status, message) => {
            res.writeHead(status, {
                'Content-Type': 'text/plain; charset=utf-8',
                'Cache-Control': 'no-store',
                'Content-Length': Buffer.byteLength(message),
                Connection: 'close'
            });
            res.end(message);
        };
        const url = /^\/v1\/apple\?value=([\d,%A-Fa-f]{1,70})&tag=([0-9a-f]{64})$/i.exec(req.url);
        const pending = this.pending;
        if (req.method !== 'POST' || !url) return send(404, 'Scan the sync code on Jibo again.');
        if (!pending || pending.expiresAt <= Date.now()) return send(410, 'Scan a fresh sync code on Jibo.');
        let value;
        try { value = decodeURIComponent(url[1]); } catch (_) { return send(400, 'Invalid sync request.'); }
        if (!/^[0-9][0-9,. \u00a0\u202f]{0,30}$/.test(value)) return send(400, 'Invalid sync request.');
        const expected = digest(value, pending.key);
        const actual = Buffer.from(url[2], 'hex');
        let difference = 0;
        for (let i = 0; i < expected.length; i += 1) difference |= expected[i] ^ actual[i];
        if (difference) return send(401, 'Invalid sync request.');
        const reading = decodeReading(Number(value.replace(/[^0-9]/g, '')) - pending.mask);
        if (!reading) return send(400, 'Invalid Apple Health summary.');
        this.cancel();
        if (!pending.accept(reading)) return send(410, 'Select your profile and scan a fresh code.');
        return send(200, 'Apple Health sent to Jibo.');
    }
}

module.exports = AppleTransfer;
