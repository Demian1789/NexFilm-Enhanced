use image::{ImageBuffer, Rgb};
use lensfun::{Camera, Database, Lens, Modifier};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::OnceLock;

mod nikon;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct LensCorrection {
    pub enabled: bool,
    pub camera: String,
    pub lens: String,
    pub xml: Option<String>,
    pub focal: Option<f32>,
    pub aperture: Option<f32>,
    pub distance: Option<f32>,
    pub distortion: bool,
    pub tca: bool,
    pub vignetting: bool,
}

impl Default for LensCorrection {
    fn default() -> Self {
        Self {
            enabled: false,
            camera: String::new(),
            lens: String::new(),
            xml: None,
            focal: None,
            aperture: None,
            distance: None,
            distortion: true,
            tca: true,
            vignetting: true,
        }
    }
}

#[derive(Debug, Default, Serialize)]
pub(crate) struct LensMetadata {
    make: String,
    camera: String,
    lens: String,
    focal: Option<f32>,
    aperture: Option<f32>,
    distance: Option<f32>,
    #[serde(skip)]
    nikon_vignette: Option<nikon::Vignette>,
    iso: Option<u32>,
    exposure: Option<f32>,
}

#[derive(Debug, Serialize)]
pub struct LensStatus {
    metadata: LensMetadata,
    pub source: String,
    pub status: &'static str,
    pub camera: Option<String>,
    pub lens: Option<String>,
    pub available: [bool; 3],
    pub vignetting_needs_distance: bool,
    pub vignetting_min_distance: Option<f32>,
    pub vignetting_source: Option<&'static str>,
    pub distance_used: Option<f32>,
    pub distance_source: &'static str,
    pub cameras: Vec<String>,
    pub lenses: Vec<String>,
}

pub(crate) struct ResolvedLens {
    camera: Camera,
    lens: Lens,
    focal: f32,
    aperture: Option<f32>,
    distance: Option<f32>,
    embedded_vignette: Option<nikon::Vignette>,
}

fn positive(value: Option<f32>) -> Option<f32> {
    value.filter(|v| v.is_finite() && *v > 0.0)
}

fn metadata(path: &str) -> LensMetadata {
    let parsed = (|| {
        let source = rawler::rawsource::RawSource::new(Path::new(path)).ok()?;
        let decoder = rawler::get_decoder(&source).ok()?;
        let meta = decoder.raw_metadata(&source, &Default::default()).ok()?;
        let (nikon_distance, nikon_vignette) = if key(&meta.make).starts_with("nikon") {
            nikon::read(&source)
        } else {
            (None, None)
        };
        let distance =
            positive(meta.exif.subject_distance.map(|value| value.as_f32())).or(nikon_distance);
        Some(LensMetadata {
            make: meta.make,
            camera: meta.model,
            lens: meta
                .exif
                .lens_model
                .or_else(|| meta.lens.map(|lens| lens.lens_model))
                .unwrap_or_default(),
            focal: positive(meta.exif.focal_length.map(|value| value.as_f32())),
            aperture: positive(meta.exif.fnumber.map(|value| value.as_f32())),
            distance,
            nikon_vignette,
            iso: meta
                .exif
                .iso_speed
                .or(meta.exif.iso_speed_ratings.map(u32::from)),
            exposure: positive(meta.exif.exposure_time.map(|value| value.as_f32())),
        })
    })();
    let result: LensMetadata = parsed.unwrap_or_default();
    #[cfg(not(target_os = "macos"))]
    {
        let mut result = result;
        if result.camera.is_empty() || result.lens.is_empty() || result.focal.is_none() {
            if let Ok(exif) = rawlib::exif::extract_exif(path) {
                if result.make.is_empty() {
                    result.make = exif.make.unwrap_or_default();
                }
                if result.camera.is_empty() {
                    result.camera = exif.model.unwrap_or_default();
                }
                if result.lens.is_empty() {
                    result.lens = exif.lens_model.unwrap_or_default();
                }
                result.focal = result.focal.or_else(|| {
                    positive(exif.focal_length?.split_whitespace().next()?.parse().ok())
                });
                result.aperture = result
                    .aperture
                    .or_else(|| positive(exif.f_number?.strip_prefix("f/")?.parse().ok()));
            }
        }
        result
    }
    #[cfg(target_os = "macos")]
    result
}

