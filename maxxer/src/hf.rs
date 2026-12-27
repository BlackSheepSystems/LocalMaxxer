//! Hugging Face: finding models, reading their headers without downloading them, and downloading them safely.

use crate::gguf;
use futures_util::StreamExt;
use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use reqwest::{header, StatusCode};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const KEEP: &AsciiSet = &NON_ALPHANUMERIC.remove(b'-').remove(b'_').remove(b'.').remove(b'~').remove(b'/');

pub struct Hub {
    http: reqwest::Client,
    base: String,
    token: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Found {
    pub id: String,
    #[serde(default)]
    pub downloads: u64,
    #[serde(default)]
    pub gated: serde_json::Value,
    #[serde(default)]
    pub tags: Vec<String>,
    pub gguf: Option<GgufInfo>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct GgufInfo {
    #[serde(default)]
    pub architecture: String,
    pub chat_template: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct About {
    /// The exact commit, so that every file of a download comes from the same version of the repository.
    pub sha: String,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Clone, Debug, Deserialize)]
struct Entry {
    #[serde(rename = "type")]
    kind: String,
    path: String,
    #[serde(default)]
    size: u64,
    lfs: Option<Lfs>,
}

#[derive(Clone, Debug, Deserialize)]
struct Lfs {
    oid: String,
    size: u64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RemoteFile {
    pub path: String,
    pub size: u64,
    pub sha256: Option<String>,
}

/// One downloadable version of a model: a quantization, in one or more files.
#[derive(Clone, Debug, PartialEq)]
pub struct Version {
    pub label: String,
    pub files: Vec<RemoteFile>,
}

impl Version {
    pub fn bytes(&self) -> u64 {
        self.files.iter().map(|f| f.size).sum()
    }
}

pub fn valid_repo(repo: &str) -> bool {
    let ok = |s: &str| !s.is_empty() && !s.starts_with('.') && s.len() <= 96 && s.bytes().all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c));
    repo.split_once('/').is_some_and(|(a, b)| ok(a) && ok(b))
}

/// Paths come from the internet and become paths on this computer.
fn safe_path(p: &str) -> bool {
    p.split('/').all(|s| {
        let device = s.split('.').next().unwrap_or("").to_ascii_uppercase();
        let reserved = matches!(device.as_str(), "CON" | "PRN" | "AUX" | "NUL") || (device.len() == 4 && (device.starts_with("COM") || device.starts_with("LPT")));
        !s.is_empty() && s != "." && s != ".." && !reserved && !s.ends_with(['.', ' ']) && !s.contains(|c: char| c.is_control() || "\\:*?\"<>|".contains(c))
    })
}

/// "Q4_K_M" from "Some-Model-UD-Q4_K_M", or the whole name when nothing in it looks like a quantization.
fn label_of(stem: &str) -> String {
    let name = stem.rsplit('/').next().unwrap_or(stem);
    let words: Vec<&str> = name.split(['-', '.']).collect();
    let is_quant = |w: &str| {
        let u = w.to_ascii_uppercase();
        let digit_after = |p: &str| u.strip_prefix(p).is_some_and(|r| r.starts_with(|c: char| c.is_ascii_digit()));
        digit_after("IQ") || digit_after("Q") || digit_after("TQ") || matches!(u.as_str(), "BF16" | "F16" | "F32" | "MXFP4" | "NVFP4")
    };
    match words.iter().rposition(|w| is_quant(w)) {
        Some(i) => {
            let from = if i > 0 && matches!(words[i - 1], "UD" | "i1") { i - 1 } else { i };
            words[from..].join("-")
        }
        None => name.to_string(),
    }
}

pub fn versions(files: &[RemoteFile]) -> Vec<Version> {
    let mut sets: BTreeMap<String, Vec<RemoteFile>> = BTreeMap::new();
    let mut totals: BTreeMap<String, u32> = BTreeMap::new();
    for f in files {
        if !safe_path(&f.path) || gguf::is_helper(&f.path) {
            continue;
        }
        let Some(stem) = gguf::strip_gguf(&f.path) else { continue };
        let (key, total) = gguf::shard_of(&f.path).map_or((stem, 1), |(b, _, t)| (b, t));
        sets.entry(key.to_string()).or_default().push(f.clone());
        totals.insert(key.to_string(), total);
    }
    let mut out: Vec<Version> = sets
        .into_iter()
        .filter(|(k, v)| v.len() as u32 == totals[k])
        .map(|(k, mut files)| {
            files.sort_by(|a, b| a.path.cmp(&b.path));
            Version { label: label_of(&k), files }
        })
        .collect();
    // Two sets with one label would be impossible to tell apart, so fall back to their full names.
    let labels: Vec<String> = out.iter().map(|v| v.label.to_lowercase()).collect();
    for (i, v) in out.iter_mut().enumerate() {
        if labels.iter().filter(|l| **l == labels[i]).count() > 1 {
            let p = &v.files[0].path;
            v.label = gguf::shard_of(p).map_or_else(|| gguf::strip_gguf(p).unwrap_or(p), |s| s.0).replace('/', "_");
        }
    }
    out.sort_by_key(|v| v.bytes());
    out
}

impl Hub {
    pub fn new(base: &str, token: Option<String>) -> Result<Hub, String> {
        let http = reqwest::Client::builder()
            .user_agent(concat!("maxxer/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(20))
            .read_timeout(Duration::from_secs(60))
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Hub { http, base: base.trim_end_matches('/').to_string(), token })
    }

    fn get(&self, url: &str) -> reqwest::RequestBuilder {
        let r = self.http.get(url);
        match &self.token {
            // The client drops this header when the download is redirected to another host.
            Some(t) => r.bearer_auth(t),
            None => r,
        }
    }

    async fn json<T: serde::de::DeserializeOwned>(&self, r: reqwest::RequestBuilder, what: &str) -> Result<T, String> {
        let r = r.send().await.map_err(|e| format!("cannot reach Hugging Face: {}", chain(&e)))?;
        check(r.status(), what)?;
        r.json().await.map_err(|e| format!("unexpected answer from Hugging Face: {}", chain(&e)))
    }

    pub async fn search(&self, query: &str, limit: usize) -> Result<Vec<Found>, String> {
        let mut q = vec![("filter", "gguf".to_string()), ("sort", "downloads".into()), ("direction", "-1".into()), ("limit", limit.to_string())];
        if !query.trim().is_empty() {
            q.push(("search", query.trim().to_string()));
        }
        for e in ["gguf", "downloads", "gated", "tags"] {
            q.push(("expand[]", e.to_string()));
        }
        self.json(self.get(&format!("{}/api/models", self.base)).query(&q), "search").await
    }

    pub async fn about(&self, repo: &str) -> Result<About, String> {
        let i: About = self.json(self.get(&format!("{}/api/models/{repo}", self.base)), repo).await?;
        if i.sha.is_empty() || !i.sha.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Err("unexpected answer from Hugging Face".into());
        }
        Ok(i)
    }

