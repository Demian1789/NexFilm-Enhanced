const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { chromium } = require('playwright-core');

const root = path.resolve(__dirname, '..');
const exe = path.resolve(process.argv[2] || path.join(root, 'target/debug/nexfilm_engine.exe'));
const advancedChecks = process.argv.includes('--advanced');
const raws = process.argv.slice(3).filter(file => file !== '--advanced').map(file => path.resolve(file));
const scratch = path.join(root, 'target', 'negative-workflow-smoke');
fs.mkdirSync(scratch, { recursive: true });
const run = fs.mkdtempSync(path.join(scratch, 'run-'));
const out = path.join(run, 'export');
fs.mkdirSync(out);
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const rawDigests = new Map(raws.map(file => [file, digest(file)]));

function fixture(file) {
    const width = 720;
    const height = 480;
    const rowBytes = width * 6;
    const tags = [
        [256, 4, 1, width], [257, 4, 1, height], [258, 3, 3, 134], [259, 3, 1, 1],
        [262, 3, 1, 2], [273, 4, 1, 140], [277, 3, 1, 3], [278, 4, 1, height],
        [279, 4, 1, rowBytes * height], [284, 3, 1, 1],
    ];
    const buffer = Buffer.alloc(140 + rowBytes * height);
    buffer.write('II');
    buffer.writeUInt16LE(42, 2);
    buffer.writeUInt32LE(8, 4);
    buffer.writeUInt16LE(tags.length, 8);
    tags.forEach(([tag, kind, count, value], index) => {
        const offset = 10 + index * 12;
        buffer.writeUInt16LE(tag, offset);
        buffer.writeUInt16LE(kind, offset + 2);
        buffer.writeUInt32LE(count, offset + 4);
        buffer.writeUInt32LE(value, offset + 8);
    });
    [134, 136, 138].forEach(offset => buffer.writeUInt16LE(16, offset));
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const density = x > 86 && x < 637 && y > 72 && y < 408
                ? 0.22 * Math.pow(0.04 / 0.22, (x - 86) / 551) : 1;
            [0.80, 0.47, 0.26].forEach((base, channel) => {
                const samplePatch = x >= 12 && x <= 76 && y >= 31 && y <= 63;
                const tint = samplePatch ? [0.85, 1, 1.16][channel] : 1;
                const value = base * density * tint;
                const encoded = value < 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055;
                buffer.writeUInt16LE(Math.round(encoded * 65535), 140 + y * rowBytes + x * 6 + channel * 2);
            });
        }
    }
    fs.writeFileSync(file, buffer);
}

function tiffInfo(file, positions = []) {
    const bytes = fs.readFileSync(file);
    assert.equal(bytes.toString('ascii', 0, 2), 'II');
    const ifd = bytes.readUInt32LE(4);
    const entries = new Map();
    for (let index = 0; index < bytes.readUInt16LE(ifd); index++) {
        const offset = ifd + 2 + index * 12;
        entries.set(bytes.readUInt16LE(offset), offset);
    }
    const field = tag => {
        const at = entries.get(tag);
        return bytes.readUInt16LE(at + 2) === 3 && bytes.readUInt32LE(at + 4) === 1
            ? bytes.readUInt16LE(at + 8) : bytes.readUInt32LE(at + 8);
    };
    const bitsOffset = field(258);
    const width = field(256);
    const height = field(257);
    const result = { width, height, bits: [0, 2, 4].map(i => bytes.readUInt16LE(bitsOffset + i)) };
    if (positions.length) {
        assert.equal(field(259), 1, 'parity fixture expects uncompressed pixels');
        const stripTag = entries.get(273);
        const stripCount = bytes.readUInt32LE(stripTag + 4);
        const stripOffsets = field(273);
        const rowsPerStrip = field(278);
        result.samples = positions.map(([u, v]) => {
            const [x, y] = [Math.floor(u * width), Math.floor(v * height)];
            const strip = Math.floor(y / rowsPerStrip);
            const base = stripCount === 1 ? stripOffsets : bytes.readUInt32LE(stripOffsets + strip * 4);
            const offset = base + ((y % rowsPerStrip) * width + x) * 6;
            return [0, 2, 4].map(channel => Math.round(bytes.readUInt16LE(offset + channel) / 257));
        });
    }
    return result;
}

