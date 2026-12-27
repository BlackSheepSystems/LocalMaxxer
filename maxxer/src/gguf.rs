//! Reads the header of a GGUF file: enough to know what a model is and where its bytes go.
//!
//! Works on a prefix of the file, so a model on Hugging Face can be judged from its first few megabytes.

use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};

pub const MAX_HEADER: u64 = 256 << 20;
const FIRST_READ: u64 = 8 << 20;

#[derive(Debug, PartialEq)]
pub enum Error {
    /// The header continues past the bytes that were given.
    NeedMore,
    Bad(String),
}

fn bad<T>(m: impl Into<String>) -> Result<T, Error> {
    Err(Error::Bad(m.into()))
}

#[derive(Clone, Debug, PartialEq)]
pub enum Value {
    Num(f64),
    Str(String),
    /// Numeric and boolean arrays. Text arrays (the vocabulary) are skipped.
    Nums(Vec<f64>),
    Skipped,
}

#[derive(Clone, Debug)]
pub struct Tensor {
    pub name: String,
    pub ty: u32,
    pub weights: u64,
    pub offset: u64,
    /// `None` when the type is not known here.
    pub bytes: Option<u64>,
}

#[derive(Clone, Debug)]
pub struct Header {
    pub meta: HashMap<String, Value>,
    pub tensors: Vec<Tensor>,
    /// Where the tensor data starts.
    pub data_start: u64,
}

/// ggml type id -> (values per block, bytes per block)
fn block(ty: u32) -> Option<(u64, u64)> {
    Some(match ty {
        0 | 26 => (1, 4),
        1 | 25 | 30 => (1, 2),
        2 | 20 => (32, 18),
        3 => (32, 20),
        6 => (32, 22),
        7 => (32, 24),
        8 => (32, 34),
        10 => (256, 84),
        11 | 21 => (256, 110),
        12 => (256, 144),
        13 => (256, 176),
        14 => (256, 210),
        16 => (256, 66),
        17 => (256, 74),
        18 => (256, 98),
        19 => (256, 50),
        22 => (256, 82),
        23 => (256, 136),
        24 => (1, 1),
        27 | 28 => (1, 8),
        29 => (256, 56),
        34 => (256, 54),
        35 => (256, 66),
        39 => (32, 17),
        _ => return None,
    })
}

struct Cur<'a> {
    b: &'a [u8],
    o: usize,
}

impl Cur<'_> {
    fn take(&mut self, n: u64) -> Result<&[u8], Error> {
        let n = usize::try_from(n).ok().filter(|n| (*n as u64) <= MAX_HEADER);
        let Some(n) = n else { return bad("implausible length in header") };
        let end = self.o + n;
        if end > self.b.len() {
            return Err(Error::NeedMore);
        }
        let s = &self.b[self.o..end];
        self.o = end;
        Ok(s)
    }
    fn u32(&mut self) -> Result<u32, Error> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into().unwrap()))
    }
    fn u64(&mut self) -> Result<u64, Error> {
        Ok(u64::from_le_bytes(self.take(8)?.try_into().unwrap()))
    }
    fn str(&mut self) -> Result<String, Error> {
        let n = self.u64()?;
        Ok(String::from_utf8_lossy(self.take(n)?).into_owned())
    }
    fn num(&mut self, ty: u32) -> Result<f64, Error> {
        Ok(match ty {
            0 | 7 => self.take(1)?[0] as f64,
            1 => self.take(1)?[0] as i8 as f64,
            2 => u16::from_le_bytes(self.take(2)?.try_into().unwrap()) as f64,
            3 => i16::from_le_bytes(self.take(2)?.try_into().unwrap()) as f64,
            4 => self.u32()? as f64,
            5 => self.u32()? as i32 as f64,
            6 => f32::from_bits(self.u32()?) as f64,
            10 => self.u64()? as f64,
            11 => self.u64()? as i64 as f64,
            12 => f64::from_bits(self.u64()?),
            t => return bad(format!("unknown metadata type {t}")),
        })
    }
    fn value(&mut self, ty: u32, depth: u32) -> Result<Value, Error> {
        match ty {
            8 => Ok(Value::Str(self.str()?)),
            9 => {
                if depth > 2 {
                    return bad("arrays nested too deep");
                }
                let et = self.u32()?;
                let n = self.u64()?;
                if n > 16_000_000 {
                    return bad("implausible array length");
                }
                if et == 8 || et == 9 {
                    for _ in 0..n {
                        if et == 8 {
                            let len = self.u64()?;
                            self.take(len)?;
                        } else {
                            self.value(9, depth + 1)?;
                        }
                    }
                    return Ok(Value::Skipped);
                }
                let mut v = Vec::new();
                for _ in 0..n {
                    v.push(self.num(et)?);
                }
                Ok(Value::Nums(v))
            }
            t => Ok(Value::Num(self.num(t)?)),
        }
    }
}

