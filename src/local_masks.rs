use crate::core_math::{apply_post_gamma_adjustments_with_luma, DetailSettings, ToneCurveSet, DENSITY_LUMA_COEFFICIENTS};
use image::GrayImage;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(default)]
pub struct LocalMask {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub inverted: bool,
    pub opacity: f32,
    pub components: Vec<Component>,
    pub adjustments: Adjustments,
}

impl Default for LocalMask {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            enabled: true,
            inverted: false,
            opacity: 1.0,
            components: Vec::new(),
            adjustments: Adjustments::default(),
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct Component {
    pub op: Operation,
    #[serde(flatten)]
    pub selection: Selection,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Operation {
    Add,
    Subtract,
    Intersect,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Selection {
    Brush {
        points: Vec<[f32; 2]>,
        radius: f32,
        feather: f32,
        #[serde(default)]
        sample: Option<[f32; 3]>,
        #[serde(default = "default_color_tolerance")]
        tolerance: f32,
        #[serde(default = "unit")]
        flow: f32,
        #[serde(default = "unit")]
        density: f32,
    },
    Linear { start: [f32; 2], end: [f32; 2] },
    Radial {
        center: [f32; 2],
        axis: [f32; 2],
        radii: [f32; 2],
        feather: f32,
    },
    Color { sample: [f32; 3], tolerance: f32, feather: f32 },
    Luma { low: f32, high: f32, feather: f32 },
    Ai {
        request: AiSelection,
        #[serde(default)]
        png: Option<String>,
        #[serde(default)]
        needs_reselect: bool,
    },
}

fn unit() -> f32 { 1.0 }

fn default_color_tolerance() -> f32 {
    0.16
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct AiSelection {
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub near: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub far: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub person: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_box: Option<[[f32; 2]; 4]>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub source_positive: Vec<[f32; 2]>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub source_negative: Vec<[f32; 2]>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
#[serde(default)]
pub struct Adjustments {
    #[serde(flatten)]
    pub tone: LocalTone,
    pub tonal_balance: crate::tonal_balance::TonalBalance,
    pub global_rgb: [f32; 3],
    pub color_hsl: [[f32; 3]; 8],
    pub point_colors: Vec<crate::color_mixer::PointColor>,
    pub curve: LocalCurve,
    pub detail: LocalDetail,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(default)]
pub struct LocalCurve {
    pub rgb: Vec<[f32; 2]>,
    pub red: Vec<[f32; 2]>,
    pub green: Vec<[f32; 2]>,
    pub blue: Vec<[f32; 2]>,
}

impl Default for LocalCurve {
    fn default() -> Self {
        Self {
            rgb: crate::app_state::default_tone_curve(),
            red: crate::app_state::default_tone_curve(),
            green: crate::app_state::default_tone_curve(),
            blue: crate::app_state::default_tone_curve(),
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
#[serde(default)]
pub struct LocalDetail {
    pub sharpening: f32,
    pub texture: f32,
    pub clarity: f32,
    pub dehaze: f32,
    pub noise: f32,
    pub defringe: f32,
}

impl LocalDetail {
    pub(crate) fn settings(&self, scale: f32) -> DetailSettings {
        DetailSettings {
            sharpening_amount: self.sharpening.clamp(0.0, 150.0),
            texture: self.texture.clamp(-100.0, 100.0),
            clarity: self.clarity.clamp(-100.0, 100.0),
            dehaze: self.dehaze.clamp(-100.0, 100.0),
            ..DetailSettings::neutral(scale)
        }
    }

    fn active(&self) -> bool {
        !self.settings(1.0).is_neutral() || self.noise > 0.0 || self.defringe > 0.0
    }
}

#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
#[serde(default)]
pub struct LocalTone {
    pub exposure: f32,
    pub highlights: f32,
    pub shadows: f32,
    pub contrast: f32,
    pub saturation: f32,
    pub temperature: f32,
    pub tint: f32,
}

pub fn for_target(masks: &[LocalMask]) -> Vec<LocalMask> {
    let mut copied = masks.to_vec();
    for mask in &mut copied {
        for component in &mut mask.components {
            if let Selection::Ai { png, needs_reselect, request } = &mut component.selection {
                *png = None;
                request.source_box = None;
                request.source_positive.clear();
                request.source_negative.clear();
                *needs_reselect = true;
            }
        }
    }
    copied
}

const BRUSH_GRID: usize = 24;

struct Stroke {
    points: Vec<[f32; 2]>,
    cells: Vec<Vec<usize>>,
    radius: f32,
    flow: f32,
    density: f32,
}

fn grid_index(value: f32) -> usize {
    (value * BRUSH_GRID as f32).floor().clamp(0.0, (BRUSH_GRID - 1) as f32) as usize
}

impl Stroke {
    fn new(points: &[[f32; 2]], radius: f32, scale: [f32; 2], flow: f32, density: f32) -> Self {
        let radius = radius.clamp(0.001, 1.0);
        let spacing = radius * 0.45;
        let points: Vec<_> = points.iter().map(|point| point.map(|value| value.clamp(0.0, 1.0))).collect();
        let mut dabs = Vec::new();
        let mut remainder = spacing;
        if let Some(&first) = points.first() {
            dabs.push(first);
        }
        for segment in points.windows(2) {
            let a = segment[0];
            let b = segment[1];
            let delta = difference(b, a, scale);
            let length = delta[0].hypot(delta[1]);
            while remainder <= length {
                let t = remainder / length;
                dabs.push(std::array::from_fn(|axis| a[axis] + (b[axis] - a[axis]) * t));
                remainder += spacing;
            }
            remainder -= length;
        }
        if let Some(&last) = points.last() {
            if dabs.last() != Some(&last) {
                dabs.push(last);
            }
        }
        let mut cells = vec![Vec::new(); BRUSH_GRID * BRUSH_GRID];
        let x_pad = radius / scale[0];
        let y_pad = radius / scale[1];
        for (index, point) in dabs.iter().enumerate() {
            for y in grid_index(point[1] - y_pad)..=grid_index(point[1] + y_pad) {
                for x in grid_index(point[0] - x_pad)..=grid_index(point[0] + x_pad) {
                    cells[y * BRUSH_GRID + x].push(index);
                }
            }
        }
        Self { points: dabs, cells, radius, flow: flow.clamp(0.0, 1.0), density: density.clamp(0.0, 1.0) }
    }

    fn weight(&self, point: [f32; 2], scale: [f32; 2], feather: f32) -> f32 {
        let cell = grid_index(point[1]) * BRUSH_GRID + grid_index(point[0]);
        let inner = self.radius * (1.0 - feather.clamp(0.01, 1.0));
        let mut opacity = 0.0;
        for &index in &self.cells[cell] {
            let delta = difference(point, self.points[index], scale);
            let dab = falloff(delta[0].hypot(delta[1]), inner, self.radius) * self.flow;
            opacity += (1.0 - opacity) * dab;
            if opacity >= self.density {
                return self.density;
            }
        }
        opacity

    }
}

enum PreparedSelection<'a> {
    Plain(&'a Selection),
    Brush(Stroke, f32, Option<[f32; 3]>, f32),
    Raster(GrayImage),
}

struct PreparedLayer<'a> {
    mask: &'a LocalMask,
    components: Vec<(Operation, PreparedSelection<'a>)>,
    curves: Option<ToneCurveSet>,
    apply_adjustments: bool,
    detail_index: Option<usize>,
}

pub(crate) struct PreparedMasks<'a> {
    layers: Vec<PreparedLayer<'a>>,
    scale: [f32; 2],
    overlay_id: Option<&'a str>,
}

fn decode_raster(png: &str) -> Option<GrayImage> {
    use base64::Engine;
    let png = png.strip_prefix("data:image/png;base64,")?;
    if png.len() > 6_000_000 {
        return None;
    }
    let bytes = base64::engine::general_purpose::STANDARD.decode(png).ok()?;
    let mut reader = image::io::Reader::with_format(std::io::Cursor::new(bytes), image::ImageFormat::Png);
    let mut limits = image::io::Limits::default();
    limits.max_image_width = Some(2048);
    limits.max_image_height = Some(2048);
    reader.limits(limits);
    Some(reader.decode().ok()?.into_luma8())
}

impl<'a> PreparedMasks<'a> {
    pub(crate) fn new(masks: &'a [LocalMask], source_size: (u32, u32), overlay_id: Option<&'a str>) -> Self {
        let short_edge = source_size.0.min(source_size.1).max(1) as f32;
        let scale = [source_size.0 as f32 / short_edge, source_size.1 as f32 / short_edge];
        let mut detail_count = 0;
        let layers = masks.iter()
            .filter(|mask| (mask.enabled && mask.opacity > 0.0 && mask.adjustments.active()) || Some(mask.id.as_str()) == overlay_id)
            .filter_map(|mask| {
                let components: Vec<_> = mask.components.iter().filter_map(|component| {
                    let prepared = match &component.selection {
                        Selection::Brush { points, radius, feather, sample, tolerance, flow, density } => {
                            PreparedSelection::Brush(Stroke::new(points, *radius, scale, *flow, *density), *feather, *sample, *tolerance)
                        }
                        Selection::Ai { png, needs_reselect, .. } => {
                            if *needs_reselect { return None; }
                            PreparedSelection::Raster(decode_raster(png.as_deref()?)?)
                        }
                        selection => PreparedSelection::Plain(selection),
                    };
                    Some((component.op, prepared))
                }).collect();
                if components.is_empty() {
                    return None;
                }
                let curve = &mask.adjustments.curve;
                let curves = (*curve != LocalCurve::default()).then(|| {
                    ToneCurveSet::new(&curve.rgb, &curve.red, &curve.green, &curve.blue)
                });
                let detail_index = (mask.enabled && mask.adjustments.detail.active()).then(|| {
                    let index = detail_count;
                    detail_count += 1;
                    index
                });
                Some(PreparedLayer {
                    mask, components, curves, detail_index,
                    apply_adjustments: mask.enabled && mask.adjustments.pointwise_active(),
                })
            })
            .collect();
        Self { layers, scale, overlay_id }
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.layers.is_empty()
    }

    pub(crate) fn detail_layers(&self) -> impl Iterator<Item = (usize, &LocalDetail)> {
        self.layers.iter().filter_map(|layer| {
            layer.detail_index.map(|index| (index, &layer.mask.adjustments.detail))
        })
    }

    pub(crate) fn apply(&self, base: [f32; 3], uv: [f32; 2], color: bool, detail_weights: &mut [u8]) -> ([f32; 3], f32) {
        let display = base.map(|channel| channel.clamp(0.0, 1.0));
        let mut result = base;
        let mut overlay = 0.0;
        for layer in &self.layers {
            let mask = layer.mask;
            let mut weight: f32 = 0.0;
            for (op, selection) in &layer.components {
                let next = selection.weight(uv, self.scale, display);
                weight = match op {
                    Operation::Add => match selection {
                        PreparedSelection::Brush(stroke, ..) =>
                            weight.max((weight + (1.0 - weight) * next).min(stroke.density)),
                        _ => weight.max(next),
                    },
                    Operation::Subtract => weight * (1.0 - next),
                    Operation::Intersect => weight * next,
                };
            }
            if mask.inverted {
                weight = 1.0 - weight;
            }
            if Some(mask.id.as_str()) == self.overlay_id {
                overlay = weight;
            }
            weight *= mask.opacity.clamp(0.0, 1.0);
            if let Some(index) = layer.detail_index {
                detail_weights[index] = (weight * 255.0).round() as u8;
            }
            if weight > 0.0 && layer.apply_adjustments {
                let adjusted = mask.adjustments.apply(result, color, layer.curves.as_ref());
                for channel in 0..3 {
                    result[channel] += (adjusted[channel] - result[channel]) * weight;
                }
            }
        }
        (result, overlay)
    }
}

impl PreparedSelection<'_> {
    fn weight(&self, uv: [f32; 2], scale: [f32; 2], rgb: [f32; 3]) -> f32 {
        match self {
            Self::Brush(stroke, feather, sample, tolerance) => {
                let weight = stroke.weight(uv, scale, *feather);
                if weight == 0.0 { return 0.0; }
                weight * sample.map_or(1.0, |sample| color_weight(rgb, sample, *tolerance, 0.08))
            }
            Self::Plain(Selection::Linear { start, end }) => {
                let gradient = difference(*end, *start, scale);
                let delta = difference(uv, *start, scale);
                falloff(dot(delta, gradient) / dot(gradient, gradient).max(1e-12), 0.0, 1.0)
            }
            Self::Plain(Selection::Radial { center, axis, radii, feather }) => {
                let delta = difference(uv, *center, scale);
                let along = dot(delta, *axis) / radii[0].max(0.00001);
                let across = dot(delta, [-axis[1], axis[0]]) / radii[1].max(0.00001);
                falloff(along.hypot(across), 1.0 - feather.clamp(0.01, 1.0), 1.0)
            }
            Self::Plain(Selection::Color { sample, tolerance, feather }) => color_weight(rgb, *sample, *tolerance, *feather),
            Self::Plain(Selection::Luma { low, high, feather }) => {
                let luma: f32 = rgb.iter().zip(DENSITY_LUMA_COEFFICIENTS).map(|(a, b)| a * b).sum();
                let distance = (low.min(*high) - luma).max(luma - low.max(*high)).max(0.0);
                falloff(distance, 0.0, feather.max(0.001))
            }
            Self::Raster(image) => {
                let x = (uv[0] * image.width() as f32 - 0.5).clamp(0.0, (image.width() - 1) as f32);
                let y = (uv[1] * image.height() as f32 - 0.5).clamp(0.0, (image.height() - 1) as f32);
                let (x0, y0) = (x.floor() as u32, y.floor() as u32);
                let (x1, y1) = ((x0 + 1).min(image.width() - 1), (y0 + 1).min(image.height() - 1));
                let sample = |x, y| image.get_pixel(x, y)[0] as f32;
                let sx = x.fract();
                let sy = y.fract();
                let top = sample(x0, y0) * (1.0 - sx) + sample(x1, y0) * sx;
                let bottom = sample(x0, y1) * (1.0 - sx) + sample(x1, y1) * sx;
                (top * (1.0 - sy) + bottom * sy) / 255.0
            }
            _ => 0.0,
        }
    }
}

impl Adjustments {
    fn pointwise_active(&self) -> bool {
        self.tone != LocalTone::default()
            || self.curve != LocalCurve::default()
            || self.tonal_balance.is_active()
            || self.global_rgb != [0.0; 3]
            || self.color_hsl.iter().flatten().any(|value| *value != 0.0)
            || self.point_colors.iter().any(|point| point.shift != [0.0; 3])
    }

    fn active(&self) -> bool {
        self.pointwise_active() || self.detail.active()
    }

    fn apply(&self, base: [f32; 3], color: bool, curves: Option<&ToneCurveSet>) -> [f32; 3] {
        let tone = &self.tone;
        let exposure = 2.0f32.powf(tone.exposure.clamp(-5.0, 5.0));
        let rgb = base.map(|channel| channel * exposure);
        let rgb = if color && self.tonal_balance.is_active() {
            self.tonal_balance.apply(rgb)
        } else {
            rgb
        };
        let rgb = curves.map_or(rgb, |curves| curves.apply(rgb));
        let rgb = apply_post_gamma_adjustments_with_luma(
            rgb,
            tone.highlights.clamp(-1.0, 1.0),
            tone.shadows.clamp(-1.0, 1.0),
            tone.contrast.clamp(-1.0, 1.0),
            if color { tone.saturation.clamp(-1.0, 1.0) } else { 0.0 },
            if color { tone.temperature.clamp(-1.0, 1.0) } else { 0.0 },
            if color { tone.tint.clamp(-1.0, 1.0) } else { 0.0 },
            DENSITY_LUMA_COEFFICIENTS,
        );
        let hsl = self.color_hsl.iter().flatten().any(|value| *value != 0.0);
        if color && (hsl || self.global_rgb != [0.0; 3] || !self.point_colors.is_empty()) {
            crate::color_mixer::apply(rgb, self.global_rgb, &self.color_hsl, &self.point_colors, hsl)
        } else {
            rgb
        }
    }
}

fn falloff(distance: f32, inner: f32, outer: f32) -> f32 {
    let t = ((distance - inner) / (outer - inner).max(1e-6)).clamp(0.0, 1.0);
    1.0 - t * t * (3.0 - 2.0 * t)
}

fn dot(a: [f32; 2], b: [f32; 2]) -> f32 {
    a[0] * b[0] + a[1] * b[1]
}

fn difference(a: [f32; 2], b: [f32; 2], scale: [f32; 2]) -> [f32; 2] {
    [(a[0] - b[0]) * scale[0], (a[1] - b[1]) * scale[1]]
}

fn color_weight(rgb: [f32; 3], sample: [f32; 3], tolerance: f32, feather: f32) -> f32 {
    let drift = rgb[0] + rgb[1] + rgb[2] - sample[0] - sample[1] - sample[2];
    let distance = rgb.iter().zip(sample).map(|(a, b)| (a - b - drift / 4.0).powi(2)).sum::<f32>().sqrt();
    falloff(distance, tolerance.clamp(0.005, 1.0), tolerance.clamp(0.005, 1.0) + feather.clamp(0.005, 1.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn brush_add_and_erase_respect_source_position() {
        let mask = LocalMask {
            components: vec![
                Component {
                    op: Operation::Add,
                    selection: Selection::Brush { points: vec![[0.15, 0.4], [0.65, 0.4]], radius: 0.08, feather: 0.5, sample: None, tolerance: 0.16, flow: 1.0, density: 1.0 },
                },
                Component {
                    op: Operation::Subtract,
                    selection: Selection::Brush { points: vec![[0.6, 0.4]], radius: 0.05, feather: 0.5, sample: None, tolerance: 0.16, flow: 1.0, density: 1.0 },
                },
            ],
            adjustments: Adjustments { tone: LocalTone { exposure: 1.0, ..Default::default() }, ..Default::default() },
            ..Default::default()
        };
        let masks = [mask];
        let prepared = PreparedMasks::new(&masks, (160, 100), None);
        let grey = [0.25; 3];
        assert_eq!(prepared.apply(grey, [0.35, 0.4], true, &mut []).0, [0.5; 3]);
        assert_eq!(prepared.apply(grey, [0.6, 0.4], true, &mut []).0, grey);
        assert_eq!(prepared.apply(grey, [0.35, 0.8], true, &mut []).0, grey);
    }

    #[test]
    fn copied_ai_preserves_recipe_and_clears_frame_pixels() {
        let mask = LocalMask {
            components: vec![Component { op: Operation::Add, selection: Selection::Ai {
                request: AiSelection {
                    kind: "semantic".into(), label: Some("sky".into()), near: None, far: None,
                    person: None, source_box: None, source_positive: Vec::new(), source_negative: Vec::new(),
                },
                png: Some("test".into()),
                needs_reselect: false,
            } }],
            ..Default::default()
        };
        let copied = for_target(&[mask]);
        assert!(matches!(&copied[0].components[0].selection, Selection::Ai { request, png: None, needs_reselect: true } if request.label.as_deref() == Some("sky")));
        assert_eq!(serde_json::from_str::<Vec<LocalMask>>(&serde_json::to_string(&copied).unwrap()).unwrap(), copied);
    }
}
