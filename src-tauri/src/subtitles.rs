//! OpenSubtitles credentials stay in the backend; passwords and login tokens are never persisted.
use std::{path::PathBuf, sync::Mutex, time::Duration};
use reqwest::{Client, Method};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::{Manager, State};

const API: &str = "https://api.opensubtitles.com/api/v1";
const MAX_BYTES: usize = 4 * 1024 * 1024;

#[derive(Default)]
pub struct SubtitleService {
    session: Mutex<Option<(String, String, String)>>, // key, token, API base
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status { configured: bool, logged_in: bool, subdl: bool, subsro: bool }

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Subtitle { pub id: String, pub content: String }

fn key_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|_| "Application data directory unavailable.")?.join("opensubtitles-key"))
}

fn read_key(app: &tauri::AppHandle) -> Result<String, String> {
    read_stored(key_path(app)?)
}

fn read_stored(path: PathBuf) -> Result<String, String> {
    let stored = match std::fs::read_to_string(path) {
        Ok(value) => value,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(String::new()),
        Err(_) => return Err("Could not read the subtitle API key.".into()),
    };
    Ok(crate::secret_store::unprotect(&stored))
}

fn allowed_download(url: &url::Url) -> bool {
    url.scheme() == "https" && url.port_or_known_default() == Some(443)
        && url.username().is_empty() && url.password().is_none()
        && url.host_str().map(|h| h == "opensubtitles.com" || h.ends_with(".opensubtitles.com")).unwrap_or(false)
}

fn client(download: bool) -> Result<Client, String> {
    Client::builder().timeout(Duration::from_secs(30))
        .user_agent(concat!("TuxPlayerX v", env!("CARGO_PKG_VERSION")))
        .redirect(reqwest::redirect::Policy::custom(move |attempt| {
            let trusted = if download { allowed_download(attempt.url()) }
                else { attempt.previous().first().map(|first| first.origin() == attempt.url().origin()).unwrap_or(false) };
            if attempt.previous().len() >= 5 || !trusted {
                attempt.error("Untrusted OpenSubtitles redirect")
            } else { attempt.follow() }
        }))
        .build().map_err(|_| "Could not initialize OpenSubtitles connection.".into())
}

fn api_error(status: u16) -> String {
    match status {
        401 => "OpenSubtitles session expired or login incorrect. Sign in again, or sign out for anonymous access.",
        403 => "OpenSubtitles refused access. Check your API key and account permissions.",
        406 => "OpenSubtitles download allowance exhausted. Sign in or try again after the quota resets.",
        429 => "OpenSubtitles rate limit reached. Wait a moment before trying again.",
        _ => return format!("OpenSubtitles request failed (HTTP {status}). Try again later."),
    }.into()
}

