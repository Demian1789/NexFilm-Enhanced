use image::{ImageBuffer, Rgb};
use serde::{Deserialize, Serialize};

type Point = [f32; 2];
type Photo = ImageBuffer<Rgb<u16>, Vec<u16>>;

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct DustStroke {
    pub points: Vec<Point>,
    /// Radius in units of the uncropped source's short edge.
    pub radius: f32,
}

fn distance(a: Point, b: Point) -> f32 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

fn segment_distance(point: Point, a: Point, b: Point) -> f32 {
    let delta = [b[0] - a[0], b[1] - a[1]];
    let length_squared = delta[0] * delta[0] + delta[1] * delta[1];
    let t = if length_squared > 0.0 {
        (((point[0] - a[0]) * delta[0] + (point[1] - a[1]) * delta[1]) / length_squared)
            .clamp(0.0, 1.0)
    } else {
        0.0
    };
    distance(point, [a[0] + t * delta[0], a[1] + t * delta[1]])
}

const DIRECTIONS: [[i32; 2]; 8] = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [1, 1],
    [-1, 1],
    [1, -1],
    [-1, -1],
];

/// Match the boundary of the stroke against nearby translated patches. Copy
/// the donor's actual pixels, with a small colour correction from the boundary.
pub(crate) fn repair(
    image: &mut Photo,
    strokes: &[DustStroke],
    source_size: (u32, u32),
    project: impl Fn(Point) -> Option<Point>,
    valid: impl Fn(u32, u32) -> bool,
) {
    let (width, height) = image.dimensions();
    let short = source_size.0.min(source_size.1) as f32;
    let source_scale = [short / source_size.0 as f32, short / source_size.1 as f32];
    let screen = |uv| project(uv).map(|p| [p[0] * width as f32, p[1] * height as f32]);
    for stroke in strokes {
        if !(0.0001..=0.05).contains(&stroke.radius) || stroke.points.len() > 4096 {
            continue;
        }
        let mut stamps = Vec::new();
        for &point in &stroke.points {
            if !point.iter().all(|v| (0.0..=1.0).contains(v)) {
                continue;
            }
            let Some(center) = screen(point) else {
                continue;
            };
            let rx = stroke.radius * source_scale[0];
            let ry = stroke.radius * source_scale[1];
            let radius = [
                ([point[0] + rx, point[1]], [point[0] - rx, point[1]]),
                ([point[0], point[1] + ry], [point[0], point[1] - ry]),
            ]
            .into_iter()
            .filter_map(|(a, b)| Some(distance(screen(a)?, screen(b)?) * 0.5))
            .sum::<f32>()
                * 0.5;
            if radius.is_finite() && radius > 0.0 {
                stamps.push((center, radius.max(0.75)));
            }
        }
        let Some(&(first, first_radius)) = stamps.first() else {
            continue;
        };
        let bounds = stamps.iter().fold(
            [
                first[0] - first_radius,
                first[1] - first_radius,
                first[0] + first_radius,
                first[1] + first_radius,
            ],
            |[left, top, right, bottom], &(point, r)| {
                [
                    left.min(point[0] - r),
                    top.min(point[1] - r),
                    right.max(point[0] + r),
                    bottom.max(point[1] + r),
                ]
            },
        );
        let x0 = (bounds[0].floor() as u32).min(width);
        let y0 = (bounds[1].floor() as u32).min(height);
        let x1 = (bounds[2].ceil() as u32).min(width);
        let y1 = (bounds[3].ceil() as u32).min(height);
        if x0 >= x1 || y0 >= y1 {
            continue;
        }
        let stride = (x1 - x0) as usize;
        let mut coverage = vec![0u8; stride * (y1 - y0) as usize];
        let index = |x: u32, y: u32| (y - y0) as usize * stride + (x - x0) as usize;
        let mut previous = (first, first_radius);
        for &(point, radius) in &stamps {
            let (start, start_radius) = previous;
            previous = (point, radius);
            let r = radius.max(start_radius);
            let left = ((point[0].min(start[0]) - r).floor() as u32).max(x0);
            let top = ((point[1].min(start[1]) - r).floor() as u32).max(y0);
            let right = ((point[0].max(start[0]) + r).ceil() as u32).min(x1);
            let bottom = ((point[1].max(start[1]) + r).ceil() as u32).min(y1);
            for y in top..bottom {
                for x in left..right {
                    let d = segment_distance([x as f32 + 0.5, y as f32 + 0.5], start, point);
                    let opacity = ((1.0 - d / r) / 0.28).clamp(0.0, 1.0);
                    let slot = &mut coverage[index(x, y)];
                    *slot = (*slot).max((opacity * 255.0).round() as u8);
                }
            }
        }
        let in_photo = |x: i32, y: i32| x >= 0 && y >= 0 && x < width as i32 && y < height as i32;
        let in_stroke =
            |x: u32, y: u32| x >= x0 && x < x1 && y >= y0 && y < y1 && coverage[index(x, y)] > 0;
        let mut pixels = Vec::new();
        let mut rim = Vec::new();
        for y in y0.saturating_sub(1)..y1.saturating_add(1).min(height) {
            for x in x0.saturating_sub(1)..x1.saturating_add(1).min(width) {
                if !valid(x, y) {
                    continue;
                }
                if in_stroke(x, y) {
                    pixels.push((x, y));
                } else if DIRECTIONS[..4].iter().any(|[dx, dy]| {
                    let (nx, ny) = (x as i32 + dx, y as i32 + dy);
                    in_photo(nx, ny) && in_stroke(nx as u32, ny as u32)
                }) {
                    rim.push((x, y));
                }
            }
        }
        if pixels.is_empty() || rim.is_empty() {
            continue;
        }

        let mut candidates = Vec::new();
        let radius = stamps.iter().map(|stamp| stamp.1).fold(0.0, f32::max);
        for multiplier in [2.25, 3.5, 5.0, 7.0] {
            for [ux, uy] in DIRECTIONS {
                let step = (radius * multiplier / (ux as f32).hypot(uy as f32)).ceil() as i32;
                let (dx, dy) = (ux * step, uy * step);
                if !in_photo(x0 as i32 + dx, y0 as i32 + dy)
                    || !in_photo(x1 as i32 - 1 + dx, y1 as i32 - 1 + dy)
                {
                    continue;
                }
                let offset = |x: u32, y: u32| ((x as i32 + dx) as u32, (y as i32 + dy) as u32);
                let mut bias = [0.0; 3];
                let mut error = 0.0;
                let mut count = 0.0;
                for &(x, y) in rim.iter().step_by((rim.len() / 192).max(1)) {
                    if !in_photo(x as i32 + dx, y as i32 + dy) {
                        continue;
                    }
                    let (sx, sy) = offset(x, y);
                    if in_stroke(sx, sy) || !valid(sx, sy) {
                        continue;
                    }
                    let source = image.get_pixel(sx, sy);
                    let target = image.get_pixel(x, y);
                    for channel in 0..3 {
                        let delta = target[channel] as f32 - source[channel] as f32;
                        error += delta * delta;
                        bias[channel] += delta;
                    }
                    count += 1.0;
                }
                if count > 0.0 {
                    bias.iter_mut()
                        .for_each(|delta| *delta = (*delta / count).clamp(-3000.0, 3000.0));
                    candidates.push((error / count + 8000.0 * multiplier, dx, dy, bias));
                }
            }
        }
        candidates.sort_by(|a, b| a.0.total_cmp(&b.0));
        let Some((_, dx, dy, bias)) = candidates.into_iter().find(|&(_, dx, dy, _)| {
            pixels.iter().all(|&(x, y)| {
                let (sx, sy) = ((x as i32 + dx) as u32, (y as i32 + dy) as u32);
                valid(sx, sy) && !in_stroke(sx, sy)
            })
        }) else {
            continue;
        };
        for (x, y) in pixels {
            let source = *image.get_pixel((x as i32 + dx) as u32, (y as i32 + dy) as u32);
            let target = image.get_pixel_mut(x, y);
            let alpha = coverage[index(x, y)] as f32 / 255.0;
            for channel in 0..3 {
                let old = target[channel] as f32;
                let replacement = (source[channel] as f32 + bias[channel]).clamp(0.0, 65535.0);
                target[channel] = (old + (replacement - old) * alpha).round() as u16;
            }
        }
    }
}

