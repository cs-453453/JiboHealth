'use strict';

const path = require('path');
const { SOURCES, pages } = require('./overview');
const TodayScreen = require('./today');
const ScreenArt = require('./screen-art');

const ICONS = 'core://resources/actionIcons/';
const ART = path.join(__dirname, 'art');
// Stock tile gradients [base, shade].
const COLORS = {
    cyan: [0x25F2FB, 0x107799], orange: [0xFF892F, 0xAF4123], pink: [0xE81853, 0x850F40],
    blue: [0x3765AB, 0x1A2563], amber: [0xFBC230, 0xAC661E], green: [0x00B078, 0x015241],
    lime: [0x8EDD40, 0x31732A], aqua: [0x2BEFDC, 0x086969], grey: [0xBBC6CA, 0x434D55],
    confirm: [0xA3FF4A, 0x2A7922], cancel: [0xFD362F, 0x990024], neutral: [0x58586D, 0x282735]
};
// People tiles take these in turn.
const PERSON_COLORS = ['blue', 'pink', 'orange', 'green', 'cyan', 'amber', 'lime', 'aqua'];
const WHITE = '#FFFFFF';
const MUTED = '#BBC6CA';
const CAPTION = '#828191';
const DANGER = '#FD362F';
const HEART = '#E81853';
const ACCENT = 0x25F2FB;
// Enough card slots for every metric plus blood pressure.
const CARD_SLOTS = 9;
// People and monitors: 330x300 tiles, three to a page, the next one peeking in (style guide).
const TILE_SLOTS = 9;
const TILE = { width: 330, y: 200, step: 355, first: 120, perPage: 3, nameY: 558, noteY: 614 };
const TILE_PAGE = TILE.step * TILE.perPage;
// Characters per 50 px line of the empty state (the mockup's longest line has 37).
const EMPTY_LINE = 40;
// Our art, loaded through the SDK loader: metric glyphs, other glyphs and the tile icons.
const GLYPHS = ['running', 'heartRed', 'lightningBolt', 'moon', 'bicycle', 'barbell', 'ocean', 'scale', 'heartRed2',
    'thumbsup', 'magnifyingGlass', 'apple', 'phone', 'cuff'];
// Shared round buttons; each screen places, sizes and colours the ones it uses.
const BUTTONS = { ok: ICONS + 'ok.png', cancel: ICONS + 'cancel.png', retry: ICONS + 'restart.png',
    readAloud: ICONS + 'audio.png', unlink: path.join(ART, 'unlink.png'), keypad: path.join(ART, 'keypad.png'),
    heart: path.join(ART, 'heart.png'), phone: path.join(ART, 'phone.png'), disc: null };
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'erase', '0', 'save'];

// Splits text into at most two lines of about `width` characters: after its first sentence when
// both fit, else at the space nearest the middle.
function wrap(text, width) {
    if (text.length <= width) return [text];
    const sentence = text.indexOf('. ');
    if (sentence > 0 && sentence < text.length - 2 && sentence + 1 <= width * 1.2 && text.length - sentence - 2 <= width * 1.2) {
        return [text.slice(0, sentence + 1), text.slice(sentence + 2)];
    }
    const middle = Math.ceil(text.length / 2);
    let cut = text.lastIndexOf(' ', middle);
    const after = text.indexOf(' ', middle);
    if (cut < 0 || (after >= 0 && after - middle < middle - cut)) cut = after;
    return cut < 0 ? [text] : [text.slice(0, cut), text.slice(cut + 1)];
}

// Left edges of `count` tiles: centred when they fit on one page, else three to a page.
function tileXs(count) {
    if (count > TILE.perPage) {
        const xs = [];
        for (let i = 0; i < count; i += 1) xs.push(TILE.first + i * TILE.step);
        return xs;
    }
    const start = 640 - (count * TILE.width + (count - 1) * (TILE.step - TILE.width)) / 2;
    const xs = [];
    for (let i = 0; i < count; i += 1) xs.push(start + i * TILE.step);
    return xs;
}