async fn bounded(mut response: reqwest::Response) -> Result<Vec<u8>, String> {
    if !response.status().is_success() { return Err(api_error(response.status().as_u16())); }
    if response.content_length().unwrap_or(0) > MAX_BYTES as u64 { return Err("Subtitle response is too large.".into()); }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "Subtitle transfer interrupted. Try again.")? {
        if bytes.len() + chunk.len() > MAX_BYTES { return Err("Subtitle response is too large.".into()); }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

fn credentials(app: &tauri::AppHandle, service: &SubtitleService) -> Result<(String, Option<String>, String), String> {
    let key = read_key(app)?;
    if key.is_empty() { return Err("Set your OpenSubtitles API key in the subtitles panel first.".into()); }
    let session = service.session.lock().map_err(|_| "Subtitle session unavailable.")?;
    match session.as_ref().filter(|s| s.0 == key) {
        Some((_, token, base)) => Ok((key, Some(token.clone()), base.clone())),
        None => Ok((key, None, API.into())),
    }
}

async fn request(auth: &(String, Option<String>, String), method: Method, path: &str, body: Option<Value>) -> Result<Value, String> {
    let mut req = client(false)?.request(method, format!("{}{path}", auth.2))
        .header("Api-Key", &auth.0).header("Accept", "application/json");
    if let Some(token) = &auth.1 { req = req.bearer_auth(token); }
    if let Some(body) = body { req = req.json(&body); }
    let response = req.send().await.map_err(|_| "Could not reach OpenSubtitles. Check your connection and try again.")?;
    serde_json::from_slice(&bounded(response).await?).map_err(|_| "Invalid response from OpenSubtitles.".into())
}

#[tauri::command(async)]
pub fn subtitle_status(app: tauri::AppHandle, service: State<SubtitleService>) -> Result<Status, String> {
    let key = read_key(&app)?;
    let session = service.session.lock().map_err(|_| "Subtitle session unavailable.")?;
    Ok(Status { subsro: !read_stored(subsro_path(&app)?)?.is_empty(), subdl: !read_stored(subdl_path(&app)?)?.is_empty(), configured: !key.is_empty(), logged_in: session.as_ref().map(|s| s.0 == key).unwrap_or(false) })
}

#[tauri::command(async)]
pub fn subtitle_save_key(app: tauri::AppHandle, service: State<SubtitleService>, key: String, provider: Option<String>) -> Result<(), String> {
    let key = key.trim();
    if key.len() > 512 || !key.bytes().all(|b| b.is_ascii_graphic()) { return Err("Invalid API key.".into()); }
    let path = match provider.as_deref() {
        Some("SubDL") => subdl_path(&app)?,
        Some("Subs.ro") => subsro_path(&app)?,
        None | Some("OpenSubtitles") => key_path(&app)?,
        _ => return Err("Unknown subtitle provider.".into()),
    };
    std::fs::create_dir_all(path.parent().unwrap()).map_err(|_| "Could not create settings directory.")?;
    let protected = crate::secret_store::protect(key);
    if !crate::secret_store::is_protected(&protected) { return Err("Could not encrypt API key. It has not been saved.".into()); }
    std::fs::write(&path, protected).map_err(|_| "Could not save API key.")?;
    crate::secret_store::restrict_permissions(&path);
    if matches!(provider.as_deref(), Some("SubDL" | "Subs.ro")) { return Ok(()); }
    *service.session.lock().map_err(|_| "Subtitle session unavailable.")? = None;
    Ok(())
}

#[tauri::command]
pub async fn subtitle_login(app: tauri::AppHandle, service: State<'_, SubtitleService>, username: String, password: String) -> Result<(), String> {
    if username.trim().is_empty() || password.is_empty() || username.len() > 256 || password.len() > 1024 {
        return Err("Enter your OpenSubtitles username and password.".into());
    }
    let mut auth = credentials(&app, &service)?;
    auth.1 = None;
    auth.2 = API.into();
    let result = request(&auth, Method::POST, "/login", Some(json!({"username": username, "password": password}))).await?;
    let token = result["token"].as_str().filter(|s| !s.is_empty()).ok_or("OpenSubtitles did not return a login token.")?;
    let base = match result["base_url"].as_str().unwrap_or("api.opensubtitles.com") {
        "api.opensubtitles.com" => API.to_string(),
        "vip-api.opensubtitles.com" => "https://vip-api.opensubtitles.com/api/v1".into(),
        _ => return Err("OpenSubtitles returned an unsupported API server.".into()),
    };
    if read_key(&app)? != auth.0 { return Err("API key changed. Sign in again.".into()); }
    *service.session.lock().map_err(|_| "Subtitle session unavailable.")? = Some((auth.0, token.into(), base));
    Ok(())
}

#[tauri::command(async)]
pub fn subtitle_logout(service: State<SubtitleService>) -> Result<(), String> {
    *service.session.lock().map_err(|_| "Subtitle session unavailable.")? = None;
    Ok(())
}

#[tauri::command]
pub async fn subtitle_search(app: tauri::AppHandle, service: State<'_, SubtitleService>, query: String, language: String, season: Option<u32>, episode: Option<u32>, year: Option<u32>, provider: Option<String>) -> Result<Value, String> {
    let query = query.trim().to_lowercase();
    if query.is_empty() || query.len() > 256 { return Err("Enter a title (up to 256 characters).".into()); }
    if language.len() < 2 || language.len() > 8 || !language.bytes().all(|c| c.is_ascii_lowercase() || c == b'-') { return Err("Invalid subtitle language.".into()); }
    let mut params = std::collections::BTreeMap::new();
    let is_subdl = provider.as_deref() == Some("SubDL");
    let series = season.is_some() || episode.is_some();
    let imdb = query.strip_prefix("tt").filter(|id| (7..=12).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit()));
    if provider.as_deref() == Some("Subs.ro") {
        return subsro_search(&app, &query, imdb.is_some(), &language, series).await;
    }
    params.insert("languages", if is_subdl { language.to_uppercase() } else { language });
    if let Some(id) = imdb {
        if is_subdl { params.insert("imdb_id", query); }
        else { params.insert(if series { "parent_imdb_id" } else { "imdb_id" }, id.to_string()); }
    } else {
        params.insert(if is_subdl { "film_name" } else { "query" }, query);
        if let Some(y) = year { params.insert("year", y.to_string()); }
    }
    if let Some(n) = season { params.insert("season_number", n.to_string()); }
    if let Some(n) = episode { params.insert("episode_number", n.to_string()); }
    if is_subdl {
        params.insert("type", if series { "tv" } else { "movie" }.into());
        params.insert("unpack", "1".into());
        let key = read_stored(subdl_path(&app)?)?;
        if key.is_empty() { return Err("Configure a SubDL key first.".into()); }
        params.insert("api_key", key);
        let response = client(false)?.get("https://api.subdl.com/api/v1/subtitles").query(&params)
            .send().await.map_err(|_| "Could not reach SubDL.")?;
        if !response.status().is_success() { return Err(format!("SubDL HTTP {}. Check your key and quota.", response.status().as_u16())); }
        let data: Value = serde_json::from_slice(&bounded(response).await?).map_err(|_| "Invalid SubDL response.")?;
        return subdl_items(&data, season, episode);
    }
    params.insert("order_by", "download_count".into());
    params.insert("order_direction", "desc".into());
    let qs = url::form_urlencoded::Serializer::new(String::new()).extend_pairs(params).finish();
    let result = request(&credentials(&app, &service)?, Method::GET, &format!("/subtitles?{qs}"), None).await?;
    // Expose only display fields and numeric file IDs, never remote HTML or download URLs.
    let mut items = Vec::new();
    if let Some(data) = result["data"].as_array() {
        for item in data {
            let a = &item["attributes"];
            if let Some(files) = a["files"].as_array() {
                for file in files {
                    if let Some(id) = file["file_id"].as_u64() {
                        items.push(json!({"fileId": id, "name": file["file_name"].as_str().unwrap_or("Subtitle"),
                            "title": a["feature_details"]["title"].as_str().unwrap_or(""), "year": a["feature_details"]["year"].as_u64(), "release": a["release"].as_str().unwrap_or(""), "language": a["language"].as_str().unwrap_or(""),
                            "downloads": a["download_count"].as_u64().unwrap_or(0), "hearingImpaired": a["hearing_impaired"].as_bool().unwrap_or(false)}));
                    }
                }
            }
        }
    }
    Ok(json!({"items": items, "totalPages": result["total_pages"].as_u64().unwrap_or(1)}))
}

