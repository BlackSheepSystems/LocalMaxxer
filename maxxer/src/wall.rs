//! Keeps the engines on this computer from reaching the internet.
//!
//! A GGUF model is numbers and text. It cannot open a connection, only the program that runs it can. So the engines get
//! no passwords and are told to stay offline, and on Windows the firewall can hold them to it. The firewall never
//! filters traffic inside the computer, so maxxer still reaches them.

use crate::config::Config;
use std::path::{Path, PathBuf};
use tokio::process::Command;

/// Names of environment variables that an engine has no use for: secrets, and llama.cpp options that could turn on
/// downloads or tools without the settings file saying so.
fn withheld(name: &str) -> bool {
    let n = name.to_ascii_uppercase();
    n.starts_with("LLAMA_ARG_") || n.ends_with("_PROXY") || ["KEY", "TOKEN", "SECRET", "PASSWORD", "CREDENTIAL"].iter().any(|w| n.contains(w))
}

pub fn strip(c: &mut Command, cfg: &Config) {
    for (k, _) in std::env::vars_os() {
        let provider = cfg.providers.iter().any(|p| p.api_key_env.as_deref().is_some_and(|e| k.eq_ignore_ascii_case(e)));
        if provider || withheld(&k.to_string_lossy()) {
            c.env_remove(k);
        }
    }
    c.env("LLAMA_ARG_OFFLINE", "1").env("HF_HUB_OFFLINE", "1");
}

pub fn engines(cfg: &Config) -> Vec<PathBuf> {
    [cfg.lmx_engine(), cfg.llama_server()].into_iter().flatten().filter(|p| p.is_file()).collect()
}

/// The path goes in through the environment, so nothing in it can be read as a command.
async fn powershell(script: &str, exe: &Path) -> Result<String, String> {
    let exe = std::path::absolute(exe).map_err(|e| e.to_string())?;
    let mut c = Command::new("powershell.exe");
    c.args(["-NoProfile", "-NonInteractive", "-Command", script]).env("MAXXER_EXE", exe);
    let o = c.output().await.map_err(|e| format!("cannot start PowerShell: {e}"))?;
    if o.status.success() {
        Ok(String::from_utf8_lossy(&o.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&o.stderr).lines().find(|l| !l.trim().is_empty()).unwrap_or("PowerShell failed").trim().to_string())
    }
}

const FIND: &str = "$ErrorActionPreference='Stop'; $n='maxxer: keep offline ' + $env:MAXXER_EXE; ";

/// Whether the firewall rule for this engine is there and on. `None` when that cannot be told on this system.
pub async fn blocked(exe: &Path) -> Option<bool> {
    if !cfg!(windows) {
        return None;
    }
    let ask = "$r = Get-NetFirewallRule -DisplayName $n -ErrorAction SilentlyContinue | Where-Object { $_.Enabled -eq 'True' -and $_.Action -eq 'Block' -and $_.Direction -eq 'Outbound' }; $off = Get-NetFirewallProfile -PolicyStore ActiveStore | Where-Object { $_.Enabled -ne 'True' }; if ($r -and -not $off) { 'yes' } else { 'no' }";
    powershell(&format!("{FIND}{ask}"), exe).await.ok().map(|s| s == "yes")
}

/// Adds or removes the rule. Windows only lets an administrator do this.
pub async fn set(exe: &Path, block: bool) -> Result<(), String> {
    if !cfg!(windows) {
        return Err("this works on Windows only. On other systems the engines are told to stay offline, but nothing forces them to".into());
    }
    let clear = "Get-NetFirewallRule -DisplayName $n -ErrorAction SilentlyContinue | Remove-NetFirewallRule; ";
    let add = "New-NetFirewallRule -DisplayName $n -Direction Outbound -Program $env:MAXXER_EXE -Action Block -Profile Any | Out-Null";
    powershell(&format!("{FIND}{clear}{}", if block { add } else { "" }), exe)
        .await
        .map(drop)
        .map_err(|e| format!("{e}\nThe firewall can only be changed from a terminal opened with \"Run as administrator\"."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn engines_get_no_secrets() {
        for n in ["HF_TOKEN", "MAXXER_API_KEY", "OPENROUTER_API_KEY", "aws_secret_access_key", "LLAMA_ARG_TOOLS", "https_proxy"] {
            assert!(withheld(n), "{n}");
        }
        for n in ["PATH", "SystemRoot", "CUDA_VISIBLE_DEVICES", "LMX_MODELS", "TEMP"] {
            assert!(!withheld(n), "{n}");
        }
    }
}