async function privatePort() {
    const server = net.createServer();
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    await new Promise(resolve => server.close(resolve));
    return port;
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function start(suffix) {
    const port = await privatePort();
    const log = fs.openSync(path.join(run, 'native-' + suffix + '.log'), 'w');
    const app = spawn(exe, [], {
        cwd: run, windowsHide: true, stdio: ['ignore', log, log],
        env: {
            ...process.env,
            APPDATA: path.join(run, 'appdata'),
            LOCALAPPDATA: path.join(run, 'local'),
            WEBVIEW2_USER_DATA_FOLDER: path.join(run, 'webview'),
            WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + port,
        },
    });
    fs.closeSync(log);
    let browser;
    try {
        const endpoint = 'http://127.0.0.1:' + port;
        for (let retry = 0; retry < 100; retry++) {
            if (app.exitCode !== null) throw Error('NexFilm exited with ' + app.exitCode);
            const response = await fetch(endpoint + '/json/version').catch(() => null);
            if (response?.ok) break;
            await delay(200);
        }
        browser = await chromium.connectOverCDP(endpoint, { timeout: 10000 });
        const context = browser.contexts()[0];
        const page = context.pages()[0] || await context.waitForEvent('page');
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('console', message => {
            if (message.type() === 'error' || message.type() === 'warning') {
                fs.appendFileSync(path.join(run, 'webview-' + suffix + '.log'), message.text() + '\n');
            }
        });
        await page.waitForFunction(() => typeof selectImage === 'function' && !!window.__TAURI__?.core);
        return { app, browser, page, errors };
    } catch (error) {
        await browser?.close().catch(() => {});
        app.kill();
        throw error;
    }
}

async function stop(session) {
    if (!session) return;
    await session.browser.close().catch(() => {});
    if (session.app.exitCode === null) {
        const exited = new Promise(resolve => session.app.once('exit', resolve));
        session.app.kill();
        await Promise.race([exited, delay(3000)]);
    }
}

async function closeNormally(session) {
    const { app } = session;
    const result = spawnSync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        'if (!(Get-Process -Id ' + app.pid + ').CloseMainWindow()) { exit 1 }',
    ], { windowsHide: true, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    if (app.exitCode === null) {
        const exited = new Promise(resolve => app.once('exit', () => resolve(true)));
        assert.ok(await Promise.race([exited, delay(12000).then(() => false)]),
            'The native window should close after flushing the current edit');
    }
    assert.equal(app.exitCode, 0);
}

async function select(page, id) {
    const start = performance.now();
    await page.evaluate(async id => {
        switchView('develop');
        await selectImage(id, { force: true });
    }, id);
    try {
        await page.waitForFunction(id => activeId === id && activeProxyIsFull && proxyWidth > 0, id, { timeout: 15000 });
    } catch (error) {
        const state = await page.evaluate(id => ({
            id, activeId, activeProxyIsFull, proxyWidth, webGLContextLost,
            active: findKnownItem(activeId)?.file_path, wanted: findKnownItem(id)?.file_path,
            pendingSelectId, lastError: document.querySelector('#loading-proxy-ui')?.textContent?.trim(),
        }), id);
        throw new Error(JSON.stringify(state), { cause: error });
    }
    return Math.round(performance.now() - start);
}

async function exportTiff(page, id, stem, positions = [], longEdge = 0) {
    const start = performance.now();
    const result = await page.evaluate(async ({ id, outputDir, stem, longEdge }) => {
        await flushPendingBackendSync();
        try {
            return await invoke('batch_export_images', {
                exportIds: [id], outputDir, format: 'tiff16', colorSpace: 'srgb',
                resizeMode: longEdge ? 'long_edge' : 'original', longEdge, allowUpscale: false, sharpening: 'none',
                namingTemplate: stem, conflictPolicy: 'unique', quality: 100, writeExif: false,
            });
        } finally {
            clearExportProgress();
        }
    }, { id, outputDir: out, stem, longEdge });
    assert.equal(result.exported, 1, JSON.stringify(result));
    return { millis: Math.round(performance.now() - start), ...tiffInfo(path.join(out, stem + '.tiff'), positions) };
}

async function verifyMasks(page, id) {
    const positions = [[0.50, 0.50], [0.12, 0.20]];
    const baseline = await exportTiff(page, id, 'local-no-mask', positions);
    await page.locator('[data-inspector-tab="masks"]').click();
    await page.locator('[data-local-mask-new]').click();
    await page.locator('[data-local-mask-action="brush"]').click();
    const { x, y, width, height } = await page.locator('#preview-canvas').boundingBox();
    await page.mouse.move(x + width * 0.45, y + height * 0.50);
    await page.evaluate(() => {
        window.brushPaintSamples = [];
        const trackPaint = () => {
            const started = performance.now();
            requestAnimationFrame(() => window.brushPaintSamples.push(performance.now() - started));
        };
        window.trackBrushPaint = trackPaint;
        window.addEventListener('pointermove', trackPaint, true);
    });
    await page.mouse.down();
    await page.mouse.move(x + width * 0.56, y + height * 0.50, { steps: 24 });
    await page.mouse.up();
    const paint = await page.evaluate(() => {
        window.removeEventListener('pointermove', window.trackBrushPaint, true);
        return window.brushPaintSamples.slice().sort((a, b) => a - b);
    });
    assert.ok(paint.length >= 20, 'The brush timing probe should observe native pointer motion');
    const exposure = page.locator('[data-local-mask-range="exposure"]');
    await exposure.evaluate(input => {
        input.value = 1;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.waitForSelector('#preview-local-masks[data-render-state="ready"]:not([hidden])');
    await page.locator('[data-local-mask-overlay]').check();
    await page.waitForSelector('#preview-local-masks[data-render-state="ready"][data-mask-overlay="true"]');
    await page.screenshot({ path: path.join(run, 'brush-overlay.png') });
    await page.locator('[data-local-mask-overlay]').uncheck();
    const edited = await exportTiff(page, id, 'local-masked', positions);
    assert.ok(edited.samples[0].some((value, channel) => value > baseline.samples[0][channel]));
    assert.deepEqual(edited.samples[1], baseline.samples[1], 'A local brush affects only its own pixels');
    const masks = await page.evaluate(() => saveCurrentState().masks);
    assert.equal(masks[0].components[0].kind, 'brush');
    assert.equal(masks[0].adjustments.exposure, 1);
    return { baseline, edited, mask: masks[0], brushFrameDelay: { samples: paint.length, p95: paint[Math.ceil(paint.length * 0.95) - 1] } };
}

async function saveAndSynchronizeAdvanced(page, targetId) {
    await page.locator('[data-inspector-tab="frame"]').click();
    await page.locator('#frame-kind').selectOption('film135');
    const updated = await page.evaluate(async targetId => {
        await flushActiveImageState();
        const key = id => {
            const item = findKnownItem(id);
            return { roll_id: item.roll_id, file_path: item.file_path };
        };
        return invoke('batch_copy_settings', {
            source: key(activeId), targets: [key(targetId)], modules: ['frame', 'masks'],
        });
    }, targetId);
    assert.equal(updated.updated, 1);
    await select(page, targetId);
    const copied = await page.evaluate(() => {
        const { frame, masks } = saveCurrentState();
        return { frame, masks };
    });
    assert.equal(copied.frame.kind, 'film135');
    assert.equal(copied.masks[0].components[0].kind, 'brush');
    return copied;
}

async function verifyOfflineObject(page) {
    const result = await page.evaluate(async () => {
        renderWebGL();
        const preview = document.createElement('canvas');
        const scale = 1024 / Math.max(previewCanvas.width, previewCanvas.height);
        preview.width = Math.max(1, Math.round(previewCanvas.width * scale));
        preview.height = Math.max(1, Math.round(previewCanvas.height * scale));
        preview.getContext('2d').drawImage(previewCanvas, 0, 0, preview.width, preview.height);
        const image = preview.toDataURL('image/jpeg');
        const box = [0.25, 0.46, 0.84, 0.99];
        const now = performance.now();
        const first = await invoke('infer_local_mask', { image, request: { kind: 'object', box } });
        const refinedAt = performance.now();
        const second = await invoke('infer_local_mask', {
            image, request: { kind: 'object', box, positive: [[0.60, 0.65]], negative: [[0.82, 0.86]] },
        });
        const refinementMillis = performance.now() - refinedAt;
        const sceneMasks = {};
        for (const label of ['sky', 'mountain', 'building']) {
            const result = await invoke('infer_local_mask', { image, request: { kind: 'semantic', label } });
            sceneMasks[label] = result.masks[0]?.png;
        }
        const depth = await invoke('infer_local_mask', { image, request: { kind: 'depth', far: 0.12, near: 0.68 } });
        sceneMasks.depth = depth.masks[0]?.png;
        return { image, first, second, firstMillis: refinedAt - now, refinementMillis, sceneMasks };
    });
    const mask = result.first.masks[0]?.png;
    const refined = result.second.masks[0]?.png;
    assert.ok(mask?.startsWith('data:image/png;base64,') && refined?.startsWith('data:image/png;base64,'));
    assert.notEqual(mask, refined, 'Negative point should change the actual matte');
    const writeImage = (name, data) => fs.writeFileSync(path.join(run, name), Buffer.from(data.split(',')[1], 'base64'));
    writeImage('offline-object-input.jpg', result.image);
    writeImage('offline-object-initial.png', mask);
    writeImage('offline-object-refined.png', refined);
    const classes = Object.entries(result.sceneMasks);
    assert.equal(new Set(classes.map(([, data]) => data)).size, classes.length);
    for (const [label, data] of classes) {
        assert.ok(data?.startsWith('data:image/png;base64,'), label + ' must return a matte');
        writeImage('offline-' + label + '.png', data);
    }
    await page.locator('[data-inspector-tab="masks"]').click();
    await page.locator('[data-local-mask-action="object"]').click();
    await page.locator('[data-local-mask-action="rough"]').click();
    const { x, y, width, height } = await page.locator('#preview-canvas').boundingBox();
    await page.mouse.move(x + width * 0.54, y + height * 0.75);
    await page.mouse.down();
    await page.mouse.move(x + width * 0.66, y + height * 0.81, { steps: 10 });
    await page.mouse.up();
    await page.locator('[data-local-mask-action="ready"]').click();
    await page.waitForFunction(() => saveCurrentState().masks?.some(mask =>
        mask.components.some(component => component.kind === 'ai' && component.png)));
    await page.waitForSelector('#preview-local-masks[data-render-state="ready"][data-mask-overlay="true"]');
    const roughCoverage = await page.evaluate(async () => {
        const mask = saveCurrentState().masks.find(entry => entry.components.some(component => component.kind === 'ai'));
        const component = mask.components.find(component => component.kind === 'ai');
        const image = new Image();
        image.src = component.png;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0);
        return [[0.54, 0.56], [0.62, 0.9], [0.82, 0.51]].map(point => {
            const [u, v] = localMaskContext().toSource(point);
            return ctx.getImageData(Math.floor(u * canvas.width), Math.floor(v * canvas.height), 1, 1).data[0];
        });
    });
    assert.ok(roughCoverage[0] > 230 && roughCoverage[1] > 230 && roughCoverage[2] < 20,
        'A rough brush over the wall must cover the roof and wall and exclude the sky: ' + roughCoverage);
    await page.screenshot({ path: path.join(run, 'offline-object-workbench.png') });
    await page.evaluate(() => flushPendingBackendSync());
    return {
        model: result.second.model,
        provider: result.second.provider,
        verifiedSceneMasks: classes.map(([label]) => label),
        roughCoverage,
        firstMillis: result.firstMillis,
        refinementMillis: result.refinementMillis,
    };
}

async function verifyFrames(page, id) {
    const [center, corner] = [[0.5, 0.5], [0.005, 0.005]];
    const baseline = await exportTiff(page, id, 'frames-none', [center]);
    await page.locator('[data-inspector-tab="frame"]').click();
    const select = page.locator('#frame-kind');
    await select.selectOption('solid');
    await page.waitForFunction(() => {
        const image = document.querySelector('#preview-film-frame');
        return !image.hidden && image.complete && image.naturalWidth > 0;
    });
    const solid = await exportTiff(page, id, 'frames-solid', [center, corner]);
    assert.ok(solid.width > baseline.width && solid.height > baseline.height);
    assert.deepEqual(solid.samples[0], baseline.samples[0]);
    assert.deepEqual(solid.samples[1], [255, 255, 255]);
    await page.screenshot({ path: path.join(run, 'solid-frame.png') });
    const film = [];
    for (const kind of ['film135', 'film135_half', 'film120']) {
        await select.selectOption(kind);
        const result = await exportTiff(page, id, 'frames-' + kind, [center, corner], 384);
        assert.equal(Math.max(result.width, result.height), 384);
        film.push(result);
    }
    const png = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = 160;
        canvas.height = 100;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#286080';
        ctx.fillRect(0, 0, 160, 100);
        ctx.clearRect(16, 12, 128, 76);
        return canvas.toDataURL().split(',')[1];
    });
    await select.selectOption('custom');
    await page.locator('#frame-file').setInputFiles({
        name: 'test-frame.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64'),
    });
    await page.waitForFunction(() => frameEditor.value.custom?.png);
    const scan = await exportTiff(page, id, 'frames-scan', [center, corner]);
    assert.deepEqual(scan.samples[0], baseline.samples[0]);
    assert.deepEqual(scan.samples[1], [40, 96, 128]);
    await select.selectOption('off');
    await page.evaluate(() => flushPendingBackendSync());
    await page.locator('[data-inspector-tab="develop"]').click();
    return { baseline, solid, film, scan };
}

