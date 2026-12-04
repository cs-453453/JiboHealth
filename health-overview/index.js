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
// "Readings received" goes back to Today after this long.
const SYNCED_MS = 3000;
// How long read-cuff.py may wait for the monitor.
const CUFF_MS = 80000;
// The loader keeps textures and timelines only in a named cache; tokens unload them.
const CACHE = 'health-overview';
// Swipe down goes back one level; the first screen leaves the skill (D3).
const BACK = {
    reading: 'today', phone: 'today', iphone: 'phone', androidSetup: 'phone', iphoneSync: 'iphone',
    android: 'androidSetup', paired: 'today', disconnect: 'paired', steps: 'iphone', synced: 'today',
    cuffSearch: 'today', monitors: 'today', cuffReady: 'today', measuring: 'cuffReady', cuffResult: 'today'
};
const NO_SYNC = 'Jibo can’t reach the Wi-Fi network. Check Wi-Fi, then open Jibo Health again.';
const NOBODY = 'Add yourself in BEam People, then open Jibo Health again.';
const PEOPLE_FAILED = 'Jibo can’t read BEam People right now. Open Jibo Health again in a moment.';

function countdown(expiresAt) {
    const seconds = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
    return Math.floor(seconds / 60) + ':' + ('0' + seconds % 60).slice(-2);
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
        if (!this.receiver) this.receiver = new Receiver((message, linked) => this.received(message, linked));
        this.screen = 'loading';
        this.notice = '';
        this.profile = null;
        this.profiles = [];
        this.peopleError = '';
        this.pages = { today: 0, people: 0, monitors: 0 };
        this.pageCount = 1;
        this.slideX = 0;
        this.dragging = null;
        this.slideAnimation = null;
        this.reading = null;
        this.appleCode = '';
        this.stepsMessage = '';
        this.pairing = null;
        this.syncedAt = null;
        this.syncedTimer = null;
        this.problem = null;
        this.toldEmpty = false;
        this.pressures = this.pressures || new Map();
        this.syncOff = false;
        try { this.receiver.start(); }
        catch (_) { this.syncOff = true; }
        this.pressure = null;
        this.cuffDevices = [];
        this.cuffDevice = null;
        this.measuredAt = 0;
        this.ui = new HealthView();
        try { jibo.loader.addCache(CACHE); } catch (_) {}

        const views = jibo.face.views;
        const view = this.view = lifecycle.prepareView(views.createView('View', this.ui.config(views, {
            speak: () => this.speak(),
            reading: slot => this.openReading(slot),
            cuff: () => this.openCuff(),
            setup: () => this.openPhoneSetup(),
            press: id => this.press(id),
            tile: slot => this.tile(slot),
            key: key => this.key(key)
        })));
        loadProfiles(jibo).then(profiles => {
            if (this.view !== view || this.leaving) return;
            this.profiles = profiles;
            if (profiles.length === 1) this.selectProfile(0);
            else this.go(profiles.length ? 'people' : 'nobody');
        }, error => {
            if (this.view !== view || this.leaving) return;
            this.peopleError = error.message || 'unknown error';
            this.go('nobody');
        });
        view.addAction(views.ActionData.CALLBACK, { callback: () => this.back() }, true, false, views.GESTURE.SWIPE_DOWN);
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

    // The receiver's news: readings arrived, a phone linked, or a problem to show.
    received(message, linked) {
        if (!this.ui || this.leaving) return;
        const snapshot = this.receiver.snapshot;
        const at = snapshot && snapshot.syncedAt;
        if (at && at !== this.syncedAt) {
            this.syncedAt = at;
            this.pairing = null;
            if (['today', 'phone', 'iphone', 'iphoneSync', 'androidSetup', 'android', 'paired', 'steps'].indexOf(this.screen) >= 0) {
                this.go('synced');
            } else this.render();
            return;
        }
        if (linked && this.receiver.phone) {
            this.pairing = null;
            this.go('paired');
            return;
        }
        if (!this.receiver.server) {
            // The receiver stopped (it also forgot the person): keep their readings, drop live codes.
            this.syncOff = true;
            this.pairing = null;
            if (this.profile) this.receiver.select(this.profile.id);
            if (['iphoneSync', 'android'].indexOf(this.screen) >= 0) return this.openPhoneSetup();
        }
        this.notice = message || '';
        this.render();
    }

    tick() {
        if (this.pairing && this.pairing.expiresAt <= Date.now()) {
            this.receiver.cancel();
            this.pairing = null;
            this.notice = '';
            this.render();
        } else if (this.pairing) {
            this.render();
        } else if (this.receiver.snapshot && !present(this.receiver.snapshot, Date.now())) {
            this.receiver.snapshot = null;
            this.render();
        }
    }

    // Moves to another screen; what Jibo says there starts here, once.
    go(screen) {
        if (this.leaving || !this.ui) return;
        const from = this.screen;
        this.screen = screen;
        this.stopSliding();
        clearTimeout(this.syncedTimer);
        this.syncedTimer = null;
        if (from !== screen) {
            this.stopSpeaking();
            if (screen !== 'today') this.notice = '';
            if (screen === 'people' || screen === 'monitors') this.pages[screen] = 0;
        }
        this.render();
        if (from === screen) return;
        const name = this.profile ? this.profile.name : '';
        if (screen === 'nobody') this.say(this.peopleError ? PEOPLE_FAILED : NOBODY);
        else if (screen === 'phone') this.say('Which phone do you use?');
        else if (screen === 'cuffReady') this.say('Put on the cuff, then tap Measure.');
        else if (screen === 'cuffResult') this.speakPressure();
        else if (screen === 'problem' && this.problem.say) this.say(this.problem.text);
        else if (screen === 'today' && !this.toldEmpty && !present(this.receiver.snapshot, Date.now()) && !this.pressure) {
            // Nothing synced yet: Jibo says what to do, once per visit.
            this.toldEmpty = true;
            this.say(this.notice || 'Share your steps, heart rate and more from your phone.');
        }
        else if (screen === 'synced') {
            this.say('Got it' + (name ? ', ' + name : '') + '!');
            this.syncedTimer = setTimeout(() => this.go('today'), SYNCED_MS);
        }
    }

    back() {
        if (this.leaving) return;
        const screen = this.screen;
        if (screen === 'reading') return this.closeReading(this.reading);
        if (screen === 'today') return this.profiles.length > 1 ? this.go('people') : this.leave();
        if (screen === 'problem') return this.go(this.problem.back || 'today');
        if (screen === 'iphoneSync' || screen === 'android') {
            this.receiver.cancel();
            this.pairing = null;
        }
        if (screen === 'cuffSearch' || screen === 'measuring') this.stopCuff();
        if (BACK[screen]) return this.go(BACK[screen]);
        this.leave();
    }

    // Shows a problem: retry() beside Cancel when it can be tried again, else one OK.
    showProblem(problem) {
        this.problem = problem;
        this.go('problem');
    }

    render() {
        if (!this.ui || !this.ui.view || this.leaving) return;
        const ui = this.ui;
        const name = this.profile ? this.profile.name : '';
        this.pageCount = 1;
        switch (this.screen) {
        case 'loading': return ui.showLoading('Loading BEam People…');
        case 'nobody': return ui.showNobody(this.peopleError ? PEOPLE_FAILED : NOBODY, this.peopleError);
        case 'people':
            this.pageCount = ui.showPeople(this.profiles.map(person => ({ name: person.name, note: this.personNote(person) })),
                this.pages.people);
            break;
        case 'reading':
            ui.showReading(this.reading.line, this.reading.status);
            // The redraw took the emoji off the screen; it keeps playing where it was.
            if (this.reading.emoji) ui.showEmoji(this.reading.emoji.clip);
            return;
        case 'phone': return ui.showPhoneChoice(name);
        case 'iphone': return ui.showIphoneSetup(Receiver.matrixFor(SETUP_URL + '#apple'));
        case 'androidSetup': return ui.showAndroidSetup(Receiver.matrixFor(SETUP_URL + '#android'));
        case 'iphoneSync':
            return ui.showIphoneSync(this.pairing && this.pairing.matrix,
                this.notice || (this.pairing ? 'Code works for ' + countdown(this.pairing.expiresAt) : 'Code expired. Tap New code.'));
        case 'android':
            return ui.showAndroidPair(this.pairing && this.pairing.matrix,
                this.notice || (this.pairing ? 'Code works for ' + countdown(this.pairing.expiresAt) + ' · one use' : 'Code expired. Tap New code.'));
        case 'paired': return ui.showPaired(name, this.notice);
        case 'disconnect': return ui.showDisconnect(name);
        case 'steps': return ui.showSteps(this.appleCode, this.stepsMessage);
        case 'synced': return ui.showSynced(this.syncedFrom());
        case 'cuffSearch': return ui.showCuffSearch(this.cuffStatus);
        case 'monitors':
            this.pageCount = ui.showMonitors(this.cuffDevices, this.pages.monitors);
            break;
        case 'cuffReady': return ui.showCuffReady(this.cuffDevice);
        case 'measuring': return ui.showMeasuring(() => (Date.now() - this.measuredAt) / CUFF_MS);
        case 'cuffResult': return ui.showCuffResult(this.pressure, 'Just now · ' + this.cuffDevice.name);
        case 'problem': return ui.showError(this.problem.title, this.problem.text, this.problem.retry && this.problem.retryCaption);
        case 'today': this.renderToday(); break;
        default: break;
        }
        this.keepSlide();
    }

    renderToday() {
        const { phone, snapshot } = this.receiver;
        const data = present(snapshot, Date.now());
        this.pageCount = this.ui.showOverview(data, (snapshot && snapshot.provider) || (phone && phone.provider),
            this.notice || (!data && phone ? 'Open Jibo Health on your phone and tap Sync now.' : ''),
            pressureLine(this.pressure), this.profile.name, this.pages.today);
    }

    // After a redraw: the paged row stays where the drag or spring has it.
    keepSlide() {
        const key = this.pageKey();
        if (!key) return;
        this.pages[key] = Math.max(0, Math.min(this.pages[key], this.pageCount - 1));
        if (this.dragging || this.slideAnimation) this.ui.slide(this.slideX);
        else this.slideX = -this.pages[key] * this.ui.paged.width;
    }

    pageKey() {
        return this.ui && this.ui.paged && this.pages.hasOwnProperty(this.screen) ? this.screen : null;
    }

    personNote(person) {
        const saved = this.receiver.profiles.get(person.id);
        const provider = saved && ((saved.phone && saved.phone.provider) || (saved.snapshot && saved.snapshot.provider));
        if (provider === 'health-connect') return 'Android';
        return SOURCES[provider] || 'Not set up';
    }

    syncedFrom() {
        const snapshot = this.receiver.snapshot;
        const data = present(snapshot, Date.now());
        return ['From ' + (SOURCES[snapshot && snapshot.provider] || 'your phone'), data && data.time].filter(Boolean).join(' · ');
    }

    // Swipe paging on Today, people and monitors, with the horizontal pan the SDK's List uses.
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
        const key = this.pageKey();
        if (this.leaving || !key || this.pageCount < 2) {
            this.dragging = null;
            return;
        }
        const width = this.ui.paged.width;
        if (!this.dragging) {
            if (event.isFinal) return;
            this.slideAnimation = null;
            this.dragging = { base: this.slideX, total: 0, key };
        }
        // Hammer reports the total; the simulator's spoofed pans only the movement since the last event.
        if (typeof event.deltaX === 'number' && isFinite(event.deltaX)) this.dragging.total = event.deltaX;
        else if (event.srcEvent && isFinite(event.srcEvent.movementX)) this.dragging.total += event.srcEvent.movementX;
        if (event.isFinal) {
            const total = this.dragging.total;
            this.dragging = null;
            const turn = total <= -TURN ? 1 : (total >= TURN ? -1 : 0);
            this.pages[key] = Math.max(0, Math.min(this.pageCount - 1, this.pages[key] + turn));
            this.settle(-this.pages[key] * width);
            return;
        }
        const last = -(this.pageCount - 1) * width;
        let x = this.dragging.base + this.dragging.total;
        if (x > 0) x *= STRETCH;
        else if (x < last) x = last + (x - last) * STRETCH;
        this.slideX = x;
        this.ui.slide(x);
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
        if (this.leaving || this.reading || !this.ui || this.screen !== 'today' || this.dragging || this.slideAnimation) return;
        const line = this.ui.lineAt(slot);
        if (!line) return;
        const reading = this.reading = {
            line, opened: Date.now(), emoji: null, loader: null, timer: null,
            status: line.key === 'bloodPressure' ? 'From your blood pressure monitor' : this.syncedFrom()
        };
        reading.cap = setTimeout(() => this.closeReading(reading), READING_MAX_MS);
        this.go('reading');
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
        if (this.screen === 'reading') this.go('today');
    }

    // The shared round buttons: what each does depends on the screen (ui.js places them).
    press(id) {
        if (this.leaving) return;
        const screen = this.screen;
        if (id === 'ok') {
            if (screen === 'disconnect') this.disconnect();
            else this.go('today');
        } else if (id === 'cancel') {
            this.back();
        } else if (id === 'retry') {
            if (screen === 'iphone' || screen === 'iphoneSync') this.beginAppleSync();
            else if (screen === 'android') this.beginPairing();
            else if (screen === 'cuffResult') this.measure();
            else if (screen === 'problem' && this.problem.retry) this.problem.retry();
        } else if (id === 'phone' && screen === 'androidSetup') {
            this.beginPairing();
        } else if (id === 'readAloud' && screen === 'cuffResult') {
            this.speakPressure();
        } else if (id === 'unlink' && screen === 'paired') {
            this.go('disconnect');
        } else if (id === 'keypad' && screen === 'iphone') {
            this.appleCode = '';
            this.stepsMessage = '';
            this.go('steps');
        } else if (id === 'heart' && screen === 'cuffReady') {
            this.measure();
        }
    }

    tile(slot) {
        if (this.leaving || this.dragging || this.slideAnimation) return;
        if (this.screen === 'people') this.selectProfile(slot);
        else if (this.screen === 'phone') this.go(slot === 0 ? 'iphone' : 'androidSetup');
        else if (this.screen === 'monitors') this.useCuff(this.cuffDevices[slot]);
    }

    key(key) {
        if (this.screen !== 'steps') return;
        if (key === 'save') return this.saveSteps();
        if (key === 'erase') this.appleCode = this.appleCode.slice(0, -1);
        else if (this.appleCode.length < 6) this.appleCode = (this.appleCode + key).replace(/^0+(?=\d)/, '');
        this.stepsMessage = '';
        this.render();
    }

    selectProfile(index) {
        const profile = this.profiles[index];
        if (!profile || this.leaving) return;
        this.profile = profile;
        this.receiver.select(profile.id);
        this.pressure = this.pressures.get(profile.id) || null;
        this.pages.today = 0;
        const snapshot = this.receiver.snapshot;
        this.syncedAt = snapshot ? snapshot.syncedAt : null;
        this.go('today');
    }

    openPhoneSetup() {
        if (this.leaving || !this.profile) return;
        if (this.syncOff || !this.receiver.server) {
            this.showProblem({ title: 'Phone sync is off', text: NO_SYNC, say: true });
            return;
        }
        this.go(this.receiver.phone ? 'paired' : 'phone');
    }

    beginAppleSync() {
        if (!this.profile || this.leaving) return;
        this.pairing = this.receiver.beginAppleSync();
        this.notice = '';
        if (!this.pairing) return this.showProblem({ title: 'Phone sync is off', text: NO_SYNC, say: true, back: 'iphone' });
        this.go('iphoneSync');
    }

    beginPairing() {
        if (this.leaving) return;
        this.pairing = this.receiver.beginPairing();
        this.notice = '';
        if (!this.pairing) return this.showProblem({ title: 'Phone sync is off', text: NO_SYNC, say: true, back: 'androidSetup' });
        this.go('android');
    }

    disconnect() {
        if (this.leaving) return;
        if (this.receiver.phone) this.receiver.disconnect();
        this.syncedAt = null;
        this.notice = 'Phone disconnected.';
        this.go('today');
    }

    saveSteps() {
        if (!this.appleCode || !this.receiver.importSteps(Number(this.appleCode))) {
            this.stepsMessage = 'Enter a step count from 0 to 200,000.';
            this.render();
            return;
        }
        this.syncedAt = this.receiver.snapshot.syncedAt;
        this.go('synced');
    }

    openCuff() {
        if (this.leaving || !this.profile) return;
        if (this.cuffDevice && this.cuffDevice.handles) this.go('cuffReady');
        else this.scanCuffs();
    }

    // Runs read-cuff.py; done(output) only while that request is still the current one.
    cuffCommand(args, done) {
        if (this.leaving || this.cuffRequest) return;
        let request;
        try {
            request = this.cuffRequest = execFile('/usr/bin/python',
                [path.join(__dirname, 'read-cuff.py')].concat(args),
                { timeout: CUFF_MS, maxBuffer: 4096 }, (error, output) => {
                    if (this.cuffRequest !== request) return;
                    this.cuffRequest = null;
                    if (!this.leaving) done(error ? 'unavailable' : output.trim());
                });
        } catch (_) {
            // BEam refuses to start programs without the run-programs permission.
            this.cuffRequest = null;
            done('unavailable');
        }
    }

    stopCuff() {
        if (this.cuffRequest) this.cuffRequest.kill('SIGINT');
        this.cuffRequest = null;
    }

    scanCuffs() {
        this.cuffStatus = 'Put your Omron monitor in pairing mode';
        this.go('cuffSearch');
        this.cuffCommand(['scan'], output => {
            let devices;
            try { devices = JSON.parse(output); } catch (_) {}
            this.cuffDevices = Array.isArray(devices) ? devices.filter(device => device &&
                typeof device.name === 'string' && /^[A-F0-9]{12}$/.test(device.address)).slice(0, 9) : [];
            if (!Array.isArray(devices)) {
                this.bluetoothUnavailable();
            } else if (!this.cuffDevices.length) {
                this.showProblem({ title: 'No monitor found', text: 'Put your Omron monitor in pairing mode and keep it close to Jibo.',
                    retry: () => this.scanCuffs(), retryCaption: 'Try again' });
            } else this.go('monitors');
        });
    }

    useCuff(device) {
        if (!device || this.cuffRequest) return;
        if (device.handles) {
            this.cuffDevice = device;
            this.go('cuffReady');
            return;
        }
        this.cuffStatus = 'Pairing with ' + device.name + '…';
        this.go('cuffSearch');
        this.cuffCommand(['pair', device.address], output => {
            let result;
            try { result = JSON.parse(output); } catch (_) {}
            if (result && Number.isInteger(result.measurement) && Number.isInteger(result.cccd)) {
                device.handles = result;
                this.cuffDevice = device;
                this.go('cuffReady');
                return;
            }
            if (output === 'unavailable' || result === 'unavailable') return this.bluetoothUnavailable();
            this.showProblem({
                title: 'Pairing failed',
                text: result === 'unpaired' ? 'Put the monitor in pairing mode and try again.' :
                    'This monitor has no standard blood pressure service.',
                retry: () => this.useCuff(device), retryCaption: 'Try again'
            });
        });
    }

    bluetoothUnavailable() {
        this.showProblem({ title: 'Bluetooth unavailable', text: 'Jibo’s Bluetooth can’t reach the monitor right now.' });
    }

    measure() {
        const device = this.cuffDevice;
        if (!device || !device.handles || this.cuffRequest) return;
        this.measuredAt = Date.now();
        this.go('measuring');
        this.cuffCommand(['read', device.address, String(device.handles.measurement), String(device.handles.cccd)], output => {
            if (output === 'unavailable') return this.bluetoothUnavailable();
            const reading = parseMeasurement(output);
            if (reading) {
                this.pressure = reading;
                this.pressures.set(this.profile.id, reading);
                this.go('cuffResult');
                return;
            }
            this.showProblem({ title: 'No reading received', text: 'Wake the monitor, keep it close to Jibo and try again.',
                retry: () => this.measure(), retryCaption: 'Try again' });
        });
    }

    speak() {
        if (this.leaving || this.speaking) return;
        const data = present(this.receiver.snapshot, Date.now());
        const pressure = pressureLine(this.pressure);
        if (!data && !pressure) return;
        this.say([data && data.speech, pressure && pressure.spoken].filter(Boolean).join(' '));
    }

    speakPressure() {
        const line = pressureLine(this.pressure);
        if (!line) return;
        this.stopSpeaking();
        this.say(line.spoken);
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
        // Speech is ESML: a name with & < or > must not break it.
        const text = words.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        try { Promise.resolve(jibo.tts.speak(text)).then(finish, finish); }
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
        clearTimeout(this.syncedTimer);
        this.syncedTimer = null;
        this.panning(false);
        this.stopSliding();
        this.closeReading(this.reading);
        this.stopCuff();
        this.pressure = null;
        this.pairing = null;
        if (this.receiver) this.receiver.stop();
        this.stopSpeaking();
        // The rings run on PIXI's shared ticker; they must stop even if closing the view fails.
        if (this.ui && this.ui.art) this.ui.art.stopRings();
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
