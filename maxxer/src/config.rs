//! Settings, kept in one small file. Every setting has a default, so the file is optional.

use serde::Deserialize;
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Engine {
    #[default]
    Auto,
    Lmx,
    Llama,
}

/// Another server that speaks the OpenAI format: a hosted service, or Strata or LocalMaxxer on this computer.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Provider {
    pub name: String,
    /// Including the version part, for example `https://openrouter.ai/api/v1`.
    pub base_url: String,
    /// The environment variable that holds the key. Keys are never written to the settings file.
    pub api_key_env: Option<String>,
    /// Models to list. Any other model still works as `name/model`.
    #[serde(default)]
    pub models: Vec<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Config {
    pub models_dir: PathBuf,
    /// More folders to look for models in. The Hugging Face cache is always included.
    pub extra_dirs: Vec<PathBuf>,
    pub engine: Engine,
    pub lmx_engine: Option<PathBuf>,
    pub llama_server: Option<PathBuf>,
    pub llama_args: Vec<String>,
    /// Run the model's own choice of experts. Otherwise LocalMaxxer's engine prefers ones already on the graphics card.
    pub exact: bool,
    pub context: u64,
    pub vram_gb: Option<f64>,
    pub port: u16,
    pub load_timeout_secs: u64,
    /// `provider/model` to use when a local model cannot be started. Sends the conversation off this computer, so it is off unless set.
    pub online_fallback: Option<String>,
    pub hf_endpoint: String,
    #[serde(rename = "provider")]
    pub providers: Vec<Provider>,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            models_dir: dirs::home_dir().unwrap_or_default().join("maxxer-models"),
            extra_dirs: vec![],
            engine: Engine::Auto,
            lmx_engine: None,
            llama_server: None,
            llama_args: vec![],
            exact: false,
            context: 32768,
            vram_gb: None,
            port: 8585,
            load_timeout_secs: 900,
            online_fallback: None,
            hf_endpoint: "https://huggingface.co".into(),
            providers: vec![],
        }
    }
}

pub const EXAMPLE: &str = include_str!("../maxxer.example.toml");

pub fn dir() -> PathBuf {
    std::env::var_os("MAXXER_HOME").map(PathBuf::from).unwrap_or_else(|| dirs::config_dir().unwrap_or_default().join("maxxer"))
}

pub fn file() -> PathBuf {
    dir().join("maxxer.toml")
}

fn parse(text: &str) -> Result<Config, String> {
    let c: Config = toml::from_str(text).map_err(|e| e.to_string())?;
    for p in &c.providers {
        if p.name.is_empty() || p.name.contains('/') || p.name == "local" {
            return Err(format!("provider name {:?} is not allowed: it must not be empty, \"local\" or contain \"/\"", p.name));
        }
        if !p.base_url.starts_with("https://") && !p.base_url.starts_with("http://") {
            return Err(format!("provider {}: base_url must start with https:// or http://", p.name));
        }
    }
    if let Some(f) = &c.online_fallback {
        let known = f.split_once('/').is_some_and(|(p, m)| !m.is_empty() && c.providers.iter().any(|x| x.name == p));
        if !known {
            return Err(format!("online_fallback {f:?} must be \"provider/model\" with a provider from this file"));
        }
    }
    if c.vram_gb.is_some_and(|v| !(0.0..=4096.0).contains(&v)) {
        return Err("vram_gb must be from 0 to 4096".into());
    }
    if c.context < 512 {
        return Err("context must be at least 512".into());
    }
    Ok(c)
}

