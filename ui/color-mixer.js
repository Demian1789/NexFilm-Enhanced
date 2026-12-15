(function (root) {
    const centers = [0, 1 / 12, 1 / 6, 1 / 3, 0.5, 2 / 3, 0.75, 0.875];
    const labels = ['red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple', 'magenta'];
    const clamp = (value, min, max) => Math.max(min, Math.min(max, Number(value) || 0));
    function triplet(values, min, max) {
        return [0, 1, 2].map(index => clamp(values?.[index], min, max));
    }
    function normalize(params = {}) {
        return {
            global_rgb: triplet(params.global_rgb, -100, 100),
            color_hsl: centers.map((_, index) => triplet(params.color_hsl?.[index], -100, 100)),
            point_colors: (params.point_colors || []).slice(0, 8).map(point => ({
                hsl: triplet(point.hsl, 0, 1),
                shift: triplet(point.shift, -100, 100),
                range: clamp(point.range ?? 0.45, 0, 1),
                range_trim: triplet(point.range_trim, -100, 100),
                variance: clamp(point.variance ?? 0.5, 0, 1),
            })),
        };
    }

    function rgbToHsl([r, g, b]) {
        const high = Math.max(r, g, b);
        const low = Math.min(r, g, b);
        const chroma = high - low;
        const light = (high + low) * 0.5;
        if (chroma < 1e-6) return [0, 0, light];
        let sector;
        if (high === r) sector = (g - b) / chroma;
        else if (high === g) sector = 2 + (b - r) / chroma;
        else sector = 4 + (r - g) / chroma;
        return [(sector / 6 + 1) % 1, chroma / Math.max(1e-6, 1 - Math.abs(2 * light - 1)), light];
    }

    function mount({ translate, bindValue, updateTrack, begin, changed, refresh, pick, resetWhiteBalance }) {
        const get = id => document.getElementById(id);
        const pickButton = get('point-color-pick');
        const removeButton = get('point-color-remove');
        const bandControls = get('tonal-band-controls');
        const globalControls = get('tonal-global-controls');
        const globalTab = get('tonal-global-tab');
        const pointPanel = get('inspector-point-color');
        const pointControls = get('point-color-controls');
        const refinedRange = get('point-color-range-details');
        const pointSwatches = get('point-color-swatches');
        const pointMask = get('point-color-mask');
        const toneMask = get('tonal-mask');
        let value = normalize();
        let selectedHue = 0;
        let selectedPoint = 0;
        let canPick = false;

        const copy = (parent, keys, onInput, percentDefaults = {}) => keys.map((key, index) => {
            const row = get('tonal-slider-template').content.firstElementChild.cloneNode(true);
            const label = row.querySelector('label');
            const slider = row.querySelector('input');
            const output = row.querySelector('span');
            slider.id = parent.id + '-' + index;
            label.htmlFor = slider.id;
            label.dataset.i18n = key;
            label.textContent = translate(key);
            const range = index in percentDefaults;
            slider.min = range ? '0' : '-100';
            slider.max = '100';
            slider.step = '1';
            slider.dataset.resetValue = range ? String(percentDefaults[index]) : '0';
            const format = amount => range ? Number(amount) + '%' : String(amount);
            bindValue(slider, output, format);
            slider.addEventListener('pointerdown', event => {
                if (event.button === 0 && event.detail <= 1) begin();
            });
            slider.addEventListener('keydown', event => {
                if (!event.repeat && /^(Arrow|Home|End|Page)/.test(event.key)) begin();
            });
            slider.addEventListener('input', () => {
                onInput(index, slider.valueAsNumber);
                output.textContent = format(slider.value);
                updateTrack(slider);
                changed();
            });
            parent.append(row);
            return amount => {
                slider.value = amount;
                output.textContent = format(slider.value);
                updateTrack(slider);
            };
        });
        const adjustments = ['color.hue', 'color.saturation', 'color.lightness'];
        const globalRows = copy(get('global-rgb-controls'), ['fields.redCyan', 'fields.greenMagenta', 'fields.blueYellow'],
            (index, amount) => { value.global_rgb[index] = amount; });
        const hueRows = copy(get('hsl-controls'), adjustments,
            (index, amount) => { value.color_hsl[selectedHue][index] = amount; });
        const pointRows = copy(pointControls, [...adjustments, 'color.range'], (index, amount) => {
            const point = value.point_colors[selectedPoint];
            if (index === 3) point.range = amount / 100;
            else point.shift[index] = amount;
        }, { 3: 45 });
        const refineRows = copy(get('point-color-range-controls'),
            ['color.hueRange', 'color.saturationRange', 'color.lightnessRange', 'color.variance'], (index, amount) => {
                const point = value.point_colors[selectedPoint];
                if (index === 3) point.variance = amount / 100;
                else point.range_trim[index] = amount;
            }, { 3: 50 });

        function swatch(name, color, select, translation) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'swatch';
            button.style.setProperty('--color', color);
            if (translation) {
                button.dataset.i18nTitle = translation;
                button.dataset.i18nAriaLabel = translation;
            }
            button.title = name;
            button.setAttribute('aria-label', name);
            button.addEventListener('click', select);
            return button;
        }

        const hues = labels.map((label, index) => {
            const key = 'color.' + label;
            const button = swatch(translate(key), 'hsl(' + centers[index] * 360 + ' 80% 50%)', () => {
                selectedHue = index;
                updateHues();
            }, key);
            get('hsl-colors').append(button);
            return button;
        });

        const hueTrack = get('hsl-controls-0');
        hueTrack.classList.add('hue-track');
        const currentHueLabel = get('hsl-current-color');
        function updateHues() {
            const key = 'color.' + labels[selectedHue];
            currentHueLabel.dataset.i18n = key;
            currentHueLabel.textContent = translate(key);
            const center = centers[selectedHue] * 360;
            const stops = [-30, 0, 30].map(offset => 'hsl(' + ((center + offset + 360) % 360) + ' 80% 50%)');
            hueTrack.style.setProperty('--hue-gradient', 'linear-gradient(to right, ' + stops.join(', ') + ')');
            hues.forEach((button, index) => button.setAttribute('aria-pressed', String(index === selectedHue)));
            hueRows.forEach((render, index) => render(value.color_hsl[selectedHue][index]));
        }

        function updatePoints() {
            const point = value.point_colors[selectedPoint];
            pointControls.hidden = !point;
            refinedRange.hidden = !point;
            pointMask.disabled = !point;
            removeButton.disabled = !point;
            pickButton.disabled = !canPick || value.point_colors.length >= 8;
            pointSwatches.replaceChildren(...value.point_colors.map(({ hsl }, index) => {
                const [h, s, l] = hsl;
                const button = swatch(translate('color.sampleName', { index: index + 1 }),
                    'hsl(' + h * 360 + ' ' + s * 100 + '% ' + l * 100 + '%)', () => {
                        selectedPoint = index;
                        updatePoints();
                        refresh();
                    });
                button.setAttribute('aria-pressed', String(index === selectedPoint));
                return button;
            }));
            if (point) {
                pointRows.forEach((render, index) =>
                    render(index === 3 ? Math.round(point.range * 100) : point.shift[index]));
                refineRows.forEach((render, index) =>
                    render(index === 3 ? Math.round(point.variance * 100) : point.range_trim[index]));
            }
        }

        globalTab.addEventListener('click', () => {
            globalControls.hidden = false;
            bandControls.hidden = true;
            globalTab.classList.add('is-active');
            globalTab.setAttribute('aria-pressed', 'true');
            document.querySelectorAll('#tonal-bands [data-band]').forEach(button => {
                button.classList.remove('is-active');
                button.setAttribute('aria-pressed', 'false');
            });
            toneMask.checked = false;
            refresh();
        });
        document.querySelectorAll('#tonal-bands [data-band]').forEach(button => {
            button.addEventListener('click', () => {
                globalControls.hidden = true;
                bandControls.hidden = false;
                globalTab.classList.remove('is-active');
                globalTab.setAttribute('aria-pressed', 'false');
                refresh();
            });
        });
        get('global-color-reset').addEventListener('click', () => {
            begin();
            value.global_rgb = [0, 0, 0];
            globalRows.forEach(render => render(0));
            resetWhiteBalance();
            changed();
        });
        get('hsl-reset').addEventListener('click', () => {
            begin();
            value.color_hsl[selectedHue] = [0, 0, 0];
            updateHues();
            changed();
        });
        pickButton.addEventListener('click', pick);
        removeButton.addEventListener('click', () => {
            begin();
            value.point_colors.splice(selectedPoint, 1);
            selectedPoint = Math.max(0, Math.min(selectedPoint, value.point_colors.length - 1));
            updatePoints();
            changed();
        });
        pointMask.addEventListener('change', () => {
            if (pointMask.checked) toneMask.checked = false;
            refresh();
        });
        toneMask.addEventListener('change', () => {
            if (toneMask.checked) pointMask.checked = false;
            refresh();
        });
        pointPanel.addEventListener('toggle', refresh);
        const restore = params => {
            value = normalize(params || {});
            selectedPoint = 0;
            pointMask.checked = false;
            globalRows.forEach((render, index) => render(value.global_rgb[index]));
            updateHues();
            updatePoints();
        };
        restore();
        return {
            get value() { return value; },
            get mask() {
                return pointPanel.open && !pointPanel.hidden && pointMask.checked && value.point_colors.length
                    ? selectedPoint + 3 : 0;
            },
            restore,
            setCanPick(available) {
                canPick = available;
                pickButton.disabled = !canPick || value.point_colors.length >= 8;
            },
            addPoint(rgb) {
                if (value.point_colors.length >= 8) return;
                begin();
                value.point_colors.push({
                    hsl: rgbToHsl(rgb), shift: [0, 0, 0], range: 0.45,
                    range_trim: [0, 0, 0], variance: 0.5,
                });
                selectedPoint = value.point_colors.length - 1;
                updatePoints();
                changed();
            }
        };
    }
    root.NexFilmColorMixer = { mount, normalize, centers, rgbToHsl };
})(globalThis);
