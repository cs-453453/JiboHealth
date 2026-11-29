'use strict';

const { SOURCES } = require('./overview');

class HealthView {
    config(views, actions) {
        this.overview = [];
        this.setup = [];
        this.bluetooth = [];
        this.profiles = [];
        this.firstRun = [];
        this.appleEntry = [];
        const components = [];
        const label = (mode, id, text, x, y, size, color) => {
            mode.push(id);
            components.push({
                type: 'Label', id, text,
                position: { x, y }, targetAnchor: { x: 0.5, y: 0.5 },
                style: { fontFamily: 'Proxima Nova Soft', fontSize: size, fill: color || '#FFFFFF' }
            });
        };
        const button = (mode, id, icon, x, text, action, y = 490, scale = 0.5) => {
            mode.push(id);
            components.push({
                type: 'ActionButton', id,
                iconSrc: 'core://resources/actionIcons/' + icon + '.png',
                colors: [0x186A64, 0x114642],
                position: { x: x - 128 * scale, y },
                transform: { scaleX: scale, scaleY: scale },
                action: { type: views.ActionData.CALLBACK, data: { callback: action } }
            });
            label(mode, id + 'Caption', text, x, y + 326 * scale, 28);
        };
        label([], 'title', 'Health Overview', 640, 103, 54);
        label(this.overview, 'source', '', 640, 172, 27, '#82E7BF');
        label(this.overview, 'stepsTitle', 'Steps today', 385, 258, 36, '#D5DFDE');
        label(this.overview, 'heartTitle', 'Resting heart rate', 895, 258, 36, '#D5DFDE');
        label(this.overview, 'stepsValue', '—', 385, 337, 82);
        label(this.overview, 'heartValue', '—', 895, 337, 82);
        label(this.overview, 'stepsUnit', '', 385, 403, 22, '#D5DFDE');
        label(this.overview, 'heartUnit', '', 895, 403, 22, '#D5DFDE');
        label(this.overview, 'status', '', 640, 458, 30, '#D5DFDE');
        label(this.overview, 'pressure', '', 640, 500, 28, '#82E7BF');
        button(this.overview, 'cuff', 'restart', 190, 'Bluetooth cuff', actions.cuff);
        button(this.overview, 'speak', 'play', 415, 'Read aloud', actions.speak);
        button(this.overview, 'pair', 'restart', 640, 'Phone setup', actions.setup);
        button(this.overview, 'more', 'restart', 865, 'More', actions.more);
        button(this.overview, 'done', 'stop', 1090, 'Done', actions.done);

        label(this.setup, 'pairStatus', '', 640, 471, 30, '#D5DFDE');
        button(this.setup, 'newCode', 'restart', 345, 'New code', actions.pair);
        button(this.setup, 'newAppleCode', 'restart', 345, 'New code', actions.appleSync);
        button(this.setup, 'back', 'stop', 640, 'Back', actions.back);
        button(this.setup, 'disconnect', 'stop', 935, 'Disconnect', actions.disconnect);

        label(this.bluetooth, 'cuffDevice', '', 640, 265, 40, '#82E7BF');
        label(this.bluetooth, 'cuffStatus', '', 640, 395, 28, '#D5DFDE');
        button(this.bluetooth, 'cuffScan', 'restart', 235, 'Scan', actions.cuffScan);
        button(this.bluetooth, 'cuffNext', 'restart', 505, 'Next', actions.cuffNext);
        button(this.bluetooth, 'cuffUse', 'play', 775, 'Pair cuff', actions.cuffUse);
        button(this.bluetooth, 'cuffBack', 'stop', 1045, 'Back', actions.back);

        label(this.profiles, 'profileName', '', 640, 280, 50, '#82E7BF');
        label(this.profiles, 'profileStatus', '', 640, 395, 28, '#D5DFDE');
        button(this.profiles, 'profileNext', 'restart', 345, 'Next', actions.profileNext);
        button(this.profiles, 'profileUse', 'play', 640, 'Select', actions.profileUse);
        button(this.profiles, 'profileDone', 'stop', 935, 'Done', actions.done);

        label(this.firstRun, 'setupStatus', '', 640, 471, 28, '#D5DFDE');
        button(this.firstRun, 'setupAndroid', 'play', 345, 'Android', actions.androidSetup);
        button(this.firstRun, 'setupApple', 'play', 640, 'iPhone', actions.appleSetup);
        button(this.firstRun, 'setupBack', 'stop', 935, 'Back', actions.back);
        button(this.firstRun, 'setupPair', 'play', 345, 'Pair Android', actions.pair);
        button(this.firstRun, 'setupAppleSync', 'play', 345, 'Sync iPhone', actions.appleSync);
        button(this.firstRun, 'setupAppleEntry', 'play', 640, 'Enter steps', actions.appleEntry);

        label(this.appleEntry, 'appleValue', '', 640, 190, 50, '#82E7BF');
        label(this.appleEntry, 'appleStatus', '', 640, 245, 27, '#D5DFDE');
        for (let digit = 0; digit < 10; digit += 1) {
            button(this.appleEntry, 'digit' + digit, 'play', 360 + (digit % 5) * 140,
                String(digit), () => actions.appleDigit(String(digit)), 275 + Math.floor(digit / 5) * 108, 0.31);
        }
        button(this.appleEntry, 'appleErase', 'restart', 345, 'Erase digit', actions.appleErase, 500, 0.4);
        button(this.appleEntry, 'appleSave', 'play', 640, 'Save steps', actions.appleSave, 500, 0.4);
        button(this.appleEntry, 'appleBack', 'stop', 935, 'Back', actions.back, 500, 0.4);

        return {
            viewConfig: { type: 'View', id: 'health-overview', category: 'gui', ignoreSwipeDown: true, transitionStageOnly: true },
            componentConfigs: components
        };
    }

