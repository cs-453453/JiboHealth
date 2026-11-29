'use strict';

const jibo = require('jibo');
const { execFile } = require('child_process');
const path = require('path');
const parseMeasurement = require('./blood-pressure');
const BeSkill = require('@be/be-framework').BeSkill;
const lifecycle = require('./touch-lifecycle');
const Receiver = require('./receiver');
const HealthView = require('./ui');
const { present } = require('./overview');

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
        if (!this.receiver) this.receiver = new Receiver((message, linked) => {
            if (linked) {
                this.pairingView = false;
                this.pairing = null;
            }
            this.render(message);
        });
        this.message = '';
        try { this.receiver.start(); }
        catch (_) { this.message = 'Direct sync unavailable. Check Wi-Fi and the skill package.'; }
        this.pressure = null;
        this.cuffView = false;
        this.cuffDevices = [];
        this.cuffIndex = 0;
        this.cuffStatus = '';
        this.pairing = null;
        this.pairingView = false;
        this.disconnectArmed = false;
        this.ui = new HealthView();

        const views = jibo.face.views;
        const view = this.view = lifecycle.prepareView(views.createView('View', this.ui.config(views, {
            speak: () => this.speak(),
            cuff: () => this.openCuff(),
            cuffScan: () => this.scanCuffs(),
            cuffNext: () => this.nextCuff(),
            cuffUse: () => this.useCuff(),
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
            this.render();
            this.clock = setInterval(() => this.tick(), 1000);
        }, () => {
            if (current()) this.leave();
        }, () => {
            if (!current()) return;
            this.ui.decorate(view, global.PIXI);
            this.render();
        });
    }

    tick() {
        if (this.pairing && this.pairing.expiresAt <= Date.now()) {
            this.receiver.cancel();
            this.pairing = null;
            this.render('Code expired. Tap New code.');
        } else if (this.receiver.snapshot && !present(this.receiver.snapshot, Date.now())) {
            this.receiver.snapshot = null;
            this.render();
        }
    }

    render(message) {
        if (!this.ui || !this.ui.view || this.leaving) return;
        if (this.cuffView) {
            const device = this.cuffDevices[this.cuffIndex];
            this.ui.showCuff(device, this.cuffStatus, this.cuffDevices.length, this.cuffIndex,
                !!this.cuffRequest, !!(device && device.handles));
            return;
        }
        const { phone, snapshot } = this.receiver;
        if (this.pairingView) {
            this.ui.showPairing(this.pairing && this.pairing.matrix,
                message || 'Scan this code with your phone.', !!phone);
            return;
        }
        const data = present(snapshot, Date.now());
        this.ui.showOverview(data, phone && phone.provider,
            message || this.message || (!data && phone ? 'Open Jibo Health on your phone and tap Sync now.' : ''),
            this.pressure);
    }

    openCuff() {
        if (this.leaving) return;
        this.stopSpeaking();
        this.cuffView = true;
        if (this.cuffDevices.length) this.render();
        else this.scanCuffs();
    }

    cuffCommand(args, message, done) {
        if (this.leaving || this.cuffRequest || !this.cuffView) return;
        this.cuffStatus = message;
        const request = this.cuffRequest = execFile('/usr/bin/python',
            [path.join(__dirname, 'read-cuff.py')].concat(args),
            { timeout: 80000, maxBuffer: 4096 }, (error, output) => {
                if (this.cuffRequest !== request) return;
                this.cuffRequest = null;
                if (!this.leaving && this.cuffView) done(error ? 'unavailable' : output.trim());
            });
        this.render();
    }

    scanCuffs() {
        this.cuffCommand(['scan'], 'Scanning. Put your Omron monitor in pairing mode…', output => {
            let devices;
            try { devices = JSON.parse(output); } catch (_) {}
            this.cuffDevices = Array.isArray(devices) ? devices.filter(device => device &&
                typeof device.name === 'string' && /^[A-F0-9]{12}$/.test(device.address)).slice(0, 12) : [];
            this.cuffIndex = 0;
            this.cuffStatus = !Array.isArray(devices) ? 'Built-in Bluetooth unavailable.' :
                (this.cuffDevices.length ? 'Choose your monitor and tap Pair cuff.' : 'No Omron cuff found. Turn on pairing mode and scan again.');
            this.render();
        });
    }

    nextCuff() {
        if (this.cuffRequest || !this.cuffDevices.length) return;
        this.cuffIndex = (this.cuffIndex + 1) % this.cuffDevices.length;
        this.render();
    }

    useCuff() {
        const device = this.cuffDevices[this.cuffIndex];
        if (!device) return;
        if (!device.handles) {
            this.cuffCommand(['pair', device.address], 'Pairing and checking the cuff’s services…', output => {
                let result;
                try { result = JSON.parse(output); } catch (_) {}
                if (result && Number.isInteger(result.measurement) && Number.isInteger(result.cccd)) {
                    device.handles = result;
                    this.cuffStatus = 'Cuff paired. Wake it and tap Read cuff.';
                } else {
                    this.cuffStatus = result === 'unpaired' ? 'Pairing failed. Turn on pairing mode and retry.' :
                        'The cuff’s standard blood pressure service was unavailable.';
                }
                this.render();
            });
            return;
        }
        this.cuffCommand(['read', device.address, String(device.handles.measurement), String(device.handles.cccd)],
            'Waiting for the blood pressure monitor…', output => {
                const reading = parseMeasurement(output);
                if (reading) {
                    this.pressure = reading;
                    this.cuffStatus = 'Wake the cuff and tap Read cuff to read again.';
                    this.cuffView = false;
                    this.render('Blood pressure received.');
                } else {
                    this.cuffStatus = 'No reading received. Wake the cuff and retry.';
                    this.render();
                }
            });
    }

    beginPairing() {
        if (this.leaving) return;
        this.stopSpeaking();
        this.pairingView = true;
        this.disconnectArmed = false;
        this.pairing = this.receiver.beginPairing();
        this.render(this.pairing ? '' : 'Direct sync unavailable. Check Wi-Fi and reopen this skill.');
    }

    back() {
        if (this.cuffView) {
            if (this.cuffRequest) this.cuffRequest.kill('SIGINT');
            this.cuffRequest = null;
            this.cuffView = false;
            this.render();
            return;
        }
        this.receiver.cancel();
        this.pairing = null;
        this.pairingView = false;
        this.disconnectArmed = false;
        this.render();
    }

    disconnect() {
        if (!this.receiver.phone || this.leaving) return;
        if (!this.disconnectArmed) {
            this.disconnectArmed = true;
            this.render('Tap Disconnect again to remove the connection.');
            return;
        }
        this.receiver.disconnect();
        this.back();
        this.stopSpeaking();
        this.render('Disconnected.');
    }

    speak() {
        if (this.leaving || this.speaking) return;
        const data = present(this.receiver.snapshot, Date.now());
        if (!data && !this.pressure) return;
        const pressure = this.pressure;
        const words = [data && data.speech, pressure && ('The blood pressure reading received is ' +
            pressure.systolic + ' over ' + pressure.diastolic + ' millimeters of mercury.')];
        const speech = {};
        this.speaking = speech;
        const finish = () => { if (this.speaking === speech) this.speaking = null; };
        try { Promise.resolve(jibo.tts.speak(words.filter(Boolean).join(' '))).then(finish, finish); }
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
        if (this.cuffRequest) this.cuffRequest.kill('SIGINT');
        this.cuffRequest = null;
        this.pressure = null;
        this.pairing = null;
        if (this.receiver) this.receiver.stop();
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
