(function (root) {
    const clone = value => JSON.parse(JSON.stringify(value));
    const clamp = (value, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, value));
    const labels = {
        newMask: ['New mask', '新建蒙版'], brush: ['Brush', '画笔'], erase: ['Erase', '擦除'],
        edge: ['Edge-aware', '边缘感知'], linear: ['Linear gradient', '线性渐变'],
        radial: ['Radial gradient', '径向渐变'], color: ['Color range', '颜色范围'],
        luma: ['Luminance range', '亮度范围'], point: ['Sample point color', '取样点颜色'],
        clearPoint: ['Remove point', '删除取样点'], object: ['AI object', 'AI 物体'],
        semantic: ['AI semantic', 'AI 语义'], depth: ['AI depth', 'AI 深度'],
        ready: ['Run selection', '生成选区'], choose: ['Choose a result', '选择结果'],
        aiPrompt: ['Draw a box or click to add a point. Shift-click adds a negative point.', '拖出选框或点击添加正点。按住 Shift 点击可添加负点。'],
        draw: ['Draw on the image.', '在图像上绘制。'], sample: ['Click the image to sample a color.', '点击图像取样。'],
        unavailable: ['Invert the frame to edit local masks.', '反相后可编辑局部蒙版。'],
        cancel: ['Cancel selection', '\u53d6\u6d88\u9009\u533a'],
        running: ['Computing selection on this computer…', '正在本机计算选区…'],
        pending: ['Selection needs to be refreshed for this frame.', '此帧需要重新生成选区。'],
        noResult: ['No selection found.', '未找到选区。'], opacity: ['Opacity', '不透明度'],
        overlay: ['Show selected mask', '显示所选蒙版'], invert: ['Invert', '反转'],
        name: ['Mask name', '蒙版名称'], remove: ['Remove', '删除'],
        up: ['Move up', '上移'], down: ['Move down', '下移'],
        add: ['Add', '添加'], subtract: ['Subtract', '减去'], intersect: ['Intersect', '相交'],
        radius: ['Size', '大小'], feather: ['Feather', '羽化'], tolerance: ['Tolerance', '容差'],
        low: ['Low', '下限'], high: ['High', '上限'], sky: ['Sky', '天空'],
        person: ['Person', '人物'], vegetation: ['Vegetation', '植被'], building: ['Buildings', '建筑'],
        water: ['Water', '水面'], exposure: ['Exposure', '曝光'], highlights: ['Highlights', '高光'],
        shadows: ['Shadows', '阴影'], contrast: ['Contrast', '对比度'], saturation: ['Saturation', '饱和度'],
        temperature: ['Temperature', '色温'], tint: ['Tint', '色调'], hue: ['Hue', '色相'],
        luminance: ['Luminance', '亮度'], mixer: ['Color Mixer', '颜色混合器'],
        tonal: ['Tonal Balance', '色调平衡'], global: ['Global', '全局'],
        midtones: ['Midtones', '中间调'], preserve: ['Preserve luminance', '保持亮度'],
        enabled: ['Enabled', '启用'], center: ['Center', '中心'], left: ['Left range', '左侧范围'],
        right: ['Right range', '右侧范围'], softness: ['Softness', '柔和度'],
        duplicate: ['Duplicate', '\u590d\u5236'], shape: ['Edit shape', '\u7f16\u8f91\u5f62\u72b6'],
        flow: ['Flow', '\u6d41\u91cf'], density: ['Density', '\u6d53\u5ea6'],
        maskColor: ['Red overlay', '\u7ea2\u8272\u53e0\u52a0'], maskMono: ['Black and white', '\u9ed1\u767d\u663e\u793a'],
        compare: ['Before local edits', '\u6bd4\u8f83\u5c40\u90e8\u8c03\u6574\u524d'],
        rough: ['Rough brush', '\u7c97\u7565\u5708\u9009'], dragHandle: ['Drag the handles on the image.', '\u62d6\u52a8\u56fe\u50cf\u4e0a\u7684\u63a7\u5236\u70b9\u3002'],
        curve: ['Tone curve', '\u8272\u8c03\u66f2\u7ebf'], curvePoint: ['Point', '\u63a7\u5236\u70b9'],
        input: ['Input', '\u8f93\u5165'], output: ['Output', '\u8f93\u51fa'], reset: ['Reset', '\u91cd\u7f6e'],
        detail: ['Detail', '\u7ec6\u8282'], texture: ['Texture', '\u7eb9\u7406'], clarity: ['Clarity', '\u6e05\u6670\u5ea6'],
        dehaze: ['Dehaze', '\u53bb\u96fe'], noise: ['Noise reduction', '\u964d\u566a'],
        sharpening: ['Sharpening', '\u9510\u5316'], defringe: ['Defringe', '\u53bb\u8272\u8fb9'],
        personNumber: ['Person number', '\u4eba\u7269\u5e8f\u53f7'],
        refine: ['Refine object', '\u7ec6\u5316\u7269\u4f53\u9009\u533a'],
        'natural ground': ['Natural ground', '\u81ea\u7136\u5730\u8868'], manmade: ['Man-made', '\u4eba\u9020\u573a\u666f'],
        subject: ['Subject', '\u4e3b\u4f53'], background: ['Background', '\u80cc\u666f'], people: ['People', '\u5168\u90e8\u4eba\u7269'],
        mountain: ['Mountain', '\u5c71\u5ddd'], 'face skin': ['Face skin', '\u9762\u90e8\u76ae\u80a4'],
        'body skin': ['Body skin', '\u8eab\u4f53\u76ae\u80a4'], hair: ['Hair', '\u5934\u53d1'],
        brows: ['Eyebrows', '\u7709\u6bdb'], sclera: ['Sclera', '\u773c\u767d'], iris: ['Iris', '\u8679\u819c'],
        lips: ['Lips', '\u5634\u5507'], teeth: ['Teeth', '\u7259\u9f7f'], beard: ['Facial hair', '\u80e1\u987b'],
        clothes: ['Clothing', '\u670d\u88c5'],
        near: ['Near', '近端'], far: ['Far', '远端'],
    };
    const t = key => labels[key]?.[root.NexFilmI18n?.getLocale() === 'zh-CN' ? 1 : 0] || key;
    const basic = ['exposure', 'highlights', 'shadows', 'contrast', 'saturation', 'temperature', 'tint'];
    const mixingLabels = ['red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple', 'magenta'];
    const mixNames = ['hue', 'saturation', 'luminance'];
    const detailNames = ['sharpening', 'texture', 'clarity', 'dehaze', 'noise', 'defringe'];
    const personParts = ['face skin', 'body skin', 'hair', 'brows', 'sclera', 'iris', 'lips', 'teeth', 'beard', 'clothes'];
    const luma = rgb => rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;

    function forTarget(masks) {
        return (masks || []).map(mask => ({
            ...clone(mask),
            components: mask.components.map(component => component.kind === 'ai'
                ? { ...clone(component), png: null, needs_reselect: true, request: {
                    ...component.request, source_box: undefined, source_positive: undefined, source_negative: undefined,
                } }
                : clone(component)),
        }));
    }

    function hasEffect(masks) {
        return masks.some(mask => mask.enabled && mask.components.some(component => !component.needs_reselect)
            && mask.opacity > 0 && adjustmentsHaveEffect(mask.adjustments));
    }

    function adjustmentsHaveEffect(adjustments) {
        return basic.some(key => adjustments[key])
            || adjustments.global_rgb?.some(Boolean)
            || adjustments.color_hsl?.some(band => band.some(Boolean))
            || adjustments.point_colors?.some(point => point.shift.some(Boolean))
            || adjustments.tonal_balance?.bands.some(band => band.rgb.some(Boolean))
            || detailNames.some(key => adjustments.detail?.[key])
            || (adjustments.curve && !root.NexFilmToneCurve.curvesAreIdentity(adjustments.curve));
    }

    function mount({ panel, wrapper, canvas, begin, changed, refresh, context, sample, capture, infer }) {
        let masks = [];
        let selected = null;
        let overlay = false;
        let overlayMode = 'color';
        let comparing = false;
        let shape = null;
        let tool = '';
        let stroke = null;
        let aiPrompt = { positive: [], negative: [] };
        let pendingIndex = null;
        let candidateResults = [];
        let aiAvailable = {};
        let aiChecked = false;
        let wasEditable = false;
        let busy = false;
        let activeAiJob = null;
        let message = '';
        let frameId = '';
        let revision = 0;
        const attempted = new Set();
        const preferences = {
            op: 'add', radius: 0.05, feather: 0.5, tolerance: 0.16, flow: 1, density: 1,
            near: 1, far: 0.55, label: 'sky', person: 1,
            hueBand: 0, toneBand: 0, pointIndex: 0, curveChannel: 'rgb', curveIndex: 0,
        };
        const display = document.createElement('canvas');
        display.className = 'local-mask-pointer';
        display.setAttribute('aria-hidden', 'true');
        wrapper.append(display);
        const list = panel.querySelector('[data-local-mask-list]');
        const controls = panel.querySelector('[data-local-mask-controls]');
        const status = panel.querySelector('[data-local-mask-status]');
        const addButton = panel.querySelector('[data-local-mask-new]');
        const current = () => masks.find(mask => mask.id === selected);
        const id = () => root.crypto.randomUUID();
        const valid = point => point && point.every(value => value >= 0 && value <= 1);

        function makeMask(name) {
            const mask = {
                id: id(), name, enabled: true, inverted: false, opacity: 1,
                components: [],
                adjustments: {
                    ...Object.fromEntries(basic.map(key => [key, 0])),
                    ...root.NexFilmColorMixer.normalize(),
                    tonal_balance: root.NexFilmTonalBalance.normalize(),
                    curve: root.NexFilmToneCurve.defaultCurveState(),
                    detail: Object.fromEntries(detailNames.map(key => [key, 0])),
                },
            };
            masks.push(mask);
            selected = mask.id;
            return mask;
        }

        function edit(action, rebuild = true) {
            begin();
            action();
            changed();
            if (rebuild) render();
        }

        function element(tag, text, parent) {
            const node = document.createElement(tag);
            if (text) node.textContent = text;
            parent?.append(node);
            return node;
        }

        function button(parent, key, action, { active, disabled } = {}) {
            const control = element('button', t(key), parent);
            control.type = 'button';
            control.dataset.localMaskAction = key;
            control.disabled = Boolean(disabled);
            if (active !== undefined) control.setAttribute('aria-pressed', String(active));
            control.addEventListener('click', action);
            return control;
        }

        function range(parent, key, value, min, max, step, input, persisted = true) {
            const label = element('label', '', parent);
            label.className = 'local-mask-range';
            element('span', t(key), label);
            const control = element('input', '', label);
            const readout = element('output', '', label);
            control.type = 'range';
            control.dataset.localMaskRange = key;
            Object.assign(control, { min, max, step, value });
            const precision = step >= 1 ? 0 : 2;
            function updateReadout() {
                const next = control.valueAsNumber;
                readout.textContent = next.toFixed(precision);
                control.style.setProperty('--mask-range-fill', `${(next - min) / (max - min) * 100}%`);
                return next;
            }
            updateReadout();
            let recorded = false;
            control.addEventListener('input', () => {
                if (!recorded && persisted) begin();
                recorded = true;
                input(updateReadout());
                if (persisted) changed();
            });
            control.addEventListener('change', () => { recorded = false; });
            return control;
        }

        function choose(parent, key, values, value, change) {
            const label = element('label', '', parent);
            if (key) element('span', t(key), label);
            const control = element('select', '', label);
            for (const [label, value] of values) {
                const option = element('option', label, control);
                option.value = value;
            }
            control.value = value;
            control.addEventListener('change', () => change(control.value));
        }

        function details(parent, key) {
            const section = element('details', '', parent);
            const summary = element('summary', t(key), section);
            return section;
        }

        function curveControls(parent, adjust) {
            const section = details(parent, 'curve');
            section.open = preferences.curveOpen || false;
            section.addEventListener('toggle', () => { preferences.curveOpen = section.open; });
            const math = root.NexFilmToneCurve;
            const row = element('div', '', section);
            row.className = 'local-mask-actions';
            choose(row, '', math.CHANNELS.map(channel => [channel === 'rgb' ? 'RGB' : channel[0].toUpperCase(), channel]), preferences.curveChannel, value => {
                preferences.curveChannel = value;
                preferences.curveIndex = 0;
                render();
            });
            const channel = preferences.curveChannel;
            const graph = element('canvas', '', section);
            graph.className = 'local-mask-curve';
            graph.width = 240;
            graph.height = 170;
            graph.setAttribute('aria-label', t('curve'));
            const ctx = graph.getContext('2d');
            const draw = () => {
                const points = adjust.curve[channel];
                const w = graph.width;
                const h = graph.height;
                ctx.fillStyle = '#16161a';
                ctx.fillRect(0, 0, w, h);
                ctx.strokeStyle = '#35353b';
                ctx.lineWidth = 1;
                for (let i = 1; i < 4; i++) {
                    ctx.beginPath();
                    ctx.moveTo(i * w / 4, 0);
                    ctx.lineTo(i * w / 4, h);
                    ctx.moveTo(0, i * h / 4);
                    ctx.lineTo(w, i * h / 4);
                    ctx.stroke();
                }
                const values = math.buildLut(points);
                ctx.strokeStyle = { red: '#ff786d', green: '#83d68c', blue: '#79a9ff', rgb: '#e7e7ef' }[channel];
                ctx.lineWidth = 2;
                ctx.beginPath();
                for (let i = 0; i < values.length; i++) {
                    ctx.lineTo(i / (values.length - 1) * w, (1 - values[i]) * h);
                }
                ctx.stroke();
                points.forEach(([x, y], index) => {
                    ctx.fillStyle = preferences.curveIndex === index ? '#ff935a' : '#ececf5';
                    ctx.beginPath();
                    ctx.arc(x * w, (1 - y) * h, 4, 0, Math.PI * 2);
                    ctx.fill();
                });
            };
            function graphPoint(event) {
                const rect = graph.getBoundingClientRect();
                return [clamp((event.clientX - rect.left) / rect.width), clamp(1 - (event.clientY - rect.top) / rect.height)];
            }
            let pointer = null;
            graph.addEventListener('pointerdown', event => {
                if (event.button !== 0) return;
                const [x, y] = graphPoint(event);
                const points = adjust.curve[channel];
                const hit = points.findIndex(point => Math.hypot(point[0] - x, point[1] - y) < 0.05);
                const inserted = hit < 0 ? math.insertPoint(points, x, y) : null;
                if (hit < 0 && !inserted) return;
                event.preventDefault();
                begin();
                if (inserted) adjust.curve[channel] = inserted;
                preferences.curveIndex = hit >= 0 ? hit : adjust.curve[channel].reduce((best, point, index, all) => {
                    if (Math.abs(point[0] - x) < Math.abs(all[best][0] - x)) return index;
                    return best;
                }, 0);
                pointer = event.pointerId;
                graph.setPointerCapture(pointer);
                changed();
                draw();
            });
            graph.addEventListener('pointermove', event => {
                if (pointer !== event.pointerId) return;
                const [x, y] = graphPoint(event);
                adjust.curve[channel] = math.movePoint(adjust.curve[channel], preferences.curveIndex, x, y);
                changed();
                draw();
            });
            graph.addEventListener('pointerup', event => {
                if (pointer !== event.pointerId) return;
                pointer = null;
                render();
            });
            graph.addEventListener('pointercancel', () => { pointer = null; render(); });
            const points = adjust.curve[channel];
            const index = Math.min(preferences.curveIndex, points.length - 1);
            choose(row, 'curvePoint', points.map((_, index) => [String(index + 1), index]), index, value => {
                preferences.curveIndex = Number(value);
                render();
            });
            button(row, 'remove', () => edit(() => {
                adjust.curve[channel] = math.removePoint(points, index);
                preferences.curveIndex = index - 1;
            }), { disabled: index === 0 || index === points.length - 1 });
            button(row, 'reset', () => edit(() => {
                adjust.curve[channel] = math.identityPoints();
                preferences.curveIndex = 0;
            }));
            const [x, y] = points[index];
            const update = (x, y) => {
                adjust.curve[channel] = math.movePoint(adjust.curve[channel], index, x, y);
                draw();
            };
            if (index > 0 && index < points.length - 1) {
                range(section, 'input', x, points[index - 1][0], points[index + 1][0], 0.01, value => update(value, adjust.curve[channel][index][1]));
            }
            range(section, 'output', y, 0, 1, 0.01, value => update(adjust.curve[channel][index][0], value));
            draw();
        }

        function adjustmentControls(parent, mask) {
            const adjust = mask.adjustments;
            for (const key of basic) {
                const limit = key === 'exposure' ? 3 : 1;
                range(parent, key, adjust[key], -limit, limit, 0.01, value => { adjust[key] = value; });
            }
            curveControls(parent, adjust);
            const detail = details(parent, 'detail');
            detail.open = preferences.detailOpen || false;
            detail.addEventListener('toggle', () => { preferences.detailOpen = detail.open; });
            for (const key of detailNames) {
                const max = key === 'sharpening' ? 150 : 100;
                const min = ['clarity', 'dehaze', 'texture'].includes(key) ? -100 : 0;
                range(detail, key, adjust.detail[key], min, max, 1, value => { adjust.detail[key] = value; });
            }
            const color = details(parent, 'mixer');
            color.open = preferences.mixerOpen || false;
            color.addEventListener('toggle', () => { preferences.mixerOpen = color.open; });
            const row = element('div', '', color);
            row.className = 'local-mask-actions';
            choose(row, '', mixingLabels.map((name, index) => [root.NexFilmI18n.t('color.' + name), index]), preferences.hueBand, value => {
                preferences.hueBand = Number(value);
                render();
            });
            const band = adjust.color_hsl[preferences.hueBand];
            for (const [index, key] of mixNames.entries()) {
                range(color, key, band[index], -100, 100, 1, value => { band[index] = value; });
            }
            for (const [index, channel] of ['R', 'G', 'B'].entries()) {
                range(color, 'Global ' + channel, adjust.global_rgb[index], -100, 100, 1, value => { adjust.global_rgb[index] = value; });
            }
            button(row, 'point', () => arm('point'), { active: tool === 'point', disabled: adjust.point_colors.length >= 8 });
            if (adjust.point_colors.length) {
                preferences.pointIndex = Math.min(preferences.pointIndex, adjust.point_colors.length - 1);
                choose(color, '', adjust.point_colors.map((point, index) => [t('point') + ' ' + (index + 1), index]), preferences.pointIndex, value => {
                    preferences.pointIndex = Number(value);
                    render();
                });
                const point = adjust.point_colors[preferences.pointIndex];
                for (const [index, key] of mixNames.entries()) {
                    range(color, key, point.shift[index], -100, 100, 1, value => { point.shift[index] = value; });
                }
                range(color, 'tolerance', point.range, 0, 1, 0.01, value => { point.range = value; });
                button(color, 'clearPoint', () => edit(() => adjust.point_colors.splice(preferences.pointIndex, 1)));
            }
            const tonal = details(parent, 'tonal');
            tonal.open = preferences.tonalOpen || false;
            tonal.addEventListener('toggle', () => { preferences.tonalOpen = tonal.open; });
            choose(tonal, '', ['shadows', 'midtones', 'highlights'].map((key, index) => [t(key), index]), preferences.toneBand, value => {
                preferences.toneBand = Number(value);
                render();
            });
            const balance = adjust.tonal_balance;
            const tone = balance.bands[preferences.toneBand];
            const limits = [[0, 33], [34, 66], [67, 100]][preferences.toneBand];
            for (const [index, channel] of ['R', 'G', 'B'].entries()) {

                range(tonal, channel, tone.rgb[index], -100, 100, 1, value => { tone.rgb[index] = value; });
            }
            range(tonal, 'center', tone.range[0], ...limits, 1, value => { tone.range[0] = value; });
            range(tonal, 'left', tone.range[1], 2, 100, 1, value => { tone.range[1] = value; });
            range(tonal, 'right', tone.range[2], 2, 100, 1, value => { tone.range[2] = value; });
            range(tonal, 'softness', tone.range[3], 0.25, 2, 0.01, value => { tone.range[3] = value; });
            button(tonal, 'preserve', () => edit(() => { balance.preserve_luminance = !balance.preserve_luminance; }), { active: balance.preserve_luminance });
        }

        function componentControls(parent, mask) {
            for (const [index, component] of mask.components.entries()) {
                const group = element('details', '', parent);
                const key = component.kind === 'ai' ? component.request.kind : component.kind;
                const caption = t(key) + (component.request?.label ? ' · ' + t(component.request.label) : '');
                const summary = element('summary', t(component.op) + ' · ' + caption, group);
                group.open = Boolean(component.needs_reselect || shape === component);
                if (component.kind === 'ai' && component.request.kind === 'object' && !component.needs_reselect) {
                    button(group, 'refine', () => {
                        arm('object', index);
                        aiPrompt = promptInDisplay(component.request);
                        paintPointer([0, 0]);
                        render();
                    }, { disabled: busy });
                }
                if (component.needs_reselect) {
                    summary.textContent += ' •';
                    element('p', t('pending'), group);
                    button(group, 'ready', () => {
                        if (component.request.kind === 'object') {
                            arm('object', index);
                        } else {
                            runAi(component.request, index);
                        }
                    }, { disabled: busy || aiAvailable[component.request.kind] !== true });
                }
                if (['linear', 'radial'].includes(component.kind)) {
                    button(group, 'shape', () => {
                        if (shape === component) {
                            disarm();
                        } else {
                            disarm();
                            tool = 'handle';
                            shape = component;
                            paintPointer([0, 0]);
                        }
                        render();
                    }, { active: shape === component });
                }
                if (component.kind === 'brush') {
                    for (const key of ['flow', 'density']) {
                        range(group, key, component[key] ?? 1, 0.01, 1, 0.01, value => { component[key] = value; });
                    }
                }
                if (component.kind === 'color') {
                    range(group, 'tolerance', component.tolerance, 0.01, 0.75, 0.01, value => { component.tolerance = value; });
                }
                if (component.kind === 'luma') {
                    range(group, 'low', component.low, 0, 1, 0.01, value => { component.low = value; });
                    range(group, 'high', component.high, 0, 1, 0.01, value => { component.high = value; });
                }
                if (Object.hasOwn(component, 'feather')) {
                    range(group, 'feather', component.feather, 0.01, 1, 0.01, value => { component.feather = value; });
                }
                if (index) {
                    choose(group, '', ['add', 'subtract', 'intersect'].map(key => [t(key), key]), component.op, value => {
                        edit(() => { component.op = value; });
                    });
                }
                button(group, 'remove', () => edit(() => mask.components.splice(index, 1)));
            }
        }

        function render() {
            const frame = context();
            const mask = current();
            addButton.disabled = !frame?.canEdit;
            panel.querySelector('[data-local-mask-overlay]').checked = overlay;
            panel.querySelector('[data-local-mask-overlay]').disabled = !mask;
            list.replaceChildren();
            for (const entry of masks) {
                const pending = entry.components.some(component => component.needs_reselect);
                button(list, entry.name + (pending ? ' •' : ''), () => {
                    selected = entry.id;
                    tool = '';
                    candidateResults = [];
                    message = '';
                    clearPointer();
                    render();
                    refresh();
                }, { active: entry === mask });
            }
            controls.replaceChildren();
            if (!frame?.canEdit) {
                status.textContent = t('unavailable');
                return;
            }
            status.textContent = message || (['object', 'object_brush'].includes(tool) ? t('aiPrompt')
                : tool === 'handle' ? t('dragHandle')
                : ['color', 'point', 'luma'].includes(tool) ? t('sample') : tool ? t('draw') : '');
            if (mask) {
                const row = element('div', '', controls);
                row.className = 'local-mask-actions';
                const nameRow = element('div', '', row);
                nameRow.className = 'local-mask-layer-name';
                const name = element('input', '', nameRow);
                Object.assign(name, { type: 'text', value: mask.name, maxLength: 64 });
                name.setAttribute('aria-label', t('name'));
                name.addEventListener('change', () => edit(() => { mask.name = name.value.trim() || t('newMask'); }));
                button(row, 'enabled', () => edit(() => { mask.enabled = !mask.enabled; }), { active: mask.enabled });
                button(row, 'invert', () => edit(() => { mask.inverted = !mask.inverted; }), { active: mask.inverted });
                const index = masks.indexOf(mask);
                for (const [direction, key] of [[-1, 'up'], [1, 'down']]) {
                    const target = index + direction;
                    button(row, key, () => edit(() => {
                        [masks[index], masks[target]] = [masks[target], masks[index]];
                    }), { disabled: target < 0 || target >= masks.length });
                }
                button(row, 'duplicate', () => edit(() => {
                    const duplicate = { ...clone(mask), id: id(), name: mask.name + ' · ' + t('duplicate') };
                    masks.splice(index + 1, 0, duplicate);
                    selected = duplicate.id;
                }));
                button(row, 'compare', () => {
                    comparing = !comparing;
                    render();
                    refresh();
                }, { active: comparing });
                if (overlay) {
                    choose(row, '', ['color', 'mono'].map(key => [t(key === 'color' ? 'maskColor' : 'maskMono'), key]), overlayMode, value => {
                        overlayMode = value;
                        refresh();
                    });
                }
                button(row, 'remove', () => edit(() => {
                    masks.splice(index, 1);
                    selected = masks[Math.max(0, index - 1)]?.id || null;
                    disarm();
                }));
                range(controls, 'opacity', mask.opacity, 0, 1, 0.01, value => { mask.opacity = value; });
            }

            const actions = element('div', '', controls);
            actions.className = 'local-mask-actions';
            for (const key of ['brush', 'erase', 'edge', 'linear', 'radial', 'color', 'luma']) {
                button(actions, key, () => arm(key), { active: tool === key, disabled: key === 'erase' && !mask?.components.length });
            }
            if (mask?.components.length) {
                choose(actions, '', ['add', 'subtract', 'intersect'].map(key => [t(key), key]), preferences.op, next => {
                    preferences.op = next;
                });
            }
            if (['brush', 'erase', 'edge'].includes(tool)) {
                range(controls, 'radius', preferences.radius, 0.003, 0.35, 0.001, value => { preferences.radius = value; }, false);
                range(controls, 'flow', preferences.flow, 0.01, 1, 0.01, value => { preferences.flow = value; }, false);
                range(controls, 'density', preferences.density, 0.01, 1, 0.01, value => { preferences.density = value; }, false);
            }
            if (['brush', 'erase', 'edge', 'radial', 'color', 'luma'].includes(tool)) {
                range(controls, 'feather', preferences.feather, 0.01, 1, 0.01, value => { preferences.feather = value; }, false);
            }
            if (['edge', 'color'].includes(tool)) {
                range(controls, 'tolerance', preferences.tolerance, 0.01, 0.75, 0.01, value => { preferences.tolerance = value; }, false);
            }
            const aiActions = element('div', '', controls);
            aiActions.className = 'local-mask-actions';
            if (busy) button(aiActions, 'cancel', cancelAi);
            for (const key of ['object', 'semantic', 'depth']) {
                button(aiActions, key, () => arm(key), { active: tool === key, disabled: busy || aiAvailable[key] !== true });
            }
            if (tool === 'semantic') {
                const classes = aiAvailable.labels || ['sky', 'mountain', 'vegetation', 'water', 'building', 'natural ground',
                    'manmade', 'subject', 'background', 'people', 'person', ...personParts];
                choose(aiActions, '', classes.map(key => [t(key), key]), preferences.label, value => {
                    preferences.label = value;
                    render();
                });
                const isPart = personParts.includes(preferences.label);
                if (isPart) {
                    range(controls, 'personNumber', preferences.person, 1, 24, 1, value => { preferences.person = value; }, false);
                }
                button(aiActions, 'ready', () => runAi({
                    kind: 'semantic', label: preferences.label, person: isPart ? preferences.person : undefined,
                }), { disabled: busy });
            }
            if (tool === 'depth') {
                range(controls, 'near', preferences.near, 0, 1, 0.01, value => { preferences.near = value; }, false);
                range(controls, 'far', preferences.far, 0, 1, 0.01, value => { preferences.far = value; }, false);
                button(aiActions, 'ready', () => runAi({ kind: 'depth', near: Math.max(preferences.near, preferences.far), far: Math.min(preferences.near, preferences.far) }), { disabled: busy });
            }
            if (['object', 'object_brush'].includes(tool)) {
                button(aiActions, 'rough', () => {
                    tool = tool === 'object' ? 'object_brush' : 'object';
                    render();
                }, { active: tool === 'object_brush' });
                button(aiActions, 'ready', () => runAi({ kind: 'object', ...aiPrompt }, pendingIndex),
                    { disabled: busy || (!aiPrompt.box && !aiPrompt.positive.length) });
            }
            if (candidateResults.length) {
                element('p', t('choose'), controls);
                const row = element('div', '', controls);
                row.className = 'local-mask-actions local-mask-candidates';
                candidateResults.forEach(({ label, png, apply }, index) => {
                    const candidate = button(row, label + ' ' + (index + 1), apply);
                    const preview = element('img', '', candidate);
                    preview.src = png;
                    preview.alt = '';
                });
            }
            if (mask) {
                componentControls(controls, mask);
                adjustmentControls(controls, mask);
            }
        }

        function clearPointer() {
            display.getContext('2d').clearRect(0, 0, display.width, display.height);
        }

        function disarm() {
            tool = '';
            stroke = null;
            shape = null;
            pendingIndex = null;
            aiPrompt = { positive: [], negative: [] };
            wrapper.classList.remove('local-mask-armed');
            clearPointer();
        }

        function arm(kind, replaceIndex = null) {
            if (!context()?.canEdit) return;
            if (tool === kind && replaceIndex === null) {
                disarm();
            } else {
                disarm();
                tool = kind;
                pendingIndex = replaceIndex;
                wrapper.classList.add('local-mask-armed');
            }
            candidateResults = [];
            message = '';
            render();
        }

        function append(component, target = current(), replaceIndex = null) {
            edit(() => {
                const mask = target || makeMask(t(component.kind === 'ai' ? component.request.kind : component.kind));
                if (replaceIndex === null) {
                    if (!mask.components.length) component.op = 'add';
                    if (!mask.components.length && !mask.adjustments.exposure) overlay = true;
                    mask.components.push(component);
                } else {
                    mask.components[replaceIndex] = { ...component, op: mask.components[replaceIndex].op };
                }
            });
        }

        function displayPoint(event) {
            const rect = canvas().getBoundingClientRect();
            return [
                (event.clientX - rect.left) / Math.max(1, rect.width),
                (event.clientY - rect.top) / Math.max(1, rect.height),
            ];
        }

        function promptInDisplay(request) {
            const frame = context();
            const points = request.source_box?.map(frame.fromSource).filter(Boolean);
            const bounds = points?.length ? [
                clamp(Math.min(...points.map(point => point[0]))), clamp(Math.min(...points.map(point => point[1]))),
                clamp(Math.max(...points.map(point => point[0]))), clamp(Math.max(...points.map(point => point[1]))),
            ] : null;
            const box = bounds && bounds[2] > bounds[0] && bounds[3] > bounds[1] ? bounds : undefined;
            return {
                box,
                positive: (request.source_positive || []).map(frame.fromSource).filter(valid),
                negative: (request.source_negative || []).map(frame.fromSource).filter(valid),
            };
        }

        function shapeHandles(frame) {
            if (!shape) return [];
            if (shape.kind === 'linear') {
                return [frame.fromSource(shape.start), frame.fromSource(shape.end)];
            }
            const { center, axis, radii } = shape;
            const major = [center[0] + axis[0] * radii[0] / frame.scale[0], center[1] + axis[1] * radii[0] / frame.scale[1]];
            const minor = [center[0] - axis[1] * radii[1] / frame.scale[0], center[1] + axis[0] * radii[1] / frame.scale[1]];
            return [center, major, minor].map(frame.fromSource);
        }

        function moveShape(handle, point, frame) {
            if (shape.kind === 'linear') {
                shape[handle === 0 ? 'start' : 'end'] = point;
            } else if (handle === 0) {
                shape.center = point;
            } else {
                const dx = (point[0] - shape.center[0]) * frame.scale[0];
                const dy = (point[1] - shape.center[1]) * frame.scale[1];
                if (handle === 1) {
                    const radius = Math.hypot(dx, dy);
                    if (radius < 0.003) return;
                    shape.axis = [dx / radius, dy / radius];
                    shape.radii[0] = radius;
                } else {
                    shape.radii[1] = Math.max(0.003, Math.abs(-dx * shape.axis[1] + dy * shape.axis[0]));
                }
            }
        }

        function paintPointer(point) {
            const rect = canvas().getBoundingClientRect();
            display.width = Math.max(1, Math.round(rect.width));
            display.height = Math.max(1, Math.round(rect.height));
            Object.assign(display.style, { left: canvas().style.left, top: canvas().style.top, width: canvas().style.width, height: canvas().style.height });
            const ctx = display.getContext('2d');
            const x = uv => uv[0] * display.width;
            const y = uv => uv[1] * display.height;
            ctx.strokeStyle = '#ff875f';
            ctx.fillStyle = '#ff875f';
            ctx.lineWidth = 2;
            if (tool === 'handle') {
                const handles = shapeHandles(context());
                if (handles.every(Boolean)) {
                    const center = handles[0];
                    for (const uv of handles.slice(1)) {
                        ctx.beginPath();
                        ctx.moveTo(x(center), y(center));
                        ctx.lineTo(x(uv), y(uv));
                        ctx.stroke();
                    }
                    ctx.fillStyle = '#fff';
                    for (const uv of handles) {
                        ctx.beginPath();
                        ctx.arc(x(uv), y(uv), 5, 0, Math.PI * 2);
                        ctx.stroke();
                        ctx.fill();
                    }
                }
            } else if (['object', 'object_brush'].includes(tool)) {
                const box = stroke && tool === 'object' ? [stroke.start[0], stroke.start[1], point[0], point[1]] : aiPrompt.box;
                if (box) ctx.strokeRect(x(box), y([0, box[1]]), (box[2] - box[0]) * display.width, (box[3] - box[1]) * display.height);
                const rough = stroke?.displayPoints || [];
                if (rough.length) {
                    ctx.beginPath();
                    ctx.moveTo(x(rough[0]), y(rough[0]));
                    for (const uv of rough) ctx.lineTo(x(uv), y(uv));
                    ctx.stroke();
                }
                for (const [collection, color] of [[aiPrompt.positive, '#60e498'], [aiPrompt.negative, '#ff605a']]) {
                    ctx.fillStyle = color;
                    for (const uv of collection) {
                        ctx.beginPath();
                        ctx.arc(x(uv), y(uv), 4, 0, Math.PI * 2);
                        ctx.fill();
                    }
                }
            } else if (['brush', 'erase', 'edge'].includes(tool) && valid(point)) {
                const radius = Math.max(3, preferences.radius * Math.min(display.width, display.height));
                if (stroke?.displayPoints.length) {
                    ctx.save();
                    ctx.strokeStyle = stroke.erase || tool === 'erase' ? '#57b7ff' : '#ff6849';
                    ctx.globalAlpha = 0.35 * Math.min(preferences.flow, preferences.density);
                    ctx.lineWidth = radius * 2;
                    ctx.lineCap = 'round';
                    ctx.lineJoin = 'round';
                    ctx.beginPath();
                    ctx.moveTo(x(stroke.start), y(stroke.start));
                    for (const uv of stroke.displayPoints) ctx.lineTo(x(uv), y(uv));
                    ctx.stroke();
                    ctx.restore();
                }
                ctx.beginPath();
                ctx.arc(x(point), y(point), radius, 0, Math.PI * 2);

                ctx.stroke();
            } else if (stroke && tool === 'linear') {
                ctx.beginPath();
                ctx.moveTo(x(stroke.start), y(stroke.start));
                ctx.lineTo(x(point), y(point));
                ctx.stroke();
            } else if (stroke && tool === 'radial') {
                ctx.beginPath();
                ctx.ellipse(x(stroke.start), y(stroke.start), Math.abs(x(point) - x(stroke.start)), Math.abs(y(point) - y(stroke.start)), 0, 0, Math.PI * 2);
                ctx.stroke();
            }
        }

        function finish(event) {
            if (!stroke || stroke.pointer !== event.pointerId) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            const end = displayPoint(event).map(value => clamp(value));
            const prior = stroke;
            stroke = null;
            const frame = context();
            if (!frame?.canEdit || frame.id !== prior.frameId) return;
            const a = frame.toSource(prior.start);
            const b = frame.toSource(end);
            const length = Math.hypot(end[0] - prior.start[0], end[1] - prior.start[1]);
            const op = tool === 'erase' || prior.erase ? 'subtract' : preferences.op;
            if (tool === 'handle') {
                if (valid(b)) {
                    moveShape(prior.handle, b, frame);
                    changed();
                }
            } else if (tool === 'object_brush') {
                const points = [prior.start, ...(prior.displayPoints || []), end];
                // A rough stroke gives interior cues. Only the explicit rectangle tool constrains the object’s extent.
                const collection = aiPrompt[prior.erase ? 'negative' : 'positive'];
                for (let index = 0; index < points.length; index += Math.max(1, Math.ceil(points.length / 5))) {
                    if (collection.length < 32) collection.push(points[index]);
                }
                render();
            } else if (tool === 'object') {
                if (length >= 0.015) {
                    aiPrompt.box = [Math.min(prior.start[0], end[0]), Math.min(prior.start[1], end[1]),
                        Math.max(prior.start[0], end[0]), Math.max(prior.start[1], end[1])];
                } else {
                    aiPrompt[event.shiftKey ? 'negative' : 'positive'].push(end);
                }
                render();
            } else if (['brush', 'erase', 'edge'].includes(tool)) {
                if (valid(b)) prior.points.push(b);
                if (prior.points.length) {
                    append({ op, kind: 'brush', points: prior.points, radius: preferences.radius,
                        feather: preferences.feather, tolerance: preferences.tolerance, sample: prior.sample,
                        flow: preferences.flow, density: preferences.density });
                }
            } else if (valid(a) && valid(b) && length >= 0.008) {
                if (tool === 'linear') append({ op, kind: 'linear', start: a, end: b });
                if (tool === 'radial') {
                    const side = frame.toSource([end[0], prior.start[1]]);
                    const top = frame.toSource([prior.start[0], end[1]]);
                    if (side && top) {
                        const dx = (side[0] - a[0]) * frame.scale[0];
                        const dy = (side[1] - a[1]) * frame.scale[1];
                        const xRadius = Math.max(0.003, Math.hypot(dx, dy));
                        const yRadius = Math.max(0.003, Math.hypot((top[0] - a[0]) * frame.scale[0], (top[1] - a[1]) * frame.scale[1]));
                        const axis = Math.hypot(dx, dy) > 0.0001 ? [dx / Math.hypot(dx, dy), dy / Math.hypot(dx, dy)] : [1, 0];
                        append({ op, kind: 'radial', center: a, axis, radii: [xRadius, yRadius], feather: preferences.feather });
                    }
                }
            }
            paintPointer(end);
        }

        wrapper.addEventListener('pointerdown', event => {
            const frame = context();
            if (!tool || panel.hidden || event.button !== 0 || !frame?.canEdit) return;
            const point = displayPoint(event);
            if (!valid(point)) return;
            const source = frame.toSource(point);
            if (!valid(source) && !['object', 'object_brush'].includes(tool)) return;
            const handle = tool === 'handle' ? shapeHandles(frame).findIndex(uv => uv
                && Math.hypot((uv[0] - point[0]) * canvas().clientWidth, (uv[1] - point[1]) * canvas().clientHeight) < 15) : -1;
            if (tool === 'handle' && handle < 0) return;
            if (tool === 'handle') begin();
            event.preventDefault();
            event.stopImmediatePropagation();
            const rgb = ['color', 'luma', 'edge', 'point'].includes(tool) ? sample(point) : null;
            if (tool === 'color' && rgb) {
                append({ op: preferences.op, kind: 'color', sample: rgb, tolerance: preferences.tolerance, feather: preferences.feather });
                return;
            }
            if (tool === 'luma' && rgb) {
                const y = luma(rgb);
                append({ op: preferences.op, kind: 'luma', low: clamp(y - 0.12), high: clamp(y + 0.12), feather: Math.min(preferences.feather, 0.25) });
                return;
            }
            if (tool === 'point' && rgb && current()) {
                const adjust = current().adjustments;
                if (adjust.point_colors.length < 8) edit(() => {
                    adjust.point_colors.push({ hsl: root.NexFilmColorMixer.rgbToHsl(rgb), shift: [0, 0, 0], range: 0.45, range_trim: [0, 0, 0], variance: 0.5 });
                    preferences.pointIndex = adjust.point_colors.length - 1;
                    disarm();
                });
                return;
            }
            if (['color', 'luma', 'point'].includes(tool) || (tool === 'edge' && !rgb)) return;
            stroke = { start: point, pointer: event.pointerId, frameId: frame.id, handle,
                erase: tool === 'object_brush' ? event.shiftKey : event.altKey,
                points: source ? [source] : [], displayPoints: [], sample: tool === 'edge' && !event.altKey ? rgb : null };
            wrapper.setPointerCapture(event.pointerId);
            paintPointer(point);
        }, true);
        wrapper.addEventListener('pointermove', event => {
            if (!tool || panel.hidden || !context()?.canEdit) return;
            const point = displayPoint(event);
            if (stroke?.pointer === event.pointerId) {
                event.preventDefault();
                event.stopImmediatePropagation();
                const frame = context();
                const last = stroke.points.at(-1);
                const source = frame.toSource(point);
                if (tool === 'handle' && valid(source)) {
                    moveShape(stroke.handle, source, frame);
                    refresh();
                }
                if (['object_brush', 'brush', 'erase', 'edge'].includes(tool) && valid(point) && stroke.displayPoints.length < 500) {
                    stroke.displayPoints.push(point);
                }
                if (valid(source) && (!last || Math.hypot(source[0] - last[0], source[1] - last[1]) > 0.0015)) {
                    stroke.points.push(source);
                }
            }
            paintPointer(point);
        }, true);
        wrapper.addEventListener('pointerup', finish, true);
        wrapper.addEventListener('pointercancel', () => { stroke = null; clearPointer(); }, true);
        wrapper.addEventListener('pointerleave', () => { if (!stroke) clearPointer(); });
        document.addEventListener('keydown', event => {
            if (event.key !== 'Escape') return;
            if (busy || candidateResults.length) {
                cancelAi();
            } else if (tool) {
                disarm();
                render();
            }
        });

        async function rasterize(png, frame) {
            const image = new Image();
            image.src = png;
            await image.decode();
            const src = document.createElement('canvas');
            src.width = image.width;
            src.height = image.height;
            const input = src.getContext('2d', { willReadFrequently: true });
            input.drawImage(image, 0, 0);
            const pixels = input.getImageData(0, 0, src.width, src.height).data;
            const output = document.createElement('canvas');
            const scale = Math.min(1, 1280 / Math.max(frame.width, frame.height));
            output.width = Math.max(1, Math.round(frame.width * scale));
            output.height = Math.max(1, Math.round(frame.height * scale));
            const ctx = output.getContext('2d');
            const result = ctx.createImageData(output.width, output.height);
            for (let y = 0; y < output.height; y++) {
                for (let x = 0; x < output.width; x++) {
                    const index = (y * output.width + x) * 4;
                    const uv = frame.fromSource([(x + 0.5) / output.width, (y + 0.5) / output.height]);
                    let alpha = 0;
                    if (valid(uv)) {
                        const px = Math.min(src.width - 1, Math.floor(uv[0] * src.width));
                        const py = Math.min(src.height - 1, Math.floor(uv[1] * src.height));
                        const pixel = (py * src.width + px) * 4;
                        alpha = pixels[pixel] * pixels[pixel + 3] / 255;
                    }
                    result.data[index] = alpha;
                    result.data[index + 1] = alpha;
                    result.data[index + 2] = alpha;
                    result.data[index + 3] = 255;
                }
            }
            ctx.putImageData(result, 0, 0);
            return output.toDataURL('image/png');
        }

        function cancelAi() {
            revision++;
            activeAiJob = null;
            busy = false;
            message = '';
            candidateResults = [];
            disarm();
            render();
            refresh();
        }

        async function runAi(request, replaceIndex = null, target = current(), automatic = false) {
            if (busy) return;
            const frame = context();
            if (!frame?.canEdit) return;
            const serial = revision;
            const job = Symbol();
            const op = preferences.op;
            activeAiJob = job;
            busy = true;
            candidateResults = [];
            message = t('running');
            render();
            try {
                const image = capture();
                if (!image) throw new Error(t('unavailable'));
                const result = await infer(image, request);
                if (frameId !== frame.id || serial !== revision || (target && !masks.includes(target))) return;
                if (!result.masks?.length) {
                    message = t('noResult');
                    return;
                }
                const { kind, label, near, far, person } = request;
                const recipe = { kind, label, near, far, person };
                if (kind === 'object') {
                    if (request.box) {
                        const [x0, y0, x1, y1] = request.box;
                        const corners = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(frame.toSource);
                        if (corners.every(Boolean)) recipe.source_box = corners;
                    }
                    recipe.source_positive = (request.positive || []).map(frame.toSource).filter(valid);
                    recipe.source_negative = (request.negative || []).map(frame.toSource).filter(valid);
                }
                async function applyCandidate(candidate) {
                    const png = candidate.sourceSpace ? candidate.png : await rasterize(candidate.png, frame);
                    if (frameId !== frame.id || serial !== revision || (target && !masks.includes(target))) return;
                    message = '';
                    candidateResults = [];
                    if (!automatic) {
                        disarm();
                        overlay = true;
                    }
                    append({ op, kind: 'ai', request: recipe, png, needs_reselect: false }, target, replaceIndex);
                }
                if (automatic || result.masks.length === 1) {
                    await applyCandidate(result.masks[0]);
                } else {
                    message = '';
                    candidateResults = result.masks.map(candidate => ({
                        label: candidate.label || t(kind),
                        png: candidate.png,
                        apply: async () => {
                            try {
                                await applyCandidate(candidate);
                            } catch (error) {
                                message = String(error);
                                render();
                            }
                        },
                    }));
                }
            } catch (error) {
                if (serial === revision) message = String(error);
            } finally {
                if (activeAiJob === job) {
                    activeAiJob = null;
                    busy = false;
                    render();
                    refresh();
                }
            }
        }

        function tick() {
            const frame = context();
            const editable = Boolean(frame?.canEdit);
            if (editable !== wasEditable) {
                wasEditable = editable;
                render();
            }
            const pending = masks.some(mask => mask.components.some(component => component.needs_reselect));
            wrapper.classList.toggle('local-mask-armed', editable && !panel.hidden && Boolean(tool));
            if (!editable || panel.hidden) clearPointer();
            if (!editable || (panel.hidden && !pending)) return;
            if (!aiChecked) {
                aiChecked = true;
                infer(null, { kind: 'status' }).then(status => {
                    aiAvailable = status;
                    render();
                    refresh();
                }).catch(error => console.debug('Local AI status', error));
                render();
            }
            if (busy || !aiAvailable.semantic) return;
            for (const mask of masks) {
                const index = mask.components.findIndex((component, index) => component.needs_reselect
                    && component.request?.kind === 'semantic' && ['sky', 'mountain', 'vegetation', 'water', 'building', 'subject', 'background', 'natural ground', 'manmade'].includes(component.request.label)
                    && !attempted.has(mask.id + ':' + index));
                if (index === -1) continue;
                attempted.add(mask.id + ':' + index);

                runAi(mask.components[index].request, index, mask, true);
                break;
            }
        }

        addButton.addEventListener('click', () => edit(() => makeMask(t('newMask'))));
        panel.querySelector('[data-local-mask-overlay]').addEventListener('change', event => {
            overlay = event.currentTarget.checked;
            render();
            refresh();
        });
        root.NexFilmI18n.onChange(render);
        return {
            get value() { return clone(masks); },
            get overlayId() { return overlay && !panel.hidden ? current()?.id : null; },
            get overlayMode() { return overlayMode; },
            get comparing() { return comparing && !panel.hidden; },
            get hasEffect() { return hasEffect(masks); },
            report(messageText) { message = messageText; render(); },
            restore(value, id) {
                if (id !== frameId) {
                    frameId = id;
                    selected = null;
                    overlay = false;
                    comparing = false;
                    attempted.clear();
                }
                masks = (value || []).map(mask => ({
                    ...clone(mask),
                    adjustments: {
                        ...Object.fromEntries(basic.map(key => [key, Number(mask.adjustments?.[key]) || 0])),
                        ...root.NexFilmColorMixer.normalize(mask.adjustments),
                        tonal_balance: root.NexFilmTonalBalance.normalize(mask.adjustments?.tonal_balance),
                        curve: Object.fromEntries(root.NexFilmToneCurve.CHANNELS.map(key => [
                            key, root.NexFilmToneCurve.normalizePoints(mask.adjustments?.curve?.[key]),
                        ])),
                        detail: Object.fromEntries(detailNames.map(key => [key, Number(mask.adjustments?.detail?.[key]) || 0])),
                    },
                }));
                selected = masks.find(mask => mask.id === selected)?.id || masks[0]?.id || null;
                revision++;
                activeAiJob = null;
                busy = false;
                message = '';
                candidateResults = [];
                disarm();
                render();
            },
            render,
            tick,
            disarm,
        };
    }

    const api = { forTarget, hasEffect, mount };
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.NexFilmLocalMasks = api;
})(typeof window === 'object' ? window : globalThis);