(async () => {
    const negative = path.join(run, 'synthetic-negative.tiff');
    const second = path.join(run, 'second-negative.tiff');
    fixture(negative);
    fixture(second);
    let session = await start('first');
    try {
        const { page } = session;
        const paths = [negative, second, ...raws];
        await page.evaluate(async paths => {
            const roll = {
                roll_id: 'negative-workflow-smoke', format: '135', date: '2026-12-02',
                film_stock: 'verification', camera: '', image_paths: paths,
            };
            await beginWorkingImport(roll.roll_id, paths);
            await invoke('import_roll', { roll, paths });
        }, paths);
        for (let attempt = 0; attempt < 150; attempt++) {
            const available = await page.evaluate(async () => {
                const items = await invoke('get_roll_filmstrip', { rollId: 'negative-workflow-smoke' });
                return items.filter(item => item.state_available && !item.file_missing).length;
            });
            if (available === paths.length) break;
            assert.ok(attempt < 149, 'Import did not produce all requested files');
            await delay(200);
        }
        const items = await page.evaluate(async () => {
            const rollId = 'negative-workflow-smoke';
            const items = await invoke('get_roll_filmstrip', { rollId });
            rememberItems(items);
            allLibraryItems = items;
            await renderLibraryAndFilmstrip(true);
            return items;
        });
        const source = items.find(item => item.file_path.endsWith('synthetic-negative.tiff'));
        const target = items.find(item => item.file_path.endsWith('second-negative.tiff'));
        assert.ok(source && target, JSON.stringify(items.map(item => item.file_path)));
        const syntheticPreviewMillis = await select(page, source.id);
        if (await page.locator('#btn-confirm-calibration').isVisible()) {
            await page.locator('#btn-confirm-calibration').click();
            await page.waitForFunction(() => !isCalibrationMode && current_geom.calibration_confirmed);
        }
        const clickInvert = async () => {
            await page.locator('#btn-auto-color').click();
            await page.waitForFunction(() => !developColorOperation);
            assert.ok(await page.evaluate(() => proxyHasAnalyzedBase && !originalNegativeView),
                'Auto Invert must reveal the positive even from the full-negative view');
        };
        const resetColor = async () => {
            await page.locator('#btn-reset-color').click();
            await page.locator('#btn-confirm-ok').click();
            await page.waitForFunction(() => !developColorOperation);
            assert.ok(await page.evaluate(() => !proxyHasAnalyzedBase && !btnAutoColor.disabled),
                'Reset must leave the negative visible and make Auto Invert available again');
        };
        await page.locator('#inspector-film-base summary').click();
        await page.locator('#film-base-negative').click();
        await page.waitForFunction(() => originalNegativeView);
        await clickInvert();
        const before = await exportTiff(page, source.id, 'full-film-inversion', [[0.70, 0.48]]);
        const fullRange = await page.evaluate(() => [currentDMin, currentDMax]);
        const frames = advancedChecks ? await verifyFrames(page, source.id) : null;
        assert.equal(await page.locator('#invert-region').count(), 0);
        const setArea = async points => {
            await page.locator('#btn-recalibrate').click();
            await page.evaluate(points => { calibrationPoints = points; updateCalibrationPolygon(); }, points);
            await page.locator('#btn-confirm-calibration').click();
            await page.waitForFunction(() => !isCalibrationMode && current_geom.calibration_confirmed);
        };
        await setArea([[0.24, 0.29], [0.44, 0.29], [0.44, 0.68], [0.24, 0.68]]);
        await resetColor();
        await clickInvert();
        const localRange = await page.evaluate(() => [currentDMin, currentDMax]);
        assert.notDeepEqual(localRange, fullRange, 'Film Area must affect the computed endpoints');
        const after = await exportTiff(page, source.id, 'selected-film-area', [[0.70, 0.48]]);
        assert.deepEqual([after.width, after.height], [before.width, before.height]);
        assert.notDeepEqual(after.samples, before.samples, 'the inversion must reach outside the Film Area');
        await setArea([[0, 0], [1, 0], [1, 1], [0, 1]]);
        await resetColor();
        if (await page.locator('#inspector-film-base').evaluate(el => el.open)) {
            await page.locator('#inspector-film-base summary').click();
        }

        await page.evaluate(async () => {
            current_geom = NexFilmGeometry.normalizeGeometryState({
                ...current_geom, rotate_90_count: 1,
                crop_rect: { x: 0.25, y: 0.22, width: 0.5, height: 0.56 },
            });
            await persistGeometryQueued(activeId, current_geom);
            updateCanvasTransform();
            requestRender();
        });
        await page.locator('#inspector-film-base summary').click();
        await page.locator('#film-base-region').click();
        const rect = await page.locator('#preview-canvas').boundingBox();
        assert.ok(rect.width > rect.height, 'full negative must show the landscape source');
        await page.mouse.move(rect.x + rect.width * 0.02, rect.y + rect.height * 0.08);
        await page.mouse.down();
        await page.mouse.move(rect.x + rect.width * 0.10, rect.y + rect.height * 0.12, { steps: 5 });
        await page.mouse.up();
        await page.waitForFunction(() => !!manualFilmBase && proxyHasAnalyzedBase && !originalNegativeView);
        assert.match(await page.locator('#film-base-readout').innerText(), /RGB/);
        const filmBaseComparison = await page.evaluate(() => {
            const readPixel = () => {
                renderWebGL();
                const pixel = new Uint8Array(4);
                gl.readPixels(gl.drawingBufferWidth >> 1, gl.drawingBufferHeight >> 1,
                    1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
                return Array.from(pixel).slice(0, 3);
            };
            const sample = manualFilmBase;
            const sampled = readPixel();
            manualFilmBase = null;
            const automatic = readPixel();
            manualFilmBase = sample;
            requestRender();
            return { automatic, sampled, domain: currentFilmBaseDomain(), sample,
                contract: currentPipelineContract, base: currentBaseDensity };
        });
        const colorDifference = filmBaseComparison.sampled.map((value, i) => value - filmBaseComparison.automatic[i]);
        assert.ok(colorDifference.some(delta => delta !== 0), JSON.stringify(filmBaseComparison));
        assert.ok(colorDifference.every(delta => Math.abs(delta) <= 20), JSON.stringify(filmBaseComparison));
        await page.locator('#film-base-lock').check();
        const inspector = name => page.locator('#inspector-pages [data-inspector-tab="' + name + '"]').click();
        await inspector('tools');
        assert.ok(await page.locator('#inspector-detail').isVisible());
        assert.ok(!await page.locator('#inspector-tonal').isVisible());
        await inspector('tone');
        assert.ok(await page.locator('#inspector-aesthetics').isVisible());
        await inspector('color');
        assert.ok(!await page.locator('#inspector-lens').isVisible());
        await page.locator('#inspector-tonal summary').click();
        await page.locator('#tonal-bands button[data-band="2"]').click();
        await page.locator('#tonal-range').scrollIntoViewIfNeeded();
        const graph = await page.locator('#tonal-range').boundingBox();
        const handle = await page.evaluate(() => {
            const { bands } = tonalEditor.value;
            const canvas = document.getElementById('tonal-range');
            const center = bands[2].range[0];
            const weight = NexFilmTonalBalance.weights(bands, center)[2];
            const plot = NexFilmTonalBalance.graphProjection(canvas.width, canvas.height);
            return {
                startX: plot.x(center) / canvas.width,
                endX: plot.x(76) / canvas.width,
                y: plot.y(weight) / canvas.height,
            };
        });
        await page.mouse.move(graph.x + graph.width * handle.startX, graph.y + graph.height * handle.y);
        await page.mouse.down();
        await page.mouse.move(graph.x + graph.width * handle.endX, graph.y + graph.height * handle.y, { steps: 5 });
        await page.mouse.up();
        const outputs = page.locator('#tonal-controls .slider-value');
        await page.locator('#tonal-controls input.custom-range').first().scrollIntoViewIfNeeded();
        assert.equal(await outputs.first().innerText(), '76');
        const red = outputs.nth(4);
        await red.fill('75');
        await red.press('Enter');
        assert.equal(await red.innerText(), '+75');
        const sliderLayout = await page.locator('#tonal-controls').evaluate(group => {
            const row = group.firstElementChild;
            const slider = row.querySelector('input').getBoundingClientRect();
            const label = row.querySelector('label').getBoundingClientRect();
            const output = row.querySelector('.slider-value').getBoundingClientRect();
            const next = row.nextElementSibling.getBoundingClientRect();
            return slider.width >= group.clientWidth - 2 && slider.top >= label.bottom
                && output.left > label.right && next.top - row.getBoundingClientRect().bottom >= 12;
        });
        assert.ok(sliderLayout, 'tonal controls should use full-width Aesthetics slider rows');
        await page.evaluate(() => applyTheme('light'));
        await page.locator('#inspector-tonal').screenshot({ path: path.join(run, 'tonal-controls.png') });
        await page.locator('#tonal-mask').check();
        const maskPixel = await page.evaluate(() => {
            renderWebGL();
            const pixel = new Uint8Array(4);
            gl.readPixels(gl.drawingBufferWidth >> 1, gl.drawingBufferHeight >> 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
            return Array.from(pixel);
        });
        assert.ok(maskPixel[0] > 32 && Math.abs(maskPixel[0] - maskPixel[1]) <= 1
            && Math.abs(maskPixel[1] - maskPixel[2]) <= 1, JSON.stringify(maskPixel));
        await page.locator('#tonal-mask').uncheck();
        await page.evaluate(() => restoreEditHistory('undo'));
        assert.equal(await red.innerText(), '0');
        await page.evaluate(() => restoreEditHistory('redo'));
        assert.equal(await red.innerText(), '+75');
        const setSlider = async (selector, value) => page.locator(selector).evaluate((slider, value) => {
            slider.value = value;
            slider.dispatchEvent(new Event('input', { bubbles: true }));
        }, value);
        await page.locator('#tonal-global-tab').click();
        assert.ok(await page.locator('#temperature').isVisible());
        assert.ok(!await page.locator('#tonal-range').isVisible());
        await setSlider('#temperature', '0.04');
        await setSlider('#global-rgb-controls-0', '12');
        await page.locator('#inspector-hsl summary').click();
        const verifySwatches = async (selector, count) => {
            for (const theme of ['dark', 'light']) {
                await page.evaluate(theme => applyTheme(theme), theme);
                const colors = await page.locator(selector).evaluateAll(buttons => buttons.map(button => {
                    const displayed = getComputedStyle(button).backgroundColor;
                    const expected = document.createElement('span');
                    expected.style.backgroundColor = button.style.getPropertyValue('--color');
                    document.body.append(expected);
                    const target = getComputedStyle(expected).backgroundColor;
                    expected.remove();
                    return { displayed, target };
                }));
                assert.equal(colors.length, count);
                assert.equal(new Set(colors.map(({ displayed }) => displayed)).size, count);
                assert.ok(colors.every(({ displayed, target }) => displayed === target), JSON.stringify({ theme, colors }));
                if (selector === '#hsl-colors button') {
                    await page.locator('#hsl-colors').screenshot({ path: path.join(run, 'hsl-colors-' + theme + '.png') });
                }
            }
        };
        const hslButtons = page.locator('#hsl-colors button');
        await hslButtons.nth(3).click();
        await hslButtons.nth(3).hover();
        await verifySwatches('#hsl-colors button', 8);
        assert.equal(await page.locator('#hsl-current-color').innerText(),
            await page.evaluate(() => i18nText('color.green')));
        assert.equal(await hslButtons.nth(3).getAttribute('aria-pressed'), 'true');
        const hueTrack = page.locator('#hsl-controls-0');
        const gradient = () => hueTrack.evaluate(el => el.style.getPropertyValue('--hue-gradient'));
        assert.match(await gradient(), /90 .*120 .*150 /);
        for (const theme of ['dark', 'light']) {
            await page.evaluate(theme => applyTheme(theme), theme);
            await hueTrack.screenshot({ path: path.join(run, 'hsl-hue-' + theme + '.png') });
        }
        await hslButtons.first().click();
        assert.match(await gradient(), /330 .*0 .*30 /);
        await setSlider('#hsl-controls-1', '22');
        await setSlider('#hsl-controls-0', '15');
        await page.locator('#inspector-point-color > summary').click();
        await page.locator('#point-color-pick').click();
        const positive = await page.locator('#preview-canvas').boundingBox();
        await page.mouse.click(positive.x + positive.width * 0.52, positive.y + positive.height * 0.45);
        await page.waitForFunction(() => colorEditor.value.point_colors.length === 1);
        await verifySwatches('#point-color-swatches button', 1);
        await setSlider('#point-color-controls-2', '-20');
        await setSlider('#point-color-controls-3', '73');
        await page.locator('#point-color-range-details summary').click();
        await setSlider('#point-color-range-controls-0', '18');
        await setSlider('#point-color-range-controls-3', '63');
        await page.locator('#point-color-mask').check();
        assert.equal(await page.evaluate(() => colorEditor.mask), 3);
        await page.locator('#point-color-mask').uncheck();
        const positions = [[0.2, 0.2], [0.5, 0.5], [0.8, 0.8], [0.8, 0.2], [0.2, 0.8]];
        const previewSamples = await page.evaluate(positions => {
            renderWebGL();
            return positions.map(([x, y]) => {
                const pixel = new Uint8Array(4);
                gl.readPixels(Math.floor(x * gl.drawingBufferWidth), Math.floor((1 - y) * gl.drawingBufferHeight),
                    1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
                return Array.from(pixel).slice(0, 3);
            });
        }, positions);
        const syntheticExport = await exportTiff(page, source.id, 'synthetic-positive', positions);
        assert.deepEqual(syntheticExport.bits, [16, 16, 16]);
        const sampleDifference = Math.max(...previewSamples.flatMap((preview, i) =>
            preview.map((value, channel) => Math.abs(value - syntheticExport.samples[i][channel]))));
        assert.ok(sampleDifference <= 3, JSON.stringify({ sampleDifference, previewSamples, syntheticExport }));
        assert.ok(syntheticExport.height > syntheticExport.width);
        assert.ok(syntheticExport.samples.some(([red, green]) => red - green > 5), 'tonal gain must change exported RGB');

        const mixerVerification = await page.evaluate(() => {
            const original = NexFilmColorMixer.normalize(colorEditor.value);
            const read = () => {
                renderWebGL();
                const rgb = new Uint8Array(4);
                gl.readPixels(gl.drawingBufferWidth >> 1, Math.floor(gl.drawingBufferHeight * 0.55),
                    1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgb);
                return [...rgb];
            };
            const graded = read();
            const without = {};
            for (const key of Object.keys(original)) {
                colorEditor.restore({ ...original, [key]: NexFilmColorMixer.normalize()[key] });
                without[key] = read();
            }
            colorEditor.restore(original);
            requestRender();
            return { graded, without, original };
        });
        for (const key of Object.keys(mixerVerification.without)) {
            assert.notDeepEqual(mixerVerification.graded, mixerVerification.without[key], key + ' must change the preview at the sample');
        }
        await page.locator('#btn-copy-settings').click();
        await page.locator('#btn-copy-select-none').click();
        for (const key of ['lensCorrection', 'globalBalance', 'colorHsl', 'pointColors', 'manualFilmBase']) {
            await page.locator('.copy-setting-option[value="' + key + '"]').check();
        }
        await page.locator('#btn-confirm-copy-settings').click();

        const syncResult = await page.evaluate(async ({ source, target }) => {
            const identity = ({ roll_id, file_path }) => ({ roll_id, file_path });
            return invoke('batch_copy_settings', {
                source: identity(source), targets: [identity(target)], modules: ['tonal_balance'],
            });
        }, { source, target });
        assert.equal(syncResult.updated, 1);
        await select(page, target.id);
        if (await page.locator('#btn-confirm-calibration').isVisible()) {
            await page.locator('#btn-confirm-calibration').click();
            await page.waitForFunction(() => !isCalibrationMode && current_geom.calibration_confirmed);
        }
        await inspector('develop');
        const basePanel = page.locator('#inspector-film-base');
        if (!await basePanel.evaluate(panel => panel.open)) await basePanel.locator('summary').click();
        await page.locator('#film-base-reuse').click();
        await page.waitForFunction(() => manualFilmBase && proxyHasAnalyzedBase && !developColorOperation);
        assert.deepEqual(await page.evaluate(() => manualFilmBase.rgb), filmBaseComparison.sample.rgb);
        await page.locator('#btn-paste-settings').click();
        await page.waitForFunction(() => colorEditor.value.global_rgb[0] === 12 && manualFilmBase?.locked);
        const pasted = await page.evaluate(() => ({ ...NexFilmColorMixer.normalize(colorEditor.value), temperature: Number(sliders.temperature.el.value) }));
        assert.deepEqual(pasted.color_hsl, mixerVerification.original.color_hsl);
        assert.ok(Math.abs(pasted.point_colors[0].range - 0.73) < 1e-6);
        assert.equal(pasted.point_colors[0].range_trim[0], 18);
        assert.ok(Math.abs(pasted.point_colors[0].variance - 0.63) < 1e-6);
        assert.equal(pasted.point_colors[0].shift[2], -20);
        assert.equal(pasted.temperature, 0.04);
        await inspector('color');
        await page.locator('#tonal-bands button[data-band="2"]').click();
        assert.equal(await red.innerText(), '+75');
        await inspector('develop');

        const rawReport = [];
        for (const raw of raws) {
            const rawItem = items.find(item => item.file_path.toLowerCase().endsWith(path.basename(raw).toLowerCase()));
            assert.ok(rawItem);
            const previewMillis = await select(page, rawItem.id);
            if (await page.locator('#btn-confirm-calibration').isVisible()) {
                await page.locator('#btn-confirm-calibration').click();
                await page.waitForFunction(() => !isCalibrationMode && current_geom.calibration_confirmed);
            }
            if (!await page.locator('#inspector-lens').evaluate(panel => panel.open)) {
                await page.locator('#inspector-lens summary').click();
            }
            const lens = await page.evaluate(id => invoke('inspect_lens_profile', { id, settings: defaultLensCorrection }), rawItem.id);
            assert.ok(lens.metadata.camera && lens.metadata.focal > 0, JSON.stringify(lens.metadata));
            const nikonMacro = lens.metadata.make.toLowerCase().includes('nikon')
                && /z7(?:2|ii)$/.test(lens.metadata.camera.toLowerCase().replace(/[^a-z0-9]/g, ''))
                && lens.metadata.lens.toLowerCase().includes('nikkor z mc 105mm');
            if (nikonMacro) {
                assert.equal(lens.status, 'automatic', JSON.stringify(lens));
                assert.deepEqual(lens.available, [true, true, true]);
                assert.ok(Math.abs(lens.metadata.distance - 0.288) < 0.005, JSON.stringify(lens));
                assert.equal(lens.distance_source, 'raw');
                assert.equal(lens.vignetting_source, 'nikon_raw');
            }
            let lensChangedPreview = false;
            if (lens.status === 'automatic' && lens.available.some(Boolean)) {
                const proxyProbe = () => {
                    let result = 0;
                    for (let index = 0; index < proxyPixels.length; index += 8191) {
                        result = (result * 31 + proxyPixels[index]) >>> 0;
                    }
                    return result;
                };
                const before = await page.evaluate(proxyProbe);
                if (rawReport.length === 0) {
                    assert.ok(!await page.locator('#lens-enabled').isChecked());
                    await page.locator('#lens-apply-roll').click();
                    await page.waitForFunction(() => lensCorrection.enabled && !lensApplyRoll.disabled);
                    lensChangedPreview = (await page.evaluate(proxyProbe)) !== before;
                    assert.ok(lensChangedPreview, 'Lensfun should change the decoded preview');
                } else {
                    assert.ok(await page.evaluate(() => lensCorrection.enabled),
                        'The entire-roll control should reach the second eligible RAW');
                    lensChangedPreview = true;
                }
            }
            let vignetteProbe = null;
            if (nikonMacro) {
                await page.locator('#lens-distortion').uncheck();
                await page.locator('#lens-tca').uncheck();
                await page.locator('#lens-vignetting').uncheck();
                const applyLens = async () => {
                    await page.locator('#lens-apply').click();
                    await page.waitForFunction(() => !lensApply.disabled);
                };
                await applyLens();
                const sampleProxy = () => {
                    const values = [[0.5, 0.5], [0.05, 0.05], [0.95, 0.05], [0.05, 0.95], [0.95, 0.95]];
                    return values.map(([x, y]) => {
                        const offset = (Math.floor(y * proxyHeight) * proxyWidth + Math.floor(x * proxyWidth)) * 4;
                        return Array.from(proxyPixels.slice(offset, offset + 3));
                    });
                };
                const off = await page.evaluate(sampleProxy);
                await page.locator('#lens-distance').fill('0.3');
                await page.locator('#lens-vignetting').check();
                await applyLens();
                const on = await page.evaluate(sampleProxy);
                assert.ok(on[0].every((value, index) => Math.abs(value - off[0][index]) <= 1));
                assert.ok(on.slice(1).every((corner, index) => corner.every((value, channel) =>
                    value > off[index + 1][channel])), JSON.stringify({ off, on }));
                vignetteProbe = { off, on, focusDistance: lens.metadata.distance };
                for (const theme of ['dark', 'light']) {
                    await page.evaluate(theme => applyTheme(theme), theme);
                    const [color, background, placeholder] = await page.locator('#lens-distance').evaluate(input => [
                        getComputedStyle(input).color,
                        getComputedStyle(input).backgroundColor,
                        getComputedStyle(input, '::placeholder').color,
                    ]);
                    assert.notEqual(color, background);
                    assert.notEqual(placeholder, background);
                    if (theme === 'light') assert.equal(background, 'rgb(236, 236, 235)');
                    await page.locator('#lens-controls').screenshot({ path: path.join(run, 'lens-controls-' + theme + '.png') });
                }
                await page.locator('#lens-distance').fill('');
                await page.locator('#lens-distortion').check();
                await page.locator('#lens-tca').check();
                await applyLens();
            }
            await page.evaluate(() => runAutoInvert());
            const tiff = await exportTiff(page, rawItem.id, path.parse(raw).name + '-positive');
            const offlineObject = advancedChecks && nikonMacro ? await verifyOfflineObject(page) : null;
            assert.deepEqual(tiff.bits, [16, 16, 16]);
            rawReport.push({ previewMillis, match: lens.status, metadata: lens.metadata, available: lens.available, lensChangedPreview, vignetteProbe, offlineObject, tiff });
            assert.equal(digest(raw), rawDigests.get(raw));
        }

        assert.deepEqual(session.errors, []);
        const memoryResult = spawnSync('powershell.exe', [
            '-NoProfile', '-NonInteractive', '-Command',
            '(Get-Process -Id ' + session.app.pid + ').PeakWorkingSet64',
        ], { windowsHide: true, encoding: 'utf8' });
        const nativePeakWorkingSetMiB = Number(memoryResult.stdout?.trim()) / 1048576;
        await select(page, source.id);
        await page.evaluate(() => {
            sliders.exposure.el.value = '0.123';
            sliders.exposure.el.dispatchEvent(new Event('input', { bubbles: true }));
            sliders.exposure.el.dispatchEvent(new Event('change', { bubbles: true }));
            // Leave the write pending regardless of PowerShell startup latency.
            clearTimeout(backendSyncTimeout);
            backendSyncTimeout = null;
            if (!pendingBackendSync) throw Error('The edit did not enter the save queue');
        });
        await closeNormally(session);
        await stop(session);
        session = await start('reopened');
        await session.page.waitForFunction(() => currentView === 'develop' && activeProxyIsFull && proxyHasAnalyzedBase);
        assert.equal(await session.page.evaluate(() => currentRollViewId), 'negative-workflow-smoke');
        assert.ok((await session.page.evaluate(() => findKnownItem(activeId)?.file_path)).endsWith('synthetic-negative.tiff'));
        const reopened = await session.page.evaluate(() => ({
            locked: manualFilmBase?.locked,
            red: tonalEditor.value.bands[2].rgb[0],
            exposure: Number(sliders.exposure.el.value),
            angle: current_geom.rotate_90_count,
            rememberedBase: rememberedFilmBase?.rgb,
            globalRgb: colorEditor.value.global_rgb,
            hsl: colorEditor.value.color_hsl,
            point: colorEditor.value.point_colors[0],
            gpu: gl.getExtension('WEBGL_debug_renderer_info')
                ? gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
        }));
        assert.ok(reopened.locked && reopened.red === 75 && reopened.angle === 1, JSON.stringify(reopened));
        assert.deepEqual(reopened.rememberedBase, filmBaseComparison.sample.rgb);
        assert.equal(reopened.exposure, 0.123);
        assert.deepEqual(reopened.globalRgb, [12, 0, 0]);
        assert.deepEqual(reopened.hsl, mixerVerification.original.color_hsl);
        assert.equal(reopened.point.range_trim[0], 18);
        assert.deepEqual(session.errors, []);
        const masks = advancedChecks ? await verifyMasks(session.page, await session.page.evaluate(() => activeId)) : null;
        if (advancedChecks) {
            const targetId = await session.page.evaluate(async () => {
                const frames = await invoke('get_roll_filmstrip', { rollId: currentRollViewId });
                rememberItems(frames);
                return frames.find(frame => frame.file_path.endsWith('second-negative.tiff')).id;
            });
            const copied = await saveAndSynchronizeAdvanced(session.page, targetId);
            assert.deepEqual(session.errors, []);
            await closeNormally(session);
            await stop(session);
            session = await start('with-local-edits-reopened');
            await session.page.waitForFunction(() =>
                activeProxyIsFull && findKnownItem(activeId)?.file_path.endsWith('second-negative.tiff'));
            const state = await session.page.evaluate(() => {
                const { frame, masks } = saveCurrentState();
                return { frame, masks };
            });
            assert.deepEqual(state, copied);
            masks.restored = { frame: state.frame.kind, masks: state.masks.length };
            assert.deepEqual(session.errors, []);
        }
        const report = { passed: true, frames, masks, syntheticPreviewMillis, filmArea: { fullRange, localRange, before, after }, mixerVerification, pasted, syntheticExport, sampleDifference, filmBaseComparison, maskPixel, nativePeakWorkingSetMiB, reopened, raw: rawReport };
        fs.writeFileSync(path.join(run, 'report.json'), JSON.stringify(report, null, 2));
        console.log(JSON.stringify({ run, passed: report.passed, raws: rawReport.length, advancedChecks }));
    } catch (error) {
        console.error('Verification artifacts: ' + run);
        throw error;
    } finally {
        await stop(session);
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
