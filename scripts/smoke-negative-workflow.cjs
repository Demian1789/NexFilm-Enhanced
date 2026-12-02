const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { chromium } = require('playwright-core');

const root = path.resolve(__dirname, '..');
const exe = path.resolve(process.argv[2] || path.join(root, 'target/debug/nexfilm_engine.exe'));
const raws = process.argv.slice(3).map(file => path.resolve(file));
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
                const value = base * density;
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

async function exportTiff(page, id, stem, positions = []) {
    const start = performance.now();
    const result = await page.evaluate(async ({ id, outputDir, stem }) => {
        await flushPendingBackendSync();
        return invoke('batch_export_images', {
            exportIds: [id], outputDir, format: 'tiff16', colorSpace: 'srgb',
            resizeMode: 'original', longEdge: 0, allowUpscale: false, sharpening: 'none',
            namingTemplate: stem, conflictPolicy: 'unique', quality: 100, writeExif: false,
        });
    }, { id, outputDir: out, stem });
    assert.equal(result.exported, 1, JSON.stringify(result));
    return { millis: Math.round(performance.now() - start), ...tiffInfo(path.join(out, stem + '.tiff'), positions) };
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
            return { automatic, sampled };
        });
        const colorDifference = filmBaseComparison.sampled.map((value, i) => value - filmBaseComparison.automatic[i]);
        assert.ok(colorDifference.some(delta => delta !== 0), JSON.stringify(filmBaseComparison));
        assert.ok(colorDifference.every(delta => Math.abs(delta) <= 20), JSON.stringify(filmBaseComparison));
        await page.locator('#film-base-lock').check();
        await page.locator('#inspector-tonal summary').click();
        await page.locator('#tonal-bands button[data-band="2"]').click();
        const graph = await page.locator('#tonal-range').boundingBox();
        const handle = await page.evaluate(() => {
            const { bands } = tonalEditor.value;
            const canvas = document.getElementById('tonal-range');
            const center = bands[2].range[0];
            const weight = NexFilmTonalBalance.weights(bands, center)[2];
            const y = (canvas.height - 22) * ((1 - weight) * 0.88 + 0.06);
            return { center, y: y / canvas.height };
        });
        await page.mouse.move(graph.x + graph.width * handle.center / 100, graph.y + graph.height * handle.y);
        await page.mouse.down();
        await page.mouse.move(graph.x + graph.width * 0.76, graph.y + graph.height * handle.y, { steps: 5 });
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

        const syncResult = await page.evaluate(async ({ source, target }) => {
            const identity = ({ roll_id, file_path }) => ({ roll_id, file_path });
            return invoke('batch_copy_settings', {
                source: identity(source), targets: [identity(target)], modules: ['tonal_balance'],
            });
        }, { source, target });
        assert.equal(syncResult.updated, 1);
        await select(page, target.id);
        assert.equal(await red.innerText(), '+75');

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
            if (lens.metadata.make.toLowerCase().includes('nikon')
                && /z7(?:2|ii)$/.test(lens.metadata.camera.toLowerCase().replace(/[^a-z0-9]/g, ''))
                && lens.metadata.lens.toLowerCase().includes('nikkor z mc 105mm')) {
                assert.equal(lens.status, 'automatic', JSON.stringify(lens));
                assert.deepEqual(lens.available.slice(0, 2), [true, true]);
                if (lens.metadata.distance == null) {
                    assert.equal(lens.available[2], false);
                    assert.equal(lens.vignetting_needs_distance, true);
                }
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
                await page.locator('#lens-enabled').check();
                await page.locator('#lens-apply').click();
                await page.waitForFunction(() => lensCorrection.enabled && !lensApply.disabled);
                lensChangedPreview = (await page.evaluate(proxyProbe)) !== before;
                assert.ok(lensChangedPreview, 'Lensfun should change the decoded preview');
            }
            await page.evaluate(() => runAutoInvert());
            const tiff = await exportTiff(page, rawItem.id, path.parse(raw).name + '-positive');
            assert.deepEqual(tiff.bits, [16, 16, 16]);
            rawReport.push({ previewMillis, match: lens.status, metadata: lens.metadata, available: lens.available, lensChangedPreview, tiff });
            assert.equal(digest(raw), rawDigests.get(raw));
        }

        assert.deepEqual(session.errors, []);
        const memoryResult = spawnSync('powershell.exe', [
            '-NoProfile', '-NonInteractive', '-Command',
            '(Get-Process -Id ' + session.app.pid + ').PeakWorkingSet64',
        ], { windowsHide: true, encoding: 'utf8' });
        const nativePeakWorkingSetMiB = Number(memoryResult.stdout?.trim()) / 1048576;
        await stop(session);
        session = await start('reopened');
        await session.page.evaluate(async () => {
            currentRollViewId = 'negative-workflow-smoke';
            const items = await invoke('get_roll_filmstrip', { rollId: currentRollViewId });
            rememberItems(items);
            allLibraryItems = items;
            await renderLibraryAndFilmstrip(true);
        });
        await select(session.page, source.id);
        const reopened = await session.page.evaluate(() => ({
            locked: manualFilmBase?.locked,
            red: tonalEditor.value.bands[2].rgb[0],
            angle: current_geom.rotate_90_count,
            gpu: gl.getExtension('WEBGL_debug_renderer_info')
                ? gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
        }));
        assert.ok(reopened.locked && reopened.red === 75 && reopened.angle === 1, JSON.stringify(reopened));
        assert.deepEqual(session.errors, []);
        const report = { passed: true, syntheticPreviewMillis, syntheticExport, sampleDifference, filmBaseComparison, maskPixel, nativePeakWorkingSetMiB, reopened, raw: rawReport };
        fs.writeFileSync(path.join(run, 'report.json'), JSON.stringify(report, null, 2));
        console.log(JSON.stringify({ run, ...report }, null, 2));
    } catch (error) {
        console.error('Verification artifacts: ' + run);
        throw error;
    } finally {
        await stop(session);
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
