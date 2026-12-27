//! The models that are already on this computer, and which engines can run them.

use crate::config::{Config, Engine};
use crate::gguf::{self, Model};
use std::collections::HashSet;
use std::path::{Path, PathBuf};

const MAX_DEPTH: usize = 7;
const MAX_ENTRIES: usize = 50_000;

#[derive(Clone, Debug)]
pub struct Local {
    pub id: String,
    pub path: PathBuf,
    pub bytes: u64,
    pub model: Model,
}

fn walk(dir: &Path, depth: usize, seen: &mut usize, out: &mut Vec<PathBuf>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    let mut all: Vec<PathBuf> = rd.flatten().map(|e| e.path()).collect();
    all.sort();
    for p in all {
        *seen += 1;
        if *seen > MAX_ENTRIES {
            return;
        }
        let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
        // Links to files are followed, because the Hugging Face cache is made of them. Links to folders are not.
        if p.is_dir() {
            if depth < MAX_DEPTH && !p.is_symlink() {
                walk(&p, depth + 1, seen, out);
            }
        } else if gguf::strip_gguf(name).is_some() && !gguf::is_helper(name) && gguf::shard_of(name).is_none_or(|s| s.1 == 1) {
            out.push(p);
        }
    }
}

/// Returns the models, and a line for each file that looked like one but cannot be used.
pub fn scan(dirs: &[PathBuf]) -> (Vec<Local>, Vec<String>) {
    let mut files = Vec::new();
    for d in dirs {
        walk(d, 0, &mut 0, &mut files);
    }
    let (mut out, mut trouble) = (Vec::<Local>::new(), Vec::new());
    let (mut real, mut ids) = (HashSet::new(), HashSet::new());
    for path in files {
        if !real.insert(path.canonicalize().unwrap_or_else(|_| path.clone())) {
            continue;
        }
        match gguf::open(&path) {
            Ok((model, parts)) => {
                let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("model.gguf");
                let base = gguf::shard_of(name).map_or_else(|| gguf::strip_gguf(name).unwrap_or(name), |s| s.0).to_string();
                let mut id = base.clone();
                let mut n = 2;
                while !ids.insert(id.to_lowercase()) {
                    id = format!("{base}-{n}");
                    n += 1;
                }
                let bytes = parts.iter().filter_map(|p| std::fs::metadata(p).ok()).map(|m| m.len()).sum();
                out.push(Local { id, path, bytes, model });
            }
            Err(e) => trouble.push(e),
        }
    }
    (out, trouble)
}

/// What LocalMaxxer's engine reads (engine/src/model.rs and quant.rs).
const LMX_ARCHS: &[&str] = &["qwen4exp", "qwen35moe", "qwen3moe", "lfm2moe", "gpt-oss", "deepseek2", "gemma4"];
const LMX_TYPES: &[u32] = &[0, 1, 2, 3, 6, 7, 8, 10, 11, 12, 13, 14, 16, 17, 18, 20, 21, 22, 23, 30, 39];

pub fn lmx_can(m: &Model) -> bool {
    m.is_moe() && LMX_ARCHS.contains(&m.arch.as_str()) && !m.unknown_types && m.types.iter().all(|t| LMX_TYPES.contains(t))
}

/// The architectures in llama.cpp's src/llama-arch.cpp at fd36a77 (27 December 2026). An older build may know fewer.
pub fn llama_knows(arch: &str) -> bool {
    include_str!("llama-archs.txt").lines().any(|l| l == arch)
}

/// LocalMaxxer's engine opens the first model in a folder, so it can only be given a folder with one model in it.
fn alone(path: &Path) -> bool {
    let Some(rd) = path.parent().and_then(|d| std::fs::read_dir(d).ok()) else { return false };
    let first = |n: &str| gguf::strip_gguf(n).is_some() && !n.starts_with("mmproj") && !n.starts_with("mtp-") && gguf::shard_of(n).is_none_or(|s| s.1 == 1);
    let names: Vec<_> = rd.flatten().map(|e| e.file_name()).filter(|n| n.to_str().is_none_or(first)).collect();
    path.extension().is_some_and(|e| e == "gguf") && names.len() == 1 && Some(names[0].as_os_str()) == path.file_name()
}

/// The engines to try for a model, best first.
pub fn engines(cfg: &Config, l: &Local) -> Vec<Engine> {
    let mut v = Vec::new();
    if cfg.engine != Engine::Llama && cfg.lmx_engine().is_some() && lmx_can(&l.model) && alone(&l.path) {
        v.push(Engine::Lmx);
    }
    if cfg.engine != Engine::Lmx && cfg.llama_server().is_some() {
        v.push(Engine::Llama);
    }
    v
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gguf::testing;

    fn put(p: &Path, extra: usize) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        let mut b = testing::moe();
        b.resize(b.len() + extra, 0);
        std::fs::write(p, b).unwrap();
    }

    #[test]
    fn finds_complete_models_only() {
        let d = std::env::temp_dir().join(format!("maxxer-{}", crate::config::random_hex(6)));
        let full = 200_000;
        put(&d.join("a/Model-Q4_K_M.gguf"), full);
        put(&d.join("b/Model-Q4_K_M.gguf"), full);
        put(&d.join("a/mmproj-F16.gguf"), full);
        put(&d.join("c/Half.gguf"), 10);
        put(&d.join("e/Split-00001-of-00002.gguf"), full);
        let (found, trouble) = scan(&[d.clone(), d.join("a")]);
        std::fs::remove_dir_all(&d).unwrap();
        assert_eq!(found.iter().map(|l| l.id.as_str()).collect::<Vec<_>>(), ["Model-Q4_K_M", "Model-Q4_K_M-2"]);
        assert_eq!(trouble.len(), 2, "{trouble:?}");
        assert!(lmx_can(&found[0].model) && llama_knows(&found[0].model.arch));
    }
}