    pub async fn files(&self, repo: &str, commit: &str) -> Result<Vec<RemoteFile>, String> {
        let mut url = format!("{}/api/models/{repo}/tree/{commit}?recursive=true", self.base);
        let mut out = Vec::new();
        for _ in 0..50 {
            let r = self.get(&url).send().await.map_err(|e| format!("cannot reach Hugging Face: {}", chain(&e)))?;
            check(r.status(), repo)?;
            let next = r.headers().get(header::LINK).and_then(|l| l.to_str().ok()).and_then(next_link);
            let page: Vec<Entry> = r.json().await.map_err(|e| format!("unexpected answer from Hugging Face: {}", chain(&e)))?;
            out.extend(page.into_iter().filter(|e| e.kind == "file").map(|e| match e.lfs {
                Some(l) => RemoteFile { path: e.path, size: l.size, sha256: Some(l.oid.to_lowercase()) },
                None => RemoteFile { path: e.path, size: e.size, sha256: None },
            }));
            match next {
                // Never send the token to another host.
                Some(n) if n.starts_with(&format!("{}/", self.base)) => url = n,
                _ => return Ok(out),
            }
        }
        Err(format!("{repo} has too many files"))
    }

    fn file_url(&self, repo: &str, commit: &str, path: &str) -> String {
        format!("{}/{repo}/resolve/{commit}/{}", self.base, utf8_percent_encode(path, KEEP))
    }

