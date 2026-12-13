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
struct Delivery { paired: bool, owner: Option<String>, commands: Vec<Command> }
#[derive(Deserialize)]
struct Command { id: String, subscription: Subscription }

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
    let delivery: Delivery = request(&local.portal_url, "device/poll", Some(&local.device_key), serde_json::json!({})).await?;
    if delivery.commands.len() > 20 || (!delivery.paired && !delivery.commands.is_empty()) { return Err("Invalid device delivery.".into()); }
    if local.paired != delivery.paired || local.owner != delivery.owner {
        local.paired = delivery.paired; local.owner = delivery.owner; save(app, &local)?;
    }
    let mut applied = 0;
    let mut receipt_error = None;
    for command in delivery.commands {
        if !hex(&command.id, 32) { return Err("Invalid portal command identifier.".into()); }
        let valid = valid_subscription(&command.subscription);
        let status = if valid {
            let key = format!("{:x}", Sha256::digest(format!("{}|{}|{}", local.portal_url, local.device_id, command.id).as_bytes()));
            let changed = app.state::<AppState>().db.lock().map_err(|_| "Subscription database unavailable.")?
                .apply_remote_subscription(&key, &command.subscription).map_err(|_| "Could not save received subscription. It will be retried.")?;
            applied += usize::from(changed);
            if changed { let _ = app.emit("remote-subscriptions-updated", 1); }
            "applied"
        } else { "failed" };
        let result: Result<serde_json::Value, String> = request(&local.portal_url, "device/ack", Some(&local.device_key), serde_json::json!({"id":command.id,"status":status})).await;
        if let Err(error) = result { receipt_error = Some(error); break; }
    }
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
    fn portal_addresses_require_https_without_embedded_secrets() {
        assert_eq!(portal_url("https://example.test/tpx/").unwrap(), "https://example.test/tpx");
        for value in ["http://example.test", "file:///x", "https://user:password@example.test", "https://example.test/?token=secret", "https://example.test/#secret"] { assert!(portal_url(value).is_err()); }
    }
    #[test]
    fn received_subscriptions_cannot_reference_local_files_or_overwrite_existing_rows() {
        let mut sub: Subscription = serde_json::from_value(serde_json::json!({"name":"Remote test","type":"m3u","url":"https://example.test/get.php?username=u&password=p","isDefault":false})).unwrap();
        assert!(valid_subscription(&sub));
        sub.id = Some(1); assert!(!valid_subscription(&sub)); sub.id = None;
        for value in ["file:///etc/passwd", "C:\\secret.m3u", "https://user:pass@example.test/get.php"] { sub.url = Some(value.into()); assert!(!valid_subscription(&sub)); }
        sub.sub_type = "mac".into(); sub.portal_url = Some("https://example.test/c/".into()); sub.mac_address = Some("00:1A:79:00:00:01".into()); assert!(valid_subscription(&sub));
        sub.mac_address = Some("invalid".into()); assert!(!valid_subscription(&sub));
    }
}
