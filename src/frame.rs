use base64::{engine::general_purpose::STANDARD, Engine};
use image::{ImageBuffer, Rgb, Rgba, RgbaImage};
use serde::{Deserialize, Serialize};
use std::io::Cursor;

#[derive(Debug, Clone, Copy, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum FrameKind {
    #[default]
    Off,
    Solid,
    Film135,
    Film135Half,
    Film120,
    Custom,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(default)]
pub struct FrameSettings {
    pub kind: FrameKind,
    pub color: String,
    pub widths: [f32; 4],
    pub pixels: bool,
    pub linked: bool,
    pub film_width: f32,
    pub film_color: String,
    pub grain: f32,
    pub code: String,
    pub start: u32,
    pub roll_number: bool,
    pub custom: Option<FrameTemplate>,
    pub spektra: Option<crate::spektra_frame::Settings>,
}

impl Default for FrameSettings {
    fn default() -> Self {
        Self {
            kind: FrameKind::Off,
            color: "#FFFFFF".into(),
            widths: [3.0; 4],
            pixels: false,
            linked: true,
            film_width: 10.0,
            film_color: "#252019".into(),
            grain: 20.0,
            code: "NEXFILM".into(),
            start: 1,
            roll_number: false,
            custom: None,
            spektra: None,
        }
    }
}

impl FrameSettings {
    pub fn needs_reference_dimensions(&self) -> bool {
        self.kind == FrameKind::Solid && self.pixels
    }
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct FrameTemplate {
    pub png: String,
    /// LTRB inset fractions in the source orientation.
    pub opening: [f32; 4],
    pub rotation: u8,
    pub scale: f32,
}

fn read_png(encoded: &str) -> Result<RgbaImage, String> {
    if encoded.len() > 12 * 1024 * 1024 {
        return Err("Frame PNG exceeds the 9 MiB import limit".into());
    }
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|_| "Invalid frame PNG encoding")?;
    let mut reader = image::io::Reader::with_format(Cursor::new(bytes), image::ImageFormat::Png);
    let mut limits = image::io::Limits::default();
    limits.max_image_width = Some(4096);
    limits.max_image_height = Some(4096);
    limits.max_alloc = Some(80 * 1024 * 1024);
    reader.limits(limits);
    reader
        .decode()
        .map(|image| image.to_rgba8())
        .map_err(|error| error.to_string())
}

fn detect_opening(image: &RgbaImage) -> Result<[f32; 4], String> {
    let (width, height) = image.dimensions();
    let center = (width / 2, height / 2);
    if !image.pixels().any(|pixel| pixel[3] <= 40) || !image.pixels().any(|pixel| pixel[3] > 40) {
        return Err("Frame PNG needs both visible framing and a transparent opening".into());
    }
    // Some scans have an offset or open-sided aperture. A default opening
    // keeps those imports adjustable when a center flood cannot identify it.
    let fallback = [0.1; 4];
    if image[center][3] > 40 {
        return Ok(fallback);
    }
    let mut edges = (center.0, center.1, center.0, center.1);
    let mut visited = vec![false; width as usize * height as usize];
    let mut pending = vec![center];
    visited[(center.1 * width + center.0) as usize] = true;
    while let Some((x, y)) = pending.pop() {
        edges = (
            edges.0.min(x),
            edges.1.min(y),
            edges.2.max(x),
            edges.3.max(y),
        );
        for (nx, ny) in [
            (x.wrapping_sub(1), y),
            (x + 1, y),
            (x, y.wrapping_sub(1)),
            (x, y + 1),
        ] {
            if nx < width && ny < height && image[(nx, ny)][3] <= 40 {
                let index = (ny * width + nx) as usize;
                if !visited[index] {
                    visited[index] = true;
                    pending.push((nx, ny));
                }
            }
        }
    }
    let inset = [edges.0, edges.1, width - 1 - edges.2, height - 1 - edges.3];
    if inset.iter().all(|margin| *margin == 0) {
        return Ok(fallback);
    }
    let sizes = [width, height, width, height];
    Ok(std::array::from_fn(|i| inset[i] as f32 / sizes[i] as f32))
}

