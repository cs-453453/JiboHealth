'use strict';

const jibo = require('jibo');
const BeSkill = require('@be/be-framework').BeSkill;
const fs = require('fs');
const path = require('path');
const lifecycle = require('./touch-lifecycle');
const requestBridge = require('./client');
const HealthView = require('./ui');
const { present } = require('./overview');

const CONFIG = path.join(__dirname, 'config.json');
const GOOGLE_CONSENT_TTL = 10 * 60 * 1000;
const GOOGLE_ERRORS = {
    google_setup: 'Google Health setup is incomplete on the bridge.',
    google_reconnect: 'Google Health access expired. Pair again.',
    google_unavailable: 'Google Health is unavailable. Try Refresh again.'
};

function validMatrix(value) {
    return Array.isArray(value) && value.length >= 21 && value.length <= 97 &&
        value.every(row => typeof row === 'string' && row.length === value.length && /^[01]+$/.test(row));
}

class HealthOverview extends BeSkill {
    open() {
        if (this.view) {
            this.close(() => {
                if (this.view) this.exit({ noElementsOfSurprise: true });
                else this.open();
            });
            return;
        }

        this.closing = null;
        this.leaving = false;
        this.phone = null;
        this.snapshot = null;
        this.lastRead = 0;
        this.message = '';
        this.pairing = null;
        this.pairingView = false;
        this.disconnectArmed = false;
        this.ui = new HealthView();

        const views = jibo.face.views;
        const view = this.view = lifecycle.prepareView(views.createView('View', this.ui.config(views, {
            refresh: () => this.refresh(true),
            speak: () => this.speak(),
            pair: () => this.beginPairing(),
            back: () => this.back(),
            disconnect: () => this.disconnect(),
            done: () => this.leave()
        })));
        view.addAction(views.ActionData.CALLBACK, { callback: () => this.leave() }, true, false, views.GESTURE.SWIPE_DOWN);
        const current = () => this.view === view && !this.leaving;
        views.changeView({
            addView: view, transitionOpen: views.TRANSITION.IN, transitionClose: views.TRANSITION.OUT
        }, () => {
            if (!current()) return;
            this.refresh(true);
            this.clock = setInterval(() => this.tick(), 1000);
        }, () => {
            if (current()) this.leave();
        }, () => {
            if (!current()) return;
            this.ui.decorate(view, global.PIXI);
            this.render();
        });
    }

    config() {
        return JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
    }

    api(method, route, body, callback) {
        try {
            this.cancelFetch = requestBridge(this.config(), method, route, body, (error, data) => {
                this.cancelFetch = null;
                if (!this.leaving) callback(error, data);
            });
        } catch (_) {
            callback(new Error('The health bridge needs setup.'));
        }
    }

    stopRequest() {
        if (this.cancelFetch) this.cancelFetch();
        this.cancelFetch = null;
    }

    tick() {
        const now = Date.now();
        if (this.pairingView) {
            if (!this.pairing) return;
            if (now >= this.pairing.expiresAt + GOOGLE_CONSENT_TTL) {
                this.pairing = null;
                this.render('Code expired. Tap New code.');
                return;
            }
            if (this.pairing.matrix && this.pairing.expiresAt <= now) {
                this.pairing.matrix = null;
                this.render('Finish Google sign-in or tap New code.');
            }
            const interval = this.pairing.matrix ? 2500 : 15000;
            if (now - this.lastRead >= interval) this.refresh(false);
        } else {
            if (this.snapshot && !present(this.snapshot, now)) {
                this.snapshot = null;
                this.render();
            }
            if (now - this.lastRead >= 15000) this.refresh(false);
        }
    }

    render(message) {
        if (!this.ui || !this.ui.view || this.leaving) return;
        if (this.pairingView) {
            this.ui.showPairing(this.pairing && this.pairing.matrix,
                message || (this.phone ? 'Scan to replace the current connection.' : 'Scan with your phone camera.'), !!this.phone);
            return;
        }
        const data = present(this.snapshot, Date.now());
        const awaitingSync = this.phone && this.phone.provider === 'google-health'
            ? 'Tap Refresh to check Google Health.'
            : 'Open Jibo Health on your phone and tap Sync now.';
        const status = message || this.message || (!data && this.phone ? awaitingSync : '');
        this.ui.showOverview(data, (this.snapshot && this.snapshot.provider) || (this.phone && this.phone.provider), status);
    }

