//! GitHub mirrors for app updates, for users who cannot reach github.com well (mainland China, mostly).
//! Each mirror is a prefix proxy: `https://<host>/https://github.com/...` serves the same file. The hosts come from an
//! online list, and every check probes them so a dead one is skipped. The mirrors are third parties: an update they
//! serve is only installed when it carries a valid signature.

use std::time::Duration;

use futures_util::stream::{FuturesUnordered, StreamExt};
use serde::Serialize;

const SOURCE_LIST: &str = "https://hubp.tbedu.top/nodes.json";
/// Used when the online list cannot be read.
const FALLBACK_HOSTS: &[&str] = &["gh-proxy.com", "ghproxy.net", "gh.dpik.top", "github.tbap.top", "ghfile.geekertao.top"];
const RELEASES_PAGE: &str = "https://github.com/Mouseww/Bambao/releases/";
const RELEASES_API: &str = "https://api.github.com/repos/Mouseww/Bambao/releases";

/// Mirrors probed at the same time, and how many such rounds before giving up on them.
const BATCH: usize = 8;
const MAX_BATCHES: usize = 4;
const LIST_TIMEOUT: Duration = Duration::from_secs(5);
const PROBE_TIMEOUT: Duration = Duration::from_secs(8);
/// After the first answer, how long slower mirrors may still join as spares.
const GRACE: Duration = Duration::from_millis(1500);
/// Far more than a release listing needs; a mirror that sends more is not serving one.
const MAX_BODY: usize = 4 * 1024 * 1024;

#[derive(Serialize)]
pub struct Sources {
    /// URL prefixes that can serve the file, best first. An empty string is GitHub itself.
    prefixes: Vec<String>,
    /// What the first of them answered.
    body: String,
}

#[cfg_attr(mobile, allow(dead_code))]
impl Sources {
    pub fn prefixes(&self) -> &[String] {
        &self.prefixes
    }
    pub fn body(&self) -> &str {
        &self.body
    }
}

/// Finds where a release manifest or release listing of this app can be fetched from.
#[tauri::command]
pub async fn github_sources(url: String) -> Result<Sources, String> {
    let api = url.starts_with(RELEASES_API);
    if !api && !url.starts_with(RELEASES_PAGE) {
        return Err(format!("unsupported update URL: {url}"));
    }
    let client = crate::runtimes::client()?;
    let direct = [String::new()];
    // Most mirrors refuse the API, so GitHub is asked first there; for release files it is the last resort.
    if api {
        if let Some((prefixes, body)) = race(&client, &direct, &url).await {
            return Ok(Sources { prefixes, body });
        }
    }
    for batch in mirror_prefixes(&client).await.chunks(BATCH).take(MAX_BATCHES) {
        if let Some((mut prefixes, body)) = race(&client, batch, &url).await {
            prefixes.push(String::new());
            return Ok(Sources { prefixes, body });
        }
    }
    if !api {
        if let Some((prefixes, body)) = race(&client, &direct, &url).await {
            return Ok(Sources { prefixes, body });
        }
    }
    Err(format!("GitHub and its mirrors are unreachable: {url}"))
}

/// The same GitHub file through a mirror. Anything else is returned unchanged.
#[cfg_attr(mobile, allow(dead_code))] // Only the desktop updater downloads inside the app.
pub fn through(prefix: &str, url: &str) -> String {
    if prefix.starts_with("https://") && url.starts_with("https://github.com/") {
        format!("{prefix}{url}")
    } else {
        url.to_string()
    }
}

async fn mirror_prefixes(client: &reqwest::Client) -> Vec<String> {
    let listed = match client.get(SOURCE_LIST).timeout(LIST_TIMEOUT).send().await {
        Ok(res) if res.status().is_success() => res.text().await.map(|text| parse_list(&text)).unwrap_or_default(),
        _ => Vec::new(),
    };
    if listed.is_empty() {
        FALLBACK_HOSTS.iter().map(|host| format!("https://{host}/")).collect()
    } else {
        listed
    }
}

/// `{"data": ["host", ...]}` as URL prefixes. Entries that are not a bare host name are dropped.
fn parse_list(text: &str) -> Vec<String> {
    let Ok(json) = serde_json::from_str::<serde_json::Value>(text) else { return Vec::new() };
    let Some(hosts) = json.get("data").and_then(|data| data.as_array()) else { return Vec::new() };
    hosts
        .iter()
        .filter_map(|host| host.as_str())
        .filter(|host| host.contains('.') && host.chars().all(|c| c.is_alphanumeric() || c == '.' || c == '-'))
        .map(|host| format!("https://{host}/"))
        .collect()
}

/// Asks all prefixes at once. Returns those that answered, fastest first, with the first answer.
async fn race(client: &reqwest::Client, prefixes: &[String], url: &str) -> Option<(Vec<String>, String)> {
    let mut pending: FuturesUnordered<_> = prefixes
        .iter()
        .map(|prefix| async move { probe(client, &format!("{prefix}{url}")).await.map(|body| (prefix.clone(), body)) })
        .collect();
    let mut found = Vec::new();
    let mut first = None;
    let mut deadline = None;
    loop {
        let next = match deadline {
            Some(at) => tokio::time::timeout_at(at, pending.next()).await.unwrap_or(None),
            None => pending.next().await,
        };
        let Some(answer) = next else { break };
        if let Some((prefix, body)) = answer {
            found.push(prefix);
            first.get_or_insert(body);
            deadline.get_or_insert_with(|| tokio::time::Instant::now() + GRACE);
        }
    }
    first.map(|body| (found, body))
}

async fn probe(client: &reqwest::Client, url: &str) -> Option<String> {
    let mut res = client.get(url).timeout(PROBE_TIMEOUT).send().await.ok()?;
    if !res.status().is_success() {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await.ok()? {
        bytes.extend_from_slice(&chunk);
        if bytes.len() > MAX_BODY {
            return None;
        }
    }
    let body = String::from_utf8(bytes).ok()?;
    is_release_data(&body).then_some(body)
}

/// Mirrors often answer 200 with a page of their own, so the content is checked: a manifest, a release or a list of them.
fn is_release_data(body: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(body).is_ok_and(|json| json.is_array() || json.get("version").is_some() || json.get("tag_name").is_some())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_bare_hosts_only() {
        let list = r#"{"data":["gh-proxy.com","a.b/path","evil.com@x.y","","nodot"]}"#;
        assert_eq!(parse_list(list), vec!["https://gh-proxy.com/".to_string()]);
        assert!(parse_list("<html>").is_empty());
    }

    #[test]
    fn only_github_urls_go_through_a_mirror() {
        let url = "https://github.com/Mouseww/Bambao/releases/download/v1/x.exe";
        assert_eq!(through("https://m.example/", url), format!("https://m.example/{url}"));
        assert_eq!(through("", url), url);
        assert_eq!(through("https://m.example/", "https://other.example/x"), "https://other.example/x");
    }

    #[test]
    fn rejects_pages_that_are_not_release_data() {
        assert!(is_release_data(r#"{"version":"1.0.0"}"#));
        assert!(is_release_data("[]"));
        assert!(!is_release_data("<html></html>"));
        assert!(!is_release_data(r#"{"message":"rate limited"}"#));
    }
}
