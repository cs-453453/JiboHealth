'use strict';

const https = require('https');
const url = require('url');

function fetchOverview(config, done) {
    const endpoint = url.parse(config.url || '');
    if (endpoint.protocol !== 'https:' || !endpoint.hostname || endpoint.auth ||
        endpoint.path !== '/v1/overview' || endpoint.hash || !/^[0-9a-f]{64}$/.test(config.token || '')) {
        throw new Error('Invalid health bridge configuration');
    }

    let timer;
    let finished = false;
    function finish(error, data) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        done(error, data);
    }

    const request = https.get({
        hostname: endpoint.hostname,
        port: endpoint.port,
        path: endpoint.path,
        headers: { Authorization: 'Bearer ' + config.token }
    }, response => {
        response.on('error', finish);
        if (response.statusCode !== 200) {
            response.resume();
            finish(new Error('Health bridge rejected the request'));
            return;
        }
        let body = '';
        response.setEncoding('utf8');
        response.on('data', chunk => {
            body += chunk;
            if (Buffer.byteLength(body) > 2048) {
                finish(new Error('Health response too large'));
                request.destroy();
            }
        });
        response.on('end', () => {
            let data;
            try { data = JSON.parse(body); }
            catch (error) { finish(error); return; }
            finish(null, data);
        });
    });
    request.on('error', finish);
    timer = setTimeout(() => {
        finish(new Error('Health bridge timed out'));
        request.destroy();
    }, 5000);
    return () => {
        finished = true;
        clearTimeout(timer);
        request.destroy();
    };
}

module.exports = fetchOverview;
