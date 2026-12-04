'use strict';

const path = require('path');
const { SOURCES, pages } = require('./overview');
const TodayScreen = require('./today');

const ICONS = 'core://resources/actionIcons/';
const ART = path.join(__dirname, 'art');
// Stock ActionButton gradients [base, shade].
const COLORS = { cyan: [0x25F2FB, 0x107799], pink: [0xE81853, 0x850F40], blue: [0x3765AB, 0x1A2563], teal: [0x186A64, 0x114642] };
const MUTED = '#BBC6CA';
// Enough card slots for every metric plus blood pressure.
const CARD_SLOTS = 9;
// Characters per 50 px line of the empty state (the mockup's longest line has 37).
const EMPTY_LINE = 40;
const GLYPHS = ['running', 'heartRed', 'lightningBolt', 'moon', 'bicycle', 'barbell', 'ocean', 'scale', 'heartRed2'];

// Splits text at a space into at most two lines of about `width` characters.
function wrap(text, width) {
    if (text.length <= width) return [text];
    const middle = Math.ceil(text.length / 2);
    let cut = text.lastIndexOf(' ', middle);
    const after = text.indexOf(' ', middle);
    if (cut < 0 || (after >= 0 && after - middle < middle - cut)) cut = after;
    return cut < 0 ? [text] : [text.slice(0, cut), text.slice(cut + 1)];
}

