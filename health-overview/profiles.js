'use strict';

function loadProfiles(jibo) {
    if (!jibo.kb || !jibo.kb.loop || typeof jibo.kb.onInit !== 'function') {
        return Promise.reject(new Error('BEam People is unavailable.'));
    }
    return Promise.resolve().then(() => jibo.kb.onInit()).then(() => new Promise((resolve, reject) => {
        const loop = jibo.kb.loop;
        const finish = (error, nodes) => {
            if (error) return reject(error);
            if (!Array.isArray(nodes)) return reject(new Error('BEam People did not return a roster.'));
            const profiles = new Map();
            nodes.forEach(node => {
                const data = node.data || {};
                const id = node.id || node._id;
                if (typeof id !== 'string' || !id || node.isJibo || data.type === 'robot' ||
                    data.status === 'removed' || !data.firstName) return;
                profiles.set(id, { id, name: String(data.nickName || data.firstName).slice(0, 40) });
            });
            resolve(Array.from(profiles.values()));
        };
        const result = loop.loadLoop(finish);
        if (result && typeof result.then === 'function') result.then(nodes => finish(null, nodes), reject);
    }));
}

module.exports = loadProfiles;
