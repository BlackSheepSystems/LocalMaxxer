use std::path::{Path, PathBuf};
use std::process::Command;

fn main() {
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let shaders = manifest.join("shaders");
    let out = PathBuf::from(std::env::var("OUT_DIR").unwrap());
    let glslang = std::env::var("LMX_GLSLANG").map(PathBuf::from).unwrap_or_else(|_| manifest.join("..").join("toolchain").join("glslang-16.6.0").join("bin").join("glslang.exe"));
    println!("cargo:rerun-if-changed=shaders");
    println!("cargo:rerun-if-env-changed=LMX_GLSLANG");
    let mut list = String::new();
    let mut entries: Vec<PathBuf> = std::fs::read_dir(&shaders).map(|rd| rd.flatten().map(|e| e.path()).filter(|p| p.extension().map(|e| e == "comp").unwrap_or(false)).collect()).unwrap_or_default();
    entries.sort();
    for src in entries {
        let name = src.file_stem().unwrap().to_string_lossy().to_string();
        let dst = out.join(format!("{name}.spv"));
        compile(&glslang, &src, &dst);
        list.push_str(&format!("pub const {}: &[u8] = include_bytes!(r\"{}\");\n", name.to_uppercase(), dst.display()));
    }
    std::fs::write(out.join("shaders.rs"), list).unwrap();
}

fn compile(glslang: &Path, src: &Path, dst: &Path) {
    let status = Command::new(glslang).args(["-V", "--target-env", "vulkan1.3", "-o"]).arg(dst).arg(src).status();
    match status {
        Ok(s) if s.success() => {}
        Ok(s) => panic!("shader compile failed ({s}) for {}", src.display()),
        Err(e) => panic!("cannot run glslang at {}: {e}", glslang.display()),
    }
}