    /// Reads a model's description from the start of its files, usually a few megabytes out of tens of gigabytes.
    pub async fn inspect(&self, repo: &str, commit: &str, v: &Version) -> Result<gguf::Model, String> {
        let mut heads = Vec::new();
        for (i, f) in v.files.iter().enumerate() {
            let mut have: Vec<u8> = Vec::new();
            // Only the first file carries the vocabulary; the others start with a short list.
            let mut want: u64 = if i == 0 { 8 << 20 } else { 256 << 10 };
            let h = loop {
                let end = want.min(f.size);
                let r = self
                    .get(&self.file_url(repo, commit, &f.path))
                    .header(header::RANGE, format!("bytes={}-{}", have.len(), end.saturating_sub(1)))
                    .send()
                    .await
                    .map_err(|e| format!("cannot reach Hugging Face: {}", chain(&e)))?;
                check(r.status(), repo)?;
                if r.status() != StatusCode::PARTIAL_CONTENT {
                    have.clear();
                }
                let mut s = r.bytes_stream();
                while let Some(b) = s.next().await {
                    have.extend_from_slice(&b.map_err(|e| chain(&e))?);
                    if have.len() as u64 >= end {
                        break;
                    }
                }
                match gguf::parse(&have) {
                    Ok(h) => break h,
                    Err(gguf::Error::NeedMore) if want < f.size && want < gguf::MAX_HEADER => want *= 4,
                    Err(gguf::Error::NeedMore) => return Err(format!("{}: the file is cut short", f.path)),
                    Err(gguf::Error::Bad(e)) => return Err(format!("{}: {e}", f.path)),
                }
            };
            heads.push(h);
        }
        gguf::Model::from_shards(&heads)
    }

    /// Downloads one file. Continues an earlier attempt, and only gives the file its real name once its checksum is right.
    pub async fn fetch(&self, repo: &str, commit: &str, f: &RemoteFile, dir: &Path, mut progress: impl FnMut(u64)) -> Result<PathBuf, String> {
        if !safe_path(&f.path) {
            return Err(format!("refusing the unsafe file name {:?}", f.path));
        }
        let name = f.path.rsplit('/').next().unwrap();
        let to = dir.join(name);
        let part = dir.join(format!("{name}.part"));
        let oops = |e: std::io::Error| format!("{}: {e}", part.display());
        std::fs::create_dir_all(dir).map_err(oops)?;
        if to.exists() {
            let same = std::fs::metadata(&to).map_err(oops)?.len() == f.size;
            if same && (f.sha256.is_none() || Some(hash_file(&to)?.1) == f.sha256) {
                progress(f.size);
                return Ok(to);
            }
            return Err(format!("{} already exists and is a different file. Move it away first.", to.display()));
        }
        let mut tries = 0;
        let mut restarted = false;
        'again: loop {
            let (mut hash, mut have) = if part.exists() { hash_part(&part)? } else { (Sha256::new(), 0) };
            if have > f.size {
                std::fs::remove_file(&part).map_err(oops)?;
                continue;
            }
            if have < f.size {
                let mut r = self.get(&self.file_url(repo, commit, &f.path));
                if have > 0 {
                    r = r.header(header::RANGE, format!("bytes={have}-"));
                }
                let mut trouble = match r.send().await {
                    Ok(r) if r.status().is_success() => {
                        let resumed = r.status() == StatusCode::PARTIAL_CONTENT;
                        if have > 0 && !resumed {
                            (hash, have) = (Sha256::new(), 0);
                        }
                        let mut out = std::fs::OpenOptions::new().create(true).write(true).append(resumed).truncate(!resumed).open(&part).map_err(oops)?;
                        let mut s = r.bytes_stream();
                        let mut trouble = None;
                        while let Some(b) = s.next().await {
                            match b {
                                Ok(b) => {
                                    if have + b.len() as u64 > f.size {
                                        return Err(format!("{}: the server sent more than the {} bytes it announced", f.path, f.size));
                                    }
                                    out.write_all(&b).map_err(oops)?;
                                    hash.update(&b);
                                    have += b.len() as u64;
                                    tries = 0;
                                    progress(have);
                                }
                                Err(e) => {
                                    trouble = Some(chain(&e));
                                    break;
                                }
                            }
                        }
                        out.sync_all().map_err(oops)?;
                        trouble
                    }
                    Ok(r) if r.status().is_server_error() || r.status() == StatusCode::TOO_MANY_REQUESTS => Some(r.status().to_string()),
                    Ok(r) => return Err(check(r.status(), repo).err().unwrap_or_else(|| format!("unexpected answer {}", r.status()))),
                    Err(e) => Some(chain(&e)),
                };
                if trouble.is_none() && have < f.size {
                    trouble = Some("the connection closed early".into());
                }
                if let Some(t) = trouble {
                    tries += 1;
                    if tries > 6 {
                        return Err(format!("{}: {t}. Run the same command again to continue.", f.path));
                    }
                    tokio::time::sleep(Duration::from_secs(1 << tries.min(5))).await;
                    continue 'again;
                }
            }
            if f.sha256.as_ref().is_some_and(|want| *want != hex(&hash.finalize())) {
                std::fs::remove_file(&part).map_err(oops)?;
                if restarted {
                    return Err(format!("{}: the checksum is wrong twice in a row, so the file was not kept", f.path));
                }
                restarted = true;
                continue;
            }
            std::fs::rename(&part, &to).map_err(oops)?;
            return Ok(to);
        }
    }
}

