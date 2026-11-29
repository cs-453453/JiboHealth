'use strict';

const { SOURCES } = require('./overview');

class HealthView {
    config(views, actions) {
        this.overview = [];
        this.setup = [];
        this.bluetooth = [];
        const components = [];
        const label = (mode, id, text, x, y, size, color) => {
            mode.push(id);
            components.push({
                type: 'Label', id, text,
                position: { x, y }, targetAnchor: { x: 0.5, y: 0.5 },
                style: { fontFamily: 'Proxima Nova Soft', fontSize: size, fill: color || '#FFFFFF' }
            });
        };
        const button = (mode, id, icon, x, text, action) => {
            mode.push(id);
            components.push({
                type: 'ActionButton', id,
                iconSrc: 'core://resources/actionIcons/' + icon + '.png',
                colors: [0x186A64, 0x114642],
                position: { x: x - 64, y: 490 },
                transform: { scaleX: 0.5, scaleY: 0.5 },
                action: { type: views.ActionData.CALLBACK, data: { callback: action } }
            });
            label(mode, id + 'Caption', text, x, 653, 28);
        };
        label([], 'title', 'Health Overview', 640, 103, 54);
        label(this.overview, 'source', '', 640, 172, 27, '#82E7BF');
        label(this.overview, 'stepsTitle', 'Steps today', 385, 258, 36, '#D5DFDE');
        label(this.overview, 'heartTitle', 'Resting heart rate', 895, 258, 36, '#D5DFDE');
        label(this.overview, 'stepsValue', '—', 385, 337, 82);
        label(this.overview, 'heartValue', '—', 895, 337, 82);
        label(this.overview, 'heartUnit', 'BPM · LATEST TODAY', 895, 403, 22, '#D5DFDE');
        label(this.overview, 'status', '', 640, 458, 30, '#D5DFDE');
        label(this.overview, 'pressure', '', 640, 500, 28, '#82E7BF');
        button(this.overview, 'cuff', 'restart', 235, 'Bluetooth cuff', actions.cuff);
        button(this.overview, 'speak', 'play', 505, 'Read aloud', actions.speak);
        button(this.overview, 'pair', 'restart', 775, 'Pair phone', actions.pair);
        button(this.overview, 'done', 'stop', 1045, 'Done', actions.done);

        label(this.setup, 'pairStatus', '', 640, 471, 30, '#D5DFDE');
        button(this.setup, 'newCode', 'restart', 345, 'New code', actions.pair);
        button(this.setup, 'back', 'stop', 640, 'Back', actions.back);
        button(this.setup, 'disconnect', 'stop', 935, 'Disconnect', actions.disconnect);

        label(this.bluetooth, 'cuffDevice', '', 640, 265, 40, '#82E7BF');
        label(this.bluetooth, 'cuffStatus', '', 640, 395, 28, '#D5DFDE');
        button(this.bluetooth, 'cuffScan', 'restart', 235, 'Scan', actions.cuffScan);
        button(this.bluetooth, 'cuffNext', 'restart', 505, 'Next', actions.cuffNext);
        button(this.bluetooth, 'cuffUse', 'play', 775, 'Pair cuff', actions.cuffUse);
        button(this.bluetooth, 'cuffBack', 'stop', 1045, 'Back', actions.back);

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

    showOverview(data, provider, message, pressure) {
        this.visible(this.setup, false);
        this.visible(this.bluetooth, false);
        this.visible(this.overview, true);
        this.qr.clear();
        this.text('title', 'Health Overview');
        this.text('source', SOURCES[provider] || '');
        this.text('stepsValue', data && data.lines[0] ? data.lines[0].display : '—');
        this.text('heartValue', data && data.lines[1] ? data.lines[1].display : '—');
        this.text('status', message || (data ? 'Synced at ' + data.time : 'Pair a phone to share your overview.'));
        this.text('pressure', pressure ? 'Blood pressure · ' + pressure.systolic + '/' + pressure.diastolic + ' mmHg' : '');
        const speak = this.view.getComponentById('speak');
        if (speak.lockInput) speak.lockInput(!data && !pressure);
    }

    showCuff(device, message, count, index, busy, paired) {
        this.visible(this.overview, false);
        this.visible(this.setup, false);
        this.visible(this.bluetooth, true);
        this.visible(['cuffNext', 'cuffNextCaption'], !busy && count > 1);
        this.visible(['cuffUse', 'cuffUseCaption'], !busy && !!device);
        this.visible(['cuffScan', 'cuffScanCaption'], !busy);
        this.qr.clear();
        this.text('title', 'Bluetooth cuff');
        this.text('cuffDevice', device ? device.name + ' · ' + device.address.slice(-4) +
            (count > 1 ? ' (' + (index + 1) + '/' + count + ')' : '') : '');
        this.text('cuffStatus', message);
        this.text('cuffUseCaption', paired ? 'Read cuff' : 'Pair cuff');
    }

    showPairing(matrix, message, connected) {
        this.visible(this.bluetooth, false);
        this.visible(this.overview, false);
        this.visible(this.setup, true);
        this.visible(['disconnect', 'disconnectCaption'], connected);
        this.text('title', 'Pair a phone');
        this.text('pairStatus', message);
        this.qr.clear();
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
