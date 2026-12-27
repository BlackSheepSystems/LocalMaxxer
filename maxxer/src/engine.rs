//! Starts an engine as a separate program and talks to it. A crash there cannot take the server down.

use crate::config::{random_hex, Config, Engine};
use crate::hw::Machine;
use crate::plan::{plan, Fit};
use crate::store::Local;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::mpsc;

pub struct Running {
    pub id: String,
    pub engine: Engine,
    child: Child,
    pub link: Link,
    #[cfg(windows)]
    _job: Option<win32job::Job>,
}

pub enum Link {
    /// llama.cpp's own server, on a port only this computer can reach.
    Http { base: String, key: String },
    Lmx(Arc<Lmx>),
}

impl Running {
    pub fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }
    pub async fn stop(mut self) {
        let _ = self.child.kill().await;
    }
}

/// On Windows a child outlives a parent that is ended from Task Manager. A job object ends both.
#[cfg(windows)]
fn tie(child: &Child) -> Option<win32job::Job> {
    let mut info = win32job::ExtendedLimitInfo::new();
    info.limit_kill_on_job_close();
    let job = win32job::Job::create_with_limit_info(&info).ok()?;
    job.assign_process(child.raw_handle()? as isize).ok()?;
    Some(job)
}

fn command(cfg: &Config, exe: &std::path::Path) -> Command {
    let mut c = Command::new(exe);
    crate::wall::strip(&mut c, cfg);
    c.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped()).kill_on_drop(true);
    #[cfg(windows)]
    c.creation_flags(0x0800_0000);
    c
}

/// Keeps the last lines an engine printed, so a failed start can say why.
fn watch(err: impl AsyncRead + Unpin + Send + 'static) -> Arc<Mutex<Vec<String>>> {
    let tail = Arc::new(Mutex::new(Vec::new()));
    let t = tail.clone();
    tokio::spawn(async move {
        let mut r = BufReader::new(err);
        let mut line = Vec::new();
        let show = std::env::var_os("MAXXER_ENGINE_LOG").is_some();
        while matches!(r.read_until(b'\n', &mut line).await, Ok(n) if n > 0) {
            let s = String::from_utf8_lossy(&line).trim_end().to_string();
            line.clear();
            if show {
                eprintln!("[engine] {s}");
            }
            let mut v = t.lock().unwrap();
            v.push(s);
            if v.len() > 60 {
                v.remove(0);
            }
        }
    });
    tail
}

fn reason(tail: &Mutex<Vec<String>>) -> String {
    let v = tail.lock().unwrap();
    let bad: Vec<&String> = v.iter().filter(|l| l.to_lowercase().contains("error") || l.contains("failed")).collect();
    let pick: Vec<&str> = if bad.is_empty() { v.iter().rev().take(3).rev().map(|s| s.as_str()).collect() } else { bad.iter().take(3).map(|s| s.as_str()).collect() };
    pick.join(" | ")
}

pub async fn start(cfg: &Config, m: &Machine, l: &Local, engine: Engine) -> Result<Running, String> {
    let context = plan(&l.model, m, cfg.context).context;
    let limit = Duration::from_secs(cfg.load_timeout_secs);
    let late = || format!("the engine was not ready after {} seconds", cfg.load_timeout_secs);
    match engine {
        Engine::Lmx => tokio::time::timeout(limit, start_lmx(cfg, l, context)).await.map_err(|_| late())?,
        _ => tokio::time::timeout(limit, start_llama(cfg, m, l, context)).await.map_err(|_| late())?,
    }
}

