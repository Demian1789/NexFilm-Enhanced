use crate::app_state::{
    normalize_frame_path, BaseColor, CalibrationConfigProfile, DensityAnchors, EngineState,
    GeometryState, PipelineState, Roll, TuningParams,
};
use crate::persistence;
use crate::scanner_profile::ScannerProfileRecord;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::path::{Component, Path, PathBuf};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

#[derive(Serialize, Deserialize)]
struct Frame {
    params: TuningParams,
    geometry: GeometryState,
    base: BaseColor,
    pipeline: PipelineState,
    embedded_thumbnail: String,
    rendered_thumbnail: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Project {
    version: u32,
    roll: Roll,
    frames: Vec<Frame>,
    calibration: Option<CalibrationConfigProfile>,
    scanner: Option<ScannerProfileRecord>,
    files: HashMap<String, String>,
}

fn stream(reader: &mut dyn Read, writer: &mut dyn Write) -> io::Result<String> {
    let mut hasher = Sha256::new();
    let mut buf = vec![0; 128 * 1024];
    loop {
        let n = reader.read(&mut buf)?;
        if n == 0 {
            break;
        }
        writer.write_all(&buf[..n])?;
        hasher.update(&buf[..n]);
    }
    writer.flush()?;
    Ok(format!("{:x}", hasher.finalize()))
}

impl Project {
    // All files referenced by an editable project pass through the same relocation table.
    fn relocate(&mut self, mut map: impl FnMut(&str) -> Result<String>) -> Result<()> {
        let mut sources = HashMap::new();
        for source in &mut self.roll.image_paths {
            let relocated = map(source)?;
            sources.insert(normalize_frame_path(source), relocated.clone());
            *source = relocated;
        }
        relocate_anchor_paths(&mut self.roll.density_anchors, &sources);
        for frame in &mut self.frames {
            relocate_anchor_paths(&mut frame.pipeline.density_anchors, &sources);
            for path in [
                &mut frame.params.lut.lut_path,
                &mut frame.params.lens_correction.xml,
            ]
            .into_iter()
            .flatten()
            {
                if !path.is_empty() {
                    *path = map(path)?;
                }
            }
        }
        if let Some(profile) = &mut self.calibration {
            for reference in &mut profile.references {
                reference.file_path = map(&reference.file_path)?;
            }
        }
        if let Some(profile) = &mut self.scanner {
            if !profile.source_path.is_empty() {
                profile.source_path = map(&profile.source_path)?;
            }
        }
        Ok(())
    }
}

fn save_project(db: &mut Connection, roll_id: &str, dest: &Path) -> Result<PathBuf> {
    let tx = db.transaction()?;
    let roll = persistence::load_rolls(&tx)?
        .into_iter()
        .find(|r| r.roll_id == roll_id)
        .ok_or("Roll not found")?;
    let mut frames = Vec::new();
    for path in &roll.image_paths {
        let (p, g, b, pipe, thumb, rendered): (String,String,String,String,String,Option<String>) =
            tx.query_row("SELECT params,geom,base_color,pipeline_state,COALESCE(embedded_thumb_base64,thumbnail_base64,''),rendered_thumb_base64 FROM image_states WHERE roll_id=?1 AND file_path=?2", params![roll_id,path], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?)))?;
        frames.push(Frame {
            params: serde_json::from_str(&p)?,
            geometry: serde_json::from_str(&g)?,
            base: serde_json::from_str(&b)?,
            pipeline: serde_json::from_str(&pipe)?,
            embedded_thumbnail: thumb,
            rendered_thumbnail: rendered,
        });
    }
    let calibration = persistence::load_calibration_profiles(&tx)?
        .into_iter()
        .find(|p| Some(&p.profile_id) == roll.calibration_profile_id.as_ref());
    let scanner = persistence::load_scanner_profiles(&tx)?
        .into_iter()
        .find(|p| Some(&p.profile.profile_id) == roll.scanner_profile_id.as_ref());
    if calibration.is_some() != roll.calibration_profile_id.is_some()
        || scanner.is_some() != roll.scanner_profile_id.is_some()
    {
        return Err("A bound calibration or scanner profile is missing".into());
    }
    tx.commit()?;
    let mut project = Project {
        version: 1,
        roll,
        frames,
        calibration,
        scanner,
        files: HashMap::new(),
    };
    let stage = tempfile::Builder::new()
        .prefix(".nexfilm-project-")
        .tempdir_in(dest)?;
    let files = stage.path().join("media");
    fs::create_dir(&files)?;
    let mut copied = HashMap::new();
    let mut checksums = HashMap::new();
    project.relocate(|source| {
        let original = Path::new(source).canonicalize()?;
        if !original.is_file() {
            return Err("Project source must be a file".into());
        }
        if let Some(name) = copied.get(&original) {
            return Ok(String::clone(name));
        }
        let basename = original
            .file_name()
            .ok_or("Missing file name")?
            .to_str()
            .ok_or("Unsupported file name")?;
        let name = format!("{:06}-{}", copied.len() + 1, basename);
        let digest = stream(
            &mut BufReader::new(File::open(&original)?),
            &mut BufWriter::new(File::create(files.join(&name))?),
        )?;
        copied.insert(original, name.clone());
        checksums.insert(name.clone(), digest);
        Ok(name)
    })?;
    project.files = checksums;
    let manifest = stage.path().join("roll.nexfilm");
    let mut writer = BufWriter::new(File::create(manifest)?);
    serde_json::to_writer(&mut writer, &project)?;
    writer.flush()?;
    writer.get_ref().sync_all()?;
    drop(writer);
    let digest = stream(
        &mut File::open(stage.path().join("roll.nexfilm"))?,
        &mut io::sink(),
    )?;
    fs::write(stage.path().join("roll.sha256"), digest)?;
    let output = dest.join(format!("NexFilm-{}", uuid::Uuid::new_v4()));
    fs::rename(stage.path(), &output)?;
    Ok(output.join("roll.nexfilm"))
}

