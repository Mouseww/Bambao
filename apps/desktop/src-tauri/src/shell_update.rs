//! Lets the bundled server ask this app to update it. The server may be driven by a browser on this machine or by another device's
//! app; either way only the app can replace its own files. The server prints `BAMBAO_UPDATE check <stable|preview>` or
//! `BAMBAO_UPDATE install` on stdout; the answers go back as `UPDATE {json}` lines on its stdin.

use std::time::{Duration, Instant};

use serde_json::json;
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::{mirrors, Backend};

const RELEASES_PAGE: &str = "https://github.com/Mouseww/Bambao/releases/";
const LATEST_MANIFEST: &str = "https://github.com/Mouseww/Bambao/releases/latest/download/latest.json";
const RELEASES_LIST_API: &str = "https://api.github.com/repos/Mouseww/Bambao/releases?per_page=20";
/// One download attempt through one source.
const DOWNLOAD_LIMIT: Duration = Duration::from_secs(15 * 60);

/// What the last check found: the manifest and the sources it can be fetched through, best first.
#[derive(Clone)]
pub struct Pending {
    manifest: String,
    prefixes: Vec<String>,
}

fn reply(backend: &Backend, value: serde_json::Value) {
    backend.tell(&format!("UPDATE {value}\n"));
}

/// Runs one request from the server (the text after `BAMBAO_UPDATE `) in the background.
pub fn handle(app: tauri::AppHandle, backend: Backend, request: &str) {
    let mut words = request.split_whitespace();
    match words.next() {
        Some("check") => {
            let preview = words.next() == Some("preview");
            tauri::async_runtime::spawn(async move {
                let out = match check(&app, &backend, preview).await {
                    Ok(Some((version, notes))) => json!({ "state": "available", "version": version, "notes": notes }),
                    Ok(None) => json!({ "state": "uptodate" }),
                    Err(error) => json!({ "state": "error", "error": error }),
                };
                reply(&backend, out);
            });
        }
        Some("install") => {
            tauri::async_runtime::spawn(async move {
                if let Err(error) = install(&app, &backend).await {
                    reply(&backend, json!({ "state": "error", "error": error }));
                }
            });
        }
        _ => {}
    }
}

/// The manifest of the newest release by version, previews included.
async fn newest_manifest() -> Result<String, String> {
    let listing = mirrors::github_sources(RELEASES_LIST_API.to_string()).await?;
    let releases: Vec<serde_json::Value> = serde_json::from_str(listing.body()).map_err(|e| e.to_string())?;
    let mut best: Option<(semver::Version, String)> = None;
    for release in releases.iter().filter(|r| r["draft"] != true) {
        let Some(version) = release["tag_name"].as_str().and_then(|t| semver::Version::parse(t.trim_start_matches('v')).ok()) else { continue };
        let manifest = release["assets"]
            .as_array()
            .and_then(|a| a.iter().find(|x| x["name"] == "latest.json"))
            .and_then(|x| x["browser_download_url"].as_str())
            .filter(|u| u.starts_with(RELEASES_PAGE));
        if let Some(url) = manifest {
            if best.as_ref().is_none_or(|(v, _)| version > *v) {
                best = Some((version, url.to_string()));
            }
        }
    }
    best.map(|(_, url)| url).ok_or_else(|| "no release found".to_string())
}

/// Checks `manifest` through `prefix`; the package is downloaded through the same prefix.
async fn check_through(app: &tauri::AppHandle, manifest: &str, prefix: &str) -> Result<Option<Update>, String> {
    let endpoints = [mirrors::through(prefix, manifest), manifest.to_string()];
    let urls = endpoints.iter().map(|u| u.parse::<tauri::Url>()).collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;
    let updater = app.updater_builder().endpoints(urls).map_err(|e| e.to_string())?.build().map_err(|e| e.to_string())?;
    let Some(mut update) = updater.check().await.map_err(|e| e.to_string())? else { return Ok(None) };
    update.download_url = mirrors::through(prefix, update.download_url.as_str()).parse::<tauri::Url>().map_err(|e| e.to_string())?;
    Ok(Some(update))
}

async fn check(app: &tauri::AppHandle, backend: &Backend, preview: bool) -> Result<Option<(String, Option<String>)>, String> {
    let manifest = if preview { newest_manifest().await? } else { LATEST_MANIFEST.to_string() };
    let sources = mirrors::github_sources(manifest.clone()).await?;
    let prefixes = sources.prefixes().to_vec();
    let mut failure = "no source answered".to_string();
    for prefix in &prefixes {
        match check_through(app, &manifest, prefix).await {
            Ok(found) => {
                *backend.update.lock().unwrap() = found.is_some().then(|| Pending { manifest: manifest.clone(), prefixes: prefixes.clone() });
                return Ok(found.map(|u| (u.version, u.body)));
            }
            Err(e) => failure = e,
        }
    }
    Err(failure)
}

/// Downloads the update found by the last check, stops the server, installs and restarts the app.
async fn install(app: &tauri::AppHandle, backend: &Backend) -> Result<(), String> {
    let pending = backend.update.lock().unwrap().clone().ok_or("check for an update first")?;
    let mut failure = "no source delivered the update".to_string();
    for prefix in &pending.prefixes {
        let update = match check_through(app, &pending.manifest, prefix).await {
            Ok(Some(update)) => update,
            Ok(None) => continue,
            Err(e) => {
                failure = e;
                continue;
            }
        };
        let mut received: u64 = 0;
        let mut painted = Instant::now() - Duration::from_secs(1);
        let progress = |chunk: usize, total: Option<u64>| {
            received += chunk as u64;
            if painted.elapsed() >= Duration::from_millis(500) {
                painted = Instant::now();
                reply(backend, json!({ "state": "installing", "received": received, "total": total }));
            }
        };
        match tokio::time::timeout(DOWNLOAD_LIMIT, update.download(progress, || {})).await {
            Ok(Ok(bytes)) => {
                reply(backend, json!({ "state": "installing", "done": true }));
                // Windows locks the files of a running server; it must be gone before the installer replaces them.
                backend.stop();
                if let Err(e) = update.install(bytes) {
                    // Nothing was replaced: bring the server back so the app is not left without one.
                    let _ = crate::spawn_backend(app, backend);
                    return Err(e.to_string());
                }
                app.restart();
            }
            Ok(Err(e)) => failure = e.to_string(),
            Err(_) => failure = "download timed out".to_string(),
        }
    }
    Err(failure)
}
