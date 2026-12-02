use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(default)]
pub struct TonalBalance {
    pub bands: [TonalBand; 3],
    pub preserve_luminance: bool,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq)]
pub struct TonalBand {
    pub range: [f32; 4],
    pub rgb: [f32; 3],
}

impl Default for TonalBalance {
    fn default() -> Self {
        Self {
            bands: [32.0, 50.0, 72.0].map(|center| TonalBand {
                range: [center, 24.0, 24.0, 1.0],
                rgb: [0.0; 3],
            }),
            preserve_luminance: true,
        }
    }
}

const LUMA: [f32; 3] = [0.2126, 0.7152, 0.0722];

fn luma(rgb: [f32; 3]) -> f32 {
    rgb.iter()
        .zip(LUMA)
        .map(|(value, weight)| value * weight)
        .sum()
}

fn srgb_to_linear(value: f32) -> f32 {
    let n = value.abs();
    value.signum()
        * if n <= 0.04045 {
            n / 12.92
        } else {
            ((n + 0.055) / 1.055).powf(2.4)
        }
}

fn linear_to_srgb(value: f32) -> f32 {
    let n = value.abs();
    value.signum()
        * if n <= 0.0031308 {
            12.92 * n
        } else {
            1.055 * n.powf(1.0 / 2.4) - 0.055
        }
}

fn smoothstep(value: f32) -> f32 {
    let value = value.clamp(0.0, 1.0);
    value * value * (3.0 - 2.0 * value)
}

impl TonalBalance {
    pub(crate) fn is_active(&self) -> bool {
        self.bands
            .iter()
            .any(|band| band.rgb.iter().any(|&value| value != 0.0))
    }

    fn weights(&self, x: f32) -> [f32; 3] {
        let weights = std::array::from_fn(|index| {
            let [center, left, right, softness] = self.bands[index].range;
            let center = center.clamp([0.0, 34.0, 67.0][index], [33.0, 66.0, 100.0][index]);
            let left = left.clamp(2.0, 100.0) * softness.clamp(0.25, 2.0);
            let right = right.clamp(2.0, 100.0) * softness.clamp(0.25, 2.0);
            let delta = x - center;
            let rising = smoothstep(0.5 + 0.5 * delta / if delta < 0.0 { left } else { right });
            match index {
                0 => 1.0 - rising,
                1 => 1.0 - smoothstep(delta.abs() / if delta < 0.0 { left } else { right }),
                _ => rising,
            }
        });
        // A small nearest-center contribution bridges narrow, non-overlapping bands.
        let [s, m, h] = weights;
        let shadow = s + 0.01 * (1.0 - smoothstep(x / 50.0));
        let highlight = h + 0.01 * smoothstep((x - 50.0) / 50.0);
        let midtone = m + 0.01 - (shadow - s) - (highlight - h);
        let total = shadow + midtone + highlight;
        [shadow / total, midtone / total, highlight / total]
    }

    pub(crate) fn apply(&self, encoded: [f32; 3]) -> [f32; 3] {
        if !encoded.iter().all(|value| value.is_finite()) {
            return encoded;
        }
        let linear = encoded.map(srgb_to_linear);
        let luminance = luma(linear);
        let x = linear_to_srgb(luminance.clamp(0.0, 1.0)) * 100.0;
        let weights = self.weights(x);
        let adjusted = std::array::from_fn(|channel| {
            let stops: f32 = self
                .bands
                .iter()
                .zip(weights)
                .map(|(band, weight)| band.rgb[channel].clamp(-100.0, 100.0) * weight * 0.01)
                .sum();
            linear[channel] * stops.exp2()
        });
        let adjusted_luma = luma(adjusted);
        let scale = if self.preserve_luminance && luminance > 1e-6 && adjusted_luma > 1e-6 {
            (luminance / adjusted_luma).clamp(0.5, 2.0)
        } else {
            1.0
        };
        adjusted.map(|value| linear_to_srgb(value * scale))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn narrow_bands_are_normalized_and_continuous() {
        let mut balance = TonalBalance::default();
        for band in &mut balance.bands {
            band.range[1..].copy_from_slice(&[2.0, 2.0, 0.25]);
        }
        let mut previous = balance.weights(0.0);
        for index in 1..=10000 {
            let weights = balance.weights(index as f32 / 100.0);
            assert!((weights.iter().sum::<f32>() - 1.0).abs() < 1e-6);
            for (value, last) in weights.into_iter().zip(previous) {
                assert!(value >= -1e-6 && (value - last).abs() < 0.15);
            }
            previous = weights;
        }
    }

    #[test]
    fn shadow_channel_gain_preserves_luminance_and_extended_values() {
        let mut balance = TonalBalance::default();
        assert!(!balance.is_active());
        balance.bands[0].rgb[0] = 100.0;
        let pixel = [0.14; 3];
        let adjusted = balance.apply(pixel);
        assert!(adjusted[0] > pixel[0] && adjusted[1] < pixel[1]);
        assert!(
            (luma(adjusted.map(srgb_to_linear)) - luma(pixel.map(srgb_to_linear))).abs() < 1e-6
        );
        assert!(balance.apply([-0.04, 0.5, 1.2])[0] < 0.0);
        assert_eq!(balance.apply([0.0; 3]), [0.0; 3]);
    }
}
