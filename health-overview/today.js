'use strict';

const path = require('path');

// Classic Jibo look (black, Proxima Nova, stock tile colours); health categories coloured after
// Apple Health (D4). Card layout after Apple Health's summary cards, four per page (D7).
const FONT_BOLD = 'Proxima Nova Soft';
const FONT_LIGHT = 'Proxima Nova Light';
const TEXT = 0xFFFFFF;
const MUTED = '#BBC6CA';
const SURFACE = 0x282735;
const SURFACE_EDGE = 0x383848;
const TRACK = 0x21202B;
const THUMB = 0x37364A;
const CATEGORY = { activity: '#FF892F', heart: '#E81853', sleep: '#7DA2E8', water: '#2BEFDC', body: '#BBC6CA' };
const CARD = { width: 510, height: 180, radius: 32, glyph: 128, x: [120, 650], y: [200, 410] };
const PAGE = 1280;
const PAGER = { x: 45, y: 680, width: 1190, height: 10 };
// Full units under the big value of the reading screen; sleep shows its own "h" and "min".
const LONG_UNITS = { steps: 'steps', restingHeartRate: 'beats per minute', activeCalories: 'kilocalories',
    distanceKm: 'kilometers', exerciseMinutes: 'minutes', waterLiters: 'liters', weightKg: 'kilograms',
    bloodPressure: 'millimeters of mercury' };
const READING = { glyph: 320, glyphX: 150, glyphY: 190, valueX: 830, valueY: 230, unitY: 480, statusY: 590 };

function text(PIXI, value, size, fill, bold) {
    return new PIXI.Text(value, {
        fontFamily: bold ? FONT_BOLD : FONT_LIGHT, fontSize: size, fill,
        fontWeight: bold ? 'bold' : 'normal'
    });
}

// Value parts on one baseline: big numbers, small units ("7 h 12 min"). Shrinks to `maxWidth`.
function valueRow(PIXI, parts, size, unitSize, maxWidth) {
    const row = new PIXI.Container();
    let x = 0;
    parts.forEach((part, index) => {
        if (index) x += unitSize * 0.5;
        const number = text(PIXI, part[0], size, TEXT, true);
        number.x = x;
        row.addChild(number);
        x += number.width;
        if (part[1]) {
            const unit = text(PIXI, part[1], unitSize, MUTED, false);
            unit.x = x + unitSize * 0.25;
            unit.y = number.height - unit.height - size * 0.12;
            row.addChild(unit);
            x = unit.x + unit.width;
        }
    });
    if (maxWidth && x > maxWidth) row.scale.set(maxWidth / x);
    return row;
}

function unload(tokens) {
    tokens.forEach(token => { try { token.unload(); } catch (_) {} });
}

class TodayScreen {
    // stage: the view's stage; cards: card slot displays (SDK Clip components, so taps reach them).
    constructor(PIXI, stage, cards) {
        this.PIXI = PIXI;
        this.cards = cards;
        this.glyphs = {};
        this.pending = {};
        this.tokens = [];
        this.offset = 0;
        this.pageCount = 1;
        this.signature = null;
        this.layer = new PIXI.Container();
        this.pager = new PIXI.Graphics();
        this.reading = new PIXI.Container();
        this.layer.addChild(this.pager);
        stage.addChild(this.layer);
        stage.addChild(this.reading);
        cards.forEach(card => {
            card.display.hitArea = new PIXI.Rectangle(0, 0, CARD.width, CARD.height);
            card.display.interactive = true;
            card.display.visible = false;
        });
        this.reading.visible = false;
    }

