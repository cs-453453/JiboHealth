#!/usr/bin/env node
// Renders the skill's art from art/*.svg to health-overview/art/*.png with Chromium (Playwright):
// metric glyphs at 256x256, button icons at 265x265 like the stock action icons. Run it after
// changing an SVG; the skill ships and loads only the PNGs. Jibo's own emoji are not part of the
// skill: the reading screen loads them from the robot's animation library when it opens.
//   node tools/render-art.mjs
// Needs Playwright with its Chromium (`npm install playwright && npx playwright install chromium`),
// found through normal module resolution or the PLAYWRIGHT environment variable (its folder).
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'health-overview', 'art');
const SETS = [{ dir: 'glyphs', size: 256 }, { dir: 'icons', size: 265 }];

const require = createRequire(join(ROOT, 'package.json'));
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage();
for (const { dir, size } of SETS) {
    for (const file of readdirSync(join(ROOT, 'art', dir)).filter(name => name.endsWith('.svg')).sort()) {
        const svg = readFileSync(join(ROOT, 'art', dir, file), 'utf8')
            .replace('<svg', `<svg width="${size}" height="${size}"`);
        await page.setViewportSize({ width: size, height: size });
        await page.setContent(`<!doctype html><style>html,body{margin:0;background:transparent}svg{display:block}</style>${svg}`);
        const out = join(OUT, file.replace(/\.svg$/, '.png'));
        await page.locator('svg').screenshot({ path: out, omitBackground: true });
        console.log('wrote', out);
    }
}
await browser.close();
