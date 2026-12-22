use super::{bounded, client, key_path, read_stored, PathBuf, Value, MAX_BYTES};
use serde_json::json;

pub(super) fn subsro_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(key_path(app)?.with_file_name("subsro-key"))
}

async fn subsro_get(app: &tauri::AppHandle, url: url::Url) -> Result<Vec<u8>, String> {
    let key = read_stored(subsro_path(app)?)?;
    if key.is_empty() {
        return Err("Configure a Subs.ro key first.".into());
    }
    let response = client(false)?
        .get(url)
        .header("X-Subs-Api-Key", key)
        .send()
        .await
        .map_err(|_| "Cannot reach Subs.ro.")?;
    if !response.status().is_success() {
        return Err(format!(
            "Subs.ro HTTP {}. Check your key and quota.",
            response.status().as_u16()
        ));
    }
    bounded(response).await
}

pub(super) async fn subsro_search(
    app: &tauri::AppHandle,
    query: &str,
    imdb: bool,
    language: &str,
    series: bool,
) -> Result<Value, String> {
    let mut url = url::Url::parse("https://api.subs.ro/v1.0/search").unwrap();
    url.path_segments_mut()
        .unwrap()
        .push(if imdb { "imdbid" } else { "title" })
        .push(query);
    let lang = match language {
        "it" => "ita",
        "fr" => "fra",
        "de" => "ger",
        "es" => "spa",
        other => other,
    };
    url.query_pairs_mut().append_pair("language", lang);
    let data: Value = serde_json::from_slice(&subsro_get(app, url).await?)
        .map_err(|_| "Invalid Subs.ro response.")?;
    let mut items = Vec::new();
    for file in data["items"].as_array().ok_or("Missing Subs.ro results.")? {
        if series && file["type"] == "movie" {
            continue;
        }
        let Some(id) = file["id"].as_u64() else {
            continue;
        };
        let title = file["title"].as_str().unwrap_or("Subtitle");
        items.push(json!({"fileId":format!("subsro:{id}"),"title":title,"year":file["year"],
            "release":format!("{} {}",title,file["year"].as_u64().map(|n|n.to_string()).unwrap_or_default()),
            "name":file["description"].as_str().unwrap_or("").chars().take(240).collect::<String>(),
            "language":language,"hearingImpaired":false}));
    }
    Ok(json!({"items":items,"totalPages":1}))
}

pub(super) fn subdl_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(key_path(app)?.with_file_name("subdl-key"))
}

// Accept only the two SubDL download path formats. Never accept a remote host.
fn valid_subdl_path(path: &str) -> bool {
    let Some(rest) = path.strip_prefix("/subtitle/") else {
        return false;
    };
    let valid = |id: &str| {
        !id.is_empty()
            && id.len() <= 128
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    };
    match rest.strip_suffix(".zip") {
        Some(id) => valid(id),
        None => rest
            .split_once('/')
            .is_some_and(|(a, b)| valid(a) && valid(b)),
    }
}

pub(super) fn subdl_items(
    data: &Value,
    season: Option<u32>,
    episode: Option<u32>,
) -> Result<Value, String> {
    if data["status"] != true {
        return Err("SubDL search failed. Check your key and quota.".into());
    }
    let mut items = Vec::new();
    for parent in data["subtitles"].as_array().into_iter().flatten() {
        let unpacked = parent["unpack_files"].as_array().filter(|v| !v.is_empty());
        if unpacked.is_none() && parent["full_season"] == true {
            continue;
        }
        let files = unpacked
            .map(Vec::as_slice)
            .unwrap_or_else(|| std::slice::from_ref(parent));
        for file in files {
            let Some(path) = file["url"].as_str().filter(|s| valid_subdl_path(s)) else {
                continue;
            };
            if unpacked.is_some()
                && !file["format"]
                    .as_str()
                    .unwrap_or("")
                    .eq_ignore_ascii_case("srt")
            {
                continue;
            }
            let mismatch = |field: &str, expected: Option<u32>| {
                let actual = file[field]
                    .as_u64()
                    .or_else(|| file[field].as_str()?.parse().ok());
                expected.is_some_and(|n| actual.is_some_and(|a| a != u64::from(n)))
            };
            if mismatch("season", season) || mismatch("episode", episode) {
                continue;
            }
            items.push(json!({
                "fileId": path, "name": file["name"].as_str().unwrap_or("Subtitle"),
                "release": file["release_name"].as_str().unwrap_or(""),
                "language": file["language"].as_str().or_else(|| parent["language"].as_str()).unwrap_or(""),
                "hearingImpaired": file["hi"] == true
            }));
        }
    }
    Ok(json!({"items":items, "totalPages":1}))
}