    refresh(manual) {
        if (this.leaving || this.cancelFetch) return;
        this.lastRead = Date.now();
        if (manual) this.render('Checking for new health data…');
        this.api('GET', '/v1/state', null, (error, state) => {
            if (error || !state || typeof state !== 'object') {
                if (!this.pairingView) {
                    this.message = 'Bridge unavailable. Check the bridge setup.';
                    this.render();
                }
                return;
            }
            this.phone = state.phone;
            this.snapshot = state.snapshot;
            if (manual || !this.phone || this.phone.provider !== 'google-health') this.message = '';
            if (this.pairingView) {
                if (!this.pairing || !this.phone || this.phone.id !== this.pairing.id) return;
                this.pairingView = false;
                this.pairing = null;
                if (this.phone.provider === 'google-health') this.refreshGoogle();
                else this.render('Phone linked. Tap Sync now on your phone.');
            } else if (manual && this.phone && this.phone.provider === 'google-health') {
                this.refreshGoogle();
            } else {
                this.render();
            }
        });
    }

    refreshGoogle() {
        this.render('Updating from Google Health…');
        this.api('POST', '/v1/google/refresh', null, (error, state) => {
            this.lastRead = Date.now();
            if (error || !state) {
                this.message = 'Google Health is unavailable. Try Refresh again.';
            } else {
                this.phone = state.phone;
                this.snapshot = state.snapshot;
                this.message = GOOGLE_ERRORS[state.googleError] ||
                    (this.phone && this.phone.provider === 'google-health' && !this.snapshot ? 'No Google Health readings today.' : '');
            }
            this.render();
        });
    }

    beginPairing() {
        if (this.leaving) return;
        this.stopRequest();
        this.stopSpeaking();
        this.pairingView = true;
        this.disconnectArmed = false;
        this.pairing = null;
        this.render('Preparing a pairing code…');
        this.api('POST', '/v1/pairing', null, (error, pairing) => {
            if (error || !pairing || typeof pairing.id !== 'string' ||
                !Number.isFinite(pairing.expiresAt) || !validMatrix(pairing.matrix)) {
                this.render('Bridge unavailable. Check setup and try again.');
                return;
            }
            this.pairing = pairing;
            this.lastRead = Date.now();
            this.render();
        });
    }

    clearCode() {
        const pairing = this.pairing;
        this.pairing = null;
        if (!pairing) return;
        try { requestBridge(this.config(), 'DELETE', '/v1/pairing', { id: pairing.id }, () => {}); }
        catch (_) { /* The code also expires at the bridge. */ }
    }

    back() {
        this.stopRequest();
        this.clearCode();
        this.pairingView = false;
        this.disconnectArmed = false;
        this.refresh(true);
    }

    disconnect() {
        if (!this.phone || this.leaving) return;
        if (!this.disconnectArmed) {
            this.disconnectArmed = true;
            this.render('Tap Disconnect again to remove the connection.');
            return;
        }
        this.disconnectArmed = false;
        this.stopRequest();
        this.clearCode();
        this.api('DELETE', '/v1/phone', null, error => {
            if (error) {
                this.render('Could not disconnect. Try again.');
                return;
            }
            this.pairingView = false;
            this.phone = null;
            this.snapshot = null;
            this.message = '';
            this.render('Disconnected.');
        });
    }

    speak() {
        if (this.leaving || this.speaking) return;
        const data = present(this.snapshot, Date.now());
        if (!data) return;
        const speech = {};
        this.speaking = speech;
        const finish = () => { if (this.speaking === speech) this.speaking = null; };
        try { Promise.resolve(jibo.tts.speak(data.speech)).then(finish, finish); }
        catch (_) { finish(); }
    }

    stopSpeaking() {
        if (!this.speaking) return;
        this.speaking = null;
        try { Promise.resolve(jibo.tts.stop()).catch(() => {}); } catch (_) {}
    }

    leave() {
        if (this.leaving) return;
        this.leaving = true;
        this.exit({ noElementsOfSurprise: true });
    }

    close(done) {
        done = done || (() => {});
        if (this.closing && this.closing.finished && this.closing.error) this.closing = null;
        if (this.closing) {
            if (this.closing.finished) done(this.closing.error);
            else this.closing.callbacks.push(done);
            return;
        }
        const closing = this.closing = { finished: false, error: null, callbacks: [done] };
        this.leaving = true;
        clearInterval(this.clock);
        this.stopRequest();
        this.clearCode();
        this.phone = null;
        this.snapshot = null;
        this.stopSpeaking();
        lifecycle.closeView(jibo.face.views, jibo.face.tween, this.view, require('timers'), 'health-overview', error => {
            closing.finished = true;
            closing.error = error || null;
            if (!error) {
                this.view = null;
                this.ui = null;
            }
            closing.callbacks.splice(0).forEach(callback => callback(closing.error));
        });
    }

    destroy(done) { this.close(error => super.destroy(baseError => done(error || baseError))); }
}

module.exports = HealthOverview;