fn read_project(manifest: &Path) -> Result<Project> {
    let expected = fs::read_to_string(manifest.with_file_name("roll.sha256"))?;
    let contents = fs::read(manifest)?;
    if format!("{:x}", Sha256::digest(&contents)) != expected.trim() {
        return Err("Project edits failed checksum verification".into());
    }
    let mut project: Project = serde_json::from_slice(&contents)?;
    if project.version != 1
        || project.roll.image_paths.len() != project.frames.len()
        || project.frames.is_empty()
    {
        return Err("Unsupported or incomplete NexFilm project".into());
    }
    let media = manifest
        .parent()
        .ok_or("Invalid project path")?
        .join("media")
        .canonicalize()?;
    let mut paths = HashMap::new();
    for (name, expected) in &project.files {
        let mut components = Path::new(name).components();
        if !matches!(components.next(), Some(Component::Normal(_)))
            || components.next().is_some()
            || name.contains(['/', '\\', ':'])
        {
            return Err("Invalid project asset name".into());
        }
        let path = media.join(name).canonicalize()?;
        if path.parent() != Some(media.as_path()) || !path.is_file() {
            return Err("Invalid project asset".into());
        }
        if stream(&mut BufReader::new(File::open(&path)?), &mut io::sink())? != *expected {
            return Err(format!("Checksum mismatch: {name}").into());
        }
        // Keep the ordinary Windows path representation used by roll matching and WebView.
        paths.insert(
            name.clone(),
            manifest
                .parent()
                .unwrap()
                .join("media")
                .join(name)
                .to_string_lossy()
                .into_owned(),
        );
    }
    project.relocate(|name| {
        paths
            .get(name)
            .cloned()
            .ok_or_else(|| format!("Missing project asset: {name}").into())
    })?;
    Ok(project)
}

