import test from 'node:test';
import assert from 'node:assert/strict';
import {PRESETS,normalizeTheme,THEME_SETTINGS} from '../shared/theme-schema.mjs';

test('showcase preset: same design, store mode showcase with the Jack Studio Club buy link', () => {
 const base=normalizeTheme(PRESETS['jack-studio-2026'].build()),show=normalizeTheme(PRESETS['jack-studio-2026-showcase'].build());
 assert.equal(base.settings.store_mode,'shop');
 assert.equal(show.settings.store_mode,'showcase');
 assert.equal(show.settings.buy_link,'https://club.jackstudio.com.my/');
 assert.deepEqual(show.sections.map(s=>s.type),base.sections.map(s=>s.type));
});

test('existing themes without the new settings keep the online shop', () => {
 const t=PRESETS['jack-studio-2026'].build();
 for(const k of ['store_mode','buy_label','buy_link'])delete t.settings[k];
 assert.equal(normalizeTheme(t).settings.store_mode,'shop');
 assert.ok(THEME_SETTINGS.some(f=>f.key==='store_mode'));
});

test('store mode only accepts shop or showcase, buy link must be https or a path', () => {
 const t=PRESETS['jack-studio-2026-showcase'].build();
 assert.throws(()=>normalizeTheme({...t,settings:{...t.settings,store_mode:'other'}}));
 assert.throws(()=>normalizeTheme({...t,settings:{...t.settings,buy_link:'javascript:alert(1)'}}));
});
