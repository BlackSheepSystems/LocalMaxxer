//! One OpenAI-compatible address for every model: local ones, and `provider/model` ones from other servers.

use crate::chat::{self, Event};
use crate::config::{Config, Engine, Provider};
use crate::engine::{self, Link, Running};
use crate::hf::chain;
use crate::hw::Machine;
use crate::store::{self, Local};
use axum::body::Body;
use axum::extract::{DefaultBodyLimit, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use bytes::Bytes;
use futures_util::StreamExt;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{mpsc, OwnedRwLockReadGuard, RwLock};

pub struct App {
    pub cfg: Config,
    pub machine: Machine,
    pub models: Vec<Local>,
    key: [u8; 32],
    /// Requests hold this for reading while they run, and a model switch needs it for writing. So a switch waits for
    /// running answers instead of cutting them off.
    slot: Arc<RwLock<Option<Running>>>,
    /// For other servers. Does not follow redirects, so a key is only ever sent to the address in the settings.
    web: reqwest::Client,
    near: reqwest::Client,
}

type Lease = OwnedRwLockReadGuard<Option<Running>>;

struct Fail(StatusCode, String);

impl IntoResponse for Fail {
    fn into_response(self) -> Response {
        let kind = if self.0.is_client_error() { "invalid_request_error" } else { "server_error" };
        (self.0, Json(json!({ "error": { "message": self.1, "type": kind, "code": self.0.as_u16() } }))).into_response()
    }
}

fn bad(m: impl Into<String>) -> Fail {
    Fail(StatusCode::BAD_REQUEST, m.into())
}

impl App {
    pub fn new(cfg: Config, machine: Machine, models: Vec<Local>, key: &str) -> Result<App, String> {
        let client = || reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).connect_timeout(Duration::from_secs(20));
        Ok(App {
            cfg,
            machine,
            models,
            key: Sha256::digest(key).into(),
            slot: Default::default(),
            web: client().build().map_err(|e| e.to_string())?,
            near: client().no_proxy().build().map_err(|e| e.to_string())?,
        })
    }

    async fn find(&self, name: &str) -> Result<Local, Fail> {
        if matches!(name, "" | "default" | "local") {
            if let Some(r) = self.slot.read().await.as_ref() {
                if let Some(l) = self.models.iter().find(|l| l.id == r.id) {
                    return Ok(l.clone());
                }
            }
            return self.models.first().cloned().ok_or(Fail(StatusCode::NOT_FOUND, "There are no models on this computer yet. Get one with: maxxer pull".into()));
        }
        self.models.iter().find(|l| l.id.eq_ignore_ascii_case(name)).cloned().ok_or_else(|| Fail(StatusCode::NOT_FOUND, format!("There is no model called {name:?}. GET /v1/models lists them.")))
    }

    /// Makes sure `l` is the loaded model.
    async fn ready(self: Arc<Self>, l: Local) -> Result<Lease, String> {
        {
            let now = self.slot.clone().read_owned().await;
            if now.as_ref().is_some_and(|r| r.id == l.id && !crashed(r)) {
                return Ok(now);
            }
        }
        let mut w = self.slot.clone().write_owned().await;
        let keep = match w.as_mut() {
            Some(r) => r.id == l.id && r.alive(),
            None => false,
        };
        if !keep {
            if let Some(old) = w.take() {
                old.stop().await;
            }
            *w = Some(self.launch(&l).await?);
        }
        Ok(w.downgrade())
    }

    async fn launch(&self, l: &Local) -> Result<Running, String> {
        let mut why = Vec::new();
        for e in store::engines(&self.cfg, l) {
            let t = std::time::Instant::now();
            eprintln!("Loading {} with {}...", l.id, name_of(e));
            match engine::start(&self.cfg, &self.machine, l, e).await {
                Ok(r) => {
                    eprintln!("{} is ready after {:.1} s.", l.id, t.elapsed().as_secs_f64());
                    return Ok(r);
                }
                Err(e) => {
                    eprintln!("That did not work: {e}");
                    why.push(e);
                }
            }
        }
        if why.is_empty() {
            return Err(format!("no installed engine can run {} ({}). Run `maxxer doctor` to see what is missing", l.id, l.model.arch));
        }
        Err(why.join("; "))
    }

    pub async fn preload(self: &Arc<Self>, name: &str) -> Result<(), String> {
        let l = self.find(name).await.map_err(|f| f.1)?;
        self.clone().ready(l).await.map(drop)
    }

    pub async fn shutdown(&self) {
        // Waiting for answers to finish could take minutes, so only a quick try; the engine ends with this program anyway.
        if let Ok(mut s) = tokio::time::timeout(Duration::from_secs(2), self.slot.write()).await {
            if let Some(r) = s.take() {
                r.stop().await;
            }
        }
    }
}