fn anchors_mut(
    anchors: &mut DensityAnchors,
) -> impl Iterator<Item = &mut crate::app_state::DensityAnchor> {
    anchors
        .d_min_base
        .iter_mut()
        .chain(anchors.d_max_full_exposure.iter_mut())
        .chain(anchors.retained_records.iter_mut())
}

fn relocate_anchor_paths(anchors: &mut DensityAnchors, paths: &HashMap<String, String>) {
    for path in &mut anchors.sampled_frame_paths {
        if let Some(new) = paths.get(&normalize_frame_path(path)) {
            *path = new.clone();
        }
    }
    for anchor in anchors_mut(anchors) {
        if let Some(id) = &mut anchor.reference_id {
            if let Some(new) = paths.get(&normalize_frame_path(id)) {
                *id = new.clone();
            }
        }
    }
}

fn install_project(db: &mut Connection, mut project: Project) -> Result<Roll> {
    let tx = db.transaction()?;
    let order: i64 = tx.query_row(
        "SELECT COALESCE(MAX(sort_order),-1)+1 FROM rolls",
        [],
        |r| r.get(0),
    )?;
    project.roll.roll_id = uuid::Uuid::new_v4().to_string();
    if let Some(mut profile) = project.calibration {
        let old_id = std::mem::replace(&mut profile.profile_id, uuid::Uuid::new_v4().to_string());
        let old_digest = profile.payload.payload_digest.clone();
        let verified_digest =
            !old_digest.is_empty() && profile.payload.canonical_digest()? == old_digest;
        for reference in &mut profile.references {
            let new_id = uuid::Uuid::new_v4().to_string();
            for summary in &mut profile.payload.reference_frames {
                if summary.reference_id == reference.reference_id {
                    summary.reference_id = new_id.clone();
                }
            }
            reference.reference_id = new_id;
        }
        if verified_digest {
            profile.payload.payload_digest = profile.payload.canonical_digest()?;
        }
        for anchors in std::iter::once(&mut project.roll.density_anchors).chain(
            project
                .frames
                .iter_mut()
                .map(|f| &mut f.pipeline.density_anchors),
        ) {
            for anchor in anchors_mut(anchors) {
                let provenance = &mut anchor.provenance;
                if provenance.calibration_profile_id.as_deref() == Some(old_id.as_str()) {
                    provenance.calibration_profile_id = Some(profile.profile_id.clone());
                    if verified_digest
                        && provenance.calibration_payload_digest.as_deref()
                            == Some(old_digest.as_str())
                    {
                        provenance.calibration_payload_digest =
                            Some(profile.payload.payload_digest.clone());
                    }
                }
            }
        }
        project.roll.calibration_profile_id = Some(profile.profile_id.clone());
        persistence::upsert_calibration_profile(&tx, &profile)?;
    }
    if let Some(mut record) = project.scanner {
        record.profile.profile_id = uuid::Uuid::new_v4().to_string();
        project.roll.scanner_profile_id = Some(record.profile.profile_id.clone());
        persistence::insert_scanner_profile(&tx, &record)?;
    }
    persistence::insert_roll(&tx, &project.roll, usize::try_from(order)?)?;
    for (path, frame) in project.roll.image_paths.iter().zip(project.frames) {
        tx.execute("INSERT INTO image_states (roll_id,file_path,thumbnail_base64,embedded_thumb_base64,rendered_thumb_base64,params,geom,base_color,pipeline_state,math_version,raw_decode_version,updated_at) VALUES(?1,?2,COALESCE(?3,?4),?4,?3,?5,?6,?7,?8,?9,?10,strftime('%s','now'))",
            params![project.roll.roll_id,path,frame.rendered_thumbnail,frame.embedded_thumbnail,serde_json::to_string(&frame.params)?,serde_json::to_string(&frame.geometry)?,serde_json::to_string(&frame.base)?,serde_json::to_string(&frame.pipeline)?,persistence::MATH_VERSION,persistence::RAW_DECODE_VERSION])?;
    }
    tx.commit()?;
    Ok(project.roll)
}

