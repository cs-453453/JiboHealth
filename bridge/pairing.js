'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const QRCode = require('qrcode');

const PAIRING_TTL = 3 * 60 * 1000;
const GOOGLE_CONSENT_TTL = 10 * 60 * 1000;
const PHONE_PROVIDERS = new Set(['apple-health', 'health-connect']);

function token() { return crypto.randomBytes(32).toString('hex'); }
function digest(value) { return crypto.createHash('sha256').update(value).digest('hex'); }

function matches(a, b) {
    return typeof a === 'string' && typeof b === 'string' && a.length === b.length &&
        crypto.timingSafeEqual(Buffer.from(digest(a), 'hex'), Buffer.from(digest(b), 'hex'));
}

function parseOrigin(text) {
    const url = new URL(text);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' ||
        url.search || url.hash || url.origin.length > 180) throw new Error('Set HEALTH_PUBLIC_ORIGIN to the bridge HTTPS origin.');
    return url.origin;
}

function parsePhone(value) {
    if (!value || typeof value.id !== 'string' || !/^[0-9a-f]{32}$/.test(value.id)) {
        throw new Error('Invalid saved connection.');
    }
    const { provider, id } = value;
    if (provider === 'google-health' && typeof value.grant === 'string' && typeof value.timeZone === 'string') {
        return { provider, id, grant: value.grant, timeZone: value.timeZone };
    }
    if (!PHONE_PROVIDERS.has(provider) || typeof value.tokenHash !== 'string' || !/^[0-9a-f]{64}$/.test(value.tokenHash)) {
        throw new Error('Invalid saved connection.');
    }
    return { provider, id, tokenHash: value.tokenHash };
}

function fileStore(path) {
    return {
        load() {
            try {
                return parsePhone(JSON.parse(fs.readFileSync(path, 'utf8')));
            } catch (error) {
                if (error.code !== 'ENOENT') throw error;
                return null;
            }
        },
        save(value) {
            if (!value) {
                fs.rmSync(path, { force: true });
                return;
            }
            const temporary = path + '.' + crypto.randomBytes(8).toString('hex');
            try {
                fs.writeFileSync(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
                fs.renameSync(temporary, path);
            } finally {
                fs.rmSync(temporary, { force: true });
            }
        }
    };
}

function createPairing({ origin, store, now }) {
    let phone = store.load();
    let pending = null;

    function validCode(code) {
        return pending && pending.expiresAt > now() && typeof code === 'string' &&
            /^[0-9a-f]{32}$/.test(code) && matches(digest(code), pending.codeHash);
    }

    return {
        start() {
            const code = crypto.randomBytes(16).toString('hex');
            const id = crypto.randomBytes(16).toString('hex');
            const expiresAt = now() + PAIRING_TTL;
            const url = origin + '/pair#' + code;
            const { modules } = QRCode.create(url, { errorCorrectionLevel: 'M' });
            const matrix = [];
            for (let y = 0; y < modules.size; y += 1) {
                let row = '';
                for (let x = 0; x < modules.size; x += 1) row += modules.get(y, x) ? '1' : '0';
                matrix.push(row);
            }
            pending = { id, codeHash: digest(code), expiresAt };
            return { id, expiresAt, matrix };
        },
        claim(code, provider) {
            if (!PHONE_PROVIDERS.has(provider) || !validCode(code)) return null;
            const credential = token();
            pending = { provider, id: pending.id, tokenHash: digest(credential), expiresAt: pending.expiresAt };
            return { token: credential, provider };
        },
        confirm(credential) {
            const hash = digest(credential);
            if (phone && matches(hash, phone.tokenHash)) return 'active';
            if (!pending || pending.expiresAt <= now() || !matches(hash, pending.tokenHash)) return null;
            const record = parsePhone(pending);
            store.save(record);
            phone = record;
            pending = null;
            return 'linked';
        },
        reserveGoogle(code) {
            if (!validCode(code)) return null;
            pending = { provider: 'google-health', id: pending.id, expiresAt: now() + GOOGLE_CONSENT_TTL };
            return { id: pending.id, expiresAt: pending.expiresAt };
        },
        linkGoogle(id, grant, timeZone) {
            if (!pending || pending.id !== id || pending.provider !== 'google-health' || pending.expiresAt <= now()) return false;
            const record = parsePhone({ provider: 'google-health', id, grant, timeZone });
            store.save(record);
            phone = record;
            pending = null;
            return true;
        },
        googleConnection() {
            return phone && phone.provider === 'google-health' ? phone : null;
        },
        cancel(id) {
            if (pending && pending.id === id) pending = null;
        },
        disconnect() {
            store.save(null);
            phone = null;
            pending = null;
        },
        authorize(credential) {
            return phone && matches(digest(credential), phone.tokenHash) ? phone.provider : null;
        },
        status() {
            return phone && { id: phone.id, provider: phone.provider };
        }
    };
}

module.exports = { createPairing, fileStore, matches, parseOrigin };
