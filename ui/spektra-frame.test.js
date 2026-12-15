const { readFileSync } = require('node:fs');
const assert = require('node:assert/strict');
const html = readFileSync('ui/index.html', 'utf8');
for (const name of ['format', 'view', 'gate', 'holes', 'follow_crop', 'stock', 'frame_number', 'fog', 'leaks', 'date_active', 'date_face', 'date_order', 'date_data', 'date_placement', 'date_corner']) {
    assert.ok(html.includes('data-spektra-key="' + name + '"'), 'missing Spektra control: ' + name);
}

const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

test('key film edge parameters pair a number input with a matching range', () => {
    for (const key of ['frame_number', 'fog', 'leaks']) {
        const controls = html.match(new RegExp('<input[^>]*data-spektra-key="' + key + '"[^>]*>', 'g')) || [];
        assert.equal(controls.length, 2, key);
        for (const attr of ['min', 'max', 'step']) {
            assert.equal(controls[0].match(new RegExp(attr + '="([^"]+)"'))[1],
                controls[1].match(new RegExp(attr + '="([^"]+)"'))[1], key + ' ' + attr);
        }
        assert.ok(controls.some(control => control.includes('type="range"')));
        assert.ok(controls.some(control => control.includes('type="number"')));
    }
});

test('the previous decoded frame and its layout stay visible until the next image is ready', async () => {
    const script = readFileSync('ui/main.js', 'utf8');
    const start = script.indexOf('function currentFilmFramePreview(');
    const timers = new Map();
    let timerId = 0;
    let resolveDecode;
    const context = {
        framePreviewRequest: null,
        visibleFilmFrame: null,
        activeId: 'photo-a',
        originalNegativeView: false,
        isPerspectiveMode: false,
        fullFrameEditView: () => false,
        current_geom: { crop_rect: { width: 1, height: 1 }, angle: 0, rotate_90_count: 0 },
        frameEditor: { value: { kind: 'film135' }, setActive() {}, setStatus() {} },
        framePreviewImage: { src: '' },
        window: {
            clearTimeout: id => timers.delete(id),
            setTimeout: callback => { timers.set(++timerId, callback); return timerId; },
        },
        Image: class { decode() { return new Promise(resolve => { resolveDecode = resolve; }); } },
        invoke: async (_name, { frame }) => ({ width: 30, height: 20, png: frame.kind }),
        updateCanvasTransform() {},
        requestRender() {},
    };
    runInNewContext(script.slice(start, script.indexOf('function updateCanvasTransform', start)), context);
    const preview = () => context.currentFilmFramePreview(20, 10);
    async function startRender() {
        const [id, callback] = timers.entries().next().value;
        timers.delete(id);
        const rendered = callback();
        await new Promise(setImmediate);
        return { done: rendered };
    }
    assert.equal(preview(), null);
    const first = await startRender();
    resolveDecode();
    await first.done;
    assert.equal(preview().png, 'film135');
    context.frameEditor.value = { kind: 'film120' };
    assert.equal(preview()?.png, 'film135');
    const next = await startRender();
    assert.equal(preview()?.png, 'film135');
    resolveDecode();
    await next.done;
    assert.equal(preview().png, 'film120');
    context.activeId = 'photo-b';
    assert.equal(preview(), null);
    context.frameEditor.value = { kind: 'off' };
    assert.equal(preview(), null);
});