pub fn load() -> Result<Config, String> {
    match std::fs::read_to_string(file()) {
        Ok(t) => parse(&t).map_err(|e| format!("{}: {e}", file().display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Config::default()),
        Err(e) => Err(format!("{}: {e}", file().display())),
    }
}

fn on_path(name: &str) -> Option<PathBuf> {
    let name = format!("{name}{}", std::env::consts::EXE_SUFFIX);
    std::env::split_paths(&std::env::var_os("PATH")?).filter(|d| d.is_absolute()).map(|d| d.join(&name)).find(|p| p.is_file())
}

fn beside_us(name: &str) -> Option<PathBuf> {
    let p = std::env::current_exe().ok()?.with_file_name(format!("{name}{}", std::env::consts::EXE_SUFFIX));
    p.is_file().then_some(p)
}

impl Config {
    pub fn lmx_engine(&self) -> Option<PathBuf> {
        if self.lmx_engine.is_some() {
            return self.lmx_engine.clone();
        }
        // Where LocalMaxxer's Windows installer puts it.
        let installed = dirs::data_local_dir().map(|d| d.join("Programs/LocalMaxxer/resources/engine/lmx-engine.exe")).filter(|p| cfg!(windows) && p.is_file());
        beside_us("lmx-engine").or(installed).or_else(|| on_path("lmx-engine"))
    }

    pub fn llama_server(&self) -> Option<PathBuf> {
        self.llama_server.clone().or_else(|| beside_us("llama-server")).or_else(|| on_path("llama-server"))
    }

    pub fn search_dirs(&self) -> Vec<PathBuf> {
        let mut d = vec![self.models_dir.clone()];
        d.extend(self.extra_dirs.iter().cloned());
        d.extend(hf_home().map(|h| h.join("hub")));
        d
    }
}

fn hf_home() -> Option<PathBuf> {
    std::env::var_os("HF_HOME").map(PathBuf::from).or_else(|| Some(dirs::home_dir()?.join(".cache/huggingface")))
}

/// Only needed for private and gated models. Read from where the Hugging Face tools keep it.
pub fn hf_token() -> Option<String> {
    let clean = |s: String| Some(s.trim().to_string()).filter(|s| !s.is_empty());
    std::env::var("HF_TOKEN").ok().and_then(clean).or_else(|| std::fs::read_to_string(hf_home()?.join("token")).ok().and_then(clean))
}

pub fn random_hex(bytes: usize) -> String {
    let mut b = vec![0u8; bytes];
    getrandom::fill(&mut b).expect("the system's random source works");
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// The key that programs must send to the server. Made once and kept.
pub fn server_key(dir: &Path) -> Result<String, String> {
    if let Some(k) = std::env::var("MAXXER_API_KEY").ok().filter(|k| !k.trim().is_empty()) {
        return Ok(k.trim().to_string());
    }
    let p = dir.join("server.key");
    let oops = |e: std::io::Error| format!("{}: {e}", p.display());
    match std::fs::read_to_string(&p) {
        Ok(k) if !k.trim().is_empty() => return Ok(k.trim().to_string()),
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(oops(e)),
        _ => {}
    }
    std::fs::create_dir_all(dir).map_err(oops)?;
    let k = format!("mx-{}", random_hex(24));
    let mut o = std::fs::OpenOptions::new();
    o.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut o, 0o600);
    std::io::Write::write_all(&mut o.open(&p).map_err(oops)?, k.as_bytes()).map_err(oops)?;
    Ok(k)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_example_file_is_valid() {
        let c = parse(EXAMPLE).unwrap();
        assert_eq!(c.port, Config::default().port);
        assert!(c.online_fallback.is_none(), "sending chats online must stay opt-in");
        // The commented-out lines must work too once someone uncomments them.
        let all: String = EXAMPLE.lines().map(|l| l.strip_prefix("#: ").unwrap_or(l)).collect::<Vec<_>>().join("\n");
        assert_eq!(parse(&all).unwrap().providers.len(), 3);
    }

    #[test]
    fn mistakes_are_reported() {
        assert!(parse("prot = 1").is_err());
        assert!(parse("online_fallback = \"nobody/model\"").is_err());
        assert!(parse("[[provider]]\nname = \"a/b\"\nbase_url = \"https://x\"").is_err());
    }
}
