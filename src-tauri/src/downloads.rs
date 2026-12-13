//! Offline VOD library. Only completed, app-owned files can be played or removed.
//! Stream URLs, portal commands and subscription credentials are never written to the index.
use std::{collections::HashMap, path::{Path, PathBuf}, sync::{Arc, Mutex}, time::Duration};
use serde::{Deserialize, Serialize};
use tauri::{Manager, State};
use tokio::io::AsyncWriteExt;

const MAX_FILE_BYTES: u64 = 100 * 1024 * 1024 * 1024;
const MAX_ENTRIES: usize = 1000;

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Context { pub query: String, pub season: Option<u32>, pub episode: Option<u32> }

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub id: String,
    pub title: String,
    pub source_key: String,
    pub context: Context,
    pub status: String,
    pub bytes: u64,
    pub total_bytes: Option<u64>,
    pub extension: String,
    pub created_at: i64,
    pub error: Option<String>,
    pub subtitle_id: Option<String>,
    pub subtitle_label: String,
    pub subtitle_delay: f64,
}

#[derive(Default)]
struct Store {
    loaded: bool,
    entries: HashMap<String, Entry>,
    tasks: HashMap<String, tauri::async_runtime::JoinHandle<()>>,
}

#[derive(Default)]
pub struct DownloadManager { inner: Arc<Mutex<Store>> }

fn root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|_| "Download folder unavailable.")?.join("downloads"))
}

fn valid_id(id: &str) -> bool { id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()) }
fn valid_extension(ext: &str) -> bool { ["mp4", "mkv", "webm", "avi", "mov", "ts"].contains(&ext) }
fn active(status: &str) -> bool { matches!(status, "downloading" | "cancelling") }

fn persist(dir: &Path, entry: &Entry) -> Result<(), String> {
    let data = serde_json::to_vec(entry).map_err(|_| "Could not encode download details.")?;
    let temp = dir.join(format!("{}.json.tmp", entry.id));
    std::fs::write(&temp, data).map_err(|_| "Could not save download details. Check free disk space.")?;
    std::fs::rename(&temp, dir.join(format!("{}.json", entry.id))).map_err(|_| "Could not save download details.".to_string())
}

fn load(dir: &Path, store: &mut Store) -> Result<(), String> {
    if store.loaded { return Ok(()); }
    std::fs::create_dir_all(dir).map_err(|_| "Could not create download folder.")?;
    crate::secret_store::restrict_permissions(&dir.join("library"));
    for file in std::fs::read_dir(dir).map_err(|_| "Could not read the offline library.")? {
        let Ok(file) = file else { continue };
        let path = file.path();
        if path.extension().and_then(|v| v.to_str()) != Some("json") || file.metadata().map(|m| m.len() > 64 * 1024).unwrap_or(true) { continue; }
        let Some(id) = path.file_stem().and_then(|v| v.to_str()) else { continue };
        if !valid_id(id) { continue; }
        let Ok(data) = std::fs::read(&path) else { continue };
        let Ok(mut entry) = serde_json::from_slice::<Entry>(&data) else { continue };
        if entry.id != id || !valid_extension(&entry.extension) || store.entries.len() >= MAX_ENTRIES { continue; }
        if active(&entry.status) {
            // Partial files are never advertised as playable after a crash or app exit.
            let _ = std::fs::remove_file(dir.join(format!("{id}.part")));
            entry.status = "failed".into();
            entry.bytes = 0;
            entry.error = Some("Download interrupted when the application closed. Download it again from the catalogue.".into());
            persist(dir, &entry)?;
        }
        store.entries.insert(entry.id.clone(), entry);
    }
    store.loaded = true;
    Ok(())
}

pub fn file_path(app: &tauri::AppHandle, manager: &DownloadManager, id: &str) -> Result<PathBuf, String> {
    if !valid_id(id) { return Err("Invalid download ID.".into()); }
    let dir = root(app)?;
    let mut store = manager.inner.lock().map_err(|_| "Offline library unavailable.")?;
    load(&dir, &mut store)?;
    let entry = store.entries.get(id).filter(|e| e.status == "complete").ok_or("This download is not complete.")?;
    let path = std::fs::canonicalize(dir.join(format!("{id}.{}", entry.extension))).map_err(|_| "Downloaded file is missing. Download it again.")?;
    let parent = std::fs::canonicalize(&dir).map_err(|_| "Download folder unavailable.")?;
    if !path.starts_with(parent) || !path.is_file() || path.metadata().map_err(|_| "Downloaded file unavailable.")?.len() != entry.bytes {
        return Err("Downloaded file changed or is incomplete. Download it again.".into());
    }
    Ok(path)
}