#[tauri::command]
pub async fn save_portable_roll(roll_id: String) -> std::result::Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(dir) = rfd::FileDialog::new().pick_folder() else {
            return Ok(None);
        };
        let mut conn = persistence::open_connection().map_err(|e| e.to_string())?;
        save_project(&mut conn, &roll_id, &dir)
            .map(|p| Some(p.to_string_lossy().into_owned()))
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn open_portable_roll(
    state: tauri::State<'_, EngineState>,
) -> std::result::Result<Option<String>, String> {
    let project = tauri::async_runtime::spawn_blocking(|| {
        let Some(path) = rfd::FileDialog::new()
            .add_filter("NexFilm", &["nexfilm"])
            .pick_file()
        else {
            return Ok(None);
        };
        read_project(&path).map(Some).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())??;
    let Some(project) = project else {
        return Ok(None);
    };
    let _guard = state.roll_mutation.lock().await;
    let roll = tauri::async_runtime::spawn_blocking(move || {
        let mut db = persistence::open_connection().map_err(|e| e.to_string())?;
        install_project(&mut db, project).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())??;
    let id = roll.roll_id.clone();
    state.rolls.write().map_err(|e| e.to_string())?.push(roll);
    let db = persistence::open_connection().map_err(|e| e.to_string())?;
    crate::commands::restore_image_states(&state, &db, Some(&id))?;
    Ok(Some(id))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn portable_roll_moves_sources_and_keeps_edits_without_overwriting_existing_rolls() {
        let scratch = tempfile::tempdir().unwrap();
        let negative = scratch.path().join("negative.tiff");
        fs::write(&negative, b"source").unwrap();
        let source_path = negative.to_string_lossy().into_owned();
        let roll: Roll = serde_json::from_value(serde_json::json!({
            "roll_id":"roll", "date":"2026-12-04", "format":"135",
            "film_stock":"5207", "camera":"Z 7 2", "image_paths":[source_path]
        }))
        .unwrap();
        let mut tuning = TuningParams::default();
        tuning.frame.kind = crate::frame::FrameKind::Solid;
        tuning.frame.color = "#123456".to_owned();
        tuning.masks = serde_json::from_value(serde_json::json!([
            {"id":"m1","name":"Roof","components":[{"op":"add","kind":"luma","low":0.4,"high":1.0,"feather":0.1}],"adjustments":{"exposure":0.2}}
        ])).unwrap();
        let mut db = Connection::open_in_memory().unwrap();
        persistence::init_schema(&db).unwrap();
        persistence::insert_roll(&db, &roll, 0).unwrap();
        db.execute("INSERT INTO image_states (roll_id,file_path,params,geom,base_color) VALUES (?1,?2,?3,?4,?5)", params![
            roll.roll_id, source_path, serde_json::to_string(&tuning).unwrap(),
            serde_json::to_string(&GeometryState::default()).unwrap(),
            serde_json::to_string(&BaseColor::default()).unwrap()
        ]).unwrap();
        let manifest = save_project(&mut db, &roll.roll_id, scratch.path()).unwrap();
        let moved = scratch.path().join("moved");
        fs::rename(manifest.parent().unwrap(), &moved).unwrap();
        let project = read_project(&moved.join("roll.nexfilm")).unwrap();
        assert_eq!(project.frames[0].params.frame, tuning.frame);
        assert_eq!(project.frames[0].params.masks, tuning.masks);
        assert_eq!(fs::read(&project.roll.image_paths[0]).unwrap(), b"source");
        let restored = install_project(&mut db, project).unwrap();
        assert_ne!(restored.roll_id, roll.roll_id);
        assert_eq!(persistence::load_rolls(&db).unwrap().len(), 2);

        fs::write(&restored.image_paths[0], b"damaged").unwrap();
        assert!(read_project(&moved.join("roll.nexfilm")).is_err());
    }
}