#[tauri::command]
pub async fn inspect_frame_template(png: String) -> Result<FrameTemplate, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let opening = detect_opening(&read_png(&png)?)?;
        Ok(FrameTemplate {
            png,
            opening,
            rotation: 0,
            scale: 100.0,
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(Serialize)]
pub struct FrameLayout {
    pub width: u32,
    pub height: u32,
    pub margins: [u32; 4],
}

impl FrameLayout {
    fn new(width: u32, height: u32, margins: [u32; 4]) -> Result<Self, String> {
        let [left, top, right, bottom] = margins;
        let width = width
            .checked_add(left)
            .and_then(|value| value.checked_add(right))
            .ok_or("Frame canvas width exceeds the supported range")?;
        let height = height
            .checked_add(top)
            .and_then(|value| value.checked_add(bottom))
            .ok_or("Frame canvas height exceeds the supported range")?;
        if u64::from(width) * u64::from(height) > 180_000_000 {
            return Err("Frame canvas is larger than 180 megapixels".into());
        }
        Ok(Self {
            width,
            height,
            margins,
        })
    }
}

struct Film {
    vertical: bool,
    perforations: u32,
    color: [u8; 3],
    grain: f32,
    imprint: Vec<[u8; 5]>,
    number: u32,
}

struct Scan {
    image: RgbaImage,
    margins: [u32; 4],
    scale: f32,
}

enum FrameSurface {
    Solid([u8; 3]),
    Film(Film),
    Spektra(RgbaImage),
    Scan(Scan),
}

pub struct FrameRender {
    pub layout: FrameLayout,
    surface: FrameSurface,
    image_width: u32,
    image_height: u32,
}

fn color(hex: &str, fallback: [u8; 3]) -> [u8; 3] {
    hex.strip_prefix('#')
        .filter(|value| value.len() == 6)
        .and_then(|value| u32::from_str_radix(value, 16).ok())
        .map(|value| [(value >> 16) as u8, (value >> 8) as u8, value as u8])
        .unwrap_or(fallback)
}

impl FrameRender {
    pub fn new(
        settings: &FrameSettings,
        width: u32,
        height: u32,
        pixel_scale: f32,
        roll_index: u32,
    ) -> Result<Option<Self>, String> {
        let short = width.min(height).max(1) as f32;
        let (margins, surface) = match settings.kind {
            FrameKind::Off => return Ok(None),
            FrameKind::Solid => {
                let margins = settings.widths.map(|value| {
                    if settings.pixels {
                        (value.clamp(0.0, 8192.0) * pixel_scale).round() as u32
                    } else {
                        (value.clamp(0.0, 100.0) * short / 100.0).round() as u32
                    }
                });
                (
                    margins,
                    FrameSurface::Solid(color(&settings.color, [255; 3])),
                )
            }
            FrameKind::Film135 | FrameKind::Film135Half | FrameKind::Film120 => {
                let half = settings.kind == FrameKind::Film135Half;
                let vertical = if half { height < width } else { height > width };
                let perforations = match settings.kind {
                    FrameKind::Film135 => 8,
                    FrameKind::Film135Half => 4,
                    _ => 0,
                };
                let side = (settings.film_width.clamp(1.0, 50.0) * short / 100.0).round() as u32;
                let end = (side as f32 * 0.23).round() as u32;
                let margins = if vertical {
                    [side, end, side, end]
                } else {
                    [end, side, end, side]
                };
                let number = settings.start.saturating_add(if settings.roll_number {
                    roll_index
                } else {
                    0
                });
                let label = format!(
                    "{}  {:02}",
                    settings.code.trim().to_ascii_uppercase(),
                    number
                );
                (
                    margins,
                    FrameSurface::Film(Film {
                        vertical,
                        perforations,
                        color: color(&settings.film_color, [37, 32, 25]),
                        grain: settings.grain.clamp(0.0, 100.0),
                        imprint: label.chars().take(36).map(glyph).collect(),
                        number,
                    }),
                )
            }
            FrameKind::Custom => {
                let Some(template) = &settings.custom else {
                    return Ok(None);
                };
                let original = read_png(&template.png)?;
                let rotation = template.rotation % 4;
                let image = match rotation {
                    1 => image::imageops::rotate90(&original),
                    2 => image::imageops::rotate180(&original),
                    3 => image::imageops::rotate270(&original),
                    _ => original,
                };
                let (scan_width, scan_height) = image.dimensions();
                let inset: [u32; 4] = std::array::from_fn(|i| {
                    let source_index = (i + 4 - usize::from(rotation)) % 4;
                    let edge = if i % 2 == 0 { scan_width } else { scan_height };
                    (template.opening[source_index].clamp(0.0, 0.95) * edge as f32).round() as u32
                });
                if inset[0] + inset[2] >= scan_width || inset[1] + inset[3] >= scan_height {
                    return Err("The frame opening must have positive width and height".into());
                }
                let scan_short =
                    (scan_width - inset[0] - inset[2]).min(scan_height - inset[1] - inset[3]);
                let scale = short / scan_short as f32 * (template.scale.clamp(10.0, 300.0) / 100.0);
                let margins = inset.map(|value| (value as f32 * scale).round() as u32);
                (
                    margins,
                    FrameSurface::Scan(Scan {
                        image,
                        margins: inset,
                        scale,
                    }),
                )
            }
        };
        Ok(Some(Self {
            layout: FrameLayout::new(width, height, margins)?,
            surface,
            image_width: width,
            image_height: height,
        }))
    }

    pub fn with_source(
        settings: &FrameSettings,
        width: u32,
        height: u32,
        pixel_scale: f32,
        roll_index: u32,
        source: &std::path::Path,
        preview: bool,
    ) -> Result<Option<Self>, String> {
        if let Some(spektra) = settings.spektra.as_ref().filter(|_| {
            matches!(
                settings.kind,
                FrameKind::Film135 | FrameKind::Film135Half | FrameKind::Film120
            )
        }) {
            let overlay = crate::spektra_frame::render(
                spektra,
                &settings.code,
                Some(source),
                width,
                height,
                if preview { 896 } else { 0 },
            )?;
            return Ok(Some(Self {
                layout: FrameLayout {
                    width: overlay.width,
                    height: overlay.height,
                    margins: overlay.margins,
                },
                surface: FrameSurface::Spektra(overlay.image),
                image_width: overlay.photo_width,
                image_height: overlay.photo_height,
            }));
        }
        Self::new(settings, width, height, pixel_scale, roll_index)
    }

    fn pixel(&self, x: u32, y: u32) -> Rgba<u8> {
        let [left, top, right, bottom] = self.layout.margins;
        let image_right = left + self.image_width;
        let image_bottom = top + self.image_height;
        if x >= left && x < image_right && y >= top && y < image_bottom {
            return Rgba([0; 4]);
        }
        let rgb = match &self.surface {
            FrameSurface::Spektra(image) => return image[(x, y)],
            FrameSurface::Solid(rgb) => *rgb,
            FrameSurface::Film(film) => {
                if film.vertical {
                    film.pixel(
                        y,
                        x,
                        top,
                        bottom,
                        left,
                        self.image_height,
                        self.layout.width,
                    )
                } else {
                    film.pixel(x, y, left, right, top, self.image_width, self.layout.height)
                }
            }
            FrameSurface::Scan(scan) => {
                let sx = scan_coordinate(
                    x,
                    left,
                    image_right,
                    scan.margins[0],
                    scan.image.width() - scan.margins[2],
                    scan.image.width(),
                    scan.scale,
                );
                let sy = scan_coordinate(
                    y,
                    top,
                    image_bottom,
                    scan.margins[1],
                    scan.image.height() - scan.margins[3],
                    scan.image.height(),
                    scan.scale,
                );
                let [r, g, b, a] = scan.image[(sx, sy)].0;
                [r, g, b].map(|value| ((u16::from(value) * u16::from(a) + 127) / 255) as u8)
            }
        };
        Rgba([rgb[0], rgb[1], rgb[2], 255])
    }

    pub fn compose(
        &self,
        image: ImageBuffer<Rgb<u16>, Vec<u16>>,
    ) -> ImageBuffer<Rgb<u16>, Vec<u16>> {
        self.compose_with_white(image, u16::MAX)
    }

    pub(crate) fn compose_with_white(
        &self,
        image: ImageBuffer<Rgb<u16>, Vec<u16>>,
        diffuse_white: u16,
    ) -> ImageBuffer<Rgb<u16>, Vec<u16>> {
        let display_sample = |value| (u32::from(value) * u32::from(diffuse_white) + 127) / 255;
        let [left, top, _, _] = self.layout.margins;
        if let FrameSurface::Spektra(overlay) = &self.surface {
            let crop_x = image.width().saturating_sub(self.image_width) / 2;
            let crop_y = image.height().saturating_sub(self.image_height) / 2;
            return ImageBuffer::from_fn(self.layout.width, self.layout.height, |x, y| {
                let [r, g, b, a] = overlay[(x, y)].0;
                let original = if x >= left
                    && x < left + self.image_width
                    && y >= top
                    && y < top + self.image_height
                {
                    image[(x - left + crop_x, y - top + crop_y)].0
                } else {
                    [0; 3]
                };
                let decorated = [r, g, b];
                let a = u32::from(a);
                Rgb(std::array::from_fn(|i| {
                    ((u32::from(original[i]) * (255 - a) + display_sample(decorated[i]) * a + 127)
                        / 255) as u16
                }))
            });
        }
        ImageBuffer::from_fn(self.layout.width, self.layout.height, |x, y| {
            if x >= left && x < left + image.width() && y >= top && y < top + image.height() {
                return image[(x - left, y - top)];
            }
            let [r, g, b, _] = self.pixel(x, y).0;
            Rgb([r, g, b].map(|value| display_sample(value) as u16))
        })
    }

    pub fn preview(&self) -> Result<FramePreview, String> {
        let scale = (896.0 / self.layout.width.max(self.layout.height) as f64).min(1.0);
        let width = ((self.layout.width as f64 * scale).round() as u32).max(1);
        let height = ((self.layout.height as f64 * scale).round() as u32).max(1);
        let legacy;
        let image = if let FrameSurface::Spektra(overlay) = &self.surface {
            overlay
        } else {
            legacy = RgbaImage::from_fn(width, height, |x, y| {
                self.pixel(
                    (x as f64 / scale).floor() as u32,
                    (y as f64 / scale).floor() as u32,
                )
            });
            &legacy
        };
        let mut output = Cursor::new(Vec::new());
        image
            .write_to(&mut output, image::ImageOutputFormat::Png)
            .map_err(|error| error.to_string())?;
        let png = STANDARD.encode(output.into_inner());
        Ok(FramePreview {
            width: self.layout.width,
            height: self.layout.height,
            margins: self.layout.margins,
            png,
        })
    }
}

#[derive(Serialize)]
pub struct FramePreview {
    width: u32,
    height: u32,
    margins: [u32; 4],
    png: String,
}

fn scan_coordinate(
    pos: u32,
    start: u32,
    end: u32,
    source_start: u32,
    source_end: u32,
    source_size: u32,
    scale: f32,
) -> u32 {
    if pos < start {
        ((pos as f32 / scale) as u32).min(source_start.saturating_sub(1))
    } else if pos >= end {
        (source_end + ((pos - end) as f32 / scale) as u32).min(source_size - 1)
    } else {
        // Repeat the edge strip in its original direction so its text
        // retains both its aspect ratio and reading order.
        let span = source_end - source_start;
        source_start + ((pos - start) as f32 / scale) as u32 % span
    }
}

impl Film {
    fn pixel(
        &self,
        u: u32,
        v: u32,
        start: u32,
        end: u32,
        side: u32,
        length: u32,
        breadth: u32,
    ) -> [u8; 3] {
        let edge = v.min(breadth - 1 - v);
        let side_pos = edge as f32 / side.max(1) as f32;
        let image_pos = (u as f32 - start as f32) / length.max(1) as f32;
        if self.perforations > 0 && edge < side {
            let phase = ((image_pos * self.perforations as f32).rem_euclid(1.0) - 0.5).abs();
            let cross = (side_pos - 0.56).abs();
            let corner = (phase - 0.23).max(0.0).hypot((cross - 0.13).max(0.0));
            if corner < 0.065 && phase < 0.295 && cross < 0.195 {
                return [6, 6, 5];
            }
        }
        if (0.0..1.0).contains(&image_pos) && edge < side {
            let unit = (side as f32 * 0.04).max(1.0);
            let code_x = ((u as f32 - (start + length / 18) as f32) / unit).floor();
            let code_y = ((edge as f32 - side as f32 * 0.12) / unit).floor();
            if v == edge && code_x >= 0.0 && (0.0..5.0).contains(&code_y) {
                let col = code_x as usize;
                if self.imprint.get(col / 4).is_some_and(|rows| {
                    col % 4 < 3 && rows[code_y as usize] & (4 >> (col % 4)) != 0
                }) {
                    return [182, 131, 75];
                }
            }
            if v != edge && (0.10..0.25).contains(&side_pos) {
                let bar = (image_pos * 96.0) as u32;
                if bar > 6
                    && bar < 65
                    && (bar
                        .wrapping_mul(2_654_435_761)
                        .rotate_left(self.number % 31)
                        >> 30)
                        != 0
                {
                    return [130, 90, 50];
                }
            }
        }
        let mut hash = ((image_pos * 5278.0) as i32 as u32).wrapping_mul(0x9E3779B9)
            ^ ((v as f32 / breadth.max(1) as f32 * 4271.0) as u32).wrapping_mul(0x85EBCA77)
            ^ self.number.wrapping_mul(0x27D4EB2D);
        hash ^= hash >> 16;
        hash = hash.wrapping_mul(0x7FEB352D);
        let noise = ((hash & 255) as f32 / 255.0 - 0.5) * self.grain * 0.42;
        let gate = if u >= start && u < start + length && edge < side {
            (side_pos * 0.02 + 0.98).min(1.0)
        } else if u < start || u >= start + length + end / 2 {
            0.73
        } else {
            0.91
        };
        self.color
            .map(|value| (value as f32 * gate + noise).clamp(0.0, 255.0).round() as u8)
    }
}

fn glyph(ch: char) -> [u8; 5] {
    match ch {
        'A' => [2, 5, 7, 5, 5],
        'B' => [6, 5, 6, 5, 6],
        'C' => [3, 4, 4, 4, 3],
        'D' => [6, 5, 5, 5, 6],
        'E' => [7, 4, 6, 4, 7],
        'F' => [7, 4, 6, 4, 4],
        'G' => [3, 4, 5, 5, 3],
        'H' => [5, 5, 7, 5, 5],
        'I' => [7, 2, 2, 2, 7],
        'J' => [1, 1, 1, 5, 2],
        'K' => [5, 5, 6, 5, 5],
        'L' => [4, 4, 4, 4, 7],
        'M' => [5, 7, 7, 5, 5],
        'N' => [5, 7, 7, 7, 5],
        'O' => [2, 5, 5, 5, 2],
        'P' => [6, 5, 6, 4, 4],
        'Q' => [2, 5, 5, 7, 3],
        'R' => [6, 5, 6, 5, 5],
        'S' => [3, 4, 2, 1, 6],
        'T' => [7, 2, 2, 2, 2],
        'U' => [5, 5, 5, 5, 7],
        'V' => [5, 5, 5, 5, 2],
        'W' => [5, 5, 7, 7, 5],
        'X' => [5, 5, 2, 5, 5],
        'Y' => [5, 5, 2, 2, 2],
        'Z' => [7, 1, 2, 4, 7],
        '0' => [7, 5, 5, 5, 7],
        '1' => [2, 6, 2, 2, 7],
        '2' => [6, 1, 2, 4, 7],
        '3' => [6, 1, 2, 1, 6],
        '4' => [5, 5, 7, 1, 1],
        '5' => [7, 4, 6, 1, 6],
        '6' => [3, 4, 6, 5, 2],
        '7' => [7, 1, 2, 2, 2],
        '8' => [2, 5, 2, 5, 2],
        '9' => [2, 5, 3, 1, 6],
        '-' => [0, 0, 7, 0, 0],
        '.' => [0, 0, 0, 0, 2],
        _ => [0; 5],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn solid_frame_preserves_crop_pixels_and_supports_asymmetric_margins() {
        let settings = FrameSettings {
            kind: FrameKind::Solid,
            widths: [5.0, 10.0, 15.0, 20.0],
            ..FrameSettings::default()
        };
        let source = ImageBuffer::from_pixel(200, 100, Rgb([123, 456, 789]));
        let frame = FrameRender::new(&settings, 200, 100, 1.0, 0)
            .unwrap()
            .unwrap();
        assert_eq!(frame.layout.margins, [5, 10, 15, 20]);
        let composite = frame.compose(source);
        assert_eq!(composite.dimensions(), (220, 130));
        assert_eq!(composite[(5, 10)], Rgb([123, 456, 789]));
        assert_eq!(composite[(204, 109)], Rgb([123, 456, 789]));
        assert_eq!(composite[(205, 109)], Rgb([65535; 3]));

        let hdr_source = ImageBuffer::from_pixel(200, 100, Rgb([45000; 3]));
        let hdr_composite = frame.compose_with_white(hdr_source, 32768);
        assert_eq!(hdr_composite[(5, 10)], Rgb([45000; 3]));
        assert_eq!(hdr_composite[(205, 109)], Rgb([32768; 3]));
    }

    #[test]
    fn scan_template_opening_rotation_and_preview_preserve_the_crop() {
        let scan = RgbaImage::from_fn(10, 8, |x, y| {
            if (1..8).contains(&x) && (2..7).contains(&y) {
                Rgba([0; 4])
            } else {
                Rgba([40, 60, 80, 255])
            }
        });
        let opening = detect_opening(&scan).unwrap();
        assert_eq!(opening, [0.1, 0.25, 0.2, 0.125]);
        let mut png = Cursor::new(Vec::new());
        scan.write_to(&mut png, image::ImageOutputFormat::Png)
            .unwrap();
        let settings = FrameSettings {
            kind: FrameKind::Custom,
            custom: Some(FrameTemplate {
                png: STANDARD.encode(png.into_inner()),
                opening,
                rotation: 1,
                scale: 100.0,
            }),
            ..FrameSettings::default()
        };
        let frame = FrameRender::new(&settings, 50, 70, 1.0, 0)
            .unwrap()
            .unwrap();
        assert_eq!(frame.layout.margins, [10, 10, 20, 20]);
        let preview = frame.preview().unwrap();
        let raster = read_png(&preview.png).unwrap();
        assert_eq!(raster[(10, 10)], Rgba([0; 4]));
        assert_eq!(raster[(0, 0)], Rgba([40, 60, 80, 255]));
        let source = ImageBuffer::from_pixel(50, 70, Rgb([123, 456, 789]));
        let composite = frame.compose(source);
        assert_eq!(composite[(10, 10)], Rgb([123, 456, 789]));
        assert_eq!(composite[(59, 79)], Rgb([123, 456, 789]));
        let repeated_strip: Vec<_> = (2..8)
            .map(|x| scan_coordinate(x, 2, 8, 2, 5, 7, 1.0))
            .collect();
        assert_eq!(repeated_strip, [2, 3, 4, 2, 3, 4]);
    }

    #[test]
    fn film_120_has_no_holes_and_135_is_deterministic() {
        let mut settings = FrameSettings {
            kind: FrameKind::Film135,
            roll_number: true,
            ..FrameSettings::default()
        };
        let first = FrameRender::new(&settings, 600, 400, 1.0, 5)
            .unwrap()
            .unwrap();
        let again = FrameRender::new(&settings, 600, 400, 1.0, 5)
            .unwrap()
            .unwrap();
        let hole = (first.layout.margins[0] + 37, 22);
        assert_eq!(first.pixel(hole.0, hole.1), Rgba([6, 6, 5, 255]));
        assert_eq!(first.pixel(55, 5), again.pixel(55, 5));
        settings.kind = FrameKind::Film120;
        let medium = FrameRender::new(&settings, 600, 400, 1.0, 5)
            .unwrap()
            .unwrap();
        assert_ne!(medium.pixel(hole.0, hole.1), Rgba([6, 6, 5, 255]));
    }
}