/// Recognize a complete video container instead of saving an error page or a playlist as a movie.
fn container(content_type: &str, bytes: &[u8], url: &url::Url) -> Result<&'static str, String> {
    let text = String::from_utf8_lossy(bytes);
    let text = text.trim_start_matches('\u{feff}').trim_start();
    let mime = content_type.to_ascii_lowercase();
    if mime.contains("mpegurl") || mime.contains("dash+xml") || text.starts_with("#EXTM3U") || text.starts_with("<MPD") {
        return Err("This source uses segmented HLS/DASH. Offline download currently requires a complete video file.".into());
    }
    if bytes.len() >= 12 && [&b"ftyp"[..], &b"moov"[..], &b"mdat"[..], &b"wide"[..]].contains(&&bytes[4..8]) { return Ok("mp4"); }
    if bytes.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) {
        return Ok(if mime.contains("webm") || url.path().to_ascii_lowercase().ends_with(".webm") { "webm" } else { "mkv" });
    }
    if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"AVI " { return Ok("avi"); }
    if bytes.len() > 188 && bytes[0] == 0x47 && bytes[188] == 0x47 { return Ok("ts"); }
    Err("The server did not return a supported video file (MP4, MKV, WebM, AVI or MPEG-TS).".into())
}

async fn transfer(dir: &Path, id: &str, sub: crate::models::Subscription, request: crate::models::VodPlayRequest, shared: &Arc<Mutex<Store>>) -> Result<(), String> {
    let target = crate::providers::resolve_vod_stream(&sub, &request).await.map_err(crate::err)?;
    transfer_url(dir, id, &target, shared).await
}