pub fn parse(b: &[u8]) -> Result<Header, Error> {
    let mut c = Cur { b, o: 0 };
    if c.take(4)? != b"GGUF" {
        return bad("not a GGUF file");
    }
    let version = c.u32()?;
    if !(2..=3).contains(&version) {
        return bad(format!("unsupported GGUF version {version}"));
    }
    let n_tensors = c.u64()?;
    let n_kv = c.u64()?;
    if n_tensors > 1_000_000 || n_kv > 100_000 {
        return bad("implausible header");
    }
    let mut meta = HashMap::new();
    for _ in 0..n_kv {
        let k = c.str()?;
        let ty = c.u32()?;
        let v = c.value(ty, 0)?;
        meta.insert(k, v);
    }
    let mut tensors = Vec::new();
    for _ in 0..n_tensors {
        let name = c.str()?;
        let dims = c.u32()?;
        if !(1..=4).contains(&dims) {
            return bad("bad tensor dimensions");
        }
        let mut n: u64 = 1;
        for _ in 0..dims {
            n = match n.checked_mul(c.u64()?) {
                Some(n) => n,
                None => return bad("tensor size overflows"),
            };
        }
        let ty = c.u32()?;
        let offset = c.u64()?;
        let bytes = block(ty).and_then(|(per, size)| (n / per).checked_mul(size));
        tensors.push(Tensor { name, ty, weights: n, offset, bytes });
    }
    let align = match meta.get("general.alignment") {
        Some(Value::Num(a)) if *a >= 1.0 => *a as u64,
        _ => 32,
    };
    Ok(Header { meta, tensors, data_start: (c.o as u64).div_ceil(align) * align })
}

pub fn read(path: &Path) -> Result<Header, String> {
    let len = std::fs::metadata(path).map_err(|e| format!("{}: {e}", path.display()))?.len();
    let mut want = FIRST_READ;
    loop {
        let mut b = Vec::new();
        let f = std::fs::File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
        f.take(want).read_to_end(&mut b).map_err(|e| format!("{}: {e}", path.display()))?;
        match parse(&b) {
            Ok(h) => return Ok(h),
            Err(Error::NeedMore) if want < len && want < MAX_HEADER => want *= 2,
            Err(Error::NeedMore) => return Err(format!("{}: the file is cut short", path.display())),
            Err(Error::Bad(e)) => return Err(format!("{}: {e}", path.display())),
        }
    }
}

impl Header {
    pub fn text(&self, k: &str) -> Option<&str> {
        match self.meta.get(k) {
            Some(Value::Str(s)) => Some(s),
            _ => None,
        }
    }

