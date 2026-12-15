use serde::{Deserialize, Serialize};

pub(crate) const HUE_CENTERS: [f32; 8] = [
    0.0,
    1.0 / 12.0,
    1.0 / 6.0,
    1.0 / 3.0,
    0.5,
    2.0 / 3.0,
    0.75,
    0.875,
];

#[derive(Debug, Copy, Clone, Deserialize, Serialize, PartialEq)]
pub struct PointColor {
    pub hsl: [f32; 3],
    pub shift: [f32; 3],
    pub range: f32,
    #[serde(default)]
    pub range_trim: [f32; 3],
    #[serde(default = "default_variance")]
    pub variance: f32,
}

fn default_variance() -> f32 {
    0.5
}

pub(crate) fn rgb_to_hsl(rgb: [f32; 3]) -> [f32; 3] {
    let [r, g, b] = rgb.map(|value| value.clamp(0.0, 1.0));
    let high = r.max(g).max(b);
    let low = r.min(g).min(b);
    let chroma = high - low;
    let light = (high + low) * 0.5;
    if chroma < 1.0e-6 {
        return [0.0, 0.0, light];
    }
    let sector = if high == r {
        (g - b) / chroma
    } else if high == g {
        2.0 + (b - r) / chroma
    } else {
        4.0 + (r - g) / chroma
    };
    [
        (sector / 6.0).rem_euclid(1.0),
        chroma / (1.0 - (2.0 * light - 1.0).abs()).max(1.0e-6),
        light,
    ]
}

fn hsl_to_rgb([h, s, l]: [f32; 3]) -> [f32; 3] {
    let amplitude = s * l.min(1.0 - l);
    [0.0, 8.0, 4.0].map(|offset| {
        let k = (offset + h * 12.0).rem_euclid(12.0);
        l - amplitude * (k - 3.0).min(9.0 - k).clamp(-1.0, 1.0)
    })
}

fn transition(value: f32) -> f32 {
    let t = value.clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

fn point_weight(hsl: [f32; 3], point: &PointColor) -> f32 {
    let [h, s, l] = hsl;
    let center = point.hsl.map(|value| value.clamp(0.0, 1.0));
    let range = point.range.clamp(0.0, 1.0);
    let scale = point
        .range_trim
        .map(|value| (value.clamp(-100.0, 100.0) / 50.0).exp2());
    let distance = (h - center[0]).abs();
    let hue = if center[1] < 0.04 {
        1.0
    } else {
        let radius = ((0.02 + 0.20 * range) * scale[0]).min(0.5);
        (1.0 - transition(distance.min(1.0 - distance) / radius)) * transition((s - 0.01) / 0.09)
    };
    let base_radius = 0.08 + 0.70 * range;
    let weight = hue
        * (1.0 - transition((s - center[1]).abs() / (base_radius * scale[1])))
        * (1.0 - transition((l - center[2]).abs() / (base_radius * scale[2])));
    weight.powf(((0.5 - point.variance.clamp(0.0, 1.0)) * 4.0).exp2())
}

pub(crate) fn apply(
    mut rgb: [f32; 3],
    global: [f32; 3],
    bands: &[[f32; 3]; 8],
    points: &[PointColor],
    hsl_active: bool,
) -> [f32; 3] {
    for (channel, shift) in rgb.iter_mut().zip(global) {
        if shift != 0.0 {
            *channel *= (shift.clamp(-100.0, 100.0) / 100.0).exp2();
        }
    }
    if !hsl_active && points.is_empty() {
        return rgb;
    }
    let hsl = rgb_to_hsl(rgb);
    let [h, s, l] = hsl;
    let mut shift = [0.0; 3];
    if hsl_active {
        let left = HUE_CENTERS
            .iter()
            .rposition(|&center| center <= h)
            .unwrap_or(0);
        let right = (left + 1) % 8;
        let right_hue = if right == 0 { 1.0 } else { HUE_CENTERS[right] };
        let blend = transition((h - HUE_CENTERS[left]) / (right_hue - HUE_CENTERS[left]));
        let chroma = transition((s - 0.01) / 0.09);
        shift = std::array::from_fn(|i| {
            let a = bands[left][i].clamp(-100.0, 100.0);
            let b = bands[right][i].clamp(-100.0, 100.0);
            (a + (b - a) * blend) * chroma
        });
    }
    for point in points.iter().take(8) {
        let weight = point_weight(hsl, point);
        for (total, adjustment) in shift.iter_mut().zip(point.shift) {
            *total += adjustment.clamp(-100.0, 100.0) * weight;
        }
    }
    if shift == [0.0; 3] {
        return rgb;
    }
    let [dh, ds, dl] = shift.map(|value| value.clamp(-100.0, 100.0) / 100.0);
    hsl_to_rgb([
        (h + dh / 12.0).rem_euclid(1.0),
        s + ds * if ds < 0.0 { s } else { 1.0 - s },
        l + 0.75 * dl * if dl < 0.0 { l } else { 1.0 - l },
    ])
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn circular_hue_and_point_selection_preserve_unaffected_colors() {
        let red = [0.75, 0.17, 0.18];
        let blue = [0.17, 0.18, 0.75];
        let mut bands = [[0.0; 3]; 8];
        bands[0] = [45.0, -25.0, 20.0];
        assert_ne!(apply(red, [0.0; 3], &bands, &[], true), red);
        assert_eq!(apply(blue, [0.0; 3], &bands, &[], true), blue);
        let point = PointColor {
            hsl: rgb_to_hsl(blue),
            shift: [0.0, -60.0, 25.0],
            range: 0.45,
            range_trim: [0.0; 3],
            variance: 0.5,
        };
        assert_eq!(apply(red, [0.0; 3], &bands, &[point], false), red);
        assert_ne!(apply(blue, [0.0; 3], &bands, &[point], false), blue);
        let nearby = [point.hsl[0] + 0.06, point.hsl[1], point.hsl[2]];
        let wider = PointColor {
            range_trim: [60.0, 0.0, 0.0],
            variance: 0.7,
            ..point
        };
        assert!(point_weight(nearby, &wider) > point_weight(nearby, &point));
    }
}