fn extract_srt(
    bytes: Vec<u8>,
    season: Option<u32>,
    episode: Option<u32>,
) -> Result<Vec<u8>, String> {
    use std::io::{Cursor, Read};
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes))
        .map_err(|_| "Unsupported archive. Choose a ZIP with SRT files.")?;
    if archive.len() > 100 {
        return Err("Too many files in subtitle archive.".into());
    }
    let srt_count = archive
        .file_names()
        .filter(|name| name.to_ascii_lowercase().ends_with(".srt"))
        .count();
    let mut selected = None;
    for i in 0..archive.len() {
        let file = archive
            .by_index(i)
            .map_err(|_| "Unreadable subtitle archive.")?;
        if !file.name().to_ascii_lowercase().ends_with(".srt") {
            continue;
        }
        if let Some(ep) = episode {
            let name = file.name().to_ascii_lowercase();
            let marker = name
                .split(|c: char| !c.is_ascii_alphanumeric())
                .find_map(|token| {
                    let (s, e) = token
                        .strip_prefix('s')
                        .and_then(|v| v.split_once('e'))
                        .or_else(|| token.split_once('x'))?;
                    if s.len() > 3 || e.len() > 4 {
                        return None;
                    }
                    Some((s.parse::<u32>().ok()?, e.parse::<u32>().ok()?))
                });
            match marker {
                Some((s, e)) if e != ep || season.is_some_and(|n| n != s) => continue,
                None if srt_count > 1 => continue,
                _ => {}
            }
        }
        if selected.is_some() {
            return Err("Multiple SRT files. Choose a single release.".into());
        }
        let mut content = Vec::new();
        file.take(MAX_BYTES as u64 + 1)
            .read_to_end(&mut content)
            .map_err(|_| "Cannot extract subtitle.")?;
        if content.len() > MAX_BYTES {
            return Err("Subtitle exceeds 4 MB.".into());
        }
        selected = Some(content);
    }
    selected.ok_or_else(|| "No SRT file in archive.".into())
}

#[tauri::command]
pub async fn source_download(
    app: tauri::AppHandle,
    path: String,
    season: Option<u32>,
    episode: Option<u32>,
) -> Result<tauri::ipc::Response, String> {
    if let Some(id) = path.strip_prefix("subsro:") {
        let id = id.parse::<u64>().map_err(|_| "Invalid Subs.ro ID.")?;
        let url =
            url::Url::parse(&format!("https://api.subs.ro/v1.0/subtitle/{id}/download")).unwrap();
        return Ok(tauri::ipc::Response::new(extract_srt(
            subsro_get(&app, url).await?,
            season,
            episode,
        )?));
    }
    if !valid_subdl_path(&path) {
        return Err("Invalid SubDL file.".into());
    }
    let response = client(false)?
        .get(format!("https://dl.subdl.com{path}"))
        .send()
        .await
        .map_err(|_| "Cannot reach SubDL download server.")?;
    if !response.status().is_success() {
        return Err(format!(
            "SubDL download failed (HTTP {}).",
            response.status().as_u16()
        ));
    }
    let bytes = bounded(response).await?;
    let content = if path.ends_with(".zip") {
        extract_srt(bytes, season, episode)?
    } else {
        bytes
    };
    Ok(tauri::ipc::Response::new(content))
}

#[cfg(test)]
mod subdl_tests {
    use super::*;
    #[test]
    fn restrict_downloads_and_match_episode() {
        for path in [
            "/subtitle/../abc",
            "/subtitle/a.zip?x",
            "https://evil.test/subtitle/a.zip",
            "/subtitle/a/b/c",
        ] {
            assert!(!valid_subdl_path(path));
        }
        let data = json!({"status":true,"subtitles":[{"unpack_files":[
            {"url":"/subtitle/a/b","episode":2,"format":"srt"},
            {"url":"/subtitle/a/c","episode":3,"format":"srt"}
        ]}]});
        let result = subdl_items(&data, Some(1), Some(3)).unwrap();
        assert_eq!(result["items"].as_array().unwrap().len(), 1);
        assert_eq!(result["items"][0]["fileId"], "/subtitle/a/c");
    }

    #[test]
    fn select_episode_from_pack() {
        use std::io::{Cursor, Write};
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for name in ["show.s01e02.srt", "show.s01e03.srt"] {
            zip.start_file(name, zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(name.as_bytes()).unwrap();
        }
        let bytes = zip.finish().unwrap().into_inner();
        assert!(extract_srt(bytes.clone(), Some(2), Some(3)).is_err());
        assert_eq!(
            extract_srt(bytes, Some(1), Some(3)).unwrap(),
            b"show.s01e03.srt"
        );
    }

    #[test]
    fn read_archive_in_memory() {
        use std::io::{Cursor, Write};
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file("caption.SRT", zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(b"captions").unwrap();
        assert_eq!(
            extract_srt(zip.finish().unwrap().into_inner(), None, None).unwrap(),
            b"captions"
        );
    }
}
