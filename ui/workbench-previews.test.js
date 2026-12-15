const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createWorkbenchPreviewQueue } = require('./develop-interactions.js');

test('prioritizes the selected and visible frames and continues through failures', async () => {
    const calls = [];
    const published = [];
    const queue = createWorkbenchPreviewQueue({
        priority: () => ['selected', 'visible'],
        async prepare(id) {
            calls.push(id);
            if (id === 'visible') throw new Error('broken source');
            return id;
        },
        publish: id => published.push(id),
        onError: () => {},
    });

    await queue.update('roll-1', ['hidden', 'visible', 'selected', 'last']);
    await queue.update('roll-1', ['hidden', 'visible', 'selected', 'last', 'new']);
    assert.deepEqual(calls, ['selected', 'visible', 'hidden', 'last', 'new']);
    assert.deepEqual(published, ['selected', 'hidden', 'last', 'new']);
});

test('ignores the previous workspace result and replaces its queued frames', async () => {
    const calls = [];
    const published = [];
    let resolveFirst;
    const queue = createWorkbenchPreviewQueue({
        priority: () => [],
        async prepare(id) {
            calls.push(id);
            if (id === 'old') return new Promise(resolve => { resolveFirst = resolve; });
            return id;
        },
        publish: id => published.push(id),
        onError: () => {},
    });

    queue.update('roll-1', ['old', 'never']);
    await Promise.resolve();
    const finished = queue.update('roll-2', ['new']);
    resolveFirst('old');
    await finished;
    assert.deepEqual(calls, ['old', 'new']);
    assert.deepEqual(published, ['new']);
});
