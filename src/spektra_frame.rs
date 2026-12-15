use image::RgbaImage;
use serde::{Deserialize, Serialize};
use std::ffi::{c_char, CString};
use std::path::Path;

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct Settings {
    pub format: String,
    pub view: String,
    pub gate: String,
    pub holes: String,
    pub follow_crop: bool,
    pub stock: String,
    pub camera_seed: u32,
    pub frame_seed: u32,
    pub frame_number: u32,
    pub fog: f64,
    pub leaks: f64,
    pub date_active: bool,
    pub date_face: String,
    pub date_order: String,
    pub date_data: bool,
    pub date_placement: String,
    pub date_corner: String,
    pub date_size: f64,
    pub date_ev: f64,
}

#[repr(C)]
struct Request {
    width: u32,
    height: u32,
    render_limit: u32,
    edge_active: u32,
    follow_crop: u32,
    camera_seed: u32,
    frame_seed: u32,
    frame_number: u32,
    date_active: u32,
    fog: f64,
    leaks: f64,
    f_number: f64,
    date_size: f64,
    date_ev: f64,
    format: *const c_char,
    view: *const c_char,
    gate: *const c_char,
    holes: *const c_char,
    edge_text: *const c_char,
    date_face: *const c_char,
    date_placement: *const c_char,
    date_corner: *const c_char,
    date_text: *const c_char,
    date_data: *const c_char,
}

#[repr(C)]
struct Output {
    rgba: *mut u8,
    width: u32,
    height: u32,
    raster_width: u32,
    raster_height: u32,
    left: u32,
    top: u32,
    photo_width: u32,
    photo_height: u32,
}

extern "C" {
    fn spektra_frame_render(request: *const Request, result: *mut Output) -> i32;
    fn spektra_frame_free(rgba: *mut u8);
}

struct NativeBytes(*mut u8);

impl Drop for NativeBytes {
    fn drop(&mut self) {
        // SAFETY: Ownership was transferred by spektra_frame_render.
        unsafe { spektra_frame_free(self.0) };
    }
}

pub struct Overlay {
    pub image: RgbaImage,
    pub width: u32,
    pub height: u32,
    pub margins: [u32; 4],
    pub photo_width: u32,
    pub photo_height: u32,
}

fn capture_metadata(path: &Path) -> Option<rawler::exif::Exif> {
    use rawler::decoders::RawDecodeParams;
    use rawler::formats::jfif::Jfif;
    use rawler::rawsource::RawSource;
    if path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("jpg") || ext.eq_ignore_ascii_case("jpeg"))
    {
        let image = std::fs::File::open(path).ok()?;
        let jpeg = Jfif::parse(std::io::BufReader::new(image)).ok()?;
        return rawler::exif::Exif::new(jpeg.exif_ifd()?).ok();
    }
    let source = RawSource::new(path).ok()?;
    let decoder = rawler::get_decoder(&source).ok()?;
    Some(
        decoder
            .raw_metadata(&source, &RawDecodeParams::default())
            .ok()?
            .exif,
    )
}

