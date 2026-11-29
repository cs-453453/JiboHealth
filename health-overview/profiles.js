'use strict';

const http = require('http');

// BEam ships both callback-based and promise-enabled Knowledge Base builds.
function callKb(target, method) {
    return new Promise((resolve, reject) => {
        const done = (error, value) => error ? reject(error) : resolve(value);
        const result = target[method](done);
        if (result && typeof result.then === 'function') {
            result.then(resolve, reject);
        }
    });
}

function loadKnowledgeBaseProfiles(jibo) {
    const kb = jibo.kb;
    if (!kb) return Promise.reject(new Error('BEam People is unavailable.'));
    const ready = typeof kb.onInit === 'function' ? callKb(kb, 'onInit') : Promise.resolve();
    return ready.then(() => {
        if (!kb.loop || typeof kb.loop.loadLoop !== 'function') {
            throw new Error('BEam People is unavailable.');
        }
        return callKb(kb.loop, 'loadLoop');
    }).then(nodes => {
        if (!Array.isArray(nodes)) throw new Error('BEam People did not return a roster.');
        const profiles = new Map();
        nodes.forEach(node => {
            if (!node) return;
            const data = node.data || {};
            const id = node.id || node._id;
            if (typeof id !== 'string' || !id || node.isJibo || data.type === 'robot' ||
                data.status === 'removed' || !data.firstName) return;
            profiles.set(id, { id, name: String(data.nickName || data.firstName).slice(0, 40) });
        });
        return Array.from(profiles.values());
    });
}

function loadBeaconProfiles(port) {
    return new Promise((resolve, reject) => {
        const request = http.get({ hostname: '127.0.0.1', port, path: '/api/people' }, response => {
            if (response.statusCode !== 200) {
                response.resume();
                reject(new Error('HTTP ' + response.statusCode));
                return;
            }
            let bytes = 0;
            const chunks = [];
            response.on('error', reject);
            response.on('aborted', () => reject(new Error('interrupted')));
            response.on('data', chunk => {
                bytes += chunk.length;
                if (bytes > 512 * 1024) {
                    reject(new Error('roster too large'));
                    request.destroy();
                    return;
                }
                chunks.push(chunk);
            });
            response.on('end', () => {
                try {
                    const roster = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                    if (!roster || !Array.isArray(roster.members)) throw new Error('invalid roster');
                    const profiles = new Map();
                    roster.members.forEach(member => {
                        if (!member || member.isJibo || member.status === 'removed' ||
                            typeof member.id !== 'string' || !member.id) return;
                        const name = member.nickName || member.firstName || member.writtenName;
                        if (typeof name === 'string' && name.trim()) {
                            profiles.set(member.id, { id: member.id, name: name.trim().slice(0, 40) });
                        }
                    });
                    resolve(Array.from(profiles.values()));
                } catch (_) {
                    reject(new Error('invalid roster'));
                }
            });
        });
        const timer = setTimeout(() => {
            reject(new Error('timeout'));
            request.destroy();
        }, 3500);
        request.on('error', error => reject(new Error(
            error.code === 'ECONNREFUSED' ? 'unavailable' : 'connection failed'
        )));
        request.on('close', () => clearTimeout(timer));
    });
}

function loadProfiles(jibo) {
    const port = Number(process.env.BEACON_PORT) || 8123;
    return loadBeaconProfiles(port).catch(beaconError => {
        let timer;
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('timeout')), 3500);
        });
        const kb = loadKnowledgeBaseProfiles(jibo).catch(() => {
            throw new Error('unavailable');
        });
        return Promise.race([kb, timeout]).then(profiles => {
            clearTimeout(timer);
            return profiles;
        }, error => {
            clearTimeout(timer);
            throw new Error('BEacon ' + beaconError.message + ' · Loop ' + error.message);
        });
    });
}

module.exports = loadProfiles;