fn crashed(r: &Running) -> bool {
    match &r.link {
        Link::Lmx(l) => l.listen("alive").map(|_| l.forget("alive")).is_err(),
        // A dead llama.cpp server shows up as a refused connection, which is handled where it happens.
        Link::Http { .. } => false,
    }
}

pub fn name_of(e: Engine) -> &'static str {
    match e {
        Engine::Lmx => "LocalMaxxer's engine",
        _ => "llama.cpp",
    }
}

pub fn router(app: Arc<App>) -> Router {
    Router::new()
        .route("/v1/models", get(models))
        .route("/v1/chat/completions", post(|s, b| handle(s, "/chat/completions", b)))
        .route("/v1/completions", post(|s, b| handle(s, "/completions", b)))
        .route("/v1/responses", post(|s, b| handle(s, "/responses", b)))
        .route("/v1/messages", post(|s, b| handle(s, "/messages", b)))
        .layer(DefaultBodyLimit::max(64 << 20))
        .layer(axum::middleware::from_fn_with_state(app.clone(), guard))
        .route("/health", get(|| async { Json(json!({ "status": "ok" })) }))
        .with_state(app)
}

fn given(h: &HeaderMap) -> Option<&str> {
    let bearer = h.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).and_then(|v| v.split_once(' ')).filter(|(k, _)| k.eq_ignore_ascii_case("bearer")).map(|(_, v)| v.trim());
    bearer.or_else(|| h.get("x-api-key").and_then(|v| v.to_str().ok()))
}

/// Every request needs the key, on this computer too: otherwise any web page open in a browser could use the server.
async fn guard(State(app): State<Arc<App>>, q: Request, next: Next) -> Response {
    // Comparing hashes keeps the time taken from revealing how much of a guess was right.
    if given(q.headers()).is_some_and(|k| <[u8; 32]>::from(Sha256::digest(k)) == app.key) {
        return next.run(q).await;
    }
    Fail(StatusCode::UNAUTHORIZED, "Wrong or missing API key. `maxxer key` prints it.".into()).into_response()
}

async fn models(State(app): State<Arc<App>>) -> Json<Value> {
    let on = app.slot.try_read().ok().and_then(|s| s.as_ref().map(|r| (r.id.clone(), r.engine)));
    let mut data: Vec<Value> = app.models.iter().map(|l| json!({ "id": l.id, "object": "model", "created": 0, "owned_by": "local", "loaded_with": on.as_ref().filter(|r| r.0 == l.id).map(|r| name_of(r.1)) })).collect();
    for p in &app.cfg.providers {
        data.extend(p.models.iter().map(|m| json!({ "id": format!("{}/{m}", p.name), "object": "model", "created": 0, "owned_by": p.name })));
    }
    Json(json!({ "object": "list", "data": data }))
}