    decorate(view, PIXI) {
        this.view = view;
        const background = new PIXI.Graphics();
        background.beginFill(0x071715);
        background.drawRect(0, 0, 1280, 720);
        background.endFill();
        view.stage.addChildAt(background, 0);
        this.qr = new PIXI.Graphics();
        view.stage.addChildAt(this.qr, 1);
    }

    text(id, value) {
        const label = this.view.getComponentById(id);
        if (label.text !== value) label.text = value;
    }

    visible(ids, value) {
        ids.forEach(id => {
            const component = this.view.getComponentById(id);
            component.display.visible = value;
            if (component.lockInput) component.lockInput(!value);
        });
    }

    showMode(mode, title) {
        [this.overview, this.setup, this.bluetooth, this.profiles, this.firstRun, this.appleEntry]
            .forEach(group => this.visible(group, group === mode));
        this.qr.clear();
        this.text('title', title);
    }

    showProfiles(profile, count, index, message) {
        this.showMode(this.profiles, 'Who is using Jibo Health?');
        this.text('profileName', profile ? profile.name + ' (' + (index + 1) + '/' + count + ')' : '');
        this.text('profileStatus', message);
        this.visible(['profileNext', 'profileNextCaption'], count > 1);
        this.visible(['profileUse', 'profileUseCaption'], !!profile);
    }

    showSetup(platform, matrix) {
        this.showMode(this.firstRun, 'Phone setup');
        const choose = platform === 'choose';
        this.visible(['setupAndroid', 'setupAndroidCaption', 'setupApple', 'setupAppleCaption'], choose);
        this.visible(['setupPair', 'setupPairCaption'], platform === 'android');
        this.visible(['setupAppleEntry', 'setupAppleEntryCaption', 'setupAppleSync', 'setupAppleSyncCaption'], platform === 'apple');
        this.text('setupStatus', choose ? 'Choose your phone, or go back to use the cuff.' :
            'Scan for the download and setup instructions.');
        this.drawQR(matrix);
    }

    showAppleEntry(code, message) {
        this.showMode(this.appleEntry, 'Apple Health');
        this.text('appleValue', code || '—');
        this.text('appleStatus', message || 'Enter the steps shown by the shortcut.');
    }

    showOverview(data, provider, message, pressure, profile, page) {
        this.showMode(this.overview, 'Health Overview');
        this.text('source', [profile, SOURCES[provider]].filter(Boolean).join(' · '));
        const count = data ? Math.ceil(data.lines.length / 2) : 1;
        const index = page % count;
        ['steps', 'heart'].forEach((slot, offset) => {
            const line = data && data.lines[index * 2 + offset];
            this.text(slot + 'Title', line ? line.title : '');
            this.text(slot + 'Value', line ? line.display : '');
            this.text(slot + 'Unit', line ? line.unit : '');
        });
        this.visible(['more', 'moreCaption'], count > 1);
        this.text('moreCaption', 'More ' + (index + 1) + '/' + count);
        this.text('status', message || (data ? 'Synced at ' + data.time : 'Pair a phone to share your overview.'));
        this.text('pressure', pressure ? 'Blood pressure · ' + pressure.systolic + '/' + pressure.diastolic + ' mmHg' : '');
        const speak = this.view.getComponentById('speak');
        if (speak.lockInput) speak.lockInput(!data && !pressure);
    }

    showCuff(device, message, count, index, busy, paired) {
        this.showMode(this.bluetooth, 'Bluetooth cuff');
        this.visible(['cuffNext', 'cuffNextCaption'], !busy && count > 1);
        this.visible(['cuffUse', 'cuffUseCaption'], !busy && !!device);
        this.visible(['cuffScan', 'cuffScanCaption'], !busy);
        this.text('cuffDevice', device ? device.name + ' · ' + device.address.slice(-4) +
            (count > 1 ? ' (' + (index + 1) + '/' + count + ')' : '') : '');
        this.text('cuffStatus', message);
        this.text('cuffUseCaption', paired ? 'Read cuff' : 'Pair cuff');
    }

    showPairing(matrix, message, connected, apple) {
        this.showMode(this.setup, apple ? 'Sync Apple Health' : 'Pair a phone');
        this.visible(['newCode', 'newCodeCaption'], !apple);
        this.visible(['newAppleCode', 'newAppleCodeCaption'], !!apple);
        this.visible(['disconnect', 'disconnectCaption'], connected);
        this.text('pairStatus', message);
        this.drawQR(matrix);
    }

    drawQR(matrix) {
        if (!matrix) return;

        const moduleSize = Math.floor(326 / (matrix.length + 8));
        const size = moduleSize * (matrix.length + 8);
        const x = Math.floor((1280 - size) / 2);
        const y = 133 + Math.floor((324 - size) / 2);
        this.qr.beginFill(0xFFFFFF);
        this.qr.drawRect(x, y, size, size);
        this.qr.endFill();
        this.qr.beginFill(0x000000);
        matrix.forEach((row, iy) => {
            for (let ix = 0; ix < row.length; ix += 1) {
                if (row[ix] === '1') {
                    this.qr.drawRect(x + moduleSize * (ix + 4), y + moduleSize * (iy + 4), moduleSize, moduleSize);
                }
            }
        });
        this.qr.endFill();
    }
}

module.exports = HealthView;
