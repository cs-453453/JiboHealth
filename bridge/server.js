'use strict';

const { createServer } = require('https');
const { timingSafeEqual } = require('crypto');
const { readFileSync } = require('fs');
const { MAX_AGE, normalize } = require('../health-overview/overview');

function handler(readToken, writeToken) {
    let latest = null;
    let expiry;
    return (req, res) => {
        function send(code, data) {
            res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify(data));
        }

        if (req.url !== '/v1/overview') return send(404, { error: 'not_found' });
        if (req.method !== 'GET' && req.method !== 'POST') {
            res.setHeader('Allow', 'GET, POST');
            return send(405, { error: 'method_not_allowed' });
        }

        const expected = Buffer.from('Bearer ' + (req.method === 'GET' ? readToken : writeToken));
        const supplied = Buffer.from(req.headers.authorization || '');
        if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) {
            return send(401, { error: 'unauthorized' });
        }

        if (latest && Date.now() - latest.syncedAt >= MAX_AGE) latest = null;
        if (req.method === 'GET') return send(200, latest);

        let body = '';
        req.setEncoding('utf8');
        req.on('error', () => {});
        req.on('data', chunk => {
            body += chunk;
            if (Buffer.byteLength(body) > 2048) req.destroy();
        });
        req.on('end', () => {
            let parsed;
            try { parsed = JSON.parse(body); }
            catch (_) { return send(400, { error: 'invalid_json' }); }
            const data = normalize(parsed);
            if (!data) return send(400, { error: 'invalid_metrics' });
            latest = Object.assign(data, { syncedAt: Date.now() });
            clearTimeout(expiry);
            expiry = setTimeout(() => { latest = null; }, MAX_AGE);
            expiry.unref();
            send(200, { syncedAt: latest.syncedAt });
        });
    };
}

if (require.main === module) {
    const { HEALTH_READ_TOKEN, HEALTH_WRITE_TOKEN, HEALTH_TLS_CERT, HEALTH_TLS_KEY } = process.env;
    if (![HEALTH_READ_TOKEN, HEALTH_WRITE_TOKEN].every(token => /^[0-9a-f]{64}$/.test(token || '')) ||
        HEALTH_READ_TOKEN === HEALTH_WRITE_TOKEN || !HEALTH_TLS_CERT || !HEALTH_TLS_KEY) {
        throw new Error('Set separate 64-character hex tokens and the TLS certificate and key paths.');
    }
    const server = createServer({
        cert: readFileSync(HEALTH_TLS_CERT),
        key: readFileSync(HEALTH_TLS_KEY)
    }, handler(HEALTH_READ_TOKEN, HEALTH_WRITE_TOKEN));
    server.requestTimeout = 10000;
    server.listen(Number(process.env.HEALTH_PORT || 8443), process.env.HEALTH_BIND || '127.0.0.1');
}

module.exports = handler;