    // Our own glyph PNGs, loaded once through the SDK loader (it reads the skill's files on the
    // robot and in the simulator alike) into the skill's named cache, which textures require.
    // Unloading the tokens destroys the textures.
    loadGlyph(jibo, name, cache) {
        if (this.glyphs[name] || this.pending[name] || this.destroyed) return;
        const src = path.join(__dirname, 'art', name + '.png');
        this.pending[name] = true;
        let tokens = [];
        try {
            const load = jibo.loader.load({ id: 'health-glyph-' + name, src, type: 'texture', cache }, {
                complete: (error, texture) => {
                    if (this.destroyed) { unload(tokens); return; }
                    if (error || !texture) { delete this.pending[name]; return; }
                    // The image may still be decoding; a sprite drawn before then stays empty.
                    const ready = () => {
                        delete this.pending[name];
                        if (this.destroyed || !base.hasLoaded) return;
                        this.glyphs[name] = texture;
                        this.signature = null;
                        if (this.onGlyph) this.onGlyph(name);
                    };
                    const base = texture.baseTexture;
                    if (!base || base.hasLoaded) ready();
                    else {
                        base.once('loaded', ready);
                        base.once('error', () => { delete this.pending[name]; });
                    }
                }
            });
            tokens = (load && load.tokens) || [];
            this.tokens = this.tokens.concat(tokens);
        } catch (_) {
            delete this.pending[name];
        }
    }

    glyph(name, size) {
        const texture = this.glyphs[name];
        if (!texture) return null;
        const sprite = new this.PIXI.Sprite(texture);
        sprite.width = sprite.height = size;
        return sprite;
    }

    drawCard(card, line) {
        const PIXI = this.PIXI;
        const display = card.display;
        display.removeChildren().forEach(child => child.destroy({ children: true }));
        const panel = new PIXI.Graphics();
        panel.lineStyle(2, SURFACE_EDGE, 1);
        panel.beginFill(SURFACE);
        panel.drawRoundedRect(1, 1, CARD.width - 2, CARD.height - 2, CARD.radius);
        panel.endFill();
        display.addChild(panel);
        const art = this.glyph(line.glyph, CARD.glyph);
        if (art) {
            art.position.set(22, (CARD.height - CARD.glyph) / 2);
            display.addChild(art);
        }
        const name = text(PIXI, line.name, 34, CATEGORY[line.category] || MUTED, false);
        name.position.set(166, 24);
        if (name.width > CARD.width - 186) name.scale.set((CARD.width - 186) / name.width);
        display.addChild(name);
        const value = valueRow(PIXI, line.parts, 72, 34, CARD.width - 186);
        value.position.set(166, 70);
        display.addChild(value);
    }

    // pages: arrays of lines from overview.pages(); slots map line -> card slot.
    showToday(pages, page) {
        this.layer.visible = true;
        this.reading.visible = false;
        this.pageCount = pages.length;
        this.page = Math.max(0, Math.min(page, pages.length - 1));
        const signature = JSON.stringify(pages) + Object.keys(this.glyphs).join();
        if (signature !== this.signature) {
            this.signature = signature;
            this.slots = [];
            let slot = 0;
            pages.forEach((lines, pageIndex) => lines.forEach((line, index) => {
                const card = this.cards[slot++];
                if (!card) return;
                this.drawCard(card, line);
                this.slots.push({ card, line, x: pageIndex * PAGE + CARD.x[index % 2], y: CARD.y[Math.floor(index / 2)] });
            }));
            this.cards.slice(slot).forEach(card => { card.display.visible = false; });
        }
        this.slots.forEach(item => { item.card.display.visible = true; });
        this.place(-this.page * PAGE);
    }

    hideToday() {
        this.layer.visible = false;
        (this.slots || []).forEach(item => { item.card.display.visible = false; });
    }

    // x: the row's offset (0 on page 1, -1280 on page 2, ...); movers are other displays on the
    // last page (the action buttons and their captions) with their own home x.
    place(x, movers) {
        this.offset = x;
        (this.slots || []).forEach(item => item.card.display.position.set(Math.round(item.x + x), item.y));
        (movers || this.movers || []).forEach(item => {
            if (item.display) item.display.x = Math.round(item.home + (this.pageCount - 1) * PAGE + x);
        });
        if (movers) this.movers = movers;
        this.drawPager(-x / PAGE);
    }

