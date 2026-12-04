'use strict';

// Jibo's own emoji animation, loaded from the robot's animation database when a reading opens.
// Never a view asset: a missing file would fail the whole view (D11). The art stays on the robot.
const PACK = 'jibo-anim-db-animations://timelines/emoji_';
const LOAD_MS = 4000;
// The frame each emoji holds after playing, matching the glyph drawn from it.
const STILL = { running: 35, heartRed: 50, heartRed2: 19, bicycle: 25, lightningBolt: 15, barbell: 24, moon: 26, ocean: 37 };

// cache: the skill's named loader cache (the loader requires one). Calls done(null, emoji) or done(error) once. emoji.clip is the PIXI.animate MovieClip, stopped on
// its still frame; emoji.play() plays it once and holds the still; emoji.destroy() frees it.
function loadEmoji(jibo, name, cache, done) {
    let finished = false;
    let tokens = [];
    const unload = () => {
        tokens.forEach(token => { try { token.unload(); } catch (_) {} });
        tokens = [];
    };
    const finish = (error, emoji) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        if (error) unload();
        done(error, emoji);
    };
    const timer = setTimeout(() => finish(new Error('emoji_timeout')), LOAD_MS);
    if (!STILL.hasOwnProperty(name) || !jibo.loader || typeof jibo.loader.load !== 'function') {
        finish(new Error('emoji_unavailable'));
        return { cancel: () => {} };
    }
    try {
        const load = jibo.loader.load({ id: 'health-emoji-' + name, src: PACK + name + '.js', type: 'timeline', cache }, {
            complete: (error, timeline) => {
                if (finished) { unload(); return; }
                if (error || !timeline || !timeline.library || typeof timeline.library.stage !== 'function') {
                    finish(error || new Error('emoji_invalid'));
                    return;
                }
                let clip;
                try { clip = new timeline.library.stage(); } catch (createError) { finish(createError); return; }
                const still = Math.min(STILL[name], clip.totalFrames - 1);
                clip.loop = false;
                clip.gotoAndStop(still);
                let holdTimer = null;
                finish(null, {
                    clip,
                    play() {
                        clearTimeout(holdTimer);
                        clip.gotoAndPlay(0);
                        // Back to the still once the animation is over (30 fps).
                        holdTimer = setTimeout(() => clip.gotoAndStop(still), Math.ceil(clip.totalFrames / 30 * 1000) + 100);
                    },
                    destroy() {
                        clearTimeout(holdTimer);
                        try { clip.stop(); } catch (_) {}
                        if (clip.parent) clip.parent.removeChild(clip);
                        try { clip.destroy({ children: true }); } catch (_) {}
                        unload();
                    }
                });
            }
        });
        tokens = (load && load.tokens) || [];
    } catch (error) {
        finish(error);
    }
    return { cancel: () => finish(new Error('emoji_cancelled')) };
}

module.exports = loadEmoji;
