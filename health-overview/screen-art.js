'use strict';

// What the SDK has no component for on the setup and cuff screens: glyphs, QR codes, numbered
// steps, big values, progress rings and the pager. Everything is drawn into one layer and cleared
// when the screen changes.
const FONT_BOLD = 'Proxima Nova Soft';
const FONT_LIGHT = 'Proxima Nova Light';
const STEP_DISC = 0x383848;
const TRACK = 0x21202B;
const THUMB = 0x37364A;
const PAGER = { x: 45, y: 680, width: 1190, height: 10 };
// A spinner turns once a second.
const TURN_MS = 1000;

function text(PIXI, value, size, fill, bold, wrap) {
    return new PIXI.Text(value, {
        fontFamily: bold ? FONT_BOLD : FONT_LIGHT, fontSize: size, fill,
        fontWeight: bold ? 'bold' : 'normal',
        wordWrap: !!wrap, wordWrapWidth: wrap || 0, lineHeight: Math.round(size * 1.15)
    });
}

// The bar at the bottom of a paged row: a track and a thumb at `position` (0 = first page).
function drawPager(g, count, position) {
    g.clear();
    if (count < 2) return;
    const thumb = PAGER.width / count;
    const left = Math.max(0, Math.min(PAGER.width - thumb, position * thumb));
    g.beginFill(TRACK);
    g.drawRoundedRect(PAGER.x, PAGER.y, PAGER.width, PAGER.height, PAGER.height / 2);
    g.endFill();
    g.beginFill(THUMB);
    g.drawRoundedRect(PAGER.x + left, PAGER.y, thumb, PAGER.height, PAGER.height / 2);
    g.endFill();
}

class ScreenArt {
    // glyph(name, size): a sprite of one of the skill's glyphs, or null while it loads.
    constructor(PIXI, stage, glyph) {
        this.PIXI = PIXI;
        this.glyph = glyph;
        this.layer = new PIXI.Container();
        this.pagerLine = new PIXI.Graphics();
        stage.addChild(this.layer);
        stage.addChild(this.pagerLine);
        this.rings = [];
        this.key = null;
        this.animate = () => this.step();
    }

    // True when the screen behind `key` must be drawn again; the old drawing is gone by then.
    begin(key) {
        if (key === this.key) return false;
        this.clear();
        this.key = key;
        return true;
    }

    clear() {
        this.key = null;
        this.stopRings();
        this.layer.removeChildren().forEach(child => child.destroy({ children: true }));
        this.pagerLine.clear();
    }

    add(display, x, y) {
        display.position.set(x, y);
        this.layer.addChild(display);
        return display;
    }

    // Top-left at (x, y), or nothing until the glyph has loaded (the caller redraws then).
    art(name, x, y, size) {
        const sprite = this.glyph(name, size);
        return sprite ? this.add(sprite, x, y) : null;
    }

    label(value, x, y, size, options) {
        options = options || {};
        const item = text(this.PIXI, value, size, options.color || '#FFFFFF', options.bold);
        item.anchor.set(options.anchorX === undefined ? 0.5 : options.anchorX, 0.5);
        return this.add(item, x, y);
    }

    // Numbered steps: a disc with the number, the text beside it.
    // Returns the y below the last step.
    steps(items, x, y, width) {
        let top = y;
        items.forEach((item, index) => {
            const disc = new this.PIXI.Graphics();
            disc.beginFill(STEP_DISC);
            disc.drawCircle(26, 26, 26);
            disc.endFill();
            this.add(disc, x, top);
            const number = text(this.PIXI, String(index + 1), 32, '#FFFFFF', true);
            number.anchor.set(0.5);
            this.add(number, x + 26, top + 26);
            const line = text(this.PIXI, item, 40, '#FFFFFF', false, width - 70);
            this.add(line, x + 70, top + 1);
            top += Math.max(52, line.height) + 16;
        });
        return top;
    }

    qr(matrix, x, y, size) {
        if (!matrix) return;
        const g = new this.PIXI.Graphics();
        const cell = Math.floor(size / (matrix.length + 8));
        const inset = Math.floor((size - cell * matrix.length) / 2);
        g.beginFill(0xFFFFFF);
        g.drawRoundedRect(0, 0, size, size, 22);
        g.endFill();
        g.beginFill(0x000000);
        matrix.forEach((row, iy) => {
            for (let ix = 0; ix < row.length; ix += 1) {
                if (row[ix] === '1') g.drawRect(inset + cell * ix, inset + cell * iy, cell, cell);
            }
        });
        g.endFill();
        this.add(g, x, y);
    }

    // A track with an arc on it. progress() gives 0..1 for a filling ring; without it the arc spins.
    ring(cx, cy, radius, width, color, progress) {
        const g = this.add(new this.PIXI.Graphics(), cx, cy);
        const ring = { g, radius, width, color, progress, started: Date.now() };
        this.rings.push(ring);
        this.drawRing(ring);
        if (this.rings.length === 1) this.PIXI.ticker.shared.add(this.animate);
        return g;
    }

    drawRing(ring) {
        const g = ring.g;
        g.clear();
        g.lineStyle(ring.width, TRACK, 1);
        g.drawCircle(0, 0, ring.radius);
        const start = -Math.PI / 2;
        let from = start, to;
        if (ring.progress) {
            to = start + Math.max(0.02, Math.min(1, ring.progress())) * Math.PI * 2;
        } else {
            from = start + ((Date.now() - ring.started) % TURN_MS) / TURN_MS * Math.PI * 2;
            to = from + Math.PI / 2;
        }
        g.lineStyle(ring.width, ring.color, 1);
        g.moveTo(Math.cos(from) * ring.radius, Math.sin(from) * ring.radius);
        g.arc(0, 0, ring.radius, from, to);
    }

    step() {
        this.rings.forEach(ring => this.drawRing(ring));
    }

    stopRings() {
        if (this.rings.length) this.PIXI.ticker.shared.remove(this.animate);
        this.rings = [];
    }

    drawPager(count, position) {
        drawPager(this.pagerLine, count, position);
    }

    destroy() {
        this.stopRings();
        [this.layer, this.pagerLine].forEach(display => {
            if (!display || display._destroyed) return;
            try {
                if (display.parent) display.parent.removeChild(display);
                display.destroy({ children: true });
            } catch (_) {}
        });
    }
}

ScreenArt.text = text;
ScreenArt.drawPager = drawPager;
module.exports = ScreenArt;
