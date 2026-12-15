(() => {
    const validHex = /^#[\da-f]{6}$/i;
    const defaults = {
        kind: 'off', color: '#FFFFFF', widths: [3, 3, 3, 3], pixels: false, linked: true,
        film_width: 10, film_color: '#252019', grain: 20, code: 'NEXFILM',
        start: 1, roll_number: false, custom: null,
    };

    function spektraSettings(frame) {
        const format = { film135: '135', film135_half: '135_half', film120: '120_6x6' };
        return {
            format: format[frame.kind] || '135',
            view: 'strip', gate: 'auto', holes: 'white', follow_crop: true,
            stock: frame.code === 'NEXFILM' ? 'Kodak Portra 400' : 'Custom',
            camera_seed: 1, frame_seed: 1, frame_number: frame.roll_number ? 0 : frame.start,
            fog: 1, leaks: 0, date_active: false, date_face: 'lcd', date_order: 'japan',
            date_data: false, date_placement: 'frame', date_corner: 'br', date_size: 1, date_ev: 3.5,
            ...frame.spektra,
        };
    }

    function readFile(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onerror = () => reject(reader.error);
            reader.onload = () => resolve(String(reader.result).split(',')[1]);
            reader.readAsDataURL(file);
        });
    }

    function useTemplates(mode, operation) {
        return new Promise((resolve, reject) => {
            const open = indexedDB.open('nexfilm-frame-templates', 1);
            open.onupgradeneeded = () => open.result.createObjectStore('templates');
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
                const db = open.result;
                const transaction = db.transaction('templates', mode);
                const request = operation(transaction.objectStore('templates'));
                transaction.oncomplete = () => {
                    db.close();
                    resolve(request.result);
                };
                transaction.onabort = () => {
                    db.close();
                    reject(transaction.error);
                };
            };
        });
    }

    function create({ invoke, translate, beforeChange, onChange }) {
        const panel = document.getElementById('inspector-frame');
        const fields = panel.querySelector('#frame-fields');
        const kind = panel.querySelector('#frame-kind');
        const hex = panel.querySelector('#frame-hex');
        const units = panel.querySelector('#frame-units');
        const widths = [...panel.querySelectorAll('[data-frame-width]')];
        const builtin = [...panel.querySelectorAll('[data-frame-key]')];
        const spektraFields = [...panel.querySelectorAll('[data-spektra-key]')];
        const customEdgeText = panel.querySelector('#frame-custom-edge-text');
        const opening = [...panel.querySelectorAll('[data-frame-opening]')];
        const templateFields = [...panel.querySelectorAll('[data-template-key]')];
        const custom = panel.querySelector('#frame-custom-controls');
        const templates = panel.querySelector('#frame-template');
        const templateName = panel.querySelector('#frame-template-name');
        const output = panel.querySelector('#frame-dimensions');
        const status = panel.querySelector('#frame-status');
        let value = { ...defaults };
        let revision = 0;

        function updateControls() {
            kind.value = value.kind;
            hex.value = value.color;
            units.value = value.pixels ? 'pixels' : 'percent';
            for (const group of panel.querySelectorAll('[data-frame-group]')) {
                const type = group.dataset.frameGroup;
                group.hidden = type !== value.kind && !(type === 'film' && value.kind.startsWith('film'));
            }
            for (const el of builtin) {
                const field = value[el.dataset.frameKey];
                if (el.type === 'checkbox') el.checked = field;
                else el.value = field;
            }
            const spektra = spektraSettings(value);
            customEdgeText.hidden = spektra.stock !== 'Custom';
            for (const el of spektraFields) {
                const key = el.dataset.spektraKey;
                if (el.type === 'checkbox') el.checked = spektra[key];
                else if (el.type === 'number' && (key === 'fog' || key === 'leaks')) {
                    el.value = Number(spektra[key]).toFixed(2);
                } else el.value = spektra[key];
                el.disabled = key.startsWith('date_') && key !== 'date_active' && !spektra.date_active;
            }
            for (const [index, el] of widths.entries()) {
                el.value = value.widths[index];
                el.max = value.pixels ? 8192 : 100;
                el.step = value.pixels ? 1 : 0.1;
                el.disabled = value.linked && index > 0;
            }
            custom.hidden = !value.custom;
            if (value.custom) {
                for (const [index, el] of opening.entries()) {
                    el.value = (value.custom.opening[index] * 100).toFixed(1);
                }
                for (const el of templateFields) el.value = value.custom[el.dataset.templateKey];
            }
        }

        function change(patch, captureUndo = true) {
            if (captureUndo) beforeChange();
            value = { ...value, ...patch };
            status.textContent = '';
            updateControls();
            onChange();
        }

        function inputNumber(el, fallback) {
            if (!el.value.trim() || !Number.isFinite(Number(el.value))) return fallback;
            return Math.max(Number(el.min), Math.min(Number(el.max), Number(el.value)));
        }

        async function listTemplates(selected = '') {
            const names = await useTemplates('readonly', store => store.getAllKeys());
            templates.replaceChildren(templates.options[0]);
            for (const name of names) templates.add(new Option(name, name));
            templates.value = selected;
        }

        kind.addEventListener('change', () => {
            revision += 1;
            const next = { kind: kind.value };
            if (next.kind.startsWith('film')) {
                const { format } = spektraSettings({ ...value, ...next, spektra: null });
                next.spektra = { ...spektraSettings(value), format };
            }
            change(next);
        });
        hex.addEventListener('change', () => {
            const text = hex.value.trim().toUpperCase();
            const color = text.startsWith('#') ? text : '#' + text;
            if (validHex.test(color)) change({ color });
            else hex.value = value.color;
        });
        units.addEventListener('change', () => {
            const pixels = units.value === 'pixels';
            change({ pixels, widths: value.widths.map(width => pixels ? Math.round(width) : Math.min(width, 100)) });
        });
        for (const [index, el] of widths.entries()) {
            el.addEventListener('change', () => {
                const next = inputNumber(el, value.widths[index]);
                change({ widths: value.widths.map((width, i) => value.linked || index === i ? next : width) });
            });
        }
        for (const el of builtin) {
            const key = el.dataset.frameKey;
            el.addEventListener('change', () => {
                if (key === 'linked') {
                    change({ linked: el.checked, widths: el.checked ? Array(4).fill(value.widths[0]) : value.widths });
                } else if (el.type === 'checkbox') {
                    change({ [key]: el.checked });
                } else if (el.type === 'number' || el.type === 'range') {
                    const next = inputNumber(el, value[key]);
                    change({ [key]: key === 'start' ? Math.round(next) : next });
                } else {
                    change({ [key]: el.value.toUpperCase(), spektra: spektraSettings(value) });
                }
            });
        }
        for (const el of spektraFields) {
            const key = el.dataset.spektraKey;
            if (el.type === 'range') {
                let sliding = false;
                el.addEventListener('input', () => {
                    const settings = spektraSettings(value);
                    change({ spektra: { ...settings, [key]: Number(el.value) } }, !sliding);
                    sliding = true;
                });
                const finishSlide = () => { sliding = false; };
                el.addEventListener('change', finishSlide);
                el.addEventListener('blur', finishSlide);
                continue;
            }
            el.addEventListener('change', () => {
                const settings = spektraSettings(value);
                let field = el.value;
                if (el.type === 'checkbox') field = el.checked;
                if (el.type === 'number') {
                    field = inputNumber(el, settings[key]);
                    if (key === 'frame_number') field = Math.round(field);
                    if (key === 'fog' || key === 'leaks') field = Number(field.toFixed(2));
                }
                change({ spektra: { ...settings, [key]: field } });
            });
        }
        for (const button of panel.querySelectorAll('[data-spektra-next]')) {
            button.addEventListener('click', () => {
                const settings = spektraSettings(value);
                const key = button.dataset.spektraNext;
                change({ spektra: { ...settings, [key]: settings[key] % 999999 + 1 } });
            });
        }
        for (const [index, el] of opening.entries()) {
            el.addEventListener('change', () => {
                const opposite = value.custom.opening[(index + 2) % 4];
                const next = Math.min(0.99 - opposite, inputNumber(el, value.custom.opening[index] * 100) / 100);
                const insets = value.custom.opening.map((margin, i) => i === index ? next : margin);
                change({ custom: { ...value.custom, opening: insets } });
            });
        }
        for (const el of templateFields) {
            const key = el.dataset.templateKey;
            el.addEventListener('change', () => {
                const next = el.tagName === 'SELECT' ? Number(el.value) : inputNumber(el, value.custom[key]);
                change({ custom: { ...value.custom, [key]: next } });
            });
        }
        panel.querySelector('#frame-file').addEventListener('change', async event => {
            const file = event.target.files[0];
            event.target.value = '';
            if (!file) return;
            const request = ++revision;
            try {
                if (file.size > 9 * 1024 * 1024) throw new Error('9 MiB');
                const png = await readFile(file);
                const template = await invoke('inspect_frame_template', { png });
                if (revision !== request) return;
                templates.value = '';
                templateName.value = file.name.replace(/\.png$/i, '');
                change({ custom: template });
            } catch (error) {
                if (revision === request) status.textContent = translate('frame.importFailed') + ' · ' + error;
            }
        });
        templates.addEventListener('change', async () => {
            const name = templates.value;
            if (!name) return;
            const request = ++revision;
            try {
                const template = await useTemplates('readonly', store => store.get(name));
                if (template && revision === request) {
                    templateName.value = name;
                    change({ custom: template });
                }
            } catch (error) {
                if (revision === request) status.textContent = String(error);
            }
        });
        panel.querySelector('#frame-template-save').addEventListener('click', async () => {
            const name = templateName.value.trim();
            if (!name) {
                templateName.focus();
                return;
            }
            try {
                await useTemplates('readwrite', store => store.put(value.custom, name));
                await listTemplates(name);
                status.textContent = '';
            } catch (error) {
                status.textContent = translate('frame.saveFailed') + ' · ' + error;
            }
        });
        listTemplates().catch(error => console.error('Could not read frame templates', error));
        updateControls();

        return {
            get value() { return value; },
            restore(next) {
                revision += 1;
                value = { ...defaults, ...next };
                templates.value = '';
                templateName.value = '';
                status.textContent = '';
                updateControls();
            },
            setActive(active) { fields.disabled = !active; },
            setDimensions(frame) {
                const size = frame ? frame.width + ' × ' + frame.height + ' px' : '';
                if (output.textContent !== size) output.textContent = size;
                output.parentElement.hidden = !frame;
            },
            setStatus(message) { status.textContent = message; },
        };
    }

    window.NexFilmFrameEditor = { create };
})();
