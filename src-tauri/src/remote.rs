//! Opt-in delivery of new subscriptions from the user's HTTPS Device Portal.
//! Portal passwords stay in the browser. The app stores only its own revocable device key.
use std::{path::PathBuf, sync::Mutex, time::Duration};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{Emitter, Manager, State};
use crate::{AppState, models::Subscription};

pub const DEFAULT_PORTAL: &str = "https://tpx.adymedia.ro";

#[derive(Default)]
pub struct RemoteService { gate: tokio::sync::Mutex<()>, runtime: Mutex<Runtime> }
#[derive(Default)]
struct Runtime { last_sync: Option<i64>, error: Option<String> }

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Local {
    portal_url: String, device_id: String, device_key: String, device_name: String,
    pair_code: String, expires_at: i64, paired: bool, owner: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteStatus {
    portal_url: String, device_id: Option<String>, device_name: String, pair_code: Option<String>,
    expires_at: Option<i64>, paired: bool, owner: Option<String>, last_sync: Option<i64>, error: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Registration { device_id: String, device_key: String, pair_code: String, expires_at: i64 }
#[derive(Deserialize)]
struct Delivery {
    paired: bool, owner: Option<String>, commands: Vec<Command>,
    watched: Option<WatchedLink>,
    #[serde(default)] watchlists: Vec<WatchlistLink>,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct WatchlistLink {
    command_id: String,
    revision: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    progress_revision: Option<u64>,
    #[serde(skip_deserializing)] subscription_id: i64,
}

#[derive(Clone, Deserialize, Serialize)]
struct WatchedLink { scope: String, revision: u64 }

#[tauri::command]
pub async fn remote_watched(app: tauri::AppHandle, service: State<'_, RemoteService>,
    scope: String, since: u64, changes: Vec<serde_json::Value>) -> Result<serde_json::Value, String> {
    let _guard = service.gate.lock().await;
    let local = load(&app)?.ok_or("Device disconnected.")?;
    if !local.paired || !hex(&scope, 32) { return Err("Invalid watched account.".into()); }
    let body = serde_json::json!({"scope": scope, "since": since, "changes": changes});
    request(&local.portal_url, "device/watched", Some(&local.device_key), body).await
}

// Resolve portal delivery IDs only within the current pairing. Device credentials never enter the webview.
fn linked_subscription(app: &tauri::AppHandle, local: &Local, id: &str) -> Option<i64> {
    if !local.paired || !hex(id, 32) { return None; }
    let state = app.state::<AppState>();
    let db = state.db.lock().ok()?;
    db.remote_subscription(&command_key(local, id)).ok().flatten()?.id
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResumePoint {
    key: String,
    time: f64,
    duration: f64,
    updated_at: u64,
}

#[derive(Serialize, Deserialize)]
pub struct ProgressSnapshot {
    revision: u64,
    points: Vec<ResumePoint>,
}

#[tauri::command]
pub async fn remote_progress(app: tauri::AppHandle, service: State<'_, RemoteService>,
    command_id: String, subscription_id: i64, changes: Vec<ResumePoint>) -> Result<ProgressSnapshot, String> {
    let _guard = service.gate.lock().await;
    let local = load(&app)?.ok_or("Device disconnected.")?;
    if linked_subscription(&app, &local, &command_id) != Some(subscription_id) {
        return Err("Progress association changed.".into());
    }
    let body = serde_json::json!({"commandId": command_id, "changes": changes});
    request(&local.portal_url, "device/progress", Some(&local.device_key), body).await
}

#[derive(Serialize, Deserialize)]
pub struct WatchlistSnapshot {
    revision: u64,
    items: Vec<crate::models::VodItem>,
}

#[tauri::command]
pub async fn remote_watchlist(app: tauri::AppHandle, service: State<'_, RemoteService>,
    command_id: String, subscription_id: i64, changes: Vec<serde_json::Value>) -> Result<WatchlistSnapshot, String> {
    let _guard = service.gate.lock().await;
    let local = load(&app)?.ok_or("Device disconnected.")?;
    if linked_subscription(&app, &local, &command_id) != Some(subscription_id) {
        return Err("Watchlist association changed.".into());
    }
    let body = serde_json::json!({"commandId": command_id, "changes": changes});
    request(&local.portal_url, "device/watchlist", Some(&local.device_key), body).await
}
#[derive(Deserialize)]
struct Command {
    id: String,
    #[serde(default = "add_action")] action: String,
    #[serde(default)] subscription: Option<Subscription>,
    #[serde(default, rename = "targetId")] target_id: Option<String>,
}
fn add_action() -> String { "add".into() }
fn valid_command(command: &Command) -> bool {
    match command.action.as_str() {
        "add" => command.subscription.as_ref().map(valid_subscription).unwrap_or(false),
        "delete" | "check" => command.subscription.is_none() && command.target_id.as_deref().map(|id| hex(id, 32)).unwrap_or(false),
        _ => false,
    }
}
fn command_key(local: &Local, id: &str) -> String {
    format!("{:x}", Sha256::digest(format!("{}|{}|{}", local.portal_url, local.device_id, id).as_bytes()))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Health { status: &'static str, expires_at: Option<String>, channel_count: Option<usize> }
impl Health { fn result(status: &'static str) -> Self { Self { status, expires_at: None, channel_count: None } } }

async fn check_line(sub: &Subscription) -> Health {
    // Checks can only use an existing imported network source, never a URL supplied
    // by the check command, local files, shell commands or an arbitrary subscription id.
    let mut validation = sub.clone(); validation.id = None; validation.expires_at = None;
    validation.username = None; validation.password = None;
    if !valid_subscription(&validation) { return Health::result("unknown"); }
    let check = async {
        let info = crate::providers::refresh_info(sub).await.ok();
        let expiry = info.as_ref().and_then(|value| value.expires_at.clone());
        let status = info.as_ref().map(|value| value.status.to_ascii_lowercase()).unwrap_or_default();
        let past = expiry.as_deref().and_then(|value| chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d").ok())
            .map(|date| date < chrono::Utc::now().date_naive()).unwrap_or(false);
        if past || status == "expired" { return Health { status: "expired", expires_at: expiry, channel_count: None }; }
        if matches!(status.as_str(), "disabled" | "banned" | "blocked" | "inactive") { return Health { status: "unavailable", expires_at: expiry, channel_count: None }; }
        let channels = crate::providers::load_channels(sub).await.ok().map(|items| items.len());
        let account_valid = matches!(status.as_str(), "active" | "enabled" | "ok") && info.as_ref()
            .map(|value| value.expires_at.is_some() || value.max_connections.is_some()).unwrap_or(false);
        Health { status: if channels.unwrap_or(0) > 0 { "functional" } else if account_valid { "unknown" } else { "unavailable" }, expires_at: expiry, channel_count: channels }
    };
    tokio::time::timeout(Duration::from_secs(30), check).await.unwrap_or_else(|_| Health::result("unavailable"))
}

fn path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map(|dir| dir.join("remote-device.json")).map_err(|_| "Device settings directory unavailable.".into())
}
fn load(app: &tauri::AppHandle) -> Result<Option<Local>, String> {
    let path = path(app)?;
    if !path.exists() { return Ok(None); }
    let value = std::fs::read_to_string(path).map_err(|_| "Could not read device association.")?;
    let saved: Local = serde_json::from_str(&crate::secret_store::unprotect(&value)).map_err(|_| "Could not unlock device association. Disconnect and pair again.")?;
    portal_url(&saved.portal_url)?;
    if !hex(&saved.device_key, 64) || !hex(&saved.device_id, 32) { return Err("Invalid saved device association.".into()); }
    Ok(Some(saved))
}
fn save(app: &tauri::AppHandle, local: &Local) -> Result<(), String> {
    let path = path(app)?;
    let value = serde_json::to_string(local).map_err(|_| "Could not save device association.")?;
    let protected = crate::secret_store::protect(&value);
    if !crate::secret_store::is_protected(&protected) { return Err("Could not protect device association.".into()); }
    std::fs::create_dir_all(path.parent().unwrap()).map_err(|_| "Could not create device settings.")?;
    let temp = path.with_extension("tmp");
    std::fs::write(&temp, protected).map_err(|_| "Could not save device association.")?;
    crate::secret_store::restrict_permissions(&temp);
    std::fs::rename(&temp, path).map_err(|_| "Could not update device association.")?;
    Ok(())
}
fn hex(value: &str, size: usize) -> bool { value.len() == size && value.bytes().all(|ch| ch.is_ascii_hexdigit()) }
fn portal_url(value: &str) -> Result<String, String> {
    let url = url::Url::parse(value.trim()).map_err(|_| "Enter the portal's HTTPS address.")?;
    if url.scheme() != "https" || url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() || url.query().is_some() || url.fragment().is_some() {
        return Err("Use an HTTPS portal address without credentials or query parameters.".into());
    }
    Ok(url.as_str().trim_end_matches('/').to_string())
}
fn valid_subscription(sub: &Subscription) -> bool {
    if sub.id.is_some() || sub.name.trim().is_empty() || sub.name.len() > 256 || sub.name.chars().any(char::is_control)
        || sub.expires_at.is_some() || sub.username.is_some() || sub.password.is_some() { return false; }
    let source = match sub.sub_type.as_str() { "m3u" => sub.url.as_deref(), "mac" => sub.portal_url.as_deref(), _ => return false };
    let Some(source) = source else { return false; };
    if source.len() > 8192 || source.chars().any(char::is_control) { return false; }
    let Ok(url) = url::Url::parse(source) else { return false; };
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() { return false; }
    sub.sub_type != "mac" || sub.mac_address.as_deref().map(|mac| mac.len() == 17 && mac.split(':').count() == 6 && mac.split(':').all(|part| hex(part, 2))).unwrap_or(false)
}

async fn request<T: serde::de::DeserializeOwned>(base: &str, route: &str, key: Option<&str>, body: serde_json::Value) -> Result<T, String> {
    let mut url = url::Url::parse(&format!("{}/api.php", base.trim_end_matches('/'))).map_err(|_| "Invalid portal address.")?;
    url.query_pairs_mut().append_pair("route", route);
    let client = reqwest::Client::builder().timeout(Duration::from_secs(20)).redirect(reqwest::redirect::Policy::none()).build().map_err(|_| "Portal connection unavailable.")?;
    let mut builder = client.post(url).json(&body);
    if let Some(key) = key { builder = builder.header("X-Tux-Device-Key", key); }
    let mut response = builder.send().await.map_err(|_| "Could not reach Device Portal. Check the address and internet connection.")?;
    if response.status().as_u16() == 401 { return Err("Device association was revoked. Disconnect and pair again.".into()); }
    if response.status().as_u16() == 410 { return Err("Pairing code expired. Disconnect and generate a new code.".into()); }
    if !response.status().is_success() { return Err(format!("Device Portal returned HTTP {}. Try again later.", response.status().as_u16())); }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "Portal response interrupted.")? {
        if bytes.len() + chunk.len() > 512 * 1024 { return Err("Portal response too large.".into()); }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| "Device Portal returned an invalid response. Check its installation.".into())
}

#[tauri::command]
pub fn remote_status(app: tauri::AppHandle, service: State<RemoteService>) -> Result<RemoteStatus, String> {
    let local = load(&app)?;
    let runtime = service.runtime.lock().map_err(|_| "Device state unavailable.")?;
    Ok(RemoteStatus { portal_url: local.as_ref().map(|v| v.portal_url.clone()).unwrap_or_else(|| DEFAULT_PORTAL.into()),
        device_id: local.as_ref().map(|v| v.device_id.clone()), device_name: local.as_ref().map(|v| v.device_name.clone()).unwrap_or_default(),
        pair_code: local.as_ref().filter(|v| !v.paired).map(|v| v.pair_code.clone()), expires_at: local.as_ref().filter(|v| !v.paired).map(|v| v.expires_at),
        paired: local.as_ref().map(|v| v.paired).unwrap_or(false), owner: local.as_ref().and_then(|v| v.owner.clone()), last_sync: runtime.last_sync, error: runtime.error.clone() })
}

#[tauri::command]
pub async fn remote_pair_start(app: tauri::AppHandle, service: State<'_, RemoteService>, portal_url: String, device_name: String) -> Result<RemoteStatus, String> {
    let _guard = service.gate.lock().await;
    if load(&app)?.is_some() { return Err("Disconnect the current association before pairing again.".into()); }
    let base = self::portal_url(&portal_url)?;
    let name = device_name.trim();
    if name.is_empty() || name.len() > 256 || name.chars().any(char::is_control) { return Err("Enter a device name under 256 bytes.".into()); }
    let platform = if cfg!(target_os = "android") { "android" } else if cfg!(target_os = "windows") { "windows" } else { "linux" };
    let registration: Registration = request(&base, "device/register", None, serde_json::json!({"name":name,"platform":platform})).await?;
    if !hex(&registration.device_id, 32) || !hex(&registration.device_key, 64) || registration.pair_code.len() != 8 || !registration.pair_code.bytes().all(|ch| ch.is_ascii_alphanumeric()) {
        return Err("Portal returned invalid pairing information.".into());
    }
    save(&app, &Local { portal_url: base, device_id: registration.device_id, device_key: registration.device_key, device_name: name.into(),
        pair_code: registration.pair_code, expires_at: registration.expires_at, paired: false, owner: None })?;
    *service.runtime.lock().map_err(|_| "Device state unavailable.")? = Runtime::default();
    remote_status(app, service.clone())
}

async fn sync(app: &tauri::AppHandle, service: &RemoteService) -> Result<usize, String> {
    let _guard = service.gate.lock().await;
    let Some(mut local) = load(app)? else { return Ok(0); };
    let delivery: Delivery = request(&local.portal_url, "device/poll", Some(&local.device_key), serde_json::json!({"protocol":2,"watchlists":true,"progress":true,"watched":true})).await?;
    if delivery.commands.len() > 20 || (!delivery.paired && !delivery.commands.is_empty()) { return Err("Invalid device delivery.".into()); }
    if local.paired != delivery.paired || local.owner != delivery.owner {
        local.paired = delivery.paired; local.owner = delivery.owner; save(app, &local)?;
    }
    let mut applied = 0;
    let mut receipt_error = None;
    for command in delivery.commands {
        if !hex(&command.id, 32) { return Err("Invalid portal command identifier.".into()); }
        let key = command_key(&local, &command.id);
        let valid_add = command.action == "add";
        let mut health = None;
        let status = if valid_command(&command) {
            if command.action == "check" {
                let target = {
                    let state = app.state::<AppState>();
                    let db = state.db.lock().map_err(|_| "Subscription database unavailable.")?;
                    db.remote_subscription(&command_key(&local, command.target_id.as_ref().unwrap())).map_err(|_| "Could not locate imported subscription.")?
                };
                health = Some(match target { Some(sub) => check_line(&sub).await, None => Health::result("missing") });
            } else {
            let state = app.state::<AppState>();
            let db = state.db.lock().map_err(|_| "Subscription database unavailable.")?;
            let changed = if valid_add {
                db.apply_remote_subscription(&key, command.subscription.as_ref().unwrap())
            } else {
                db.remove_remote_subscription(&key, &command_key(&local, command.target_id.as_ref().unwrap()))
            }.map_err(|_| "Could not apply received subscription change. It will be retried.")?;
            drop(db);
            applied += usize::from(changed);
            if changed { let _ = app.emit("remote-subscriptions-updated", 1); }
            }
            "applied"
        } else { "failed" };
        let result: Result<serde_json::Value, String> = request(&local.portal_url, "device/ack", Some(&local.device_key), serde_json::json!({"id":command.id,"status":status,"health":health})).await;
        if let Err(error) = result { receipt_error = Some(error); break; }
    }
    let links: Vec<_> = delivery.watchlists.into_iter().filter_map(|mut link| {
        link.subscription_id = linked_subscription(app, &local, &link.command_id)?;
        Some(link)
    }).collect();
    let _ = app.emit("remote-watched", delivery.watched);
    let _ = app.emit("remote-watchlists", links);
    let mut runtime = service.runtime.lock().map_err(|_| "Device state unavailable.")?;
    runtime.last_sync = Some(chrono::Utc::now().timestamp()); runtime.error = receipt_error.clone();
    if let Some(error) = receipt_error { return Err(error); }
    Ok(applied)
}

#[tauri::command]
pub async fn remote_sync(app: tauri::AppHandle, service: State<'_, RemoteService>) -> Result<usize, String> {
    let result = sync(&app, &service).await;
    if let Err(error) = &result { if let Ok(mut state) = service.runtime.lock() { state.error = Some(error.clone()); } }
    result
}
#[tauri::command]
pub async fn remote_disconnect(app: tauri::AppHandle, service: State<'_, RemoteService>) -> Result<(), String> {
    let _guard = service.gate.lock().await;
    if let Some(local) = load(&app).ok().flatten() {
        // Local disconnect still works if the server is offline; the portal can revoke the key.
        let _: Result<serde_json::Value, String> = request(&local.portal_url, "device/disconnect", Some(&local.device_key), serde_json::json!({})).await;
    }
    let path = path(&app)?;
    if path.exists() { std::fs::remove_file(path).map_err(|_| "Could not remove local device association.")?; }
    *service.runtime.lock().map_err(|_| "Device state unavailable.")? = Runtime::default();
    let _ = app.emit("remote-watched", None::<WatchedLink>);
    let _ = app.emit("remote-watchlists", Vec::<WatchlistLink>::new());
    Ok(())
}

pub fn start(app: tauri::AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(15)).await;
            let service = app.state::<RemoteService>();
            if let Err(error) = sync(&app, &service).await { if let Ok(mut runtime) = service.runtime.lock() { runtime.error = Some(error); } }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn progress_protocol_round_trips_episode_and_completion() {
        let link: WatchlistLink = serde_json::from_value(serde_json::json!({
            "commandId":"a".repeat(32), "revision":1, "progressRevision":7
        })).unwrap();
        assert_eq!(link.progress_revision, Some(7));
        let payload = serde_json::json!({"revision":7,"points":[
            {"key":"episode|123-4|4","time":71.5,"duration":2500.0,"updatedAt":1700000000000u64},
            {"key":"movie|123|","time":0.0,"duration":6600.0,"updatedAt":1700000000001u64}
        ]});
        let snapshot: ProgressSnapshot = serde_json::from_value(payload.clone()).unwrap();
        assert_eq!(serde_json::to_value(snapshot).unwrap(), payload);
    }

    #[test]
    fn watchlist_protocol_accepts_old_portals_and_uses_local_subscription_ids() {
        let mut poll = serde_json::json!({"paired": true, "owner": "test", "commands": []});
        let old: Delivery = serde_json::from_value(poll.clone()).unwrap();
        assert!(old.watchlists.is_empty());
        poll["watchlists"] = serde_json::json!([{
            "commandId": "a".repeat(32), "revision": 7, "subscriptionId": 999
        }]);
        let delivery: Delivery = serde_json::from_value(poll).unwrap();
        let mut link = delivery.watchlists[0].clone();
        assert_eq!(link.subscription_id, 0);
        link.subscription_id = 42;
        assert_eq!(serde_json::to_value(link).unwrap(), serde_json::json!({
            "commandId": "a".repeat(32), "revision": 7, "subscriptionId": 42
        }));
        let snapshot: WatchlistSnapshot = serde_json::from_value(serde_json::json!({
            "revision": 7, "items": [
                {"id": "1", "kind": "movie", "name": "Film", "cmd": "vod 1"},
                {"id": "1", "kind": "series", "name": "Series", "episodes": [1, 2]}
            ]
        })).unwrap();
        assert_eq!(snapshot.items[1].episodes, Some(vec![1, 2]));
        assert_eq!(snapshot.items[0].cmd.as_deref(), Some("vod 1"));
    }

    #[test]
    fn remote_protocol_rejects_execution_actions_and_supports_legacy_adds() {
        let value = serde_json::json!({"id":"a".repeat(32),"subscription":{"name":"Test","type":"m3u","url":"https://example.test/list.m3u","isDefault":false}});
        let legacy: Command = serde_json::from_value(value.clone()).unwrap(); assert!(valid_command(&legacy));
        for action in ["execute", "shell", "open-url", "update-settings", ""] {
            let mut value = value.clone(); value["action"] = action.into();
            assert!(!valid_command(&serde_json::from_value(value).unwrap()));
        }
        let invalid: Command = serde_json::from_value(serde_json::json!({"id":"b".repeat(32),"action":"delete","targetId":"1 OR 1=1"})).unwrap();
        assert!(!valid_command(&invalid));
    }
    #[test]
    fn line_checks_use_playlist_metadata_without_starting_channel_streams() {
        use std::io::{Read, Write};
        for (code, body, expected) in [("200 OK", "#EXTM3U\n#EXTINF:-1,Test channel\nhttps://example.invalid/video.ts\n", "functional"), ("503 Unavailable", "temporarily unavailable", "unavailable")] {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap(); let port = listener.local_addr().unwrap().port();
            let upstream = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap(); let mut head = [0_u8; 8192]; let _ = stream.read(&mut head).unwrap();
                write!(stream, "HTTP/1.1 {code}\r\nContent-Type: audio/x-mpegurl\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            });
            let sub: Subscription = serde_json::from_value(serde_json::json!({"name":"Check fixture","type":"m3u","url":format!("http://127.0.0.1:{port}/list.m3u"),"isDefault":false})).unwrap();
            let health = tauri::async_runtime::block_on(check_line(&sub)); assert_eq!(health.status, expected);
            upstream.join().unwrap();
        }
        let sub: Subscription = serde_json::from_value(serde_json::json!({"name":"Local source","type":"m3u","url":"file:///etc/passwd","isDefault":false})).unwrap();
        assert_eq!(tauri::async_runtime::block_on(check_line(&sub)).status, "unknown");
    }
    #[test]
    fn portal_addresses_require_https_without_embedded_secrets() {
        assert_eq!(portal_url("https://example.test/tpx/").unwrap(), "https://example.test/tpx");
        for value in ["http://example.test", "file:///x", "https://user:password@example.test", "https://example.test/?token=secret", "https://example.test/#secret"] { assert!(portal_url(value).is_err()); }
    }
    #[test]
    fn received_subscriptions_cannot_reference_local_files_or_overwrite_existing_rows() {
        let mut sub: Subscription = serde_json::from_value(serde_json::json!({"name":"Remote test","type":"m3u","url":"https://example.test/get.php?username=u&password=p","isDefault":false})).unwrap();
        assert!(valid_subscription(&sub));
        sub.id = Some(1); assert!(!valid_subscription(&sub)); sub.id = None;
        for value in ["file:///etc/passwd", "C:\\secret.m3u", "\\\\server\\share\\evil.cmd", "javascript:alert(1)", "data:text/html,test", "ftp://example.test/list", "https://user:pass@example.test/get.php"] { sub.url = Some(value.into()); assert!(!valid_subscription(&sub)); }
        sub.sub_type = "mac".into(); sub.portal_url = Some("https://example.test/c/".into()); sub.mac_address = Some("00:1A:79:00:00:01".into()); assert!(valid_subscription(&sub));
        sub.mac_address = Some("invalid".into()); assert!(!valid_subscription(&sub));
    }
}