pub(crate) fn roll_settings_match(source: &str, target: &str, settings: &LensCorrection) -> bool {
    if settings.camera.trim().is_empty() && settings.lens.trim().is_empty() {
        return true;
    }
    let source = metadata(source);
    let target = metadata(target);
    let different = |a: &str, b: &str| !a.is_empty() && !b.is_empty() && key(a) != key(b);
    !different(&source.make, &target.make)
        && !different(&source.camera, &target.camera)
        && !different(&source.lens, &target.lens)
}

pub(crate) fn capture_signature(path: &str) -> Option<String> {
    let meta = metadata(path);
    if meta.make.is_empty() || meta.camera.is_empty() || meta.lens.is_empty() {
        return None;
    }
    Some(format!(
        "{}|{}|{}|{}|{}|{}|{}",
        key(&meta.make),
        key(&meta.camera),
        key(&meta.lens),
        meta.focal?,
        meta.aperture?,
        meta.iso?,
        meta.exposure?
    ))
}

fn camera_name(camera: &Camera) -> String {
    format!(
        "{} {} [{} / {:.3}]",
        camera.maker, camera.model, camera.mount, camera.crop_factor
    )
}

fn lens_name(lens: &Lens) -> String {
    format!(
        "{} [{} / {:.3}]",
        lens.model,
        lens.mounts.join(", "),
        lens.crop_factor
    )
}

fn key(text: &str) -> String {
    text.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn without_make_prefix<'a>(model: &'a str, makes: &[String]) -> &'a str {
    makes
        .iter()
        .filter(|make| !make.is_empty())
        .filter_map(|make| model.strip_prefix(make))
        .filter(|model| !model.is_empty())
        .min_by_key(|model| model.len())
        .unwrap_or(model)
}

fn exact_camera(db: &Database, meta: &LensMetadata) -> Option<Camera> {
    if meta.make.is_empty() || meta.camera.is_empty() {
        return None;
    }
    let make = key(&meta.make);
    let model = key(&meta.camera);
    let matches: Vec<_> = db
        .cameras
        .iter()
        .filter(|camera| {
            let makes: Vec<_> = std::iter::once(&camera.maker)
                .chain(camera.maker_localized.values())
                .map(|name| key(name))
                .collect();
            makes.contains(&make)
                && std::iter::once(&camera.model)
                    .chain(camera.model_localized.values())
                    .any(|alias| {
                        without_make_prefix(&key(alias), &makes)
                            == without_make_prefix(&model, &makes)
                    })
        })
        .collect();
    let first = *matches.first()?;
    matches
        .iter()
        .all(|camera| camera.mount == first.mount && camera.crop_factor == first.crop_factor)
        .then(|| first.clone())
}

fn exact_lens(db: &Database, camera: &Camera, meta: &LensMetadata) -> Option<Lens> {
    let requested = key(&meta.lens);
    if requested.is_empty() {
        return None;
    }
    let matches: Vec<_> = db
        .find_lenses(Some(camera), &meta.lens)
        .into_iter()
        .filter(|lens| {
            key(&lens.model) == requested
                || format!("{}{}", key(&lens.maker), key(&lens.model)) == requested
        })
        .collect();
    match matches.as_slice() {
        [only] => Some((*only).clone()),
        _ => None,
    }
}

fn bundled() -> Result<&'static Database, String> {
    static DB: OnceLock<Result<Database, String>> = OnceLock::new();
    DB.get_or_init(|| Database::load_bundled().map_err(|error| error.to_string()))
        .as_ref()
        .map_err(Clone::clone)
}

