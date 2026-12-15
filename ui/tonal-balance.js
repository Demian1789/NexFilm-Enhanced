(function (root) {
    const COLORS = ['#6caeff', '#79d19a', '#f5a468'];
    const LIMITS = [[0, 33], [34, 66], [67, 100]];
    const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
    const smooth = value => {
        const x = clamp(value, 0, 1);
        return x * x * (3 - 2 * x);
    };
    const defaults = () => ({
        bands: [32, 50, 72].map(center => ({ range: [center, 24, 24, 1], rgb: [0, 0, 0] })),
        preserve_luminance: true,
    });
    const bounds = index => [LIMITS[index], [2, 100], [2, 100], [0.25, 2]];

    function normalize(value) {
        const result = defaults();
        for (const [index, band] of result.bands.entries()) {
            const input = value?.bands?.[index];
            for (const [key, limits] of [['range', bounds(index)], ['rgb', Array(3).fill([-100, 100])]]) {
                band[key] = band[key].map((fallback, i) => Number.isFinite(input?.[key]?.[i])
                    ? clamp(input[key][i], ...limits[i]) : fallback);
            }
        }
        result.preserve_luminance = value?.preserve_luminance !== false;
        return result;
    }

    function weights(bands, x) {
        const raw = bands.map(({ range: [center, left, right, softness] }, index) => {
            const delta = x - center;
            const blend = delta / (softness * (delta < 0 ? left : right));
            return [1 - smooth(0.5 + blend * 0.5), 1 - smooth(Math.abs(blend)), smooth(0.5 + blend * 0.5)][index];
        });
        const shadow = 0.01 * (1 - smooth(x / 50));
        const highlight = 0.01 * smooth((x - 50) / 50);
        const total = raw[0] + raw[1] + raw[2] + 0.01;
        return [(raw[0] + shadow) / total, (raw[1] + 0.01 - shadow - highlight) / total, (raw[2] + highlight) / total];
    }

    function handlePositions([center, left, right, softness]) {
        return [center, clamp(center - left * softness, 0, 100), clamp(center + right * softness, 0, 100)];
    }

    function graphProjection(width, height) {
        const left = 42;
        const right = width - 12;
        const top = 12;
        const bottom = height - 34;
        return {
            left, right, top, bottom,
            x: value => left + (right - left) * value / 100,
            y: weight => bottom - weight * (bottom - top),
            luminance: pixel => (pixel - left) * 100 / (right - left),
        };
    }

    function mount({ translate, bindValue, updateTrack, begin, changed, refresh }) {
        const get = id => document.getElementById(id);
        const panel = get('inspector-tonal');
        const canvas = get('tonal-range');
        const context = canvas.getContext('2d');
        const buttons = Array.from(get('tonal-bands').querySelectorAll('[data-band]'));
        const mask = get('tonal-mask');
        const luminance = get('tonal-luminance');
        const controls = get('tonal-controls');
        const keys = ['tonal.center', 'tonal.left', 'tonal.right', 'tonal.softness', 'fields.redCyan', 'fields.greenMagenta', 'fields.blueYellow'];
        let value = defaults();
        let selected = 0;
        let drag = null;
        let histogram = null;
        const template = get('tonal-slider-template');
        const rows = keys.map((key, index) => {
            const row = template.content.firstElementChild.cloneNode(true);
            const label = row.querySelector('label');
            const output = row.querySelector('span');
            const slider = row.querySelector('input');
            const format = amount => index === 3 ? Number(amount).toFixed(2)
                : (index >= 4 && Number(amount) > 0 ? '+' : '') + Number(amount);
            slider.id = 'tonal-control-' + index;
            slider.step = index === 3 ? '0.05' : '1';
            label.htmlFor = slider.id;
            label.dataset.i18n = key;
            label.textContent = translate(key);
            output.dataset.i18nAriaLabel = key;
            output.setAttribute('aria-label', translate(key));
            bindValue(slider, output, format);
            slider.addEventListener('pointerdown', event => {
                if (event.button === 0 && event.detail <= 1) begin();
            });
            slider.addEventListener('keydown', event => {
                if (!event.repeat && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
                    'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) begin();
            });
            slider.addEventListener('input', () => {
                const slot = index < 4 ? value.bands[selected].range : value.bands[selected].rgb;
                slot[index < 4 ? index : index - 4] = slider.valueAsNumber;
                commit();
            });
            controls.append(row);
            return { slider, output, format };
        });

        function updateControls() {
            buttons.forEach((button, index) => {
                button.classList.toggle('is-active', index === selected);
                button.setAttribute('aria-pressed', String(index === selected));
            });
            luminance.checked = value.preserve_luminance;
            const band = value.bands[selected];
            const limits = [...bounds(selected), ...Array(3).fill([-100, 100])];
            const { range, rgb } = defaults().bands[selected];
            const initial = [...range, ...rgb];
            [...band.range, ...band.rgb].forEach((amount, index) => {
                const { slider, output, format } = rows[index];
                [slider.min, slider.max] = limits[index];
                slider.dataset.resetValue = initial[index];
                slider.value = amount;
                output.textContent = format(amount);
                updateTrack(slider);
            });
        }

        const width = canvas.width;
        const height = canvas.height - 22;
        const plot = graphProjection(width, canvas.height);
        const curveY = (band, x) => plot.y(weights(value.bands, x)[band]);
        const handles = band => handlePositions(value.bands[band].range);
        function draw() {
            context.clearRect(0, 0, width, canvas.height);
            context.fillStyle = '#1b1b1f';
            context.fillRect(0, 0, width, height);
            if (histogram) {
                const max = Math.max(1, ...histogram);
                context.fillStyle = '#48484f';
                histogram.forEach((count, index) => {
                    const bar = height * count / max;
                    context.fillRect(plot.x(index * 100 / histogram.length), height - bar, (plot.right - plot.left) / histogram.length + 0.5, bar);
                });
            }
            const ramp = context.createLinearGradient(plot.left, 0, plot.right, 0);
            ramp.addColorStop(0, '#000');
            ramp.addColorStop(1, '#fff');
            context.fillStyle = ramp;
            context.fillRect(0, height, width, 22);
            context.font = '17px sans-serif';
            context.fillStyle = '#fff';
            context.fillText('0', plot.left, height + 17);
            context.fillStyle = '#000';
            context.fillText('100', plot.right - 29, height + 17);
            context.fillStyle = '#a1a1aa';
            context.font = '14px sans-serif';
            context.fillText('100%', 4, plot.top + 5);
            context.fillText('0%', 13, plot.bottom + 5);
            context.strokeStyle = '#62626b';
            context.lineWidth = 1;
            context.setLineDash([3, 4]);
            for (const x of handles(selected)) {
                context.beginPath();
                context.moveTo(plot.x(x), curveY(selected, x));
                context.lineTo(plot.x(x), height);
                context.stroke();
            }
            context.setLineDash([]);
            for (const index of [0, 1, 2].filter(i => i !== selected).concat(selected)) {
                context.strokeStyle = COLORS[index];
                context.fillStyle = COLORS[index];
                context.lineWidth = index === selected ? 3 : 1.5;
                context.beginPath();
                const knots = handles(index);
                const samples = Array.from({ length: 101 }, (_, x) => x).concat(knots).sort((a, b) => a - b);
                for (const x of samples) context.lineTo(plot.x(x), curveY(index, x));
                context.stroke();
                knots.forEach((x, slot) => {
                    if (slot && index !== selected) return;
                    context.beginPath();
                    context.arc(plot.x(x), curveY(index, x), slot === 0 ? 5 : 4, 0, Math.PI * 2);
                    if (slot === 0) context.fill();
                    else {
                        context.save();
                        context.fillStyle = '#1b1b1f';
                        context.fill();
                        context.lineWidth = 2;
                        context.stroke();
                        context.restore();
                    }
                });
            }
        }

        function commit() {
            updateControls();
            draw();
            changed();
        }

        function select(index) {
            selected = index;
            updateControls();
            draw();
            refresh();
        }

        const point = event => {
            const rect = canvas.getBoundingClientRect();
            return [(event.clientX - rect.left) * width / rect.width, (event.clientY - rect.top) * canvas.height / rect.height];
        };

        canvas.addEventListener('pointerdown', event => {
            if (event.button !== 0) return;
            const [x, y] = point(event);
            const near = [];
            for (let band = 0; band < 3; band++) {
                handles(band).forEach((handle, slot) => {
                    if (slot && band !== selected) return;
                    near.push({ band, slot, handle, distance: Math.hypot(plot.x(handle) - x, curveY(band, handle) - y) });
                });
            }
            near.sort((a, b) => a.distance - b.distance);
            if (near[0].distance > 22) {
                const level = clamp(plot.luminance(x), 0, 100);
                select([0, 1, 2].sort((a, b) => Math.abs(curveY(a, level) - y) - Math.abs(curveY(b, level) - y))[0]);
                return;
            }
            drag = { ...near[0], x, started: false };
            select(drag.band);
            canvas.setPointerCapture(event.pointerId);
        });
        canvas.addEventListener('pointermove', event => {
            if (!drag) return;
            const [x] = point(event);
            if (!drag.started && Math.abs(x - drag.x) < 0.5) return;
            if (!drag.started) begin();
            drag.started = true;
            const range = value.bands[selected].range;
            const level = plot.luminance(plot.x(drag.handle) + x - drag.x);
            const raw = drag.slot === 0 ? level
                : (drag.slot === 1 ? range[0] - level : level - range[0]) / range[3];
            range[drag.slot] = clamp(Math.round(raw), ...bounds(selected)[drag.slot]);
            commit();
        });
        for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
            canvas.addEventListener(event, () => { drag = null; refresh(); });
        }
        const reset = all => {
            begin();
            if (all) value = defaults();
            else value.bands[selected] = defaults().bands[selected];
            commit();
        };
        canvas.addEventListener('dblclick', () => reset(false));
        buttons.forEach((button, index) => button.addEventListener('click', () => select(index)));
        get('tonal-reset-band').addEventListener('click', () => reset(false));
        get('tonal-reset-all').addEventListener('click', () => reset(true));
        panel.addEventListener('toggle', refresh);
        mask.addEventListener('change', refresh);
        luminance.addEventListener('change', () => {
            begin();
            value.preserve_luminance = luminance.checked;
            commit();
        });
        updateControls();
        draw();
        return {
            get value() { return value; },
            get mask() { return panel.open && !panel.hidden && mask.checked ? selected + 1 : 0; },
            get histogramVisible() { return panel.open && !panel.hidden && !get('tonal-band-controls').hidden && !drag?.started; },
            get dragging() { return !!drag?.started; },
            restore(input) {
                value = normalize(input);
                mask.checked = false;
                histogram = null;
                updateControls();
                draw();
            },
            readHistogram(pixels) {
                histogram = new Uint32Array(64);
                for (let index = 0; index < pixels.length; index += 4) {
                    if (pixels[index + 3]) histogram[pixels[index] >> 2]++;
                }
                draw();
            },
        };
    }

    const api = { defaults, normalize, weights, handlePositions, graphProjection, mount };
    if (typeof module === 'object' && module.exports) module.exports = api;
    root.NexFilmTonalBalance = api;
})(globalThis);
