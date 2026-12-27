//! The importer has its own process. Give the key only to that process, over stdin.
use serde::Deserialize;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Config {
    node: PathBuf,
    importer_dir: PathBuf,
    worlds: Vec<String>,
}

#[derive(Default)]
struct Worker(Mutex<Option<Child>>);

#[cfg(windows)]
fn protect(input: &[u8], encrypt: bool) -> io::Result<Vec<u8>> {
    use windows::Win32::Foundation::{HLOCAL, LocalFree};
    use windows::Win32::Security::Cryptography::{CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData};
    let data = CRYPT_INTEGER_BLOB { cbData: input.len().try_into().map_err(io::Error::other)?, pbData: input.as_ptr().cast_mut() };
    let mut output = CRYPT_INTEGER_BLOB::default();
    // DPAPI reads the borrowed bytes synchronously. Copy its allocated buffer before LocalFree.
    unsafe {
        if encrypt {
            CryptProtectData(&data, None, None, None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut output)
        } else {
            CryptUnprotectData(&data, None, None, None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut output)
        }.map_err(io::Error::other)?;
        let bytes = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        let _ = LocalFree(Some(HLOCAL(output.pbData.cast())));
        Ok(bytes)
    }
}

#[cfg(not(windows))]
fn protect(_: &[u8], _: bool) -> io::Result<Vec<u8>> {
    Err(io::Error::other("Cozy key storage requires Windows"))
}

fn dir(app: &AppHandle) -> io::Result<PathBuf> {
    app.path().app_config_dir().map_err(io::Error::other)
}

fn launch(app: &AppHandle, folder: &Path, key: &[u8]) -> io::Result<()> {
    let config: Config = serde_json::from_slice(&fs::read(folder.join("niadb-poll.json"))?)?;
    if !config.node.is_absolute() || !config.importer_dir.is_absolute() {
        return Err(io::Error::other("Expected absolute importer paths"));
    }
    let state = app.state::<Worker>();
    let mut worker = state.0.lock().map_err(|_| io::Error::other("Worker unavailable"))?;
    if let Some(mut previous) = worker.take() {
        drop(previous.stdin.take());
        previous.wait()?;
    }
    crate::files::write_atomically(&folder.join("cozy-status.txt"), b"Checking Cozy Markets...")?;
    let mut cmd = Command::new(config.node);
    cmd.arg(config.importer_dir.join("poll-cozy.mjs"))
        .arg(folder)
        .args(config.worlds)
        .current_dir(config.importer_dir)
        .stdin(Stdio::piped())
        .stdout(fs::File::create(folder.join("cozy-poll.log"))?)
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(windows::Win32::System::Threading::CREATE_NO_WINDOW.0);
    }
    let mut child = cmd.spawn()?;
    let stdin = child.stdin.as_mut().expect("piped");
    stdin.write_all(key)?;
    stdin.write_all(b"\n")?;
    *worker = Some(child);
    Ok(())
}

pub fn start(app: &AppHandle) {
    app.manage(Worker::default());
    let Ok(folder) = dir(app) else { return };
    let file = folder.join("cozy-key.dpapi");
    if !file.exists() { return; }
    if let Err(e) = fs::read(file).and_then(|blob| protect(&blob, false)).and_then(|key| launch(app, &folder, &key)) {
        crate::errors::error!("Cozy Markets startup: {e}");
        let _ = crate::files::write_atomically(&folder.join("cozy-status.txt"), b"Could not start Cozy Markets. Check the importer and save the key again.");
    }
}

#[tauri::command]
pub fn set_cozy_key(app: AppHandle, window: tauri::WebviewWindow, key: String) -> Result<(), String> {
    if window.label() != "settings" { return Err("Use Settings.".into()); }
    let key = key.trim();
    if !key.starts_with("cozy_") || !(10..=512).contains(&key.len()) || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
        return Err("Enter the full Cozy API key starting with cozy_.".into());
    }
    let folder = dir(&app).map_err(|e| e.to_string())?;
    let protected = protect(key.as_bytes(), true).map_err(|_| "Windows could not protect the key.")?;
    crate::files::write_atomically(&folder.join("cozy-key.dpapi"), &protected).map_err(|e| e.to_string())?;
    launch(&app, &folder, key.as_bytes()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn cozy_status(app: AppHandle) -> String {
    let Ok(folder) = dir(&app) else { return "Settings folder unavailable.".into() };
    if !folder.join("cozy-key.dpapi").exists() {
        return "Add your key to start. Old NiaDB prices are no longer updated.".into();
    }
    if let Ok(mut guard) = app.state::<Worker>().0.lock()
        && let Some(child) = guard.as_mut()
        && let Ok(Some(status)) = child.try_wait()
        && !status.success() {
        return "Cozy importer stopped. Check the installation.".into();
    }
    fs::read_to_string(folder.join("cozy-status.txt")).unwrap_or_else(|_| "Waiting for prices...".into())
}

fn item_url(folder: &Path, game_id: &str) -> Option<String> {
    let game_id = format!("{:08}", game_id.parse::<u32>().ok()?);
    for world in ["windia", "zenith"] {
        let Ok(data) = fs::read(folder.join(format!("cozy-{world}-links.json"))) else { continue };
        let Ok(ids) = serde_json::from_slice::<serde_json::Value>(&data) else { continue };
        if let Some(id) = ids[&game_id].as_u64().filter(|i| *i > 0) {
            return Some(format!("https://cozy.markets/items/{id}"));
        }
    }
    None
}

#[tauri::command]
pub fn open_cozy(app: AppHandle, item: Option<String>, developers: Option<bool>) {
    let url = if developers == Some(true) {
        "https://cozy.markets/developers".to_string()
    } else {
        item.and_then(|id| item_url(&dir(&app).ok()?, &id)).unwrap_or_else(|| "https://cozy.markets/items".to_string())
    };
    crate::open_in_browser(&app, &url);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cozy_links_only_accept_numbers_from_the_mapping() {
        let tmp = tempfile::tempdir().unwrap();
        fs::write(tmp.path().join("cozy-windia-links.json"), br#"{"04000001": 99, "04000003":"https://example.org"}"#).unwrap();
        assert_eq!(item_url(tmp.path(), "4000001").as_deref(), Some("https://cozy.markets/items/99"));
        assert!(item_url(tmp.path(), "04000003").is_none());
        assert!(item_url(tmp.path(), "unknown").is_none());
    }

    #[cfg(windows)]
    #[test]
    fn cozy_key_roundtrip() {
        let key = b"cozy_synthetic";
        let sealed = protect(key, true).unwrap();
        assert_ne!(sealed, key);
        assert_eq!(protect(&sealed, false).unwrap(), key);
    }
}