pub(crate) fn resolve(
    path: &str,
    settings: &LensCorrection,
    supported: bool,
    include_catalog: bool,
) -> Result<(LensStatus, Option<ResolvedLens>), String> {
    let mut source = String::from("Lensfun 0.7.0");
    let imported;
    let db = if let Some(path) = settings.xml.as_deref() {
        let file = Path::new(path);
        let bytes = std::fs::metadata(file).map_err(|error| error.to_string())?;
        if !bytes.is_file() || bytes.len() > 12 * 1024 * 1024 {
            return Err("Select a Lensfun XML file smaller than 12 MB.".into());
        }
        imported = {
            let mut db = Database::new();
            db.load_file(file).map_err(|error| error.to_string())?;
            if db.lenses.is_empty() && db.cameras.is_empty() {
                return Err("The XML does not contain a Lensfun camera or lens profile.".into());
            }
            let builtin = bundled()?;
            let imported_cameras = db
                .cameras
                .iter()
                .map(camera_name)
                .collect::<std::collections::HashSet<_>>();
            let imported_lenses = db
                .lenses
                .iter()
                .map(lens_name)
                .collect::<std::collections::HashSet<_>>();
            db.cameras.extend(
                builtin
                    .cameras
                    .iter()
                    .filter(|camera| !imported_cameras.contains(&camera_name(camera)))
                    .cloned(),
            );
            db.lenses.extend(
                builtin
                    .lenses
                    .iter()
                    .filter(|lens| !imported_lenses.contains(&lens_name(lens)))
                    .cloned(),
            );
            db.mounts.extend(builtin.mounts.iter().cloned());
            db
        };
        source = file
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        &imported
    } else {
        bundled()?
    };
    let meta = if supported || include_catalog {
        metadata(path)
    } else {
        LensMetadata::default()
    };
    let camera = if settings.camera.is_empty() {
        exact_camera(db, &meta)
    } else {
        db.cameras
            .iter()
            .find(|camera| camera_name(camera) == settings.camera)
            .cloned()
    };
    let lens = if settings.lens.is_empty() {
        camera
            .as_ref()
            .and_then(|camera| exact_lens(db, camera, &meta))
    } else {
        db.lenses
            .iter()
            .find(|lens| lens_name(lens) == settings.lens)
            .cloned()
    };
    let focal = positive(settings.focal).or(meta.focal).or_else(|| {
        lens.as_ref()
            .and_then(|lens| (lens.focal_min == lens.focal_max).then_some(lens.focal_min))
            .filter(|value| *value > 0.0)
    });
    let aperture = positive(settings.aperture).or(meta.aperture);
    let manual_distance = positive(settings.distance);
    let distance = manual_distance.or(meta.distance);
    let distance_source = if manual_distance.is_some() {
        "manual"
    } else if distance.is_some() {
        "raw"
    } else {
        "missing"
    };
    let embedded_vignette = if settings.xml.is_none() {
        meta.nikon_vignette
    } else {
        None
    };
    let mut status = LensStatus {
        source,
        status: if !supported {
            "unavailable"
        } else if camera.is_none() {
            if settings.camera.is_empty() && (meta.make.is_empty() || meta.camera.is_empty()) {
                "cameraExifMissing"
            } else {
                "cameraUnmatched"
            }
        } else if lens.is_none() {
            if settings.lens.is_empty() && meta.lens.is_empty() {
                "lensExifMissing"
            } else {
                "profileUnmatched"
            }
        } else if focal.is_none() {
            "needsFocal"
        } else if settings.camera.is_empty() && settings.lens.is_empty() {
            "automatic"
        } else {
            "manual"
        },
        camera: camera.as_ref().map(camera_name),
        lens: lens.as_ref().map(lens_name),
        metadata: meta,
        available: [false; 3],
        vignetting_needs_distance: false,
        vignetting_min_distance: None,
        vignetting_source: None,
        distance_used: distance,
        distance_source,
        cameras: Vec::new(),
        lenses: Vec::new(),
    };
    if include_catalog {
        status.cameras = db.cameras.iter().map(camera_name).collect();
        status.cameras.sort_unstable();
        status.cameras.dedup();
        status.lenses = db.lenses.iter().map(lens_name).collect();
        status.lenses.sort_unstable();
        status.lenses.dedup();
    }
    let resolved =
        if let (true, Some(camera), Some(lens), Some(focal)) = (supported, camera, lens, focal) {
            let matched = ResolvedLens {
                camera,
                lens,
                focal,
                aperture,
                distance,
                embedded_vignette,
            };
            let (_, mut available) = matched.modifier(600, 400, &LensCorrection::default());
            if matched.embedded_vignette.is_some() {
                available[2] = true;
                status.vignetting_source = Some("nikon_raw");
            } else if available[2] {
                status.vignetting_source = Some("lensfun");
            } else if settings.vignetting {
                status.vignetting_needs_distance =
                    distance.is_none() && !matched.lens.calib_vignetting.is_empty();
                status.vignetting_min_distance = matched.vignetting_too_close();
            }
            status.available = available;
            Some(matched)
        } else {
            None
        };
    Ok((status, resolved))
}

