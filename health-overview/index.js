'use strict';

const jibo = require('jibo');
const { execFile } = require('child_process');
const path = require('path');
const parseMeasurement = require('./blood-pressure');
const BeSkill = require('@be/be-framework').BeSkill;
const lifecycle = require('./touch-lifecycle');
const loadProfiles = require('./profiles');
const Receiver = require('./receiver');
const HealthView = require('./ui');
const loadEmoji = require('./emoji');
const { SOURCES, present, pressureLine } = require('./overview');

const SETUP_URL = 'https://cs-453453.github.io/JiboHealth/';
const PAGE = 1280;
// A drag this long turns a page; past the first or last page the row follows at 30%.
const TURN = 150;
const STRETCH = 0.3;
// One spring step per 1/60 s of real time, at most 4 per timer tick, so a slow frame rate settles on time.
const SPRING = { stiffness: 0.1, damping: 0.6, rest: 0.5, frame: 1000 / 60 };
// The reading screen stays at least this long, a little after Jibo finishes, and never longer than
// the cap, so a stalled voice cannot keep it open.
const READING_MIN_MS = 4000;
const READING_AFTER_MS = 1200;
const READING_MAX_MS = 20000;
// The loader keeps textures and timelines only in a named cache; tokens unload them.
const CACHE = 'health-overview';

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
            if (linked && this.appleSync) {
                this.appleSync = false;
                this.setup = null;
            }
            if (linked) {
                this.pairingView = false;
                this.pairing = null;
            }
            this.render(message);
        });
        this.message = '';
        this.profile = null;
        this.profiles = [];
        this.profileIndex = 0;
        this.profileStatus = 'Loading BEam People…';
        this.setup = null;
        this.appleSync = false;
        this.overviewPage = 0;
        this.pageCount = 1;
        this.slideX = 0;
        this.dragging = null;
        this.slideAnimation = null;
        this.reading = null;
        this.appleCode = null;
        this.pressures = this.pressures || new Map();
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
        try { jibo.loader.addCache(CACHE); } catch (_) {}

        const views = jibo.face.views;
        const view = this.view = lifecycle.prepareView(views.createView('View', this.ui.config(views, {
            speak: () => this.speak(),
            reading: slot => this.openReading(slot),
            profileNext: () => this.nextProfile(),
            profileUse: () => this.selectProfile(),
            androidSetup: () => this.showSetup('android'),
            appleSetup: () => this.showSetup('apple'),
            appleEntry: () => this.openAppleEntry(),
            appleSync: () => this.beginAppleSync(),
            appleDigit: digit => this.addAppleDigit(digit),
            appleErase: () => { this.appleCode = this.appleCode.slice(0, -1); this.render(); },
            appleSave: () => this.saveAppleCode(),
            cuff: () => this.openCuff(),
            cuffScan: () => this.scanCuffs(),
            cuffNext: () => this.nextCuff(),
            cuffUse: () => this.useCuff(),
            pair: () => this.beginPairing(),
            setup: () => this.showSetup(),
            back: () => this.back(),
            disconnect: () => this.disconnect(),
            done: () => this.leave()
        })));
        loadProfiles(jibo).then(profiles => {
            if (this.view !== view || this.leaving) return;
            this.profiles = profiles;
            this.profileStatus = profiles.length ? 'Choose your BEam profile.' : 'Add a person in BEam People, then reopen.';
            this.render();
        }, error => {
            if (this.view !== view || this.leaving) return;
            this.profileStatus = 'People: ' + error.message;
            this.render();
        });
        view.addAction(views.ActionData.CALLBACK, {
            callback: () => this.reading ? this.closeReading(this.reading) : this.leave()
        }, true, false, views.GESTURE.SWIPE_DOWN);
        const current = () => this.view === view && !this.leaving;
        views.changeView({
            addView: view, transitionOpen: views.TRANSITION.IN, transitionClose: views.TRANSITION.OUT
        }, () => {
            if (!current()) return;
            this.render();
            this.clock = setInterval(() => this.tick(), 1000);
            this.panning(true);
        }, () => {
            if (current()) this.leave();
        }, () => {
            if (!current()) return;
            this.ui.decorate(view, global.PIXI, jibo, CACHE);
            this.ui.today.onGlyph = () => this.render();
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
        if (!this.profile) {
            this.ui.showProfiles(this.profiles[this.profileIndex], this.profiles.length,
                this.profileIndex, this.profileStatus);
            return;
        }
        if (this.appleCode !== null) {
            this.ui.showAppleEntry(this.appleCode, message);
            return;
        }
        if (this.setup) {
            const matrix = this.setup === 'choose' ? null : Receiver.matrixFor(SETUP_URL + '#' + this.setup);
            this.ui.showSetup(this.setup, matrix);
            return;
        }
        if (this.cuffView) {
            const device = this.cuffDevices[this.cuffIndex];
            this.ui.showCuff(device, this.cuffStatus, this.cuffDevices.length, this.cuffIndex,
                !!this.cuffRequest, !!(device && device.handles));
            return;
        }
        const { phone, snapshot } = this.receiver;
        if (this.appleSync) {
            this.ui.showPairing(this.pairing && this.pairing.matrix,
                message || 'Scan to send your Apple Health overview.', false, true);
            return;
        }
        if (this.pairingView) {
            this.ui.showPairing(this.pairing && this.pairing.matrix,
                message || 'Scan this code with your phone.', !!phone);
            return;
        }
        if (this.reading) {
            this.ui.showReading(this.reading.line, this.reading.status);
            return;
        }
        const data = present(snapshot, Date.now());
        this.pageCount = this.ui.showOverview(data, (snapshot && snapshot.provider) || (phone && phone.provider),
            message || this.message || (!data && phone ? 'Open Jibo Health on your phone and tap Sync now.' : ''),
            pressureLine(this.pressure), this.profile.name, this.overviewPage);
        this.overviewPage = Math.max(0, Math.min(this.overviewPage, this.pageCount - 1));
        if (this.dragging || this.slideAnimation) this.ui.slide(this.slideX);
        else this.slideX = -this.overviewPage * PAGE;
    }

    // Swipe paging on Today, with the horizontal pan the SDK's List uses.
    panning(on) {
        const views = jibo.face.views, touch = views._touchManager, gesture = views.GESTURE;
        if (!touch || !gesture || typeof touch.addGesture !== 'function') return;
        if (on) {
            this.pan = this.pan || (event => this.onPan(event));
            touch.addGesture(gesture.PAN, this.pan);
        } else if (this.pan) {
            touch.removeGesture(gesture.PAN);
            this.pan = null;
            this.dragging = null;
        }
    }

    onPan(event) {
        if (this.leaving || this.reading || !this.pageCount || this.pageCount < 2 || !this.todayShown()) {
            this.dragging = null;
            return;
        }
        if (!this.dragging) {
            if (event.isFinal) return;
            this.slideAnimation = null;
            this.dragging = { base: this.slideX, total: 0 };
        }
        // Hammer reports the total; the simulator's spoofed pans only the movement since the last event.
        if (typeof event.deltaX === 'number' && isFinite(event.deltaX)) this.dragging.total = event.deltaX;
        else if (event.srcEvent && isFinite(event.srcEvent.movementX)) this.dragging.total += event.srcEvent.movementX;
        if (event.isFinal) {
            const total = this.dragging.total;
            this.dragging = null;
            const turn = total <= -TURN ? 1 : (total >= TURN ? -1 : 0);
            this.overviewPage = Math.max(0, Math.min(this.pageCount - 1, this.overviewPage + turn));
            this.settle(-this.overviewPage * PAGE);
            return;
        }
        const last = -(this.pageCount - 1) * PAGE;
        let x = this.dragging.base + this.dragging.total;
        if (x > 0) x *= STRETCH;
        else if (x < last) x = last + (x - last) * STRETCH;
        this.slideX = x;
        this.ui.slide(x);
    }

    todayShown() {
        return !!(this.ui && this.ui.view && this.profile && !this.setup && !this.cuffView && !this.pairingView &&
            !this.appleSync && this.appleCode === null);
    }

    settle(target) {
        const animation = this.slideAnimation = { velocity: 0, last: Date.now() };
        const step = () => {
            if (this.slideAnimation !== animation || this.leaving || !this.ui) return;
            const now = Date.now();
            const steps = Math.min(4, Math.max(1, Math.round((now - animation.last) / SPRING.frame)));
            animation.last = now;
            for (let i = 0; i < steps && this.slideAnimation === animation; i += 1) {
                animation.velocity = (animation.velocity + (target - this.slideX) * SPRING.stiffness) * SPRING.damping;
                this.slideX += animation.velocity;
                if (Math.abs(target - this.slideX) < SPRING.rest && Math.abs(animation.velocity) < SPRING.rest) {
                    this.slideX = target;
                    this.slideAnimation = null;
                }
            }
            if (this.slideAnimation === animation) animation.timer = setTimeout(step, SPRING.frame);
            this.ui.slide(this.slideX);
        };
        step();
    }

    stopSliding() {
        if (this.slideAnimation) clearTimeout(this.slideAnimation.timer);
        this.slideAnimation = null;
        this.dragging = null;
    }

    // A tapped card opens its reading: Jibo says it while his own emoji plays once (D11).
    openReading(slot) {
        if (this.leaving || this.reading || !this.ui) return;
        const line = this.ui.lineAt(slot);
        if (!line) return;
        this.stopSliding();
        this.stopSpeaking();
        const snapshot = this.receiver.snapshot;
        const data = present(snapshot, Date.now());
        const reading = this.reading = {
            line, opened: Date.now(), emoji: null, loader: null, timer: null,
            status: line.key === 'bloodPressure' ? 'From your blood pressure monitor' :
                ['From ' + (SOURCES[snapshot && snapshot.provider] || 'your phone'), data && data.time].filter(Boolean).join(' · ')
        };
        reading.cap = setTimeout(() => this.closeReading(reading), READING_MAX_MS);
        this.render();
        if (line.emoji) {
            const loader = loadEmoji(jibo, line.emoji, CACHE, (error, emoji) => {
                reading.loader = null;
                if (error) return;
                if (this.reading !== reading || !this.ui) { emoji.destroy(); return; }
                reading.emoji = emoji;
                if (this.ui.showEmoji(emoji.clip)) emoji.play();
            });
            if (this.reading === reading && !reading.emoji) reading.loader = loader;
        }
        this.say(line.spoken, () => {
            if (this.reading !== reading) return;
            const wait = Math.max(READING_AFTER_MS, reading.opened + READING_MIN_MS - Date.now());
            reading.timer = setTimeout(() => this.closeReading(reading), wait);
        });
    }

    closeReading(reading) {
        if (!reading || this.reading !== reading) return;
        this.reading = null;
        clearTimeout(reading.timer);
        clearTimeout(reading.cap);
        if (reading.loader) reading.loader.cancel();
        if (reading.emoji) reading.emoji.destroy();
        this.stopSpeaking();
        this.render();
    }

    nextProfile() {
        if (this.profiles.length) this.profileIndex = (this.profileIndex + 1) % this.profiles.length;
        this.render();
    }

    selectProfile() {
        const profile = this.profiles[this.profileIndex];
        if (!profile || this.leaving) return;
        this.profile = profile;
        this.receiver.select(profile.id);
        this.pressure = this.pressures.get(profile.id) || null;
        this.overviewPage = 0;
        this.setup = this.receiver.phone || this.receiver.snapshot ? null : 'choose';
        this.render();
    }

    showSetup(platform) {
        this.setup = platform || 'choose';
        this.render();
    }

    beginAppleSync() {
        if (!this.profile || this.leaving) return;
        this.appleSync = true;
        this.setup = null;
        this.pairing = this.receiver.beginAppleSync();
        this.render(this.pairing ? '' : 'Could not start Apple sync. Check Wi-Fi and retry.');
    }

    openAppleEntry() {
        this.appleCode = '';
        this.render();
    }

    addAppleDigit(digit) {
        if (this.appleCode !== null && this.appleCode.length < 6) this.appleCode += digit;
        this.render();
    }

    saveAppleCode() {
        if (!this.appleCode || !this.receiver.importSteps(Number(this.appleCode))) {
            return this.render('Enter a step count from 0 to 200,000.');
        }
        this.appleCode = null;
        this.setup = null;
        this.render('Apple Health steps added.');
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
        let request;
        try {
            request = this.cuffRequest = execFile('/usr/bin/python',
                [path.join(__dirname, 'read-cuff.py')].concat(args),
                { timeout: 80000, maxBuffer: 4096 }, (error, output) => {
                    if (this.cuffRequest !== request) return;
                    this.cuffRequest = null;
                    if (!this.leaving && this.cuffView) done(error ? 'unavailable' : output.trim());
                });
        } catch (_) {
            // BEam refuses to start programs without the run-programs permission.
            this.cuffRequest = null;
            this.cuffStatus = 'Jibo could not start the Bluetooth helper.';
        }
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
                    this.pressures.set(this.profile.id, reading);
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
        this.setup = null;
        this.pairingView = true;
        this.disconnectArmed = false;
        this.pairing = this.receiver.beginPairing();
        this.render(this.pairing ? '' : 'Direct sync unavailable. Check Wi-Fi and reopen this skill.');
    }

    back() {
        if (this.appleSync) {
            this.receiver.cancel();
            this.appleSync = false;
            this.pairing = null;
            this.setup = 'apple';
            this.render();
            return;
        }
        if (this.appleCode !== null) {
            this.appleCode = null;
            this.render();
            return;
        }
        if (this.setup) {
            this.setup = this.setup === 'choose' ? null : 'choose';
            this.render();
            return;
        }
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
        const pressure = pressureLine(this.pressure);
        if (!data && !pressure) return;
        this.say([data && data.speech, pressure && pressure.spoken].filter(Boolean).join(' '));
    }

    // done runs once Jibo has said the words, unless another speech or stopSpeaking() came first.
    say(words, done) {
        const speech = {};
        this.speaking = speech;
        const finish = () => {
            if (this.speaking !== speech) return;
            this.speaking = null;
            if (done) done();
        };
        try { Promise.resolve(jibo.tts.speak(words)).then(finish, finish); }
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
        this.panning(false);
        this.stopSliding();
        this.closeReading(this.reading);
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
                try { if (this.ui) this.ui.destroy(); } catch (_) {}
                this.view = null;
                this.ui = null;
            }
            closing.callbacks.splice(0).forEach(callback => callback(closing.error));
        });
    }

    destroy(done) { this.close(error => super.destroy(baseError => done(error || baseError))); }
}

module.exports = HealthOverview;
