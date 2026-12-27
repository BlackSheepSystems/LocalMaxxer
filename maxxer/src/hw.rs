//! What this computer has: graphics memory, RAM and processor.

use crate::config::Config;
use std::process::{Command, Stdio};

#[derive(Clone, Debug, Default)]
pub struct Machine {
    pub gpu: Option<String>,
    pub vram_bytes: u64,
    /// The graphics chip shares the RAM (Apple Silicon).
    pub unified: bool,
    pub ram_bytes: u64,
    pub ram_free: u64,
    pub cpu: String,
    pub cores: usize,
}

/// `name, MiB` lines from nvidia-smi; the card with the most memory wins.
fn parse_nvidia(out: &str) -> Option<(String, u64)> {
    out.lines()
        .filter_map(|l| {
            let (name, mib) = l.rsplit_once(',')?;
            Some((name.trim().to_string(), mib.trim().parse::<u64>().ok()? << 20))
        })
        .max_by_key(|g| g.1)
}

fn quiet(cmd: &mut Command) -> Option<String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let o = cmd.stdin(Stdio::null()).stderr(Stdio::null()).output().ok()?;
    o.status.success().then(|| String::from_utf8_lossy(&o.stdout).into_owned())
}

fn nvidia() -> Option<(String, u64)> {
    parse_nvidia(&quiet(Command::new("nvidia-smi").args(["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"]))?)
}

/// LocalMaxxer's engine sees every Vulkan card, whichever company made it.
fn engine(cfg: &Config) -> Option<(String, u64)> {
    let v: serde_json::Value = serde_json::from_str(&quiet(Command::new(cfg.lmx_engine()?).arg("probe"))?).ok()?;
    parse_engine(&v)
}

fn parse_engine(v: &serde_json::Value) -> Option<(String, u64)> {
    v["hw"]["gpus"]
        .as_array()?
        .iter()
        .filter(|g| g["discrete"] == true)
        .filter_map(|g| Some((g["name"].as_str()?.to_string(), (g["vram_gb"].as_f64()? * (1u64 << 30) as f64) as u64)))
        .max_by_key(|g| g.1)
}

/// AMD cards on Linux report their memory in a file.
fn sysfs() -> Option<(String, u64)> {
    std::fs::read_dir("/sys/class/drm")
        .ok()?
        .flatten()
        .filter_map(|e| std::fs::read_to_string(e.path().join("device/mem_info_vram_total")).ok()?.trim().parse::<u64>().ok())
        .max()
        .map(|v| ("AMD graphics card".to_string(), v))
}

pub fn probe(cfg: &Config) -> Machine {
    let mut s = sysinfo::System::new();
    s.refresh_memory();
    s.refresh_cpu_all();
    let mut m = Machine {
        ram_bytes: s.total_memory(),
        ram_free: s.available_memory(),
        cpu: s.cpus().first().map(|c| c.brand().trim().to_string()).unwrap_or_default(),
        cores: std::thread::available_parallelism().map_or(1, |n| n.get()),
        ..Default::default()
    };
    if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        m.gpu = Some(m.cpu.clone());
        m.vram_bytes = m.ram_bytes;
        m.unified = true;
    } else if let Some((name, vram)) = nvidia().or_else(|| engine(cfg)).or_else(sysfs) {
        m.gpu = Some(name);
        m.vram_bytes = vram;
    }
    if let Some(g) = cfg.vram_gb {
        m.vram_bytes = (g * (1u64 << 30) as f64) as u64;
        m.gpu.get_or_insert_with(|| "graphics card from the settings file".into());
    }
    m
}

pub fn free_disk(dir: &std::path::Path) -> Option<u64> {
    let real = dir.ancestors().find_map(|a| a.canonicalize().ok())?;
    // Windows' canonical paths start with \\?\, which mount points do not.
    let plain = std::path::PathBuf::from(real.to_string_lossy().trim_start_matches(r"\\?\").to_string());
    let disks = sysinfo::Disks::new_with_refreshed_list();
    disks.iter().filter(|d| plain.starts_with(d.mount_point())).max_by_key(|d| d.mount_point().as_os_str().len()).map(|d| d.available_space())
}

#[cfg(test)]
mod tests {
    #[test]
    fn reads_nvidia_smi() {
        assert_eq!(super::parse_nvidia("NVIDIA T400, 2048\nNVIDIA RTX A4500 Laptop GPU, 15360\n"), Some(("NVIDIA RTX A4500 Laptop GPU".into(), 15360 << 20)));
        assert_eq!(super::parse_nvidia("No devices were found"), None);
    }

    #[test]
    fn reads_the_engine_probe() {
        let v = serde_json::json!({ "hw": { "gpus": [
            { "name": "Built-in", "discrete": false, "vram_gb": 32.0 },
            { "name": "Radeon", "discrete": true, "vram_gb": 16.0 }
        ] } });
        assert_eq!(super::parse_engine(&v), Some(("Radeon".into(), 16 << 30)));
    }
}