    drawPager(position) {
        const g = this.pager;
        g.clear();
        if (this.pageCount < 2) return;
        const thumb = PAGER.width / this.pageCount;
        const left = Math.max(0, Math.min(PAGER.width - thumb, position * thumb));
        g.beginFill(TRACK);
        g.drawRoundedRect(PAGER.x, PAGER.y, PAGER.width, PAGER.height, PAGER.height / 2);
        g.endFill();
        g.beginFill(THUMB);
        g.drawRoundedRect(PAGER.x + left, PAGER.y, thumb, PAGER.height, PAGER.height / 2);
        g.endFill();
    }

    lineAt(slot) {
        const item = this.slots && this.slots[slot];
        return item ? item.line : null;
    }

    showReading(line, status) {
        const PIXI = this.PIXI;
        this.hideToday();
        this.clearReading();
        this.reading.visible = true;
        const title = text(PIXI, line.name, 80, CATEGORY[line.category] || TEXT, true);
        title.anchor.set(0.5, 0);
        title.position.set(640, 40);
        this.reading.addChild(title);
        const art = this.glyph(line.glyph, READING.glyph);
        if (art) {
            art.position.set(READING.glyphX, READING.glyphY);
            this.reading.addChild(art);
            this.readingGlyph = art;
        }
        const single = line.parts.length === 1;
        const value = valueRow(PIXI, single ? [[line.parts[0][0], '']] : line.parts,
            single ? 220 : 160, 60, 640);
        value.position.set(READING.valueX - value.width / 2, READING.valueY + (single ? 0 : 40));
        this.reading.addChild(value);
        const long = single && LONG_UNITS[line.key];
        if (long) {
            const unit = text(PIXI, long, 50, MUTED, false);
            unit.anchor.set(0.5, 0);
            unit.position.set(READING.valueX, READING.unitY);
            this.reading.addChild(unit);
        }
        const footer = text(PIXI, status, 36, MUTED, false);
        footer.anchor.set(0.5, 0);
        footer.position.set(640, READING.statusY);
        this.reading.addChild(footer);
    }

    // The robot's own emoji takes the glyph's place, fitted to the same box.
    showEmoji(clip) {
        if (!this.reading.visible) return false;
        const bounds = clip.getLocalBounds();
        const side = Math.max(bounds.width, bounds.height) || 1;
        const scale = READING.glyph / side;
        clip.scale.set(scale);
        clip.position.set(READING.glyphX + (READING.glyph - bounds.width * scale) / 2 - bounds.x * scale,
            READING.glyphY + (READING.glyph - bounds.height * scale) / 2 - bounds.y * scale);
        this.reading.addChild(clip);
        if (this.readingGlyph) this.readingGlyph.visible = false;
        return true;
    }

    clearReading() {
        // The emoji clip belongs to its loader; the caller destroys it.
        this.reading.children.slice().forEach(child => {
            this.reading.removeChild(child);
            if (!child.totalFrames) child.destroy({ children: true });
        });
        this.readingGlyph = null;
    }

    hideReading() {
        this.clearReading();
        this.reading.visible = false;
    }

    destroy() {
        this.destroyed = true;
        // The view may already have destroyed its stage, and with it these displays.
        const release = display => {
            if (!display || display._destroyed) return;
            try {
                if (display.parent) display.parent.removeChild(display);
                display.destroy({ children: true });
            } catch (_) {}
        };
        this.cards.forEach(card => {
            if (card.display && !card.display._destroyed) card.display.removeChildren().forEach(release);
        });
        [this.layer, this.reading].forEach(release);
        this.glyphs = {};
        unload(this.tokens);
        this.tokens = [];
    }
}

TodayScreen.PAGE = PAGE;
TodayScreen.CATEGORY = CATEGORY;
module.exports = TodayScreen;