impl ResolvedLens {
    fn vignetting_too_close(&self) -> Option<f32> {
        let distance = self.distance?;
        let nearest = self
            .lens
            .calib_vignetting
            .iter()
            .map(|sample| (sample.focal - self.focal).abs())
            .min_by(f32::total_cmp)?;
        let minimum = self
            .lens
            .calib_vignetting
            .iter()
            .filter(|sample| ((sample.focal - self.focal).abs() - nearest).abs() < 1.0e-4)
            .map(|sample| sample.distance)
            .min_by(f32::total_cmp)?;
        (distance < minimum).then_some(minimum)
    }

    fn modifier(
        &self,
        width: u32,
        height: u32,
        settings: &LensCorrection,
    ) -> (Modifier, [bool; 3]) {
        // Lensfun maps corrected output coordinates to the captured input.
        let mut modifier = Modifier::new(
            &self.lens,
            self.focal,
            self.camera.crop_factor,
            width,
            height,
            false,
        );
        let distortion = settings.distortion && modifier.enable_distortion_correction(&self.lens);
        let tca = settings.tca && modifier.enable_tca_correction(&self.lens);
        let vignetting = settings.vignetting
            && self.embedded_vignette.is_none()
            && self.vignetting_too_close().is_none()
            && self
                .aperture
                .zip(self.distance)
                .is_some_and(|(aperture, distance)| {
                    modifier.enable_vignetting_correction(&self.lens, aperture, distance)
                });
        (modifier, [distortion, tca, vignetting])
    }

    pub(crate) fn apply(
        &self,
        image: &mut ImageBuffer<Rgb<f32>, Vec<f32>>,
        settings: &LensCorrection,
    ) {
        let (width, height) = image.dimensions();
        if width < 2 || height < 2 {
            return;
        }
        let (modifier, [distortion, tca, vignetting]) = self.modifier(width, height, settings);
        let row_width = width as usize;
        if let Some(calibration) = self.embedded_vignette.filter(|_| settings.vignetting) {
            let half_width = (width - 1) as f32 * 0.5;
            let half_height = (height - 1) as f32 * 0.5;
            let inverse_radius_squared =
                1.0 / (half_width * half_width + half_height * half_height);
            image
                .as_mut()
                .par_chunks_exact_mut(row_width * 3)
                .enumerate()
                .for_each(|(y, row)| {
                    let dy2 = (y as f32 - half_height).powi(2);
                    for (x, pixel) in row.chunks_exact_mut(3).enumerate() {
                        let radius_squared =
                            ((x as f32 - half_width).powi(2) + dy2) * inverse_radius_squared;
                        let gain = calibration.gain(radius_squared);
                        for channel in pixel {
                            *channel *= gain;
                        }
                    }
                });
        } else if vignetting {
            image
                .as_mut()
                .par_chunks_exact_mut(row_width * 3)
                .enumerate()
                .for_each(|(y, row)| {
                    modifier.apply_color_modification_f32(row, 0.0, y as f32, row_width, 1, 3);
                });
        }
        if !distortion && !tca {
            return;
        }

        let source = &*image;
        let mut output = ImageBuffer::<Rgb<f32>, Vec<f32>>::new(width, height);
        output
            .as_mut()
            .par_chunks_exact_mut(row_width * 3)
            .enumerate()
            .for_each_init(
                || (vec![0.0; row_width * 2], vec![0.0; row_width * 6]),
                |(geometry, chromatic), (y, row)| {
                    if distortion {
                        modifier.apply_geometry_distortion(0.0, y as f32, row_width, 1, geometry);
                    } else if tca {
                        modifier.apply_subpixel_distortion(0.0, y as f32, row_width, 1, chromatic);
                    }
                    for (x, out) in row.chunks_exact_mut(3).enumerate() {
                        let center = if distortion {
                            [geometry[x * 2], geometry[x * 2 + 1]]
                        } else {
                            [x as f32, y as f32]
                        };
                        let mut combined = [0.0; 6];
                        let subpixels = if tca && distortion {
                            modifier.apply_subpixel_distortion(
                                center[0],
                                center[1],
                                1,
                                1,
                                &mut combined,
                            );
                            Some(combined.as_slice())
                        } else if tca {
                            Some(&chromatic[x * 6..x * 6 + 6])
                        } else {
                            None
                        };
                        for (channel, value) in out.iter_mut().enumerate() {
                            let point = subpixels
                                .map(|coords| [coords[channel * 2], coords[channel * 2 + 1]])
                                .unwrap_or(center);
                            *value = interpolate(source, point, channel);
                        }
                    }
                },
            );
        *image = output;
    }

