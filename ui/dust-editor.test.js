const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function element() {
    const listeners = new Map();
    return {
        classList: { toggle() {} },
        style: {},
        addEventListener(name, run) { listeners.set(name, run); },
        fire(name, event) { listeners.get(name)(event); },
        setAttribute() {},
    };
}

const controls = Object.fromEntries(['tool', 'compare', 'marks', 'size', 'number'].map(name => [name, element()]));
controls.size.value = '20';
controls.marks.checked = true;
const panel = { querySelector: selector => controls[selector.slice(11, -1)] };
const wrapper = {
    ...element(),
    children: [],
    clientWidth: 100,
    append(child) { this.children.push(child); },
    setPointerCapture() {},
    hasPointerCapture() { return false; },
    getBoundingClientRect() { return { left: 40, top: 25, width: 200, height: 100 }; },
};
const canvas = {
    style: {},
    clientWidth: 100,
    clientHeight: 50,
    getBoundingClientRect: () => wrapper.getBoundingClientRect(),
};
const paint = [];
const context2d = {
    clearRect() { paint.length = 0; },
    beginPath() {},
    moveTo(x, y) { paint.push(['from', x, y]); },
    lineTo(x, y) { paint.push(['to', x, y]); },
    arc(x, y) { paint.push(['dot', x, y]); },
    stroke() {},
    fill() {},
};
const document = {
    ...element(),
    createElement: () => ({ style: {}, setAttribute() {}, getContext: () => context2d }),
};
const window = element();
vm.runInNewContext(fs.readFileSync(__dirname + '/dust-editor.js', 'utf8'), { document, window });
const frame = { id: 'a', canEdit: true, scale: [2, 1], passSize: [100, 50], toSource: p => p, fromSource: p => p };
const editor = window.NexFilmDust.mount({
    panel, wrapper, canvas: () => canvas, context: () => frame,
    begin() {}, changed() {}, refresh() {},
});
const marks = wrapper.children.find(child => child.className === 'dust-marks');
assert.ok(marks, 'repair strokes need their own preview layer');

function pointer(name, x, y) {
    wrapper.fire(name, { button: 0, pointerId: 1, clientX: x, clientY: y, preventDefault() {}, stopImmediatePropagation() {} });
}

controls.tool.fire('click');
pointer('pointerdown', 90, 50);
assert.equal(marks.hidden, false);
assert.deepEqual(paint, [['dot', 25, 12.5]]);
pointer('pointermove', 140, 75);
assert.deepEqual(paint, [['from', 25, 12.5], ['to', 50, 25]]);
pointer('pointerup', 140, 75);
editor.tick();
assert.equal(editor.value.length, 1);
assert.deepEqual(paint, [['from', 25, 12.5], ['to', 50, 25]]);
pointer('pointerdown', 90, 50);
pointer('pointercancel', 90, 50);
assert.deepEqual(paint, [['from', 25, 12.5], ['to', 50, 25]]);
controls.compare.fire('keydown', { key: ' ', preventDefault() {} });
editor.tick();
assert.equal(marks.hidden, true);
controls.compare.fire('keyup');
editor.tick();
assert.equal(marks.hidden, false);
controls.marks.checked = false;
controls.marks.fire('change');
assert.equal(marks.hidden, true);
controls.marks.checked = true;
controls.marks.fire('change');
assert.equal(marks.hidden, false);
frame.id = 'b';
editor.restore([], 'b');
editor.tick();
assert.equal(marks.hidden, true);
editor.restore([{ points: [[0.5, 0.5]], radius: 0.01 }], 'b');
canvas.style.objectFit = 'cover';
frame.passSize = [200, 50];
frame.fromSource = ([x, y]) => [x + 0.125, y];
editor.tick();
assert.deepEqual(paint, [['dot', 75, 25]]);
