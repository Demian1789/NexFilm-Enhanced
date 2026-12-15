const { test } = require('node:test');
const assert = require('node:assert/strict');
const { defaults, normalize, weights, handlePositions, graphProjection } = require('./tonal-balance.js');

test('old stored edits use neutral gains and valid default ranges', () => {
    assert.deepEqual(normalize(undefined), defaults());
    const normalized = normalize({
        bands: [{ range: [200, -10, 101, 0], rgb: [-300, 50, null] }],
        preserve_luminance: false,
    });
    assert.deepEqual(normalized.bands[0], { range: [33, 2, 100, 0.25], rgb: [-100, 50, 0] });
    assert.equal(normalized.preserve_luminance, false);
});

test('graph weights stay continuous and normalize when the ranges are narrow', () => {
    const { bands } = defaults();
    const at = x => weights(bands, x);
    assert.deepEqual(at(0), [1, 0, 0]);
    assert.deepEqual(at(100), [0, 0, 1]);
    for (const band of bands) band.range.splice(1, 3, 2, 2, 0.25);
    let previous = at(0);
    for (let index = 1; index <= 10000; index++) {
        const actual = at(index / 100);
        assert.ok(actual.every((value, band) => value >= -1e-12 && Math.abs(value - previous[band]) < 0.15));
        assert.ok(Math.abs(actual.reduce((sum, value) => sum + value, 0) - 1) < 1e-12);
        previous = actual;
    }
});

test('independent handles affect only their selected side before normalization', () => {
    const { bands } = defaults();
    const initial = weights(bands, 26);
    const right = weights(bands, 62);
    bands[1].range[1] = 65;
    assert.ok(weights(bands, 26)[1] > initial[1]);
    assert.deepEqual(weights(bands, 62), right);
});

test('range dots follow the softened transition and share the plotted coordinates', () => {
    const [center, left, right] = handlePositions([50, 24, 18, 1.5]);
    assert.deepEqual([center, left, right], [50, 14, 77]);
    assert.deepEqual(handlePositions([32, 100, 100, 2]), [32, 0, 100]);
    const plot = graphProjection(440, 210);
    for (const point of [0, left, center, right, 100]) {
        assert.ok(Math.abs(plot.luminance(plot.x(point)) - point) < 1e-8);
    }
    assert.equal(plot.y(1), plot.top);
    assert.equal(plot.y(0), plot.bottom);
});
