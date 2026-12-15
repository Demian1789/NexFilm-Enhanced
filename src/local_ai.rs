use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::Mutex;
use tauri::{path::BaseDirectory, Manager};

#[derive(Default)]
pub struct LocalAi(Mutex<Option<Worker>>);

struct Worker {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}

impl Worker {
    fn start(root: &Path) -> Result<Self, String> {
        let mut command = Command::new(root.join("python").join("python.exe"));
        command
            .args(["-I", "-B", "-u"])
            .arg(root.join("worker.py"))
            .arg(root.join("models"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let mut child = command
            .spawn()
            .map_err(|error| format!("Could not start offline AI: {error}"))?;
        let input = child.stdin.take().unwrap();
        let output = BufReader::new(child.stdout.take().unwrap());
        Ok(Self {
            child,
            input,
            output,
        })
    }

    fn send(&mut self, message: &Value) -> Result<Value, String> {
        serde_json::to_writer(&mut self.input, message).map_err(|error| error.to_string())?;
        self.input
            .write_all(b"\n")
            .map_err(|error| error.to_string())?;
        self.input.flush().map_err(|error| error.to_string())?;
        let mut reply = String::new();
        let bytes = self
            .output
            .read_line(&mut reply)
            .map_err(|error| error.to_string())?;
        if bytes == 0 {
            return Err("The offline AI process exited unexpectedly".into());
        }
        serde_json::from_str(&reply).map_err(|error| error.to_string())
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn bundle_root(app: &tauri::AppHandle) -> Option<PathBuf> {
    let root = app
        .path()
        .resolve("assets/ai-runtime", BaseDirectory::Resource)
        .ok();
    let has_worker = |path: &PathBuf| {
        path.join("worker.py").is_file() && path.join("python/python.exe").is_file()
    };
    if let Some(root) = root.filter(has_worker) {
        return Some(root);
    }
    if cfg!(debug_assertions) {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("assets/ai-runtime");
        if has_worker(&root) {
            return Some(root);
        }
    }
    None
}

#[tauri::command]
pub async fn infer_local_mask(
    app: tauri::AppHandle,
    image: Option<String>,
    request: Value,
    source_image_id: Option<String>,
) -> Result<Value, String> {
    if image.as_ref().is_some_and(|data| data.len() > 20_000_000) {
        return Err("AI preview is too large".into());
    }
    let kind = request
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let Some(root) = bundle_root(&app) else {
        return if kind == "status" {
            Ok(json!({ "object": false, "semantic": false, "depth": false }))
        } else {
            Err("The offline AI model bundle is unavailable".into())
        };
    };
    tauri::async_runtime::spawn_blocking(move || {
        let source_path = if request.get("kind").and_then(Value::as_str) == Some("depth") {
            source_image_id.as_deref().and_then(|id| {
                let state = app.state::<nexfilm_engine::app_state::EngineState>();
                let entry = state.items.get(id)?;
                let item = entry.read().ok()?;
                let extension = Path::new(&item.file_path).extension()?.to_str()?;
                (extension.eq_ignore_ascii_case("jpg") || extension.eq_ignore_ascii_case("jpeg"))
                    .then(|| item.file_path.clone())
            })
        } else {
            None
        };
        let ai = app.state::<LocalAi>();
        let mut worker =
            ai.0.lock()
                .map_err(|_| "Offline AI worker is unavailable")?;
        if worker.is_none() {
            *worker = Some(Worker::start(&root)?);
        }
        let response = worker
            .as_mut()
            .unwrap()
            .send(&json!({ "image": image, "request": request, "sourcePath": source_path }));
        let response = match response {
            Ok(response) => response,
            Err(error) => {
                *worker = None;
                return Err(error);
            }
        };
        if let Some(error) = response.get("error").and_then(Value::as_str) {
            return Err(error.to_owned());
        }
        Ok(response)
    })
    .await
    .map_err(|error| error.to_string())?
}