    pub(crate) fn apply_u16(
        &self,
        image: &mut ImageBuffer<Rgb<u16>, Vec<u16>>,
        settings: &LensCorrection,
    ) {
        if !settings.distortion && !settings.tca && !settings.vignetting {
            return;
        }
        let (width, height) = image.dimensions();
        let mut float_image = ImageBuffer::from_raw(
            width,
            height,
            image
                .as_raw()
                .par_iter()
                .map(|&value| value as f32 / 65535.0)
                .collect(),
        )
        .expect("RGB input length");
        self.apply(&mut float_image, settings);
        image
            .as_mut()
            .par_iter_mut()
            .zip(float_image.as_raw().par_iter())
            .for_each(|(output, &value)| {
                *output = (value.clamp(0.0, 1.0) * 65535.0).round() as u16;
            });
    }
}

fn interpolate(image: &ImageBuffer<Rgb<f32>, Vec<f32>>, point: [f32; 2], channel: usize) -> f32 {
    let [x, y] = point;
    // Out-of-frame areas will be rejected as samples, like uncovered crop geometry.
    if !x.is_finite()
        || !y.is_finite()
        || x < -0.01
        || y < -0.01
        || x > image.width() as f32 - 0.99
        || y > image.height() as f32 - 0.99
    {
        return 0.0;
    }
    let x = x.clamp(0.0, (image.width() - 1) as f32);
    let y = y.clamp(0.0, (image.height() - 1) as f32);
    let (x0, y0) = (x as u32, y as u32);
    let x1 = (x0 + 1).min(image.width() - 1);
    let y1 = (y0 + 1).min(image.height() - 1);
    let mix = |a, b, f| a * (1.0 - f) + b * f;
    mix(
        mix(
            image.get_pixel(x0, y0)[channel],
            image.get_pixel(x1, y0)[channel],
            x.fract(),
        ),
        mix(
            image.get_pixel(x0, y1)[channel],
            image.get_pixel(x1, y1)[channel],
            x.fract(),
        ),
        y.fract(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unavailable_and_unknown_profiles_cannot_apply() {
        let settings = LensCorrection {
            enabled: true,
            ..Default::default()
        };
        assert!(resolve("missing.raw", &settings, false, false)
            .unwrap()
            .1
            .is_none());
        assert!(resolve("missing.raw", &settings, true, false)
            .unwrap()
            .1
            .is_none());
    }

    #[test]
    fn bundled_nikkor_macro_matches_z7ii_with_raw_and_display_aliases() {
        let db = bundled().unwrap();
        let lens_name = "Nikkor Z MC 105mm f/2.8 VR S";
        for (make, model) in [
            ("Nikon", "Z 7 2"),
            ("NIKON CORPORATION", "NIKON Z 7_2"),
            ("Nikon", "Z 7II"),
        ] {
            let meta = LensMetadata {
                make: make.into(),
                camera: model.into(),
                lens: lens_name.into(),
                ..Default::default()
            };
            let camera = exact_camera(db, &meta).unwrap();
            assert_eq!(
                camera.model_localized.get("en").map(String::as_str),
                Some("Z 7II")
            );
            let lens = exact_lens(db, &camera, &meta).unwrap();
            assert_eq!(lens.model, lens_name);
            assert_eq!(camera.mount, "Nikon Z");
            assert!(!lens.calib_vignetting.is_empty());
            let resolved = ResolvedLens {
                camera,
                lens,
                focal: 105.0,
                aperture: Some(10.0),
                distance: None,
                embedded_vignette: None,
            };
            assert_eq!(
                resolved.modifier(600, 400, &LensCorrection::default()).1,
                [true, true, false]
            );
            let macro_capture = ResolvedLens {
                distance: Some(0.288),
                ..resolved
            };
            assert_eq!(macro_capture.vignetting_too_close(), Some(10.0));
            assert_eq!(
                macro_capture
                    .modifier(600, 400, &LensCorrection::default())
                    .1,
                [true, true, false]
            );
            let distant_capture = ResolvedLens {
                distance: Some(10.0),
                ..macro_capture
            };
            assert!(
                distant_capture
                    .modifier(600, 400, &LensCorrection::default())
                    .1[2]
            );
        }
    }

    #[test]
    fn profile_correction_brightens_a_flat_field_edge_without_moving_the_center() {
        let mut db = Database::new();
        db.load_str(r#"<lensdatabase version="1">
            <mount><name>Fixture</name></mount>
            <camera><maker>Fixture</maker><model>Camera</model><mount>Fixture</mount><cropfactor>1</cropfactor></camera>
            <lens><maker>Fixture</maker><model>50mm f/8</model><mount>Fixture</mount><cropfactor>1</cropfactor>
              <calibration>
                <distortion model="poly3" focal="50" k1="-0.08"/>
                <tca model="linear" focal="50" kr="1.02" kb="0.98"/>
                <vignetting model="pa" focal="50" aperture="8" distance="0.5" k1="-0.3" k2="0" k3="0"/>
              </calibration>
            </lens>
        </lensdatabase>"#).unwrap();
        let lens = ResolvedLens {
            camera: db.cameras[0].clone(),
            lens: db.lenses[0].clone(),
            focal: 50.0,
            aperture: Some(8.0),
            distance: Some(0.5),
            embedded_vignette: None,
        };
        let mut image = ImageBuffer::from_pixel(81, 55, Rgb([0.25; 3]));
        let settings = LensCorrection {
            distortion: false,
            tca: false,
            ..Default::default()
        };
        assert_eq!(lens.modifier(81, 55, &settings).1, [false, false, true]);
        lens.apply(&mut image, &settings);
        assert!(image
            .get_pixel(40, 27)
            .0
            .iter()
            .all(|value| (value - 0.25).abs() < 1e-6));
        assert!(image.get_pixel(3, 4)[0] > 0.25);

        let mut camera = Modifier::new(&lens.lens, 50.0, 1.0, 81, 55, true);
        assert!(camera.enable_vignetting_correction(&lens.lens, 8.0, 0.5));
        let mut captured = ImageBuffer::from_pixel(81, 55, Rgb([0.25; 3]));
        camera.apply_color_modification_f32(captured.as_mut(), 0.0, 0.0, 81, 55, 3);
        assert!(captured.get_pixel(3, 4)[0] < 0.25);
        lens.apply(&mut captured, &settings);
        assert!(captured
            .as_raw()
            .iter()
            .all(|value| (*value - 0.25).abs() < 1e-5));
    }

    #[test]
    fn bilinear_sampling_interpolates_a_sharp_edge() {
        let image = ImageBuffer::from_fn(8, 4, |x, _| Rgb([if x < 4 { 0.0 } else { 1.0 }; 3]));
        assert_eq!(interpolate(&image, [3.5, 2.0], 0), 0.5);
        assert_eq!(interpolate(&image, [-1.0, 2.0], 0), 0.0);
    }
}
