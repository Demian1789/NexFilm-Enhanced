const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
    applyStatusMToPrintingDensity,
    getNeutralExposureOffsets,
    trimDensityEndpoints,
} = require('./density-math.js');

const raw = [1.22, 1.20, 1.15];
const window = trimDensityEndpoints([0.10, 0.16, 0.29], [1.23, 1.36, 1.65], 0.06, -0.03);
const limit = 0.5;

for (const legacy of [true, false]) {
    test(`a bright cloud balances in the ${legacy ? 'legacy' : 'modern'} rendering window`, () => {
        const masterDensity = legacy ? 0.12 : 0;
        const currentExposure = [0, -0.03, 0];
        const density = legacy ? applyStatusMToPrintingDensity(raw) : raw;
        const offsets = getNeutralExposureOffsets(raw, {
            legacy, ...window, masterDensity, currentExposure, limit,
        });
        assert.ok(offsets);
        assert.ok(offsets.every(value => Math.abs(value) <= limit));
        assert.ok(Math.abs(offsets[1] - currentExposure[1]) < 1e-9);
        const rendered = density.map((value, i) => (value + offsets[i] + masterDensity - window.dMin[i])
            / (window.dMax[i] - window.dMin[i]));
        assert.ok(Math.max(...rendered) - Math.min(...rendered) < 1e-9, rendered.join(', '));
        assert.ok(rendered[1] > 0.7 && rendered[1] < 1);
    });
}

test('uses a common achievable white instead of clipping individual sliders', () => {
    const offsets = getNeutralExposureOffsets([1.44, 0.98, 0.62], {
        legacy: false, dMin: [0, 0, 0], dMax: [1, 1, 1],
        masterDensity: 0, currentExposure: [0, 0.25, 0], limit,
    });
    assert.ok(offsets);
    const normalized = [1.44, 0.98, 0.62].map((value, i) => value + offsets[i]);
    assert.ok(normalized.every(value => Math.abs(value - 1) < 1e-9));
});

test('does not apply an impossible neutral correction or use a collapsed window', () => {
    const options = {
        legacy: false, dMin: [0, 0, 0], dMax: [1, 1, 1],
        masterDensity: 0, currentExposure: [0, 0, 0], limit,
    };
    assert.equal(getNeutralExposureOffsets([1.6, 0.6, 0.3], options), null);
    assert.equal(getNeutralExposureOffsets(raw, { ...options, dMax: [1, 0, 1] }), null);
});

