use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct FilmBaseSample {
    pub rgb: [f32; 3],
    pub region: [f32; 4],
    pub domain: String,
    pub locked: bool,
    #[serde(default)]
    pub capture_key: Option<String>,
}

impl FilmBaseSample {
    pub(crate) fn validated_rgb(&self, domain: &str) -> Option<[f32; 3]> {
        (self.domain == domain && self.rgb.iter().all(|v| valid(*v))).then_some(self.rgb)
    }
}

/// Compare the sample with Auto Invert's black point in the same density
/// coordinates. Apply only a modest chromatic shift to the display window.
pub(crate) fn color_shift(sample_density: [f32; 3], low: [f32; 3], high: [f32; 3]) -> [f32; 3] {
    let spans: [f32; 3] = std::array::from_fn(|i| high[i] - low[i]);
    if !spans.iter().all(|span| span.is_finite() && *span > 1e-4) {
        return [0.0; 3];
    }
    let relative = std::array::from_fn(|i| (sample_density[i] - low[i]) / spans[i]);
    let average = crate::core_math::density_luma(relative);
    let chroma = relative.map(|value| value - average);
    let peak = chroma
        .iter()
        .map(|value| value.abs())
        .fold(0.0f32, f32::max);
    let strength = 0.04 / peak.max(0.04);
    std::array::from_fn(|i| chroma[i] * strength * spans[i])
}

fn valid(value: f32) -> bool {
    (1e-4..0.98).contains(&value)
}

pub(crate) fn sample(
    width: u32,
    height: u32,
    region: [f32; 4],
    pixel: impl Fn(u32, u32) -> Option<[f32; 3]>,
) -> Result<[f32; 3], String> {
    if width < 4 || height < 4 || !region.iter().all(|v| (0.0..=1.0).contains(v)) {
        return Err("Film-base coordinates must be inside the full negative.".into());
    }
    let [x0, y0, x1, y1] = region;
    let bounds = |a: f32, b: f32, size: u32| {
        let lo = (a.min(b) * size as f32).floor() as u32;
        let hi = (a.max(b) * size as f32).ceil() as u32;
        let center = (lo + hi) / 2;
        let minimum = (size / 400).max(3);
        (
            lo.min(center.saturating_sub(minimum)).min(size - 1),
            hi.max(center + minimum + 1).min(size),
        )
    };
    let (left, right) = bounds(x0, x1, width);
    let (top, bottom) = bounds(y0, y1, height);
    let step = ((right - left).max(bottom - top) / 150).max(1) as usize;
    let mut channels = [Vec::new(), Vec::new(), Vec::new()];
    let mut total = 0;
    for y in (top..bottom).step_by(step) {
        for x in (left..right).step_by(step) {
            total += 1;
            if let Some(rgb) = pixel(x, y).filter(|rgb| rgb.iter().all(|v| valid(*v))) {
                for (channel, value) in channels.iter_mut().zip(rgb) {
                    channel.push(value);
                }
            }
        }
    }
    let count = channels[0].len();
    if count < 16 || count * 10 < total * 9 {
        return Err(
            "Too many clipped, dark, or invalid pixels. Select a clear area of the film rebate."
                .into(),
        );
    }
    let mut rgb = [0.0; 3];
    for (value, channel) in rgb.iter_mut().zip(&mut channels) {
        channel.sort_unstable_by(f32::total_cmp);
        if (channel[count * 9 / 10] / channel[count / 10]).log10() > 0.075 {
            return Err("The selected film-base area is uneven. Avoid the image, perforations, and light-table edges.".into());
        }
        *value = channel[count / 2];
    }
    Ok(rgb)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn points_and_regions_measure_linear_clear_film() {
        let rgb = [0.8, 0.5, 0.25];
        assert_eq!(
            sample(80, 60, [0.94, 0.5, 0.94, 0.5], |_, _| Some(rgb)).unwrap(),
            rgb
        );
        assert_eq!(
            sample(80, 60, [0.6, 0.9, 0.2, 0.6], |_, _| Some(rgb)).unwrap(),
            rgb
        );
    }

    #[test]
    fn sampled_base_keeps_auto_exposure_even_with_no_trusted_automatic_base() {
        let sample = [0.392_f32, 0.302, 0.218].map(|value| -value.log10());
        let low = [0.523, 0.682, 0.779];
        let high = [1.336, 1.495, 1.592];
        let shift = color_shift(sample, low, high);
        let normalized = std::array::from_fn(|i| shift[i] / (high[i] - low[i]));
        assert!(crate::core_math::density_luma(normalized).abs() < 1e-6);
        assert!(normalized[1] < 0.0 && normalized[0] > 0.0 && normalized[2] > 0.0);
        assert!(normalized.iter().all(|v| v.abs() <= 0.040001));
        assert_eq!(color_shift(sample, low, low), [0.0; 3]);
    }

    #[test]
    fn saturated_or_mixed_areas_are_rejected() {
        assert!(sample(80, 60, [0.0, 0.0, 1.0, 1.0], |_, _| Some([1.0; 3])).is_err());
        assert!(sample(80, 60, [0.0, 0.0, 1.0, 1.0], |x, _| Some(
            [if x < 40 { 0.8 } else { 0.1 }; 3]
        ))
        .is_err());
        assert!(sample(80, 60, [-0.1, 0.0, 0.0, 0.0], |_, _| Some([0.7; 3])).is_err());
    }
}