async fn handle(State(app): State<Arc<App>>, path: &'static str, body: Bytes) -> Result<Response, Fail> {
    let mut b: Value = serde_json::from_slice(&body).map_err(|e| bad(format!("The request is not valid JSON: {e}")))?;
    if !b.is_object() {
        return Err(bad("The request must be a JSON object"));
    }
    let name = b["model"].as_str().unwrap_or("").to_string();
    let online = |full: &str| {
        let (p, m) = full.split_once('/')?;
        app.cfg.providers.iter().find(|x| x.name == p).map(|p| (p.clone(), m.to_string()))
    };
    if let Some((p, m)) = online(&name) {
        return to_provider(&app, &p, &m, path, b).await;
    }
    let l = app.find(&name).await?;
    b["model"] = json!(l.id);
    let mut fresh = true;
    loop {
        // In a task of its own, so that a program that gives up waiting does not cancel the loading.
        let lease = tokio::spawn(app.clone().ready(l.clone())).await.map_err(|e| Fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        let lease = match (lease, app.cfg.online_fallback.as_deref().and_then(online)) {
            (Ok(x), _) => x,
            (Err(why), Some((p, m))) => {
                eprintln!("Using {}/{m} online instead: {why}", p.name);
                return to_provider(&app, &p, &m, path, b).await;
            }
            (Err(why), None) => return Err(Fail(StatusCode::SERVICE_UNAVAILABLE, format!("{} could not be started: {why}", l.id))),
        };
        let served = HeaderValue::from_static("local");
        let link = match &lease.as_ref().expect("a lease always holds a running model").link {
            Link::Lmx(x) => Ok(x.clone()),
            Link::Http { base, key } => Err((base.clone(), key.clone())),
        };
        match link {
            Ok(_) if path != "/chat/completions" => return Err(bad("LocalMaxxer's engine only supports /v1/chat/completions. Set engine = \"llama\" in the settings to use the other addresses.")),
            Ok(lmx) => return to_lmx(lmx, l.id.clone(), chat::read(&b).map_err(bad)?, lease, served).await,
            Err((base, key)) => match app.near.post(format!("{base}{path}")).bearer_auth(key).json(&b).send().await {
                Ok(r) => return Ok(relay(r, served, Some(lease))),
                Err(e) if e.is_connect() && fresh => {
                    // The engine died since the last request. Clear it away and start it once more.
                    fresh = false;
                    drop(lease);
                    let mut w = app.slot.write().await;
                    if w.as_mut().is_some_and(|r| !r.alive()) {
                        w.take();
                    }
                }
                Err(e) => return Err(Fail(StatusCode::BAD_GATEWAY, format!("The engine did not answer: {}", chain(&e)))),
            },
        }
    }
}

async fn to_provider(app: &App, p: &Provider, model: &str, path: &str, mut b: Value) -> Result<Response, Fail> {
    b["model"] = json!(model);
    let mut r = app.web.post(format!("{}{path}", p.base_url.trim_end_matches('/'))).json(&b);
    if let Some(v) = &p.api_key_env {
        let key = std::env::var(v).map_err(|_| Fail(StatusCode::SERVICE_UNAVAILABLE, format!("The key for {} is missing: set the environment variable {v} and restart maxxer.", p.name)))?;
        r = r.bearer_auth(key.trim());
    }
    let r = r.send().await.map_err(|e| Fail(StatusCode::BAD_GATEWAY, format!("Cannot reach {}: {}", p.name, chain(&e.without_url()))))?;
    if r.status().is_redirection() {
        return Err(Fail(StatusCode::BAD_GATEWAY, format!("{} answered with a redirect. Check its base_url.", p.name)));
    }
    Ok(relay(r, HeaderValue::from_str(&p.name).unwrap_or(HeaderValue::from_static("provider")), None))
}

fn relay(r: reqwest::Response, served: HeaderValue, lease: Option<Lease>) -> Response {
    let mut out = Response::builder().status(r.status()).header("x-maxxer-served-by", served);
    for h in [header::CONTENT_TYPE, header::RETRY_AFTER] {
        if let Some(v) = r.headers().get(&h) {
            out = out.header(h, v);
        }
    }
    // The lease lives inside the stream, so the model stays loaded until the last byte is sent.
    let s = r.bytes_stream().map(move |x| {
        let _hold = &lease;
        x
    });
    out.body(Body::from_stream(s)).unwrap()
}

async fn to_lmx(lmx: Arc<engine::Lmx>, model: String, ask: chat::Ask, lease: Lease, served: HeaderValue) -> Result<Response, Fail> {
    let stream = ask.stream;
    let (tx, mut rx) = mpsc::channel(64);
    tokio::spawn(async move {
        chat::run(lmx, model, ask, tx).await;
        drop(lease);
    });
    let gone = || Fail(StatusCode::SERVICE_UNAVAILABLE, "The engine stopped.".into());
    // Look at the first event before answering, so that an early failure gets a proper status code.
    let first = match rx.recv().await.ok_or_else(gone)? {
        Event::Failed { status, message } => return Err(Fail(StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_GATEWAY), message)),
        Event::Whole(v) => return Ok(([("x-maxxer-served-by", served)], Json(v)).into_response()),
        e => e,
    };
    debug_assert!(stream);
    let line = |e: Event| match e {
        Event::Chunk(v) | Event::Whole(v) => format!("data: {v}\n\n"),
        Event::Failed { message, .. } => format!("data: {}\n\n", json!({ "error": { "message": message, "type": "server_error" } })),
    };
    let s = futures_util::stream::iter([first])
        .chain(tokio_stream::wrappers::ReceiverStream::new(rx))
        .map(line)
        .chain(futures_util::stream::iter(["data: [DONE]\n\n".to_string()]))
        .map(Ok::<_, std::convert::Infallible>);
    Ok(Response::builder().header(header::CONTENT_TYPE, "text/event-stream").header(header::CACHE_CONTROL, "no-store").header("x-maxxer-served-by", served).body(Body::from_stream(s)).unwrap())
}