pub(crate) fn project(
    point: Point,
    [origin, right, bottom]: [Point; 3],
    geom: &crate::app_state::GeometryState,
) -> Option<Point> {
    let a = [right[0] - origin[0], right[1] - origin[1]];
    let b = [bottom[0] - origin[0], bottom[1] - origin[1]];
    let [u, v] = [point[0] - origin[0], point[1] - origin[1]];
    let determinant = a[0] * b[1] - a[1] * b[0];
    if determinant.abs() < 1e-6 {
        return None;
    }
    let mut x = 2.0 * (u * b[1] - v * b[0]) / determinant - 1.0;
    let mut y = 2.0 * (a[0] * v - a[1] * u) / determinant - 1.0;
    let distortion = geom.lens_distortion.clamp(-100.0, 100.0) * 0.004;
    let original_radius = x.hypot(y);
    if distortion != 0.0 && original_radius > 0.0 {
        let mut radius = original_radius;
        for _ in 0..10 {
            let quadratic = distortion * radius * radius;
            let derivative = 1.0 + 3.0 * quadratic;
            if derivative <= 1e-6 {
                return None;
            }
            radius -= (radius * (1.0 + quadratic) - original_radius) / derivative;
        }
        if (radius * (1.0 + distortion * radius * radius) - original_radius).abs() > 1e-4 {
            return None;
        }
        x *= radius / original_radius;
        y *= radius / original_radius;
    }
    let denominator = 1.0
        - geom.perspective_horizontal.clamp(-100.0, 100.0) * 0.003 * x
        - geom.perspective_vertical.clamp(-100.0, 100.0) * 0.003 * y;
    if denominator.abs() < 1e-6 {
        return None;
    }
    let scale = geom.perspective_scale.clamp(0.5, 3.0) / denominator;
    let aspect = (geom.perspective_aspect.clamp(-100.0, 100.0) * 0.0035).exp();
    let crop = &geom.crop_rect;
    let uv = [
        ((1.0 + (x * scale * aspect)) * 0.5 - crop.x) / crop.width,
        ((1.0 + (y * scale)) * 0.5 - crop.y) / crop.height,
    ];
    uv.iter().all(|value| value.is_finite()).then_some(uv)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repairs_a_continuous_scratch_without_touching_its_surroundings() {
        let mut image = ImageBuffer::from_fn(100, 100, |x, y| {
            Rgb([if x == 50 && (44..=56).contains(&y) {
                50000
            } else {
                12000 + (y % 3) as u16 * 100
            }; 3])
        });
        let before = image.clone();
        repair(
            &mut image,
            &[DustStroke {
                points: vec![[0.505, 0.445], [0.505, 0.565]],
                radius: 0.024,
            }],
            (100, 100),
            Some,
            |_, _| true,
        );
        for y in 44..=56 {
            assert!(image.get_pixel(50, y)[0] < 13000);
            assert_eq!(image.get_pixel(53, y), before.get_pixel(53, y));
        }
        assert_eq!(image.get_pixel(0, 0), before.get_pixel(0, 0));
    }
}
