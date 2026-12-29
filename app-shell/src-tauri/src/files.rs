//! File access for the web view, always mediated by a native dialog the user answers.
//!
//! The web view never receives a path or general filesystem access: it gets back the text of the
//! one file the user picked (opened files are treated as untrusted input and size-limited before
//! the sidecar parses them defensively), or a yes/no for a save the user confirmed.
//!
//! A command that fails rejects with a `ShellError`, which the web view shows in the reader's language.

use std::io::Read;
use std::path::Path;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::{DialogExt, FilePath};

/// Molecule files larger than this are refused (the largest supported structures are far smaller).
pub const MAX_OPEN_BYTES: u64 = 64 * 1024 * 1024;
/// Exports larger than this are refused.
pub const MAX_SAVE_BYTES: usize = 256 * 1024 * 1024;

/// Why a command failed, for the web view (ui/src/lib/errors.ts): an object whose "code" names the message the
/// reader is shown, `error.code.<CODE>` in ui/src/locales/<lng>/common.json, with that message's parameters as its
/// other keys (ui/scripts/check-i18n.mjs checks each code has a message using only the keys sent with it); or,
/// for a failure no person can act on, a plain English text the web view shows as an unexpected error.
pub type ShellError = Value;

#[derive(Debug, Deserialize)]
pub struct Filter {
    name: String,
    extensions: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct OpenedFile {
    name: String,
    text: String,
}

fn clean_extensions(filter: &Filter) -> Vec<String> {
    filter
        .extensions
        .iter()
        .filter(|e| !e.is_empty() && e.len() <= 12 && e.chars().all(|c| c.is_ascii_alphanumeric()))
        .cloned()
        .collect()
}

fn into_path(picked: FilePath) -> Result<std::path::PathBuf, String> {
    picked.into_path().map_err(|e| format!("unsupported location: {e}"))
}

/// A file-type name for a native dialog, as the web view sent it in the reader's language: no control
/// characters, at most 100 characters, and `fallback` if nothing is left.
pub fn dialog_label(name: &str, fallback: &str) -> String {
    let cleaned: String = name.chars().filter(|c| !c.is_control()).take(100).collect();
    if cleaned.trim().is_empty() {
        fallback.to_string()
    } else {
        cleaned
    }
}

/// A bare file name: no directories, no control characters, sensible length.
pub fn safe_file_name(name: &str) -> String {
    let base = Path::new(name).file_name().and_then(|n| n.to_str()).unwrap_or("molecule");
    let cleaned: String = base.chars().filter(|c| !c.is_control() && !matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')).take(120).collect();
    if cleaned.trim().is_empty() || cleaned.starts_with('.') {
        "molecule".to_string()
    } else {
        cleaned
    }
}

fn too_large(size: u64, limit: u64) -> ShellError {
    json!({"code": "FILE_TOO_LARGE", "size": size.div_ceil(1_048_576), "limit": limit / 1_048_576})
}

fn unreadable(detail: impl std::fmt::Display) -> ShellError {
    json!({"code": "FILE_UNREADABLE", "detail": detail.to_string()})
}

/// Reads a regular file of at most `limit` bytes. Fixes F-08 (security review): FIFOs, devices
/// and directories report a size of 0, so a size check alone let a pick such as `/dev/zero` be
/// read until memory ran out. They are refused before anything is opened (opening a FIFO would
/// block), the opened handle is checked again, and the read itself stops one byte past the limit.
pub fn read_limited(path: &Path, limit: u64) -> Result<Vec<u8>, ShellError> {
    let not_regular = || unreadable("only regular files can be opened");
    let before = std::fs::metadata(path).map_err(unreadable)?;
    if !before.is_file() {
        return Err(not_regular());
    }
    let file = std::fs::File::open(path).map_err(unreadable)?;
    let meta = file.metadata().map_err(unreadable)?;
    if !meta.is_file() {
        return Err(not_regular());
    }
    if meta.len() > limit {
        return Err(too_large(meta.len(), limit));
    }
    let mut bytes = Vec::with_capacity(usize::try_from(meta.len()).unwrap_or(0));
    file.take(limit.saturating_add(1)).read_to_end(&mut bytes).map_err(unreadable)?;
    if bytes.len() as u64 > limit {
        return Err(too_large(bytes.len() as u64, limit));
    }
    Ok(bytes)
}

/// The text a file holds: UTF-8, or UTF-16 with its byte-order mark, which Windows PowerShell writes for
/// `orca job.inp > job.out`. Each byte of an older character set becomes U+FFFD, as in a browser: chemistry is
/// written in ASCII, and a name or a path with an ä or a ก is no reason to refuse a file. `None` for data that is
/// no text. The web view reads files by the same rules outside the shell (`textOf` in ui/src/lib/files.ts).
pub fn text_of(bytes: Vec<u8>) -> Option<String> {
    let utf16 = |units: &[u8], unit: fn([u8; 2]) -> u16| {
        let units = units.chunks_exact(2).map(|pair| unit([pair[0], pair[1]]));
        Some(char::decode_utf16(units).map(|c| c.unwrap_or(char::REPLACEMENT_CHARACTER)).collect())
    };
    match bytes.as_slice() {
        [0xff, 0xfe, rest @ ..] => utf16(rest, u16::from_le_bytes),
        [0xfe, 0xff, rest @ ..] => utf16(rest, u16::from_be_bytes),
        _ => match String::from_utf8(bytes) {
            Ok(text) => Some(text),
            Err(other) if other.as_bytes().contains(&0) => None,
            Err(other) => Some(String::from_utf8_lossy(other.as_bytes()).into_owned()),
        },
    }
}

#[tauri::command]
pub async fn open_text_file(app: AppHandle, filters: Vec<Filter>) -> Result<Option<OpenedFile>, ShellError> {
    let mut dialog = app.dialog().file();
    for filter in filters.iter().take(16) {
        let extensions = clean_extensions(filter);
        if !extensions.is_empty() {
            let refs: Vec<&str> = extensions.iter().map(String::as_str).collect();
            dialog = dialog.add_filter(dialog_label(&filter.name, &extensions.join(", ")), &refs);
        }
    }
    let Some(picked) = dialog.blocking_pick_file() else { return Ok(None) };
    let path = into_path(picked).map_err(unreadable)?;
    let bytes = read_limited(&path, MAX_OPEN_BYTES)?;
    let text = text_of(bytes).ok_or_else(|| json!({"code": "FILE_NOT_TEXT"}))?;
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("molecule").to_string();
    Ok(Some(OpenedFile { name, text }))
}

#[tauri::command]
pub async fn save_file(app: AppHandle, default_name: String, bytes: Vec<u8>, filters: Vec<Filter>) -> Result<bool, ShellError> {
    if bytes.len() > MAX_SAVE_BYTES {
        return Err(json!({"code": "EXPORT_TOO_LARGE", "limit": MAX_SAVE_BYTES / 1_048_576}));
    }
    let mut dialog = app.dialog().file().set_file_name(safe_file_name(&default_name));
    for filter in filters.iter().take(16) {
        let extensions = clean_extensions(filter);
        if !extensions.is_empty() {
            let refs: Vec<&str> = extensions.iter().map(String::as_str).collect();
            dialog = dialog.add_filter(dialog_label(&filter.name, &extensions.join(", ")), &refs);
        }
    }
    let Some(picked) = dialog.blocking_save_file() else { return Ok(false) };
    let unwritable = |detail: String| json!({"code": "FILE_UNWRITABLE", "detail": detail});
    let path = into_path(picked).map_err(unwritable)?;
    std::fs::write(&path, &bytes).map_err(|e| unwritable(e.to_string()))?;
    Ok(true)
}

/// The language-model file the user last picked in the native dialog. `ai.configure` may only
/// name this exact path, so the web view cannot point the model runtime at any other file.
#[derive(Default)]
pub struct PickedModel(pub Mutex<Option<String>>);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelChoice {
    name: String,
    path: String,
    size_bytes: u64,
}

/// True when the file starts with the GGUF magic number.
pub fn is_gguf(path: &Path) -> bool {
    let mut magic = [0u8; 4];
    std::fs::File::open(path).and_then(|mut f| f.read_exact(&mut magic)).is_ok() && &magic == b"GGUF"
}

/// `filter_name` names the file type in the dialog, in the reader's language ("GGUF language model").
#[tauri::command]
pub async fn choose_model(app: AppHandle, picked: State<'_, PickedModel>, filter_name: String) -> Result<Option<ModelChoice>, ShellError> {
    let dialog = app.dialog().file().add_filter(dialog_label(&filter_name, "GGUF"), &["gguf"]);
    let Some(file) = dialog.blocking_pick_file() else { return Ok(None) };
    let model_unreadable = |detail: String| json!({"code": "MODEL_UNREADABLE", "detail": detail});
    let path = into_path(file).map_err(model_unreadable)?;
    let path = path.canonicalize().map_err(|e| model_unreadable(e.to_string()))?;
    let meta = std::fs::metadata(&path).map_err(|e| model_unreadable(e.to_string()))?;
    let gguf_extension = path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("gguf"));
    if !meta.is_file() || !gguf_extension || !is_gguf(&path) {
        return Err(json!({"code": "MODEL_NOT_GGUF"}));
    }
    let path_text = path.to_str().ok_or_else(|| model_unreadable("the file's path is not valid Unicode".into()))?.to_string();
    *picked.0.lock().map_err(|_| Value::from("model state poisoned"))? = Some(path_text.clone());
    let name = path.file_stem().and_then(|n| n.to_str()).unwrap_or("model").to_string();
    Ok(Some(ModelChoice { name, path: path_text, size_bytes: meta.len() }))
}

#[cfg(test)]
mod tests {
    use super::{dialog_label, read_limited, safe_file_name, text_of};
    use std::time::Instant;

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("mf-files-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn regular_files_within_the_limit_are_read() {
        let dir = temp_dir("ok");
        let file = dir.join("benzene.smi");
        std::fs::write(&file, b"c1ccccc1 benzene\n").unwrap();
        assert_eq!(read_limited(&file, 1024).unwrap(), b"c1ccccc1 benzene\n");
        assert_eq!(read_limited(&file, 17).unwrap().len(), 17, "a file exactly at the limit is accepted");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn files_over_the_limit_and_directories_are_refused() {
        let dir = temp_dir("big");
        let file = dir.join("big.sdf");
        std::fs::write(&file, vec![b'C'; 2048]).unwrap();
        let too_large = read_limited(&file, 1024).unwrap_err();
        assert_eq!(too_large["code"], "FILE_TOO_LARGE");
        assert_eq!((too_large["size"].as_u64(), too_large["limit"].as_u64()), (Some(1), Some(0)), "sizes in MB, the size rounded up");
        let folder = read_limited(&dir, 1024).unwrap_err();
        assert_eq!(folder["code"], "FILE_UNREADABLE");
        assert!(folder["detail"].as_str().unwrap().contains("regular files"));
        let missing = read_limited(&dir.join("missing.sdf"), 1024).unwrap_err();
        assert_eq!(missing["code"], "FILE_UNREADABLE", "the system's reason is sent as the detail: {missing}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    // Audit round 60: one letter outside UTF-8, or the UTF-16 that PowerShell writes, made a file impossible to open.
    #[test]
    fn text_in_other_encodings_is_read_and_data_is_refused() {
        let text = |bytes: &[u8]| text_of(bytes.to_vec());
        assert_eq!(text("CCO éthanol เอทานอล".as_bytes()).as_deref(), Some("CCO éthanol เอทานอล"));
        assert_eq!(text(b"C:\\Users\\M\xfcller\\job.gjf").as_deref(), Some("C:\\Users\\M\u{fffd}ller\\job.gjf"));
        assert_eq!(text(b"\xe0\xa1\xc5.xyz").as_deref(), Some("\u{fffd}\u{fffd}.xyz"), "Thai in code page 874");
        let wide = "O R C A é ก 𝛼\r\n";
        let little: Vec<u8> = wide.encode_utf16().flat_map(u16::to_le_bytes).collect();
        let big: Vec<u8> = wide.encode_utf16().flat_map(u16::to_be_bytes).collect();
        assert_eq!(text(&[&[0xff, 0xfe][..], &little].concat()).as_deref(), Some(wide));
        assert_eq!(text(&[&[0xfe, 0xff][..], &big].concat()).as_deref(), Some(wide));
        assert_eq!(text(&[0xff, 0xfe, b'C', 0, 0x00, 0xd8, b'O']).as_deref(), Some("C\u{fffd}"), "half a letter and half a unit");
        assert_eq!(text(b"PK\x03\x04\x14\0\x08\x08\xb5\xff"), None, "a spreadsheet, say");
        assert_eq!(text(b"").as_deref(), Some(""));
    }

    // F-08 regression: special files are refused at once instead of being read without bound.
    #[cfg(unix)]
    #[test]
    fn devices_and_fifos_are_refused_without_reading() {
        let started = Instant::now();
        let regular_only = |path: &std::path::Path| {
            let err = read_limited(path, 1024).unwrap_err();
            err["code"] == "FILE_UNREADABLE" && err["detail"].as_str().is_some_and(|d| d.contains("regular files"))
        };
        assert!(regular_only(std::path::Path::new("/dev/zero")));
        let dir = temp_dir("fifo");
        let fifo = dir.join("pipe.sdf");
        let made = std::process::Command::new("mkfifo").arg(&fifo).status().map(|s| s.success()).unwrap_or(false);
        if made {
            // Opening a FIFO with no writer would block forever: it must be refused before that.
            assert!(regular_only(&fifo));
        }
        let link = dir.join("zero.sdf");
        std::os::unix::fs::symlink("/dev/zero", &link).unwrap();
        assert!(regular_only(&link), "symlinks are followed and checked");
        assert!(started.elapsed().as_secs() < 5);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn file_names_are_reduced_to_a_bare_name() {
        assert_eq!(safe_file_name("../../etc/passwd"), "passwd");
        assert_eq!(safe_file_name("aspirin-report.pdf"), "aspirin-report.pdf");
        assert_eq!(safe_file_name(".hidden"), "molecule");
        assert_eq!(safe_file_name(""), "molecule");
        assert_eq!(safe_file_name("a<b>c?.sdf"), "abc.sdf");
    }

    #[test]
    fn dialog_labels_are_the_readers_words_without_control_characters() {
        assert_eq!(dialog_label("Molekül-Dateien", "sdf"), "Molekül-Dateien");
        assert_eq!(dialog_label("ไฟล์โมเลกุล\u{0}\n", "sdf"), "ไฟล์โมเลกุล");
        assert_eq!(dialog_label(" \t", "sdf, mol"), "sdf, mol");
        assert_eq!(dialog_label(&"分".repeat(500), "x").chars().count(), 100);
    }
}