fn check(s: StatusCode, what: &str) -> Result<(), String> {
    match s.as_u16() {
        200..=299 => Ok(()),
        401 | 403 => Err(format!("Hugging Face refused access to {what}. The name may be wrong, or the model is private or needs its terms accepted. For those, accept them on its page and set HF_TOKEN.")),
        404 => Err(format!("{what} was not found on Hugging Face")),
        429 => Err("Hugging Face says there were too many requests. Try again in a few minutes.".into()),
        _ => Err(format!("Hugging Face answered {s}")),
    }
}

fn next_link(h: &str) -> Option<String> {
    h.split(',').find(|p| p.contains("rel=\"next\"")).and_then(|p| Some(p.split_once('<')?.1.split_once('>')?.0.to_string()))
}

/// reqwest's own message leaves out the reason, which is the useful part.
pub fn chain(e: &dyn std::error::Error) -> String {
    let mut s = e.to_string();
    let mut at = e.source();
    while let Some(c) = at {
        let t = c.to_string();
        if !s.contains(&t) {
            s = format!("{s}: {t}");
        }
        at = c.source();
    }
    s
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn hash_part(p: &Path) -> Result<(Sha256, u64), String> {
    let oops = |e: std::io::Error| format!("{}: {e}", p.display());
    let mut f = std::fs::File::open(p).map_err(oops)?;
    let (mut h, mut n, mut buf) = (Sha256::new(), 0, vec![0u8; 1 << 20]);
    loop {
        match f.read(&mut buf).map_err(oops)? {
            0 => return Ok((h, n)),
            k => {
                h.update(&buf[..k]);
                n += k as u64;
            }
        }
    }
}

pub fn hash_file(p: &Path) -> Result<(u64, String), String> {
    hash_part(p).map(|(h, n)| (n, hex(&h.finalize())))
}

/// Prints one updating line.
pub struct Meter {
    label: String,
    total: u64,
    start: Option<(Instant, u64)>,
    last: Instant,
}

impl Meter {
    pub fn new(label: String, total: u64) -> Meter {
        Meter { label, total, start: None, last: Instant::now() }
    }
    pub fn at(&mut self, have: u64) {
        let (t0, h0) = *self.start.get_or_insert((Instant::now(), have));
        if have < self.total && self.last.elapsed() < Duration::from_millis(500) {
            return;
        }
        self.last = Instant::now();
        let rate = have.saturating_sub(h0) as f64 / t0.elapsed().as_secs_f64().max(0.001);
        let pct = if self.total == 0 { 100.0 } else { have as f64 * 100.0 / self.total as f64 };
        eprint!("\r{}  {pct:5.1}%  {:.1} of {:.1} GB  {:.0} MB/s   ", self.label, have as f64 / 1e9, self.total as f64 / 1e9, rate / 1e6);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::routing::get;
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    fn f(p: &str, size: u64) -> RemoteFile {
        RemoteFile { path: p.into(), size, sha256: None }
    }

    #[test]
    fn groups_files_into_versions() {
        let v = versions(&[
            f("README.md", 1),
            f("mmproj-BF16.gguf", 900),
            f("Qwen4-35B-A3B-UD-IQ2_XXS.gguf", 10),
            f("UD-Q4_K_XL/Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf", 20),
            f("UD-Q4_K_XL/Qwen4-35B-A3B-UD-Q4_K_XL-00002-of-00002.gguf", 21),
            f("Q8_0/Qwen4-35B-A3B-Q8_0-00001-of-00002.gguf", 40),
        ]);
        let l: Vec<_> = v.iter().map(|v| (v.label.as_str(), v.files.len(), v.bytes())).collect();
        assert_eq!(l, [("UD-IQ2_XXS", 1, 10), ("UD-Q4_K_XL", 2, 41)], "helpers and incomplete sets are left out");
    }

    #[test]
    fn equal_labels_get_full_names() {
        let v = versions(&[f("a-Q4_K_M.gguf", 1), f("b-Q4_K_M.gguf", 2)]);
        assert_eq!(v.iter().map(|v| v.label.as_str()).collect::<Vec<_>>(), ["a-Q4_K_M", "b-Q4_K_M"]);
    }

    #[test]
    fn unsafe_names_are_refused() {
        for p in ["../x.gguf", "/etc/x.gguf", "a/../../x.gguf", "C:x.gguf", "a\\b.gguf", "nul.gguf", "a//b.gguf", "x.gguf ", "a:b.gguf"] {
            assert!(!safe_path(p), "{p}");
        }
        assert!(safe_path("UD-Q4_K_XL/Model-1.5-Q4.gguf"));
        assert!(valid_repo("unsloth/Qwen4-35B-A3B-GGUF") && !valid_repo("a/b/c") && !valid_repo("../b") && !valid_repo("a/..") && !valid_repo("a/b?x"));
    }

    #[test]
    fn finds_the_next_page() {
        assert_eq!(next_link("<https://h/a?cursor=1>; rel=\"next\""), Some("https://h/a?cursor=1".into()));
        assert_eq!(next_link("<https://h/a>; rel=\"prev\""), None);
    }

    /// A small stand-in for Hugging Face. The first `cuts` downloads stop halfway.
    async fn fake(body: Vec<u8>, cuts: usize, sha: String) -> (Hub, Arc<AtomicUsize>) {
        let calls = Arc::new(AtomicUsize::new(0));
        let (n, size) = (calls.clone(), body.len());
        let tree = json!([
            { "type": "directory", "path": "Q4_K_M", "size": 0 },
            { "type": "file", "path": "Q4_K_M/m-Q4_K_M.gguf", "size": size, "oid": "x", "lfs": { "oid": sha, "size": size, "pointerSize": 1 } }
        ]);
        let app = axum::Router::new()
            .route("/api/models/{o}/{r}", get(|| async { axum::Json(json!({ "sha": "abc123" })) }))
            .route("/api/models/{o}/{r}/tree/abc123", get(move || async move { axum::Json(tree) }))
            .route(
                "/{o}/{r}/resolve/abc123/{*path}",
                get(move |h: axum::http::HeaderMap| async move {
                    let k = n.fetch_add(1, Ordering::SeqCst);
                    let range = h.get("range").and_then(|r| r.to_str().ok()).and_then(|r| r.strip_prefix("bytes=")).map(str::to_string);
                    let (a, b) = range.as_deref().and_then(|r| r.split_once('-')).unwrap_or(("0", ""));
                    let (a, b) = (a.parse::<usize>().unwrap(), b.parse::<usize>().map_or(body.len(), |b| (b + 1).min(body.len())));
                    let part = body[a..b].to_vec();
                    let mut chunks: Vec<Result<Vec<u8>, std::io::Error>> = vec![Ok(part.clone())];
                    if k < cuts {
                        chunks = vec![Ok(part[..part.len() / 2].to_vec()), Err(std::io::Error::other("cut"))];
                    }
                    let status = if range.is_some() { 206 } else { 200 };
                    axum::response::Response::builder().status(status).body(axum::body::Body::from_stream(futures_util::stream::iter(chunks))).unwrap()
                }),
            );
        let on = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", on.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(on, app).await });
        (Hub::new(&base, None).unwrap(), calls)
    }

    fn temp() -> PathBuf {
        std::env::temp_dir().join(format!("maxxer-{}", crate::config::random_hex(6)))
    }

    #[tokio::test]
    async fn inspects_then_downloads_and_survives_a_dropped_connection() {
        let mut body = gguf::testing::moe();
        body.resize(300_000, 7);
        let sha = hex(&Sha256::digest(&body));
        // The first request is the inspection, the second is the download that gets cut.
        let (hub, calls) = fake(body.clone(), 0, sha.clone()).await;
        let commit = hub.about("a/b").await.unwrap().sha;
        let v = versions(&hub.files("a/b", &commit).await.unwrap());
        assert_eq!((v.len(), v[0].label.as_str()), (1, "Q4_K_M"));
        assert_eq!(hub.inspect("a/b", &commit, &v[0]).await.unwrap().experts, 8);
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        let (hub, calls) = fake(body.clone(), 1, sha).await;
        let dir = temp();
        let p = hub.fetch("a/b", &commit, &v[0].files[0], &dir, |_| {}).await.unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), body);
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        // Once more: the finished file is checked and kept.
        hub.fetch("a/b", &commit, &v[0].files[0], &dir, |_| {}).await.unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1, "no .part file is left");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn a_damaged_file_is_never_kept() {
        let (hub, calls) = fake(vec![1; 1000], 0, "0".repeat(64)).await;
        let dir = temp();
        let f = RemoteFile { path: "x.gguf".into(), size: 1000, sha256: Some("0".repeat(64)) };
        assert!(hub.fetch("a/b", "abc123", &f, &dir, |_| {}).await.unwrap_err().contains("checksum"));
        assert_eq!(calls.load(Ordering::SeqCst), 2, "it is tried again once");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