async fn start_llama(cfg: &Config, m: &Machine, l: &Local, context: u64) -> Result<Running, String> {
    let exe = cfg.llama_server().ok_or("llama-server is not installed")?;
    let oops = |e: std::io::Error| format!("{}: {e}", exe.display());
    let help = command(cfg, &exe).arg("--help").stdout(Stdio::piped()).output().await.map_err(oops)?;
    let has = |flag: &str| String::from_utf8_lossy(&help.stdout).contains(flag);
    // Reserve a free port. Something else could take it in between; then the engine stops and says so.
    let port = std::net::TcpListener::bind("127.0.0.1:0").and_then(|s| s.local_addr()).map_err(oops)?.port();
    let key = random_hex(24);
    let mut c = command(cfg, &exe);
    c.arg("-m").arg(&l.path).args(["--host", "127.0.0.1", "--port", &port.to_string(), "-c", &context.to_string(), "--alias", &l.id]);
    // Through the environment, because other programs can see command lines.
    c.env("LLAMA_API_KEY", &key);
    if has("--offline") {
        c.arg("--offline");
    }
    if has("--no-webui") {
        c.arg("--no-webui");
    }
    // Newer builds keep the busiest experts on the card and tune that themselves. Older ones place whole layers.
    if has("--moe-cache-fit") && m.vram_bytes > 0 && !m.unified && l.model.is_moe() && plan(&l.model, m, context).fit < Fit::Gpu {
        c.arg("--moe-cache-fit");
    }
    c.args(&cfg.llama_args);
    let mut child = c.spawn().map_err(oops)?;
    let tail = watch(child.stderr.take().unwrap());
    #[cfg(windows)]
    let _job = tie(&child);
    let http = reqwest::Client::builder().no_proxy().timeout(Duration::from_secs(5)).build().map_err(|e| e.to_string())?;
    loop {
        if let Ok(Some(s)) = child.try_wait() {
            tokio::time::sleep(Duration::from_millis(100)).await;
            return Err(format!("llama.cpp stopped while loading ({s}): {}", reason(&tail)));
        }
        if http.get(format!("http://127.0.0.1:{port}/health")).send().await.is_ok_and(|r| r.status().is_success()) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    Ok(Running {
        id: l.id.clone(),
        engine: Engine::Llama,
        child,
        link: Link::Http { base: format!("http://127.0.0.1:{port}/v1"), key },
        #[cfg(windows)]
        _job,
    })
}

const MAX_FRAME: usize = 16 << 20;
type Routes = Arc<Mutex<Option<HashMap<String, mpsc::UnboundedSender<Value>>>>>;

/// LocalMaxxer's engine: length-prefixed JSON messages over its standard input and output.
pub struct Lmx {
    out: mpsc::UnboundedSender<Vec<u8>>,
    /// `None` once the engine has stopped.
    routes: Routes,
    /// It writes one answer at a time.
    pub turn: Arc<tokio::sync::Mutex<()>>,
}

impl Lmx {
    pub fn send(&self, m: &Value) -> Result<(), String> {
        let body = m.to_string().into_bytes();
        if body.len() > MAX_FRAME {
            return Err("this request is too large for the engine".into());
        }
        let mut f = (body.len() as u32).to_le_bytes().to_vec();
        f.extend(body);
        self.out.send(f).map_err(|_| "the engine stopped".to_string())
    }
    pub fn listen(&self, id: &str) -> Result<mpsc::UnboundedReceiver<Value>, String> {
        let (tx, rx) = mpsc::unbounded_channel();
        self.routes.lock().unwrap().as_mut().ok_or("the engine stopped")?.insert(id.to_string(), tx);
        Ok(rx)
    }
    pub fn forget(&self, id: &str) {
        if let Some(r) = self.routes.lock().unwrap().as_mut() {
            r.remove(id);
        }
    }
}

async fn read_frame(r: &mut (impl AsyncRead + Unpin)) -> Option<Value> {
    let n = r.read_u32_le().await.ok()? as usize;
    if n > MAX_FRAME {
        return None;
    }
    let mut b = vec![0; n];
    r.read_exact(&mut b).await.ok()?;
    Some(serde_json::from_slice(&b).unwrap_or(Value::Null))
}

async fn start_lmx(cfg: &Config, l: &Local, context: u64) -> Result<Running, String> {
    let exe = cfg.lmx_engine().ok_or("LocalMaxxer's engine is not installed")?;
    // The engine looks for <models>/<name>/*.gguf, so point it at the folder above the one the file is in.
    let dir = std::path::absolute(&l.path).map_err(|e| e.to_string())?;
    let dir = dir.parent().ok_or("the model has no folder")?;
    let (root, name) = (dir.parent().ok_or("the model must be in a folder of its own")?, dir.file_name().and_then(|n| n.to_str()).ok_or("the folder name is not readable")?);
    let mut c = command(cfg, &exe);
    if cfg.exact {
        c.env("LMX_CBIAS", "0");
    }
    let mut child = c
        .args(["serve", "--parent-pid", &std::process::id().to_string()])
        .env("LMX_MODELS", root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|e| format!("{}: {e}", exe.display()))?;
    let tail = watch(child.stderr.take().unwrap());
    #[cfg(windows)]
    let _job = tie(&child);
    let (mut stdin, mut stdout) = (child.stdin.take().unwrap(), child.stdout.take().unwrap());
    let (out, mut queue) = mpsc::unbounded_channel::<Vec<u8>>();
    tokio::spawn(async move {
        while let Some(f) = queue.recv().await {
            if stdin.write_all(&f).await.is_err() || stdin.flush().await.is_err() {
                return;
            }
        }
    });
    let routes: Routes = Arc::new(Mutex::new(Some(HashMap::new())));
    let r = routes.clone();
    tokio::spawn(async move {
        while let Some(m) = read_frame(&mut stdout).await {
            if let (Some(id), Some(map)) = (m["id"].as_str(), r.lock().unwrap().as_ref()) {
                if let Some(tx) = map.get(id) {
                    let _ = tx.send(m.clone());
                }
            }
        }
        // Dropping the senders ends every request that is still waiting.
        r.lock().unwrap().take();
    });
    let lmx = Lmx { out, routes, turn: Default::default() };
    let mut rx = lmx.listen("load")?;
    lmx.send(&json!({ "type": "load", "id": "load", "model": name, "context": context, "turbo": true }))?;
    let mut why = String::new();
    loop {
        let Some(m) = rx.recv().await else {
            tokio::time::sleep(Duration::from_millis(100)).await;
            return Err(format!("LocalMaxxer's engine stopped while loading: {}", reason(&tail)));
        };
        match m["type"].as_str() {
            Some("error") => why = m["message"].as_str().unwrap_or("unknown reason").to_string(),
            Some("model_state") if m["loaded"] == true => break,
            Some("model_state") => return Err(format!("LocalMaxxer's engine could not load it: {why}")),
            _ => {}
        }
    }
    lmx.forget("load");
    Ok(Running {
        id: l.id.clone(),
        engine: Engine::Lmx,
        child,
        link: Link::Lmx(Arc::new(lmx)),
        #[cfg(windows)]
        _job,
    })
}
