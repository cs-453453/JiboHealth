'use strict';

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

function loadProfiles(jibo) {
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

module.exports = loadProfiles;