pub(crate) fn cache_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_cache_dir().map_err(|_| "Subtitle cache unavailable.")?.join("subtitles"))
}

pub(crate) fn store(app: &tauri::AppHandle, content: String) -> Result<Subtitle, String> {
    if content.len() > MAX_BYTES || content.contains('\0') || !content.contains("-->") {
        return Err("Invalid or oversized subtitle. Choose an SRT file under 4 MB.".into());
    }
    let id = format!("{:x}", Sha256::digest(content.as_bytes()));
    let dir = cache_dir(app)?;
    std::fs::create_dir_all(&dir).map_err(|_| "Could not create subtitle cache.")?;
    std::fs::write(dir.join(format!("{id}.srt")), &content).map_err(|_| "Could not save subtitle.")?;
    Ok(Subtitle { id, content })
}

/// The cached subtitles themselves: only regular files named like the ones `store` writes, nothing else in the folder.
fn cached_files(dir: &std::path::Path) -> Result<Vec<(PathBuf, u64)>, String> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => return Err("Could not read the subtitle folder.".into()),
    };
    Ok(entries.flatten().filter_map(|file| {
        let name = file.file_name();
        let id = name.to_str()?.strip_suffix(".srt")?;
        if id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit()) { return None; }
        // DirEntry::metadata does not follow symbolic links.
        let info = file.metadata().ok().filter(|m| m.is_file())?;
        Some((file.path(), info.len()))
    }).collect())
}

pub(crate) fn cache_usage(app: &tauri::AppHandle) -> Result<crate::storage::Usage, String> {
    let dir = cache_dir(app)?;
    let files = cached_files(&dir)?;
    Ok(crate::storage::Usage { files: files.len() as u64, bytes: files.iter().map(|f| f.1).sum(), path: dir.to_string_lossy().into_owned() })
}

/// Subtitles saved together with an offline video are separate copies and stay with that video.
pub(crate) fn clear_cache(app: &tauri::AppHandle) -> Result<crate::storage::Cleared, String> { clear_dir(&cache_dir(app)?) }

