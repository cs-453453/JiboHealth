'use strict';

const https = require('https');
const url = require('url');

function requestBridge(config, method, route, data, done) {
    const endpoint = url.parse(config.url || '');
    if (endpoint.protocol !== 'https:' || !endpoint.hostname || endpoint.auth ||
        (endpoint.path !== '/' && endpoint.path !== '/v1/overview') || endpoint.hash ||
        !/^[0-9a-f]{64}$/.test(config.token || '')) {
        throw new Error('Invalid health bridge configuration');
    }

    const body = data ? JSON.stringify(data) : null;
    const headers = { Authorization: 'Bearer ' + config.token, Accept: 'application/json' };
    if (body) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(body);
    }

    let timer;
    let finished = false;
    function finish(error, value) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        done(error, value);
    }

    const request = https.request({
        hostname: endpoint.hostname, port: endpoint.port, path: route, method, headers
    }, response => {
        response.on('error', finish);
        response.on('aborted', () => finish(new Error('Health bridge response interrupted')));
        if (response.statusCode !== 200) {
            response.resume();
            finish(new Error('Health bridge rejected the request'));
            return;
        }
        let current = '';
        response.setEncoding('utf8');
        response.on('data', chunk => {
            current += chunk;
            if (Buffer.byteLength(current) > 16384) {
                finish(new Error('Health response too large'));
                request.destroy();
            }
        });
        response.on('end', () => {
            let value;
            try { value = JSON.parse(current); }
            catch (error) { finish(error); return; }
            finish(null, value);
        });
    });
    request.on('error', finish);
    timer = setTimeout(() => {
        finish(new Error('Health bridge timed out'));
        request.destroy();
    }, route === '/v1/google/refresh' ? 20000 : 5000);
    request.end(body || undefined);
    return () => {
        finished = true;
        clearTimeout(timer);
        request.destroy();
    };
}

module.exports = requestBridge;