async fn transfer_url(dir: &Path, id: &str, target: &str, shared: &Arc<Mutex<Store>>) -> Result<(), String> {
    let url = url::Url::parse(&target).map_err(|_| "Invalid download source.")?;
    if !matches!(url.scheme(), "http" | "https") { return Err("This source does not support HTTP downloads.".into()); }
    let client = reqwest::Client::builder()
        .user_agent("VLC/3.0.21 LibVLC/3.0.21")
        .connect_timeout(Duration::from_secs(15)).read_timeout(Duration::from_secs(30))
        .timeout(Duration::from_secs(12 * 60 * 60)).referer(false)
        .redirect(crate::security::safe_redirect_policy()).build().map_err(|_| "Could not initialize download.")?;
    let mut response = client.get(url).send().await.map_err(|_| "Could not reach the download source. Check your connection.")?;
    if response.status() != reqwest::StatusCode::OK { return Err(format!("Download source returned HTTP {}.", response.status().as_u16())); }
    let mime = response.headers().get(reqwest::header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let total = response.content_length().filter(|n| *n > 0).ok_or("The source does not provide a complete file size. This stream cannot be saved reliably for offline viewing.")?;
    if total > MAX_FILE_BYTES { return Err("This video exceeds the 100 GB per-file download limit.".into()); }
    let final_url = response.url().clone();
    let mut first = Vec::new();
    while first.len() < 1024 {
        match response.chunk().await.map_err(|_| "Download interrupted. Check your connection.")? {
            Some(chunk) => first.extend_from_slice(&chunk),
            None => break,
        }
    }
    let extension = container(&mime, &first, &final_url)?;
    {
        let mut store = shared.lock().map_err(|_| "Offline library unavailable.")?;
        let entry = store.entries.get_mut(id).ok_or("Download removed.")?;
        if entry.status != "downloading" { return Err("Download cancelled.".into()); }
        entry.total_bytes = Some(total);
        entry.extension = extension.into();
        persist(dir, entry)?;
    }
    let part = dir.join(format!("{id}.part"));
    let mut file = tokio::fs::OpenOptions::new().create_new(true).write(true).open(&part).await.map_err(|_| "Could not create video file. Check free disk space and folder permissions.")?;
    let mut bytes = 0_u64;
    let mut chunk = Some(first);
    while let Some(data) = chunk {
        bytes = bytes.checked_add(data.len() as u64).ok_or("Video file is too large.")?;
        if bytes > total || bytes > MAX_FILE_BYTES { return Err("The source sent more data than its declared file size.".into()); }
        file.write_all(&data).await.map_err(|_| "Could not write video. Check free disk space.")?;
        {
            let mut store = shared.lock().map_err(|_| "Offline library unavailable.")?;
            let entry = store.entries.get_mut(id).ok_or("Download removed.")?;
            if entry.status != "downloading" { return Err("Download cancelled.".into()); }
            entry.bytes = bytes;
        }
        chunk = response.chunk().await.map_err(|_| "Download interrupted. Download it again when the connection is stable.")?.map(|b| b.to_vec());
    }
    if bytes != total { return Err("Download incomplete: the source closed before the complete video arrived.".into()); }
    file.sync_all().await.map_err(|_| "Could not finish saving the video. Check free disk space.")?;
    drop(file);
    let mut store = shared.lock().map_err(|_| "Offline library unavailable.")?;
    let entry = store.entries.get_mut(id).ok_or("Download removed.")?;
    if entry.status != "downloading" { return Err("Download cancelled.".into()); }
    std::fs::rename(part, dir.join(format!("{id}.{extension}"))).map_err(|_| "Could not finish saving the video.")?;
    entry.status = "complete".into();
    if let Err(error) = persist(dir, entry) {
        entry.status = "failed".into();
        let _ = std::fs::remove_file(dir.join(format!("{id}.{extension}")));
        return Err(error);
    }
    Ok(())
}

fn finish_failure(dir: &Path, id: &str, shared: &Arc<Mutex<Store>>, result: Result<(), String>) {
    if let Err(error) = result {
        let _ = std::fs::remove_file(dir.join(format!("{id}.part")));
        if let Ok(mut store) = shared.lock() {
            if let Some(entry) = store.entries.get_mut(id).filter(|e| e.status == "downloading") {
                entry.status = "failed".into(); entry.bytes = 0; entry.error = Some(error);
                let _ = persist(dir, entry);
            }
        }
    }
}

#[tauri::command(async)]
pub fn download_list(app: tauri::AppHandle, manager: State<DownloadManager>) -> Result<Vec<Entry>, String> {
    let mut store = manager.inner.lock().map_err(|_| "Offline library unavailable.")?;
    load(&root(&app)?, &mut store)?;
    let mut entries: Vec<_> = store.entries.values().cloned().collect();
    entries.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(entries)
}

#[tauri::command(async)]
pub fn download_start(app: tauri::AppHandle, state: State<crate::AppState>, manager: State<DownloadManager>, subscription_id: i64, request: crate::models::VodPlayRequest, title: String, context: Context, subtitle_id: Option<String>, subtitle_label: String, subtitle_delay: f64) -> Result<Entry, String> {
    if title.trim().is_empty() || title.len() > 512 || context.query.len() > 256 || !matches!(request.kind.as_str(), "movie" | "episode") || request.id.len() > 256 || subtitle_label.len() > 1024 || !subtitle_delay.is_finite() || subtitle_delay.abs() > 600.0 {
        return Err("Invalid download details.".into());
    }
    let subtitle = subtitle_id.as_deref().map(|id| crate::subtitles::load_cached(&app, id)).transpose()?;
    let sub = crate::subscription_by_id(&state, subscription_id)?;
    let dir = root(&app)?;
    let mut store = manager.inner.lock().map_err(|_| "Offline library unavailable.")?;
    load(&dir, &mut store)?;
    let key = format!("{subscription_id}|{}|{}|{}", request.kind, request.id, request.episode_number.map(|v| v.to_string()).unwrap_or_default());
    if let Some(entry) = store.entries.values().find(|e| e.source_key == key && (active(&e.status) || e.status == "complete")) { return Ok(entry.clone()); }
    if store.entries.values().filter(|e| active(&e.status)).count() >= 2 { return Err("Two downloads are already running. Wait for one to finish or cancel it first.".into()); }
    if store.entries.len() >= MAX_ENTRIES { return Err("Offline library is full. Remove an old download first.".into()); }
    let entry = Entry { id: crate::security::random_token(), title: title.trim().into(), source_key: key, context,
        status: "downloading".into(), bytes: 0, total_bytes: None, extension: "mp4".into(), created_at: chrono::Utc::now().timestamp(), error: None,
        subtitle_id, subtitle_label, subtitle_delay };
    if let Some(subtitle) = subtitle { std::fs::write(dir.join(format!("{}.srt", entry.id)), subtitle.content).map_err(|_| "Could not save the offline subtitle.")?; }
    persist(&dir, &entry)?;
    store.entries.insert(entry.id.clone(), entry.clone());
    let shared = Arc::clone(&manager.inner);
    let id = entry.id.clone();
    let task = tauri::async_runtime::spawn(async move {
        let result = transfer(&dir, &id, sub, request, &shared).await;
        finish_failure(&dir, &id, &shared, result);
    });
    store.tasks.insert(entry.id.clone(), task);
    Ok(entry)
}

#[tauri::command]
pub async fn download_cancel(app: tauri::AppHandle, manager: State<'_, DownloadManager>, id: String) -> Result<(), String> {
    if !valid_id(&id) { return Err("Invalid download ID.".into()); }
    let dir = root(&app)?;
    let task = {
        let mut store = manager.inner.lock().map_err(|_| "Offline library unavailable.")?;
        let entry = store.entries.get_mut(&id).ok_or("Download not found.")?;
        if entry.status != "downloading" { return Err("This download is no longer running.".into()); }
        entry.status = "cancelling".into();
        store.tasks.remove(&id)
    };
    if let Some(task) = task { task.abort(); let _ = task.await; }
    let part = dir.join(format!("{id}.part"));
    let cleanup = if part.exists() { std::fs::remove_file(part).map_err(|_| "Could not remove the partial download.".to_string()) } else { Ok(()) };
    let mut store = manager.inner.lock().map_err(|_| "Offline library unavailable.")?;
    let entry = store.entries.get_mut(&id).ok_or("Download not found.")?;
    entry.status = "cancelled".into(); entry.bytes = 0;
    persist(&dir, entry)?;
    cleanup
}

#[tauri::command(async)]
pub fn download_delete(app: tauri::AppHandle, manager: State<DownloadManager>, id: String) -> Result<(), String> {
    if !valid_id(&id) { return Err("Invalid download ID.".into()); }
    let dir = root(&app)?;
    let mut store = manager.inner.lock().map_err(|_| "Offline library unavailable.")?;
    load(&dir, &mut store)?;
    let entry = store.entries.get(&id).ok_or("Download not found.")?;
    if active(&entry.status) { return Err("Cancel this download before removing it.".into()); }
    for name in [format!("{id}.{}", entry.extension), format!("{id}.part"), format!("{id}.json.tmp"), format!("{id}.srt")] {
        let path = dir.join(name);
        if path.exists() { std::fs::remove_file(path).map_err(|_| "Could not remove the video file. Close it in the player first.")?; }
    }
    std::fs::remove_file(dir.join(format!("{id}.json"))).map_err(|_| "Could not remove download details.")?;
    store.entries.remove(&id); store.tasks.remove(&id);
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Playback { pub stream: crate::media_proxy::DirectStream, pub entry: Entry, pub subtitle: Option<crate::subtitles::Subtitle> }

#[tauri::command]
pub async fn download_play(app: tauri::AppHandle, manager: State<'_, DownloadManager>, id: String) -> Result<Playback, String> {
    let path = file_path(&app, &manager, &id)?;
    let entry = manager.inner.lock().map_err(|_| "Offline library unavailable.")?.entries.get(&id).cloned().ok_or("Download not found.")?;
    let subtitle = if entry.subtitle_id.is_some() {
        let path = root(&app)?.join(format!("{id}.srt"));
        if path.metadata().map(|m| m.len() <= 4 * 1024 * 1024).unwrap_or(false) {
            std::fs::read_to_string(path).ok().and_then(|text| crate::subtitles::store(&app, text).ok())
        } else { None }
    } else { None };
    Ok(Playback { stream: crate::media_proxy::prepare_local(path, &id).await.map_err(crate::err)?, entry, subtitle })
}

#[tauri::command(async)]
pub fn download_set_subtitle(app: tauri::AppHandle, manager: State<DownloadManager>, id: String, subtitle_id: Option<String>, label: String, delay: f64) -> Result<(), String> {
    if !valid_id(&id) || label.len() > 1024 || !delay.is_finite() || delay.abs() > 600.0 { return Err("Invalid offline subtitle details.".into()); }
    let subtitle = subtitle_id.as_deref().map(|id| crate::subtitles::load_cached(&app, id)).transpose()?;
    let dir = root(&app)?;
    let mut store = manager.inner.lock().map_err(|_| "Offline library unavailable.")?;
    load(&dir, &mut store)?;
    let entry = store.entries.get_mut(&id).ok_or("Download not found.")?;
    if let Some(subtitle) = subtitle {
        std::fs::write(dir.join(format!("{id}.srt")), subtitle.content).map_err(|_| "Could not save offline subtitle.")?;
    } else {
        let path = dir.join(format!("{id}.srt"));
        if path.exists() { std::fs::remove_file(path).map_err(|_| "Could not remove offline subtitle.")?; }
    }
    entry.subtitle_id = subtitle_id; entry.subtitle_label = label; entry.subtitle_delay = delay;
    persist(&dir, entry)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_entry(id: &str) -> Entry {
        Entry { id: id.into(), title: "Offline test".into(), source_key: "1|movie|1|".into(), context: Context::default(), status: "downloading".into(), bytes: 0, total_bytes: None, extension: "mp4".into(), created_at: 0, error: None, subtitle_id: None, subtitle_label: String::new(), subtitle_delay: 0.0 }
    }

    fn clean_test(dir: &Path, id: &str) {
        for suffix in ["part", "mp4", "json", "json.tmp"] { let _ = std::fs::remove_file(dir.join(format!("{id}.{suffix}"))); }
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn persists_complete_files_and_cleans_up_truncated_transfers() {
        use std::io::{Read, Write};
        for truncated in [false, true] {
            let id = crate::security::random_token();
            let dir = std::env::temp_dir().join(format!("tuxplayerx-download-test-{id}"));
            std::fs::create_dir(&dir).unwrap();
            let entry = test_entry(&id);
            persist(&dir, &entry).unwrap();
            let shared = Arc::new(Mutex::new(Store::default()));
            shared.lock().unwrap().entries.insert(id.clone(), entry);
            let mut body = vec![0_u8; 8192]; body[4..8].copy_from_slice(b"ftyp");
            let expected = body.clone();
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            let upstream = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                let mut head = [0_u8; 4096]; let _ = stream.read(&mut head).unwrap();
                let length = body.len() + if truncated { 100 } else { 0 };
                write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n").unwrap();
                stream.write_all(&body).unwrap();
            });
            let result = tauri::async_runtime::block_on(transfer_url(&dir, &id, &format!("http://127.0.0.1:{port}/movie"), &shared));
            assert_eq!(result.is_err(), truncated);
            finish_failure(&dir, &id, &shared, result);
            upstream.join().unwrap();
            let entry = shared.lock().unwrap().entries[&id].clone();
            assert_eq!(entry.status, if truncated { "failed" } else { "complete" });
            assert!(!dir.join(format!("{id}.part")).exists());
            if !truncated { assert_eq!(std::fs::read(dir.join(format!("{id}.mp4"))).unwrap(), expected); }
            let mut restored = Store::default(); load(&dir, &mut restored).unwrap();
            assert_eq!(restored.entries[&id].status, entry.status);
            clean_test(&dir, &id);
        }
    }

    #[test]
    fn app_restart_never_advertises_partial_downloads_as_complete() {
        let id = crate::security::random_token();
        let dir = std::env::temp_dir().join(format!("tuxplayerx-download-test-{id}"));
        std::fs::create_dir(&dir).unwrap();
        persist(&dir, &test_entry(&id)).unwrap();
        std::fs::write(dir.join(format!("{id}.part")), b"incomplete").unwrap();
        let mut restored = Store::default(); load(&dir, &mut restored).unwrap();
        assert_eq!(restored.entries[&id].status, "failed");
        assert!(!dir.join(format!("{id}.part")).exists());
        clean_test(&dir, &id);
    }

    #[test]
    fn refuses_playlists_and_error_pages() {
        let url = url::Url::parse("https://example.test/film.mp4").unwrap();
        assert!(container("text/plain", b"#EXTM3U\n#EXTINF:4\nseg.ts", &url).unwrap_err().contains("segmented"));
        assert!(container("text/html", b"<html>Not authorized</html>", &url).is_err());
        assert_eq!(container("video/mp4", b"\0\0\0\x18ftypisom", &url).unwrap(), "mp4");
        assert_eq!(container("video/webm", &[0x1a, 0x45, 0xdf, 0xa3], &url).unwrap(), "webm");
        assert!(!valid_id("../../other")); assert!(!valid_extension("../config"));
    }
}
