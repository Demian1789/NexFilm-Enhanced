const { readFileSync } = require('node:fs');
const assert = require('node:assert/strict');
const { test } = require('node:test');

const html = readFileSync(__dirname + '/index.html', 'utf8');
const i18n = readFileSync(__dirname + '/i18n.js', 'utf8');

test('the inspector presents Tone before Color and calls it 影调', () => {
    const tabs = [...html.matchAll(/data-inspector-tab="([^"]+)"/g)].map(match => match[1]);
    assert.deepEqual(tabs, ['develop', 'tone', 'color', 'tools', 'frame', 'masks']);
    assert.match(i18n, /'inspector\.tone': '影调'/);
});

test('the scroll slider controls the scrollable inspector content', () => {
    const slider = html.match(/<button id="develop-module-slider"[^>]+>/)[0];
    assert.match(slider, /aria-controls="inspector-controls"/);
    assert.doesNotMatch(html, /class="module-nav-btn[^"]*" data-target=/);
});

test('tone section navigation follows the visible control order', () => {
    const sections = [...html.matchAll(/id="(inspector-[^"]+)" data-inspector-page="tone"/g)].map(match => match[1]);
    assert.deepEqual(sections, ['inspector-curve', 'inspector-aesthetics', 'inspector-print']);
});