fn date_text(date: &str, order: &str) -> Option<String> {
    let raw = date.get(..10)?;
    let parts = raw.split(|c| c == ':' || c == '-').collect::<Vec<_>>();
    let [year, month, day]: [&str; 3] = parts.try_into().ok()?;
    let (year, month, day) = (
        year.parse::<u32>().ok()?,
        month.parse::<u32>().ok()?,
        day.parse::<u32>().ok()?,
    );
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days = [
        31,
        28 + u32::from(leap),
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    if year <= 1800 || day == 0 || day > *days.get(month.checked_sub(1)? as usize)? {
        return None;
    }
    let year = year % 100;
    Some(if order == "us" {
        format!("{month} {day} '{year:02}")
    } else {
        format!("'{year:02} {month} {day}")
    })
}

fn shooting_text(exif: &rawler::exif::Exif) -> String {
    let mut fields = Vec::new();
    if let Some(value) = exif.exposure_time {
        let seconds = f64::from(value.n) / f64::from(value.d);
        if seconds.is_finite() && seconds > 0.0 {
            fields.push(if seconds >= 1.0 {
                format!("{seconds:.1}s")
            } else {
                format!("1/{:.0}", 1.0 / seconds)
            });
        }
    }
    if let Some(value) = exif.fnumber {
        let f_number = f64::from(value.n) / f64::from(value.d);
        if f_number.is_finite() && f_number > 0.0 {
            fields.push(format!("F{f_number:.1}").trim_end_matches(".0").to_owned());
        }
    }
    if let Some(mode) = match exif.exposure_program {
        Some(1) => Some("M"),
        Some(2) => Some("P"),
        Some(3) => Some("A"),
        Some(4) => Some("S"),
        _ => None,
    } {
        fields.push(mode.to_owned());
    }
    while fields.join(" ").len() > 22 {
        fields.pop();
    }
    fields.join(" ")
}

fn edge_text(stock: &str, format: &str, custom: &str) -> String {
    let medium = format.starts_with("120_");
    match stock {
        "Custom" => custom.to_owned(),
        "Kodak Gold 200" => if medium {
            "KODAK 200"
        } else {
            "KODAK GB 200-7"
        }
        .to_owned(),
        "Kodak Portra 800" if !medium => "KODAK PORTRA 800-3".to_owned(),
        "Kodak Ultramax 400" => "KODAK GC 400".to_owned(),
        "Kodak Ektachrome 100" => "KODAK E100".to_owned(),
        "Fujifilm C200" => "FUJI 200".to_owned(),
        "Fujifilm Provia 100F" => "FUJI RDPIII".to_owned(),
        "Fujifilm Velvia 100" => if medium { "FUJI RVP100" } else { "RVP100" }.to_owned(),
        "Kodak Tri-X 400" => "KODAK 400TX".to_owned(),
        _ => stock.to_ascii_uppercase(),
    }
}

pub fn render(
    settings: &Settings,
    custom: &str,
    source: Option<&Path>,
    width: u32,
    height: u32,
    render_limit: u32,
) -> Result<Overlay, String> {
    let metadata = source.and_then(capture_metadata);
    let date = metadata
        .as_ref()
        .and_then(|exif| date_text(exif.date_time_original.as_deref()?, &settings.date_order));
    let data = metadata
        .as_ref()
        .filter(|_| settings.date_data || settings.date_face == "data")
        .map(shooting_text)
        .unwrap_or_default();
    let f_number = metadata
        .and_then(|exif| exif.fnumber)
        .map(|value| f64::from(value.n) / f64::from(value.d))
        .filter(|value| value.is_finite())
        .unwrap_or(0.0);
    let edge = edge_text(&settings.stock, &settings.format, custom);
    let strings = [
        settings.format.as_str(),
        &settings.view,
        &settings.gate,
        &settings.holes,
        &edge,
        &settings.date_face,
        &settings.date_placement,
        &settings.date_corner,
        date.as_deref().unwrap_or(""),
        &data,
    ]
    .map(|text| CString::new(text).map_err(|_| "Invalid Spektra frame text"));
    let [format, view, gate, holes, edge, face, placement, corner, date, data] = strings;
    let request = Request {
        width,
        height,
        render_limit,
        edge_active: 1,
        follow_crop: u32::from(settings.follow_crop),
        camera_seed: settings.camera_seed.clamp(1, 999_999),
        frame_seed: settings.frame_seed.clamp(1, 999_999),
        frame_number: settings.frame_number.min(99),
        date_active: u32::from(settings.date_active),
        fog: settings.fog.clamp(0.0, 4.0),
        leaks: settings.leaks.clamp(0.0, 4.0),
        f_number,
        date_size: settings.date_size.clamp(0.4, 3.0),
        date_ev: settings.date_ev.clamp(-2.0, 8.0),
        format: format.as_ref().map_err(|e| *e)?.as_ptr(),
        view: view.as_ref().map_err(|e| *e)?.as_ptr(),
        gate: gate.as_ref().map_err(|e| *e)?.as_ptr(),
        holes: holes.as_ref().map_err(|e| *e)?.as_ptr(),
        edge_text: edge.as_ref().map_err(|e| *e)?.as_ptr(),
        date_face: face.as_ref().map_err(|e| *e)?.as_ptr(),
        date_placement: placement.as_ref().map_err(|e| *e)?.as_ptr(),
        date_corner: corner.as_ref().map_err(|e| *e)?.as_ptr(),
        date_text: date.as_ref().map_err(|e| *e)?.as_ptr(),
        date_data: data.as_ref().map_err(|e| *e)?.as_ptr(),
    };
    let mut result = Output {
        rgba: std::ptr::null_mut(),
        width: 0,
        height: 0,
        raster_width: 0,
        raster_height: 0,
        left: 0,
        top: 0,
        photo_width: 0,
        photo_height: 0,
    };
    // SAFETY: The request carries borrowed NUL-terminated strings valid for the call.
    if unsafe { spektra_frame_render(&request, &mut result) } != 0 || result.rgba.is_null() {
        return Err("Spektra could not render this frame geometry".into());
    }
    let owner = NativeBytes(result.rgba);
    let length = result.raster_width as usize * result.raster_height as usize * 4;
    // SAFETY: The native renderer reports both dimensions of its owned RGBA buffer.
    let rgba = unsafe { std::slice::from_raw_parts(owner.0, length) }.to_vec();
    let image = RgbaImage::from_raw(result.raster_width, result.raster_height, rgba)
        .ok_or("Invalid Spektra frame dimensions")?;
    Ok(Overlay {
        image,
        width: result.width,
        height: result.height,
        margins: [
            result.left,
            result.top,
            result.width - result.left - result.photo_width,
            result.height - result.top - result.photo_height,
        ],
        photo_width: result.photo_width,
        photo_height: result.photo_height,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings() -> Settings {
        serde_json::from_value(serde_json::json!({
            "format": "135", "view": "strip", "gate": "auto", "holes": "white",
            "follow_crop": true, "stock": "Kodak Portra 400", "camera_seed": 532,
            "frame_seed": 1, "frame_number": 1, "fog": 1.0, "leaks": 0.0,
            "date_active": false, "date_face": "lcd", "date_order": "japan",
            "date_data": false, "date_placement": "frame", "date_corner": "br",
            "date_size": 1.0, "date_ev": 3.5
        }))
        .unwrap()
    }

    #[test]
    fn stock_selection_changes_only_edge_lettering() {
        let mut setting = settings();
        let portra = render(&setting, "", None, 720, 480, 0).unwrap();
        setting.stock = "Kodak Gold 200".into();
        let gold = render(&setting, "", None, 720, 480, 0).unwrap();

        assert_eq!(portra.image.dimensions(), gold.image.dimensions());
        assert_eq!(portra.margins, gold.margins);
        let changed = portra
            .image
            .enumerate_pixels()
            .filter(|&(x, y, pixel)| {
                if pixel == gold.image.get_pixel(x, y) {
                    return false;
                }
                assert!(y < portra.margins[1] || y >= portra.height - portra.margins[3]);
                assert_eq!(pixel[3], gold.image.get_pixel(x, y)[3]);
                true
            })
            .count();
        assert!(changed > 100);
        assert_eq!(portra.image[(portra.width / 2, portra.height / 2)][3], 0);
        assert!(portra.image.pixels().any(|pixel| pixel.0 == [255; 4]));
    }

    #[test]
    fn scaled_preview_and_export_share_layout_for_portrait_and_gate_crop() {
        let mut setting = settings();
        for (format, width, height, follow_crop) in [
            ("135", 1300, 1800, true),
            ("135_half", 1600, 1200, true),
            ("120_6x6", 1800, 1200, false),
        ] {
            setting.format = format.into();
            setting.follow_crop = follow_crop;
            let full = render(&setting, "", None, width, height, 0).unwrap();
            let preview = render(&setting, "", None, width, height, 896).unwrap();
            assert_eq!(
                (full.width, full.height, full.margins),
                (preview.width, preview.height, preview.margins)
            );
            assert!(preview.image.width().max(preview.image.height()) <= 900);
            assert_eq!(full.image[(full.width / 2, full.height / 2)][3], 0);
            if !follow_crop {
                assert_eq!(full.photo_width, full.photo_height);
            }
        }
    }

    #[test]
    fn date_back_uses_capture_date_and_preserves_roll_geometry() {
        assert_eq!(
            date_text("2024:02:29 15:32:04", "us").as_deref(),
            Some("2 29 '24")
        );
        assert_eq!(date_text("2026:02:29 15:32:04", "japan"), None);
        let mut setting = settings();
        let base = render(&setting, "", None, 720, 480, 0).unwrap();
        setting.date_active = true;
        let missing = render(&setting, "", None, 720, 480, 0).unwrap();
        assert_eq!(base.image, missing.image);

        // APP1 EXIF with an IFD pointing to DateTimeOriginal.
        let mut exif = b"Exif\0\0II*\0\x08\0\0\0".to_vec();
        exif.extend_from_slice(&[1, 0, 0x69, 0x87, 4, 0, 1, 0, 0, 0, 26, 0, 0, 0, 0, 0, 0, 0]);
        exif.extend_from_slice(&[1, 0, 3, 0x90, 2, 0, 20, 0, 0, 0, 44, 0, 0, 0, 0, 0, 0, 0]);
        exif.extend_from_slice(b"2024:02:29 15:32:04\0");
        let image = image::DynamicImage::new_rgb8(10, 10);
        let mut original = std::io::Cursor::new(Vec::new());
        image
            .write_to(&mut original, image::ImageOutputFormat::Jpeg(80))
            .unwrap();
        let original = original.into_inner();
        let mut tagged = vec![0xff, 0xd8, 0xff, 0xe1];
        tagged.extend_from_slice(&((exif.len() + 2) as u16).to_be_bytes());
        tagged.extend_from_slice(&exif);
        tagged.extend_from_slice(&original[2..]);
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("captured.jpg");
        std::fs::write(&path, tagged).unwrap();
        let stamped = render(&setting, "", Some(&path), 720, 480, 0).unwrap();
        assert_eq!(base.margins, stamped.margins);
        assert!(base
            .image
            .pixels()
            .zip(stamped.image.pixels())
            .any(|(before, after)| before[3] == 0 && after[3] > 100));
    }
}
