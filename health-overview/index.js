'use strict';

const jibo = require('jibo');
const BeSkill = require('@be/be-framework').BeSkill;
const lifecycle = require('./touch-lifecycle');
const fetchOverview = require('./client');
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
        const views = jibo.face.views;
        const components = [];
        function label(id, text, x, y, size, color) {
            components.push({
                type: 'Label', id: id, text: text,
                position: { x: x, y: y }, targetAnchor: { x: 0.5, y: 0.5 },
                style: { fontFamily: 'Proxima Nova Soft', fontSize: size, fill: color }
            });
        }
        function button(id, icon, x, text, callback) {
            components.push({
                type: 'ActionButton', id: id,
                iconSrc: 'core://resources/actionIcons/' + icon + '.png',
                colors: [0x186A64, 0x114642],
                position: { x: x - 64, y: 490 }, transform: { scaleX: 0.5, scaleY: 0.5 },
                action: { type: views.ActionData.CALLBACK, data: { callback: callback } }
            });
            label(id + 'Caption', text, x, 653, 29, '#FFFFFF');
        }
        label('title', 'Health Overview', 640, 115, 54, '#FFFFFF');
        label('source', 'APPLE HEALTH', 640, 177, 26, '#5CE0B5');
        label('stepsTitle', 'Steps today', 395, 267, 36, '#D5DFDE');
        label('heartTitle', 'Resting heart rate', 885, 267, 36, '#D5DFDE');
        label('stepsValue', '—', 395, 347, 82, '#FFFFFF');
        label('heartValue', '—', 885, 347, 82, '#FFFFFF');
        label('heartUnit', 'BPM · LATEST TODAY', 885, 409, 22, '#D5DFDE');
        label('status', 'Loading Apple Health…', 640, 464, 30, '#D5DFDE');
        button('refresh', 'restart', 350, 'Refresh', () => this.refresh());
        button('speak', 'play', 640, 'Read aloud', () => this.speak());
        button('done', 'stop', 930, 'Done', () => this.leave());

        const view = this.view = lifecycle.prepareView(views.createView('View', {
            viewConfig: { type: 'View', id: 'health-overview', category: 'gui', ignoreSwipeDown: true, transitionStageOnly: true },
            componentConfigs: components
        }));
        view.addAction(views.ActionData.CALLBACK, { callback: () => this.leave() }, true, false, views.GESTURE.SWIPE_DOWN);
        views.changeView({
            addView: view, transitionOpen: views.TRANSITION.IN, transitionClose: views.TRANSITION.OUT
        }, () => {
            if (this.view !== view || this.leaving) return;
            this.refresh();
            this.expiryCheck = setInterval(() => {
                if (this.snapshot && !present(this.snapshot, Date.now())) {
                    this.update(null, 'Run the Apple Health shortcut to sync.');
                }
            }, 15000);
        }, () => {
            if (this.view === view && !this.leaving) this.leave();
        }, () => {
            if (this.view !== view || this.leaving) return;
            const background = new global.PIXI.Graphics();
            background.beginFill(0x071715);
            background.drawRect(0, 0, 1280, 720);
            background.endFill();
            view.stage.addChildAt(background, 0);
        });
    }

    update(snapshot, message) {
        this.snapshot = snapshot;
        const data = present(snapshot, Date.now());
        this.view.getComponentById('stepsValue').text = data && data.lines[0] ? data.lines[0].display : '—';
        this.view.getComponentById('heartValue').text = data && data.lines[1] ? data.lines[1].display : '—';
        this.view.getComponentById('status').text = data ? 'Synced at ' + data.time : message;
    }

    refresh() {
        if (this.leaving || this.cancelFetch) return;
        this.update(null, 'Loading Apple Health…');
        let config;
        try {
            const fs = require('fs');
            const path = require('path');
            config = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
            this.cancelFetch = fetchOverview(config, (error, snapshot) => {
                this.cancelFetch = null;
                if (this.leaving) return;
                this.update(error ? null : snapshot,
                    error ? 'Can’t reach the health bridge. Check setup.' : 'Run the Apple Health shortcut to sync.');
            });
        } catch (_) {
            this.update(null, 'Set up the Apple Health bridge first.');
        }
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
        clearInterval(this.expiryCheck);
        if (this.cancelFetch) this.cancelFetch();
        this.cancelFetch = null;
        this.snapshot = null;
        if (this.speaking) {
            this.speaking = null;
            try { Promise.resolve(jibo.tts.stop()).catch(() => {}); } catch (_) {}
        }
        lifecycle.closeView(jibo.face.views, jibo.face.tween, this.view, require('timers'), 'health-overview', error => {
            closing.finished = true;
            closing.error = error || null;
            if (!error) this.view = null;
            closing.callbacks.splice(0).forEach(callback => callback(closing.error));
        });
    }

    destroy(done) { this.close(error => super.destroy(baseError => done(error || baseError))); }
}

module.exports = HealthOverview;