class HealthView {
    config(views, actions) {
        this.overview = [];
        this.empty = [];
        this.all = [];
        const components = [];
        const callback = action => ({ type: views.ActionData.CALLBACK, data: { callback: action } });
        const label = (group, id, text, x, y, size, color, font, extra) => {
            group.push(id);
            components.push(Object.assign({
                type: 'Label', id, text,
                position: { x, y }, targetAnchor: { x: 0.5, y: 0.5 },
                style: font === 'bold' ? { fontFamily: 'Proxima Nova Soft', fontWeight: 'bold', fontSize: size, fill: color || WHITE } :
                    { fontFamily: font === 'light' ? 'Proxima Nova Light' : 'Proxima Nova Soft', fontSize: size, fill: color || WHITE }
            }, extra));
        };
        // style: { colors, caption: font size, captionY } for the classic buttons.
        const button = (group, id, icon, x, text, action, y = 490, scale = 0.5, style = {}) => {
            const captionSize = style.caption || 28;
            group.push(id);
            components.push({
                type: 'ActionButton', id,
                iconSrc: icon.indexOf('/') < 0 ? ICONS + icon + '.png' : icon,
                colors: style.colors || COLORS.neutral,
                position: { x: x - 128 * scale, y },
                transform: { scaleX: scale, scaleY: scale },
                action: callback(action)
            });
            label(group, id + 'Caption', text, x, style.captionY || y + 326 * scale, captionSize, null,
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
                action: callback(() => actions.reading(slot))
            });
        }
        // The last page's actions; they slide with the cards.
        const small = 140 / 256;
        button(this.overview, 'speak', 'audio', 400, 'Read all', actions.speak, 400, small, { colors: COLORS.cyan, caption: 36 });
        button(this.overview, 'cuff', path.join(ART, 'cuff.png'), 640, 'Blood pressure', actions.cuff, 400, small, { colors: COLORS.pink, caption: 36 });
        button(this.overview, 'pair', path.join(ART, 'phone.png'), 880, 'Phone setup', actions.setup, 400, small, { colors: COLORS.blue, caption: 36 });
        label(this.overview, 'hint', ' ', 640, 640, 30, MUTED, 'light');

        // No readings yet: one line on what to do, phone setup, and the cuff stays reachable.
        const large = 264 / 256;
        button(this.empty, 'emptyCuff', path.join(ART, 'cuff.png'), 370, 'Blood pressure', actions.cuff, 336, large, { colors: COLORS.pink, caption: 45, captionY: 640 });
        button(this.empty, 'emptyPair', path.join(ART, 'phone.png'), 910, 'Phone setup', actions.setup, 336, large, { colors: COLORS.blue, caption: 45, captionY: 640 });

        // Text every other screen places for itself.
        ['line1', 'line2'].forEach(id => label(this.all, id, ' ', 640, 0, 45, null, 'light'));
        label(this.all, 'note', ' ', 0, 0, 36, MUTED, 'light', { targetAnchor: { x: 0, y: 0.5 } });
        label(this.all, 'footer', ' ', 640, 682, 30, CAPTION, 'light');

        Object.keys(BUTTONS).forEach(id => {
            this.all.push(id);
            const config = { type: 'ActionButton', id, colors: COLORS.neutral, position: { x: 0, y: 0 },
                action: callback(() => actions.press(id)) };
            if (BUTTONS[id]) config.iconSrc = BUTTONS[id];
            components.push(config);
            label(this.all, id + 'Caption', ' ', 0, 0, 45, null, 'light');
        });

        // Typing steps by hand: a 3x4 keypad right of the value.
        KEYS.forEach((key, index) => {
            const id = 'key' + key;
            const size = 112;
            this.all.push(id);
            const config = {
                type: 'ActionButton', id,
                colors: key === 'save' ? COLORS.confirm : (key === 'erase' ? COLORS.grey : COLORS.neutral),
                position: { x: 760 + (index % 3) * 140 - size / 2, y: 200 + Math.floor(index / 3) * 128 - size / 2 },
                transform: { scaleX: size / 264, scaleY: size / 264 },
                action: callback(() => actions.key(key))
            };
            if (key === 'save') config.iconSrc = ICONS + 'ok.png';
            if (key === 'erase') config.iconSrc = path.join(ART, 'backspace.png');
            components.push(config);
        });

