//! Space used on this device by cached subtitles and offline videos, for the Storage section in Settings.
//! The interface only names one of the two areas; paths always come from the application itself.
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Default, Serialize)]
#[cfg_attr(test, derive(Debug, PartialEq))]
pub struct Usage { pub files: u64, pub bytes: u64, pub path: String }

#[derive(Serialize)]
pub struct Info { subtitles: Usage, videos: Usage }

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Area { Subtitles, Videos }

/// `kept` counts items that are still there: running downloads and files that could not be deleted.
#[derive(Default, Serialize)]
#[cfg_attr(test, derive(Debug, PartialEq))]
pub struct Cleared { pub removed: u64, pub kept: u64 }

#[tauri::command(async)]
pub fn storage_info(app: tauri::AppHandle, manager: State<crate::downloads::DownloadManager>) -> Result<Info, String> {
    Ok(Info { subtitles: crate::subtitles::cache_usage(&app)?, videos: crate::downloads::usage(&app, &manager)? })
}

/// Desktop only: on Android both folders are private to the app and no file manager can show them.
#[tauri::command(async)]
pub fn storage_open(app: tauri::AppHandle, area: Area) -> Result<(), String> {
    if cfg!(target_os = "android") { return Err("This folder is private to the app on Android.".into()); }
    let dir = match area {
        Area::Subtitles => crate::subtitles::cache_dir(&app)?,
        Area::Videos => crate::downloads::root(&app)?,
    };
    std::fs::create_dir_all(&dir).map_err(|_| "Could not open the folder.")?;
    open::that(dir).map_err(crate::err)
}

#[tauri::command(async)]
pub fn storage_clear(app: tauri::AppHandle, manager: State<crate::downloads::DownloadManager>, area: Area) -> Result<Cleared, String> {
    match area {
        Area::Subtitles => crate::subtitles::clear_cache(&app),
        Area::Videos => crate::downloads::clear(&app, &manager),
    }
}