fn clear_dir(dir: &std::path::Path) -> Result<crate::storage::Cleared, String> {
    let mut result = crate::storage::Cleared::default();
    for (path, _) in cached_files(dir)? {
        if std::fs::remove_file(path).is_ok() { result.removed += 1 } else { result.kept += 1 }
    }
    Ok(result)
}

/// Only content-addressed subtitle files created by this module can reach VLC.
pub fn cached_path(app: &tauri::AppHandle, id: &str) -> Result<PathBuf, String> {
    if id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit()) { return Err("Invalid subtitle ID.".into()); }
    let path = cache_dir(app)?.join(format!("{id}.srt"));
    if std::fs::metadata(&path).map_err(|_| "Subtitle cache missing. Load the subtitle again.")?.len() > MAX_BYTES as u64 {
        return Err("Subtitle cache is too large. Load the subtitle again.".into());
    }
    let bytes = std::fs::read(&path).map_err(|_| "Subtitle cache missing. Load the subtitle again.")?;
    if bytes.len() > MAX_BYTES || format!("{:x}", Sha256::digest(&bytes)) != id {
        return Err("Subtitle cache changed. Load the subtitle again.".into());
    }
    Ok(path)
}

pub fn load_cached(app: &tauri::AppHandle, id: &str) -> Result<Subtitle, String> {
    let path = cached_path(app, id)?;
    let content = std::fs::read_to_string(path).map_err(|_| "Could not read the saved subtitle.")?;
    Ok(Subtitle { id: id.into(), content })
}

#[tauri::command(async)]
pub fn subtitle_import(app: tauri::AppHandle, content: String) -> Result<Subtitle, String> { store(&app, content) }

/// Reopens a subtitle already on this device, without contacting any subtitle service.
#[tauri::command(async)]
pub fn subtitle_cached(app: tauri::AppHandle, id: String) -> Result<Subtitle, String> { load_cached(&app, &id) }

#[tauri::command]
pub async fn subtitle_download(app: tauri::AppHandle, service: State<'_, SubtitleService>, file_id: u64) -> Result<Subtitle, String> {
    let info = request(&credentials(&app, &service)?, Method::POST, "/download", Some(json!({"file_id": file_id, "sub_format": "srt"}))).await?;
    let link = info["link"].as_str().and_then(|s| url::Url::parse(s).ok()).filter(allowed_download).ok_or("Untrusted subtitle download address.")?;
    // A separate unauthenticated request: never forward API keys or bearer tokens to the CDN.
    let response = client(true)?.get(link).send().await.map_err(|_| "Could not download subtitle. Try again.")?;
    let content = String::from_utf8(bounded(response).await?).map_err(|_| "Subtitle is not UTF-8. Download an SRT file and import it manually.")?;
    store(&app, content)
}

#[path = "subtitle_sources.rs"]
pub mod sources;
use sources::{subdl_path, subdl_items, subsro_path, subsro_search};

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn download_hosts_are_restricted() {
        for url in ["https://dl.opensubtitles.com/download/x", "https://api.opensubtitles.com/x"] { assert!(allowed_download(&url::Url::parse(url).unwrap())); }
        for url in ["http://dl.opensubtitles.com/x", "https://opensubtitles.com.evil.test/x", "https://localhost/x", "https://user@dl.opensubtitles.com/x", "https://dl.opensubtitles.com:444/x"] { assert!(!allowed_download(&url::Url::parse(url).unwrap())); }
    }
    #[test]
    fn errors_do_not_echo_credentials_or_remote_bodies() {
        assert!(api_error(401).contains("Sign in"));
        assert!(api_error(406).contains("allowance"));
        assert!(api_error(429).contains("rate limit"));
    }

    #[test]
    fn clearing_removes_only_cached_subtitles() {
        let dir = std::env::temp_dir().join(format!("tuxplayerx-subtitle-test-{}", crate::security::random_token()));
        assert_eq!(clear_dir(&dir).unwrap(), crate::storage::Cleared::default());
        std::fs::create_dir(&dir).unwrap();
        let cached = dir.join(format!("{}.srt", "a".repeat(64)));
        std::fs::write(&cached, b"12345").unwrap();
        std::fs::write(dir.join("notes.srt"), b"mine").unwrap();
        std::fs::create_dir(dir.join(format!("{}.srt", "b".repeat(64)))).unwrap();
        assert_eq!(cached_files(&dir).unwrap(), vec![(cached.clone(), 5)]);
        assert_eq!(clear_dir(&dir).unwrap(), crate::storage::Cleared { removed: 1, kept: 0 });
        assert!(!cached.exists() && dir.join("notes.srt").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