        // People and monitors.
        this.tileIds = [];
        for (let slot = 0; slot < TILE_SLOTS; slot += 1) {
            const id = 'tile' + slot;
            this.tileIds.push(id);
            this.all.push(id);
            components.push({ type: 'SkillButton', id, colors: COLORS.neutral, position: { x: 0, y: TILE.y },
                action: callback(() => actions.tile(slot)) });
            label(this.all, id + 'Name', ' ', 0, TILE.nameY, 50, null, 'light', { bounds: { width: 320, height: 70 } });
            label(this.all, id + 'Note', ' ', 0, TILE.noteY, 36, MUTED, 'light', { bounds: { width: 330, height: 50 } });
        }

        this.all = this.all.concat(this.overview, this.empty);
        return {
            viewConfig: { type: 'View', id: 'health-overview', category: 'gui', ignoreSwipeDown: true, transitionStageOnly: true },
            componentConfigs: components
        };
    }

    decorate(view, PIXI, jibo, cache) {
        this.view = view;
        this.PIXI = PIXI;
        const background = new PIXI.Graphics();
        background.beginFill(0x000000);
        background.drawRect(0, 0, 1280, 720);
        background.endFill();
        view.stage.addChildAt(background, 0);
        this.today = new TodayScreen(PIXI, view.stage, this.cardIds.map(id => view.getComponentById(id)));
        this.art = new ScreenArt(PIXI, view.stage, (name, size) => this.today.glyph(name, size));
        // The last page's buttons and captions slide with the cards; each keeps its own place.
        this.today.movers = this.overview.map(id => {
            const display = view.getComponentById(id).display;
            return { display, home: display.x };
        });
        GLYPHS.forEach(name => this.today.loadGlyph(jibo, name, cache));
        KEYS.filter(key => key.length === 1).forEach(key => {
            const digit = ScreenArt.text(PIXI, key, 54 * 264 / 112, WHITE, true);
            this.icon('key' + key, digit);
        });
        this.tiles = this.tileIds.map(id => ({ id, button: view.getComponentById(id), art: null }));
        this.paged = null;
    }

    // Puts `display` in a button's icon place, so it scales with the button when pressed.
    icon(id, display) {
        const button = this.view.getComponentById(id);
        if (!button || typeof button.setIcon !== 'function' || !button._content) {
            display.destroy();
            return;
        }
        const icon = button._content.icon;
        if (icon) icon.removeChildren().forEach(child => child.destroy({ children: true }));
        if (display.anchor) display.anchor.set(0.5);
        button.setIcon(display);
    }

    component(id) {
        return this.view.getComponentById(id);
    }

    text(id, value) {
        const label = this.component(id);
        // An empty Label text breaks the SDK's text measuring; a space keeps it blank.
        value = value || ' ';
        if (label.text !== value) label.text = value;
    }

    // A label's text, centre and look; size and colour only on labels without bounds.
    put(id, value, x, y, size, color) {
        const label = this.component(id);
        this.text(id, value);
        label.display.position.set(x, y);
        const style = label.textDisplay && label.textDisplay.style;
        if (style && size && style.fontSize !== size) style.fontSize = size;
        if (style && style.fill !== (color || WHITE)) style.fill = color || WHITE;
    }

    // A shared round button with its centre, diameter, gradient and caption.
    place(id, cx, cy, size, colors, caption, captionSize) {
        const button = this.component(id);
        button.display.position.set(cx - size / 2, cy - size / 2);
        button.display.scale.set(size / 264);
        if (button.colors !== COLORS[colors]) button.colors = COLORS[colors];
        const fontSize = captionSize || 45;
        this.put(id + 'Caption', caption, cx, cy + size / 2 + 14 + fontSize * 0.6, fontSize);
        return [id, id + 'Caption'];
    }

    lines(texts, y, size, color) {
        const ids = [];
        texts.forEach((value, index) => {
            const id = 'line' + (index + 1);
            this.put(id, value, 640, Math.round(y + size * 1.3 * (index + 0.5)), size, color);
            ids.push(id);
        });
        return ids;
    }

    visible(ids, value) {
        ids.forEach(id => {
            const component = this.component(id);
            component.display.visible = value;
            if (component.lockInput) component.lockInput(!value || id === 'disc');
        });
    }

    // Shows only `ids` (with the title and status) and clears what the other screens drew.
    showMode(ids, title, status, titleColor) {
        const shown = ids === 'reading' ? [] : ids;
        this.visible(this.all.filter(id => shown.indexOf(id) < 0), false);
        this.visible(shown, true);
        if (this.today && ids !== this.overview) this.today.hideToday();
        if (this.today && ids !== 'reading') this.today.hideReading();
        if (ids === this.overview || ids === 'reading') this.art.clear();
        this.paged = null;
        this.visible(['title', 'status'], ids !== 'reading');
        this.text('title', title);
        this.text('status', status);
        const style = this.component('title').textDisplay && this.component('title').textDisplay.style;
        if (style && style.fill !== (titleColor || WHITE)) style.fill = titleColor || WHITE;
    }

    // A screen of the art layer: true when it has to be drawn again.
    draw(key) {
        return this.art.begin(key + '|' + Object.keys(this.today.glyphs).length);
    }

    // Today: cards four to a page with the actions on the last page (D7), or the empty state.
    showOverview(data, provider, message, pressure, profile, page) {
        const lines = (data ? data.lines : []).concat(pressure ? [pressure] : []);
        const status = [profile, data && SOURCES[provider], data ? 'synced ' + data.time : 'no readings yet today']
            .filter(Boolean).join(' · ');
        if (!lines.length) {
            const text = message ? wrap(message, EMPTY_LINE) : ['Share your steps, heart rate and more', 'from your phone.'];
            this.showMode(this.empty.concat(this.lines([text[0], text.slice(1).join(' ')], 206, 50)), 'Today', status);
            this.art.clear();
            return 0;
        }
        this.showMode(this.overview, 'Today', status);
        this.text('hint', message);
        const all = pages(lines);
        this.today.showToday(all, page);
        const speak = this.component('speak');
        if (speak.lockInput) speak.lockInput(!data && !pressure);
        this.paged = { count: all.length, width: TodayScreen.PAGE, slide: x => this.today.place(x) };
        return all.length;
    }

    // The paged row's offset while dragging or settling (0 = first page).
    slide(x) {
        if (this.paged) this.paged.slide(x);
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

    // Tiles for people or monitors: items { name, note, colors, initial | icon }. Returns the page count.
    showTiles(items, page, title, status) {
        const ids = [];
        const xs = tileXs(items.length);
        const shown = this.tiles.slice(0, items.length);
        shown.forEach((tile, index) => {
            const item = items[index];
            const art = item.initial ? 'initial:' + item.initial : 'icon:' + item.icon + ':' + !!this.today.glyphs[item.icon];
            if (tile.art !== art) {
                tile.art = art;
                const PIXI = this.PIXI;
                const display = item.initial ? ScreenArt.text(PIXI, item.initial, 110, WHITE, true) : this.today.glyph(item.icon, 280);
                if (display) this.icon(tile.id, display);
            }
            if (tile.button.colors !== COLORS[item.colors]) tile.button.colors = COLORS[item.colors];
            tile.home = xs[index];
            this.text(tile.id + 'Name', item.name);
            this.text(tile.id + 'Note', item.note);
            ids.push(tile.id, tile.id + 'Name', tile.id + 'Note');
        });
        this.showMode(ids, title, status);
        this.draw('tiles');
        const count = Math.max(1, Math.ceil(items.length / TILE.perPage));
        const slide = x => {
            shown.forEach(tile => {
                const left = Math.round(tile.home + x);
                tile.button.display.x = left;
                this.component(tile.id + 'Name').display.x = left + TILE.width / 2;
                this.component(tile.id + 'Note').display.x = left + TILE.width / 2;
            });
            this.art.drawPager(count, -x / TILE_PAGE);
        };
        this.paged = { count, width: TILE_PAGE, slide };
        slide(-Math.max(0, Math.min(page, count - 1)) * TILE_PAGE);
        return count;
    }

    showPeople(people, page) {
        return this.showTiles(people.map((person, index) => ({
            name: person.name, note: person.note, initial: person.name.charAt(0).toUpperCase() || '?',
            colors: PERSON_COLORS[index % PERSON_COLORS.length]
        })), page, 'Who’s checking in?', 'Tap your name');
    }

    // No people yet, or BEam People could not be read.
    showNobody(text) {
        this.showMode(this.lines(wrap(text, EMPTY_LINE), 410, 50).concat(['footer']), 'Jibo Health', ' ');
        this.text('footer', 'Swipe down to close');
        if (this.draw('nobody:' + text)) this.art.art('heartRed', 540, 170, 200);
    }

    showPhoneChoice(name) {
        this.showTiles([
            { name: 'iPhone', note: 'Apple Health', icon: 'apple', colors: 'grey' },
            { name: 'Android', note: 'Health Connect', icon: 'phone', colors: 'green' }
        ], 0, 'Phone setup', 'Which phone do you use' + (name ? ', ' + name : '') + '?');
    }

    showIphoneSetup(matrix) {
        this.showMode(this.place('keypad', 760, 520, 120, 'grey', 'Type steps', 32)
            .concat(this.place('retry', 990, 520, 120, 'confirm', 'Sync iPhone', 32)), 'Set up your iPhone', ' ');
        if (this.draw('iphone')) {
            this.art.qr(matrix, 140, 190, 320);
            this.art.steps(['Scan to get the Jibo Health shortcut.', 'Open it once and allow Health.', 'Then tap Sync iPhone.'], 520, 186, 640);
        }
    }

    // Not in the mockups: the Android app comes from the setup page first, like the iPhone shortcut (D15).
    showAndroidSetup(matrix) {
        this.showMode(this.place('phone', 840, 520, 120, 'confirm', 'Pair Android', 32), 'Set up your Android', ' ');
        if (this.draw('androidSetup')) {
            this.art.qr(matrix, 140, 190, 320);
            this.art.steps(['Scan to get the Jibo Health app.', 'Install it and allow Health Connect.', 'Then tap Pair Android.'], 520, 186, 640);
        }
    }

    showLoading(status) {
        this.showMode([], 'Jibo Health', status);
        this.art.clear();
    }

    // note: "Code works for 2:41", or why there is no code.
    showIphoneSync(matrix, note) {
        this.showMode(this.place('retry', 620, 530, 110, 'cyan', 'New code', 32).concat(['note']), 'Sync your iPhone', ' ');
        this.put('note', note, matrix ? 604 : 520, 382, 40, MUTED);
        if (this.draw('iphoneSync:' + !!matrix + (matrix ? matrix.join('') : ''))) {
            this.art.qr(matrix, 140, 190, 320);
            this.art.label('Run the Jibo Health shortcut', 520, 229, 45, { anchorX: 0 });
            this.art.label('and scan this code.', 520, 288, 45, { anchorX: 0 });
            if (matrix) this.art.ring(552, 382, 26, 8, ACCENT);
        }
    }

    showAndroidPair(matrix, note) {
        this.showMode(this.place('retry', 620, 530, 110, 'cyan', 'New code', 32).concat(['note']), 'Pair your Android', ' ');
        if (this.draw('android:' + (matrix ? matrix.join('') : ''))) {
            this.art.qr(matrix, 140, 190, 320);
            this.stepsEnd = this.art.steps(['Open Jibo Health on your phone.', 'Tap Scan Jibo QR code.', 'Confirm on your phone.'], 520, 186, 640);
        }
        // Under the steps, whose height depends on how the first one wraps.
        this.put('note', note, 520, Math.max(430, (this.stepsEnd || 410) + 18), 36, MUTED);
    }

    showPaired(name, message) {
        this.showMode(this.lines(['On your phone, tap Sync now.', message || 'Jibo shows the readings when they arrive.'], 200, 45)
            .concat(this.place('unlink', 370, 470, 200, 'cancel', 'Disconnect'))
            .concat(this.place('ok', 900, 470, 200, 'confirm', 'Done')),
        'Android paired', (name ? name + '’s phone' : 'Your phone') + ' can send readings to Jibo');
        this.art.clear();
    }

    showDisconnect(name) {
        this.showMode(this.lines(['It stops sending ' + (name ? name + '’s' : 'your') + ' readings.', 'You can pair again at any time.'], 140, 45)
            .concat(this.place('cancel', 370, 460, 264, 'cancel', 'Cancel'))
            .concat(this.place('ok', 900, 460, 264, 'confirm', 'Disconnect')), 'Disconnect this phone?', ' ', DANGER);
        this.art.clear();
    }

    // code: the digits typed so far; message: why the last save was refused.
    showSteps(code, message) {
        const keys = KEYS.map(key => 'key' + key);
        this.showMode(keys, 'Today’s steps', ' ');
        const value = code ? Number(code).toLocaleString('en-US') : '0';
        if (this.draw('steps:' + value + ':' + message)) {
            this.art.label(value, 380, 335, 130, { bold: true, color: code ? WHITE : CAPTION });
            this.art.label(message || 'from the Health app', 380, 444, message ? 32 : 40, { color: message ? HEART : MUTED });
        }
    }

    showSynced(source) {
        this.showMode([], 'Readings received', source);
        if (this.draw('synced')) this.art.art('thumbsup', 490, 220, 300);
    }

    // Looking for monitors, or pairing one (status says which).
    showCuffSearch(status) {
        this.showMode(this.place('disc', 640, 376, 320, 'neutral', ' ').concat(['footer']), 'Blood pressure', status);
        this.text('footer', 'Searching… swipe down to stop');
        if (this.draw('cuffSearch')) {
            this.art.ring(640, 376, 172, 10, ACCENT);
            this.art.art('magnifyingGlass', 545, 281, 190);
        }
    }

    showMonitors(devices, page) {
        const count = devices.length;
        return this.showTiles(devices.map(device => ({
            name: device.name, note: '… ' + device.address.slice(-4), icon: 'cuff', colors: 'neutral'
        })), page, 'Choose your monitor', 'Found ' + count + ' · tap ' + (count > 1 ? 'one' : 'it') + ' to pair');
    }

    showCuffReady(device) {
        this.showMode(this.lines(['Put on the cuff, tap Measure,', 'then press Start on the monitor.'], 200, 45)
            .concat(this.place('heart', 640, 470, 264, 'pink', 'Measure')), 'Blood pressure', device.name + ' · paired');
        this.art.clear();
    }

    // progress(): 0..1 of the time the monitor has to send its reading.
    showMeasuring(progress) {
        this.showMode(['footer'], 'Measuring…', 'Sit still and relax');
        this.text('footer', 'Swipe down to cancel');
        if (this.draw('measuring')) {
            this.art.ring(640, 376, 172, 10, 0xE81853, progress);
            this.art.art('heartRed2', 500, 236, 280);
        }
    }

    showCuffResult(pressure, status) {
        this.showMode(this.place('retry', 430, 530, 110, 'pink', 'Measure again', 32)
            .concat(this.place('readAloud', 840, 530, 110, 'cyan', 'Read aloud', 32)), 'Blood pressure', status, HEART);
        if (this.draw('result:' + pressure.systolic + '/' + pressure.diastolic)) {
            this.art.art('heartRed2', 150, 200, 260);
            this.art.label(pressure.systolic + '/' + pressure.diastolic, 800, 311, 150, { bold: true });
            this.art.label('mmHg', 800, 435, 45, { color: MUTED });
        }
    }

    // A problem with what to do next: retry (caption) beside Cancel, or one OK button.
    showError(title, text, retry) {
        const buttons = retry ? this.place('cancel', 370, 480, 264, 'cancel', 'Cancel').concat(this.place('retry', 900, 480, 264, 'confirm', retry)) :
            this.place('ok', 640, 480, 264, 'confirm', 'OK');
        this.showMode(this.lines(wrap(text, EMPTY_LINE), 140, 45).concat(buttons), title, ' ', DANGER);
        this.art.clear();
    }

    destroy() {
        if (this.art) this.art.destroy();
        if (this.today) this.today.destroy();
        this.art = null;
        this.today = null;
    }
}

HealthView.wrap = wrap;
module.exports = HealthView;