class HealthView {
    config(views, actions) {
        this.overview = [];
        this.empty = [];
        this.setup = [];
        this.bluetooth = [];
        this.profiles = [];
        this.firstRun = [];
        this.appleEntry = [];
        const components = [];
        const label = (mode, id, text, x, y, size, color, font) => {
            mode.push(id);
            components.push({
                type: 'Label', id, text,
                position: { x, y }, targetAnchor: { x: 0.5, y: 0.5 },
                style: font === 'bold' ? { fontFamily: 'Proxima Nova Soft', fontWeight: 'bold', fontSize: size, fill: color || '#FFFFFF' } :
                    { fontFamily: font === 'light' ? 'Proxima Nova Light' : 'Proxima Nova Soft', fontSize: size, fill: color || '#FFFFFF' }
            });
        };
        // style: { colors, caption: font size, captionY } for the classic buttons.
        const button = (mode, id, icon, x, text, action, y = 490, scale = 0.5, style = {}) => {
            const captionSize = style.caption || 28;
            mode.push(id);
            components.push({
                type: 'ActionButton', id,
                iconSrc: icon.indexOf('/') < 0 ? ICONS + icon + '.png' : icon,
                colors: style.colors || COLORS.teal,
                position: { x: x - 128 * scale, y },
                transform: { scaleX: scale, scaleY: scale },
                action: { type: views.ActionData.CALLBACK, data: { callback: action } }
            });
            label(mode, id + 'Caption', text, x, style.captionY || y + 326 * scale, captionSize, null,
                style.caption ? 'light' : null);
        };
        label([], 'title', 'Health Overview', 640, 88, 80, null, 'bold');
        label([], 'status', ' ', 640, 158, 36, MUTED, 'light');

        // Today (D7): metric cards drawn by TodayScreen into these slots, so the SDK delivers taps.
        this.cardIds = [];
        for (let slot = 0; slot < CARD_SLOTS; slot += 1) {
            const id = 'card' + slot;
            this.cardIds.push(id);
            components.push({
                type: 'Clip', id, interactable: true,
                position: { x: 0, y: 0 }, hitArea: { x: 0, y: 0, width: 510, height: 180 },
                action: { type: views.ActionData.CALLBACK, data: { callback: () => actions.reading(slot) } }
            });
        }
        // The last page's actions; they slide with the cards.
        const small = 140 / 256;
        button(this.overview, 'speak', 'audio', 400, 'Read all', actions.speak, 400, small, { colors: COLORS.cyan, caption: 36 });
        button(this.overview, 'cuff', path.join(ART, 'cuff.png'), 640, 'Blood pressure', actions.cuff, 400, small, { colors: COLORS.pink, caption: 36 });
        button(this.overview, 'pair', path.join(ART, 'phone.png'), 880, 'Phone setup', actions.setup, 400, small, { colors: COLORS.blue, caption: 36 });
        label(this.overview, 'hint', ' ', 640, 640, 30, MUTED, 'light');

        // No readings yet: one line on what to do, phone setup, and the cuff stays reachable.
        label(this.empty, 'emptyLine1', ' ', 640, 238, 50, null, 'light');
        label(this.empty, 'emptyLine2', ' ', 640, 302, 50, null, 'light');
        const large = 264 / 256;
        button(this.empty, 'emptyCuff', path.join(ART, 'cuff.png'), 370, 'Blood pressure', actions.cuff, 336, large, { colors: COLORS.pink, caption: 45, captionY: 640 });
        button(this.empty, 'emptyPair', path.join(ART, 'phone.png'), 910, 'Phone setup', actions.setup, 336, large, { colors: COLORS.blue, caption: 45, captionY: 640 });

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

    decorate(view, PIXI, jibo, cache) {
        this.view = view;
        const background = new PIXI.Graphics();
        background.beginFill(0x000000);
        background.drawRect(0, 0, 1280, 720);
        background.endFill();
        view.stage.addChildAt(background, 0);
        this.qr = new PIXI.Graphics();
        view.stage.addChildAt(this.qr, 1);
        this.today = new TodayScreen(PIXI, view.stage, this.cardIds.map(id => view.getComponentById(id)));
        // The last page's buttons and captions slide with the cards; each keeps its own place.
        this.today.movers = this.overview.map(id => {
            const display = view.getComponentById(id).display;
            return { display, home: display.x };
        });
        GLYPHS.forEach(name => this.today.loadGlyph(jibo, name, cache));
    }

    text(id, value) {
        const label = this.view.getComponentById(id);
        // An empty Label text breaks the SDK's text measuring; a space keeps it blank.
        value = value || ' ';
        if (label.text !== value) label.text = value;
    }

    visible(ids, value) {
        ids.forEach(id => {
            const component = this.view.getComponentById(id);
            component.display.visible = value;
            if (component.lockInput) component.lockInput(!value);
        });
    }

    showMode(mode, title, status) {
        [this.overview, this.empty, this.setup, this.bluetooth, this.profiles, this.firstRun, this.appleEntry]
            .forEach(group => this.visible(group, group === mode));
        if (this.today && mode !== this.overview) this.today.hideToday();
        if (this.today && mode !== 'reading') this.today.hideReading();
        this.visible(['title', 'status'], mode !== 'reading');
        this.qr.clear();
        this.text('title', title);
        this.text('status', status);
    }

    // Today: cards four to a page with the actions on the last page (D7), or the empty state.
    showOverview(data, provider, message, pressure, profile, page) {
        const lines = (data ? data.lines : []).concat(pressure ? [pressure] : []);
        const status = [profile, data && SOURCES[provider], data ? 'synced ' + data.time : 'no readings yet today']
            .filter(Boolean).join(' · ');
        if (!lines.length) {
            this.showMode(this.empty, 'Today', status);
            const lines = message ? wrap(message, EMPTY_LINE) : ['Share your steps, heart rate and more', 'from your phone.'];
            this.text('emptyLine1', lines[0]);
            this.text('emptyLine2', lines.slice(1).join(' '));
            return 0;
        }
        this.showMode(this.overview, 'Today', status);
        this.text('hint', message);
        const all = pages(lines);
        this.today.showToday(all, page);
        const speak = this.view.getComponentById('speak');
        if (speak.lockInput) speak.lockInput(!data && !pressure);
        return all.length;
    }

    // The overview's row offset while dragging or settling (0 = first page).
    slide(x) {
        if (this.today) this.today.place(x);
    }

    lineAt(slot) {
        return this.today ? this.today.lineAt(slot) : null;
    }

    showReading(line, status) {
        this.showMode('reading', ' ', ' ');
        this.today.showReading(line, status);
    }

    showEmoji(clip) {
        return !!this.today && this.today.showEmoji(clip);
    }

    destroy() {
        if (this.today) this.today.destroy();
        this.today = null;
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
