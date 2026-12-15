(() => {
    'use strict';

    window.NexFilmDust = {
        mount({ panel, wrapper, canvas, context, begin, changed, refresh }) {
            const toggle = panel.querySelector('[data-dust-tool]');
            const compare = panel.querySelector('[data-dust-compare]');
            const showMarks = panel.querySelector('[data-dust-marks]');
            const size = panel.querySelector('[data-dust-size]');
            const readout = panel.querySelector('[data-dust-number]');
            const marks = document.createElement('canvas');
            marks.className = 'dust-marks';
            marks.setAttribute('aria-hidden', 'true');
            marks.hidden = true;
            const paint = marks.getContext('2d');
            wrapper.append(marks);
            const cursor = document.createElement('div');
            cursor.className = 'dust-cursor';
            cursor.hidden = true;
            wrapper.append(cursor);

            let value = [];
            let imageId;
            let armed = false;
            let comparing = false;
            let stroke = null;
            const radius = () => Number(size.value) / 2000;
            const inside = ([x, y]) => x >= 0 && x <= 1 && y >= 0 && y <= 1;

            function setCompare(next) {
                if (comparing === next) return;
                comparing = next;
                compare.setAttribute('aria-pressed', String(next));
                refresh();
            }

            function cancelStroke() {
                const pointer = stroke?.pointer;
                stroke = null;
                if (pointer !== undefined && wrapper.hasPointerCapture(pointer)) wrapper.releasePointerCapture(pointer);
                cursor.hidden = true;
                if (pointer !== undefined) drawMarks(context());
            }

            function setArmed(next) {
                armed = next;
                wrapper.classList.toggle('dust-armed', next);
                toggle.setAttribute('aria-pressed', String(next));
                if (!next) cancelStroke();
            }

            function update() {
                const frame = context();
                const enabled = !panel.hidden && frame.canEdit;
                toggle.disabled = !enabled;
                compare.disabled = !enabled || !value.length;
                if (!enabled) {
                    setArmed(false);
                    setCompare(false);
                } else if (!value.length) {
                    setCompare(false);
                }
                drawMarks(frame);
            }

            function displaySize(target, frame, width, height) {
                if (target.style.objectFit === 'cover') {
                    const aspect = frame.passSize[0] / frame.passSize[1];
                    width = Math.max(width, height * aspect);
                    height = Math.max(height, width / aspect);
                }
                return [width, height];
            }

            function projectedRadius(frame, point, uv, brushRadius, width, height) {
                const xEdge = frame.fromSource([point[0] + brushRadius / frame.scale[0], point[1]]);
                const yEdge = frame.fromSource([point[0], point[1] + brushRadius / frame.scale[1]]);
                if (!xEdge || !yEdge) return 0;
                return (
                    Math.hypot((xEdge[0] - uv[0]) * width, (xEdge[1] - uv[1]) * height)
                    + Math.hypot((yEdge[0] - uv[0]) * width, (yEdge[1] - uv[1]) * height)
                ) / 2;
            }

            function drawMarks(frame) {
                const activeStroke = stroke?.id === frame.id ? stroke : null;
                marks.hidden = !paint || panel.hidden || !frame.canEdit || comparing
                    || !showMarks.checked || (!value.length && !activeStroke);
                if (marks.hidden) return;

                const target = canvas();
                const { clientWidth, clientHeight } = target;
                if (!clientWidth || !clientHeight) {
                    marks.hidden = true;
                    return;
                }
                for (const key of ['left', 'top', 'width', 'height']) marks.style[key] = target.style[key] || '';
                if (marks.width !== clientWidth) marks.width = clientWidth;
                if (marks.height !== clientHeight) marks.height = clientHeight;
                const [width, height] = displaySize(target, frame, clientWidth, clientHeight);
                paint.clearRect(0, 0, clientWidth, clientHeight);
                paint.lineCap = paint.lineJoin = 'round';
                paint.fillStyle = paint.strokeStyle = 'rgba(76, 232, 255, 0.75)';
                paint.shadowColor = '#000b';
                paint.shadowBlur = 2;
                for (const mark of activeStroke ? [...value, activeStroke] : value) {
                    const first = mark.points[0];
                    if (!first) continue;
                    const uv = frame.fromSource(first);
                    if (!uv) continue;
                    const r = Math.max(2, projectedRadius(frame, first, uv, mark.radius, width, height));
                    const x = clientWidth / 2 + (uv[0] - 0.5) * width;
                    const y = clientHeight / 2 + (uv[1] - 0.5) * height;
                    paint.beginPath();
                    if (mark.points.length === 1) {
                        paint.arc(x, y, r, 0, 2 * Math.PI);
                        paint.fill();
                        continue;
                    }
                    paint.moveTo(x, y);
                    for (let index = 1; index < mark.points.length; index++) {
                        const point = frame.fromSource(mark.points[index]);
                        if (point) {
                            paint.lineTo(clientWidth / 2 + (point[0] - 0.5) * width,
                                clientHeight / 2 + (point[1] - 0.5) * height);
                        }
                    }
                    paint.lineWidth = 2 * r;
                    paint.stroke();
                }
            }

            function pointAt(event, frame, brushRadius) {
                const target = canvas();
                const rect = target.getBoundingClientRect();
                const wrapperRect = wrapper.getBoundingClientRect();
                const raw = [(event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height];
                if (!inside(raw)) return null;
                const [width, height] = displaySize(target, frame, rect.width, rect.height);
                const uv = [0.5 + (raw[0] - 0.5) * rect.width / width, 0.5 + (raw[1] - 0.5) * rect.height / height];
                const point = frame.toSource(uv);
                if (!point || !inside(point)) return null;

                const displayRadius = projectedRadius(frame, point, uv, brushRadius, width, height);
                if (displayRadius > 0) {
                    const wrapperScale = wrapperRect.width / wrapper.clientWidth;
                    const diameter = Math.max(2, 2 * displayRadius / wrapperScale);
                    cursor.style.width = cursor.style.height = diameter + 'px';
                    cursor.style.left = (event.clientX - wrapperRect.left) / wrapperScale + 'px';
                    cursor.style.top = (event.clientY - wrapperRect.top) / wrapperScale + 'px';
                    cursor.hidden = false;
                }
                return point;
            }

            toggle.addEventListener('click', () => setArmed(!armed));
            showMarks.addEventListener('change', update);
            const syncSize = () => {
                readout.value = size.value;
                cursor.hidden = true;
            };
            size.addEventListener('input', syncSize);
            readout.addEventListener('change', () => {
                size.value = readout.value;
                syncSize();
            });

            compare.addEventListener('pointerdown', event => {
                if (event.button !== 0) return;
                compare.setPointerCapture(event.pointerId);
                setCompare(true);
            });
            for (const name of ['pointerup', 'pointercancel', 'lostpointercapture', 'blur']) {
                compare.addEventListener(name, () => setCompare(false));
            }
            compare.addEventListener('keydown', event => {
                if (event.key === ' ' || event.key === 'Enter') {
                    event.preventDefault();
                    setCompare(true);
                }
            });
            compare.addEventListener('keyup', () => setCompare(false));
            window.addEventListener('blur', () => {
                setCompare(false);
                cancelStroke();
            });

            wrapper.addEventListener('pointerdown', event => {
                if (!armed || comparing || panel.hidden || event.button !== 0) return;
                const frame = context();
                if (!frame.canEdit) return;
                const point = pointAt(event, frame, radius());
                if (!point) return;
                event.preventDefault();
                event.stopImmediatePropagation();
                stroke = { pointer: event.pointerId, id: frame.id, radius: radius(), points: [point] };
                wrapper.setPointerCapture(event.pointerId);
                drawMarks(frame);
            }, true);

            wrapper.addEventListener('pointermove', event => {
                if (!armed || panel.hidden) return;
                const frame = context();
                if (!frame.canEdit) return;
                cursor.hidden = true;
                const point = pointAt(event, frame, stroke?.radius ?? radius());
                if (stroke?.pointer !== event.pointerId) return;
                event.preventDefault();
                event.stopImmediatePropagation();
                if (!point || stroke.points.length >= 4095) return;
                const last = stroke.points.at(-1);
                if (Math.hypot((point[0] - last[0]) * frame.scale[0], (point[1] - last[1]) * frame.scale[1]) >= stroke.radius * 0.25) {
                    stroke.points.push(point);
                    drawMarks(frame);
                }
            }, true);
            wrapper.addEventListener('pointerup', event => {
                if (stroke?.pointer !== event.pointerId) return;
                event.preventDefault();
                event.stopImmediatePropagation();
                const frame = context();
                const previous = stroke;
                stroke = null;
                if (!frame.canEdit || frame.id !== previous.id) {
                    drawMarks(frame);
                    return;
                }
                const end = pointAt(event, frame, previous.radius);
                const tail = previous.points.at(-1);
                if (end && (end[0] !== tail[0] || end[1] !== tail[1])) previous.points.push(end);
                begin();
                value = [...value, { points: previous.points, radius: previous.radius }];
                update();
                changed();
            }, true);
            for (const name of ['pointercancel', 'lostpointercapture']) {
                wrapper.addEventListener(name, event => {
                    if (stroke?.pointer === event.pointerId) cancelStroke();
                }, true);
            }
            wrapper.addEventListener('pointerleave', () => { cursor.hidden = true; });
            document.addEventListener('keydown', event => {
                if (event.key === 'Escape') {
                    setArmed(false);
                    setCompare(false);
                }
            });

            return {
                get value() { return value; },
                get hasEffect() { return value.length > 0; },
                get comparing() { return comparing; },
                restore(next, id) {
                    if (id !== imageId) setArmed(false);
                    imageId = id;
                    value = Array.isArray(next) ? next : [];
                    setCompare(false);
                },
                tick: update,
            };
        },
    };
})();