    /// The end of the last tensor: a shorter file is an unfinished download.
    pub fn needs_bytes(&self) -> u64 {
        self.tensors.iter().filter_map(|t| t.offset.checked_add(t.bytes?)).max().map_or(0, |e| self.data_start.saturating_add(e))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Thinking {
    No,
    /// Can be turned on and off for each request.
    Optional,
    Always,
}

/// What matters about a whole model, however many files it is split into.
#[derive(Clone, Debug, Default)]
pub struct Model {
    pub arch: String,
    pub layers: u64,
    pub experts: u64,
    pub experts_used: u64,
    pub max_context: u64,
    /// Bytes of routed expert weights. Only a few are used per token, so these can live in RAM.
    pub expert_bytes: u64,
    pub expert_weights: u64,
    /// Per-layer embedding tables, read a few rows at a time and left on the drive.
    pub table_bytes: u64,
    /// Everything else: used for every token, so it belongs on the graphics card.
    pub core_bytes: u64,
    pub core_weights: u64,
    /// Estimated conversation memory for one token of context, at 16 bits per value.
    pub kv_bytes_per_token: u64,
    pub types: Vec<u32>,
    pub unknown_types: bool,
    /// From the prompt template. `None` when the file has none.
    pub tools: Option<bool>,
    pub thinking: Option<Thinking>,
}

impl Model {
    pub fn is_moe(&self) -> bool {
        self.experts > 0
    }

    /// `shards` in order; the first one carries the description.
    pub fn from_shards(shards: &[Header]) -> Result<Model, String> {
        let first = shards.first().ok_or("no files")?;
        let arch = first.text("general.architecture").ok_or("the file does not say which architecture it is")?.to_string();
        // Adapters and picture readers use the same file format.
        if let Some(t) = first.text("general.type").filter(|t| *t != "model") {
            return Err(format!("this is not a whole model but its {t:?} part"));
        }
        let num = |k: &str| match first.meta.get(&format!("{arch}.{k}")) {
            Some(Value::Num(v)) if *v >= 0.0 => *v as u64,
            Some(Value::Nums(v)) => v.iter().cloned().fold(0.0, f64::max) as u64,
            _ => 0,
        };
        let skills = first.text("tokenizer.chat_template").map(crate::features::of_template);
        let mut m = Model {
            layers: num("block_count").saturating_sub(num("nextn_predict_layers")),
            experts: num("expert_count"),
            experts_used: num("expert_used_count"),
            max_context: num("context_length"),
            tools: skills.map(|s| s.0),
            thinking: skills.map(|s| s.1),
            ..Default::default()
        };
        let mut attention = std::collections::HashSet::new();
        for t in shards.iter().flat_map(|h| &h.tensors) {
            let Some(bytes) = t.bytes else {
                m.unknown_types = true;
                continue;
            };
            if t.name.contains("_exps") {
                m.expert_bytes += bytes;
                m.expert_weights += t.weights;
            } else if t.name.starts_with("per_layer_token_embd") {
                m.table_bytes += bytes;
            } else {
                m.core_bytes += bytes;
                m.core_weights += t.weights;
            }
            if !m.types.contains(&t.ty) {
                m.types.push(t.ty);
            }
            let mut parts = t.name.split('.');
            if let (Some("blk"), Some(l), Some("attn_k" | "attn_k_b" | "attn_kv_a_mqa")) = (parts.next(), parts.next(), parts.next()) {
                attention.insert(l.to_string());
            }
        }
        let heads = num("attention.head_count").max(1);
        let latent = num("attention.kv_lora_rank");
        let per_layer = if latent > 0 {
            2 * (latent + num("rope.dimension_count"))
        } else {
            let kv_heads = match num("attention.head_count_kv") {
                0 => heads,
                n => n,
            };
            let own = |k: &str| match num(k) {
                0 => num("embedding_length") / heads,
                n => n,
            };
            2 * kv_heads * (own("attention.key_length") + own("attention.value_length"))
        };
        let kv_layers = if attention.is_empty() { m.layers } else { attention.len() as u64 };
        m.kv_bytes_per_token = kv_layers * per_layer;
        m.arch = arch;
        Ok(m)
    }
}

/// `name-00001-of-00003.gguf` -> (`name`, 1, 3)
pub fn shard_of(file: &str) -> Option<(&str, u32, u32)> {
    let stem = strip_gguf(file)?;
    let (rest, total) = stem.rsplit_once("-of-")?;
    let (base, n) = rest.rsplit_once('-')?;
    let digits = |s: &str| s.len() == 5 && s.bytes().all(|c| c.is_ascii_digit());
    if !digits(total) || !digits(n) {
        return None;
    }
    let (n, total) = (n.parse().ok()?, total.parse().ok()?);
    (n >= 1 && n <= total && total <= 999).then_some((base, n, total))
}

pub fn strip_gguf(file: &str) -> Option<&str> {
    let cut = file.len().checked_sub(5)?;
    (file.is_char_boundary(cut) && file[cut..].eq_ignore_ascii_case(".gguf")).then(|| &file[..cut])
}

/// Drafters, picture readers and calibration files sit beside models and are not models themselves.
pub fn is_helper(file: &str) -> bool {
    file.to_ascii_lowercase().split(['-', '_', '.', '/', '\\']).any(|w| matches!(w, "mmproj" | "mtp" | "dflash" | "draft" | "drafter" | "eagle" | "imatrix" | "dspark" | "lora" | "adapter"))
}

/// All files of the model that `path` is the first file of. `None` for a later shard or an incomplete set.
pub fn files_of(path: &Path) -> Option<Vec<PathBuf>> {
    let name = path.file_name()?.to_str()?;
    let Some((base, n, total)) = shard_of(name) else { return Some(vec![path.to_path_buf()]) };
    if n != 1 {
        return None;
    }
    let ext = &name[name.len() - 5..];
    let all: Vec<PathBuf> = (1..=total).map(|i| path.with_file_name(format!("{base}-{i:05}-of-{total:05}{ext}"))).collect();
    all.iter().all(|p| p.is_file()).then_some(all)
}

pub fn open(path: &Path) -> Result<(Model, Vec<PathBuf>), String> {
    let files = files_of(path).ok_or_else(|| format!("{}: some parts of this model are missing", path.display()))?;
    let mut heads = Vec::new();
    for f in &files {
        let h = read(f)?;
        let have = std::fs::metadata(f).map_err(|e| e.to_string())?.len();
        if have < h.needs_bytes() {
            return Err(format!("{}: the download is not finished", f.display()));
        }
        heads.push(h);
    }
    Ok((Model::from_shards(&heads)?, files))
}

#[cfg(test)]
pub mod testing {
    /// Builds a small GGUF header. Tensors are (name, dims, type).
    pub fn build(arch: &str, nums: &[(&str, u32)], tensors: &[(&str, &[u64], u32)]) -> Vec<u8> {
        let mut b = b"GGUF".to_vec();
        let s = |b: &mut Vec<u8>, t: &str| {
            b.extend((t.len() as u64).to_le_bytes());
            b.extend(t.as_bytes());
        };
        b.extend(3u32.to_le_bytes());
        b.extend((tensors.len() as u64).to_le_bytes());
        b.extend((nums.len() as u64 + 2).to_le_bytes());
        s(&mut b, "general.architecture");
        b.extend(8u32.to_le_bytes());
        s(&mut b, arch);
        s(&mut b, "tokenizer.ggml.tokens");
        b.extend(9u32.to_le_bytes());
        b.extend(8u32.to_le_bytes());
        b.extend(2u64.to_le_bytes());
        s(&mut b, "a");
        s(&mut b, "bc");
        for (k, v) in nums {
            s(&mut b, &format!("{arch}.{k}"));
            b.extend(4u32.to_le_bytes());
            b.extend(v.to_le_bytes());
        }
        let mut off = 0u64;
        for (name, dims, ty) in tensors {
            s(&mut b, name);
            b.extend((dims.len() as u32).to_le_bytes());
            dims.iter().for_each(|d| b.extend(d.to_le_bytes()));
            b.extend(ty.to_le_bytes());
            b.extend(off.to_le_bytes());
            let (per, size) = super::block(*ty).unwrap();
            off += dims.iter().product::<u64>() / per * size;
        }
        b
    }

    pub fn moe() -> Vec<u8> {
        build(
            "qwen3moe",
            &[("block_count", 2), ("expert_count", 8), ("expert_used_count", 2), ("context_length", 4096), ("embedding_length", 64), ("attention.head_count", 4), ("attention.head_count_kv", 2), ("attention.key_length", 32), ("attention.value_length", 32)],
            &[("token_embd.weight", &[64, 32], 0), ("blk.0.attn_k.weight", &[64, 64], 0), ("blk.1.attn_k.weight", &[64, 64], 0), ("blk.0.ffn_up_exps.weight", &[256, 4, 8], 12), ("per_layer_token_embd.weight", &[64, 2], 0)],
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sorts_bytes_by_where_they_belong() {
        let m = Model::from_shards(&[parse(&testing::moe()).unwrap()]).unwrap();
        assert_eq!((m.arch.as_str(), m.layers, m.experts), ("qwen3moe", 2, 8));
        assert_eq!(m.expert_bytes, 256 * 4 * 8 / 256 * 144);
        assert_eq!(m.table_bytes, 64 * 2 * 4);
        assert_eq!(m.core_bytes, (64 * 32 + 2 * 64 * 64) * 4);
        // 2 layers x 2 heads x (32 key + 32 value) x 2 bytes
        assert_eq!(m.kv_bytes_per_token, 512);
    }

    #[test]
    fn every_prefix_asks_for_more_and_never_panics() {
        let b = testing::moe();
        for n in 0..b.len() {
            assert_eq!(parse(&b[..n]).unwrap_err(), Error::NeedMore, "at {n}");
        }
    }

    #[test]
    fn rejects_nonsense() {
        assert!(matches!(parse(b"PK\x03\x04aaaaaaaaaaaaaaaaaaaaaaaa"), Err(Error::Bad(_))));
        let mut b = testing::moe();
        b[8..16].copy_from_slice(&u64::MAX.to_le_bytes());
        assert!(matches!(parse(&b), Err(Error::Bad(_))));
    }

    #[test]
    fn names() {
        assert_eq!(shard_of("a-b-00002-of-00003.gguf"), Some(("a-b", 2, 3)));
        assert_eq!(shard_of("a-00004-of-00003.gguf"), None);
        assert_eq!(shard_of("one-of-these.gguf"), None);
        assert!(is_helper("mmproj-BF16.gguf") && is_helper("x/model-mtp.gguf") && !is_helper("Qwen4-35B-Q4_K_M.gguf"));
    }
}
