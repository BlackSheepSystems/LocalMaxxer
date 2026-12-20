use crate::json::{self, Json};
use std::cell::RefCell;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::{Arc, Mutex};

pub const RATE: usize = 24000;
const FRAME_SECS: f32 = 600.0 / RATE as f32;

pub struct Tensor {
    pub shape: Vec<usize>,
    pub data: Vec<f32>,
}

fn rd16(b: &[u8], o: usize) -> usize {
    u16::from_le_bytes([b[o], b[o + 1]]) as usize
}
fn rd32(b: &[u8], o: usize) -> usize {
    u32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]]) as usize
}
fn rd64(b: &[u8], o: usize) -> usize {
    u64::from_le_bytes(b[o..o + 8].try_into().unwrap()) as usize
}

fn zip_entries(buf: &[u8]) -> Result<HashMap<String, (usize, usize)>, String> {
    let n = buf.len();
    if n < 22 {
        return Err("file too small".into());
    }
    let lo = n.saturating_sub(65_557);
    let mut eocd = None;
    let mut i = n - 22;
    loop {
        if rd32(buf, i) == 0x0605_4b50 {
            eocd = Some(i);
            break;
        }
        if i == lo {
            break;
        }
        i -= 1;
    }
    let e = eocd.ok_or("not a zip archive")?;
    let mut count = rd16(buf, e + 10);
    let mut cd = rd32(buf, e + 16);
    if (cd == 0xFFFF_FFFF || count == 0xFFFF) && e >= 20 && rd32(buf, e - 20) == 0x0706_4b50 {
        let z = rd64(buf, e - 20 + 8);
        if rd32(buf, z) == 0x0606_4b50 {
            count = rd64(buf, z + 32);
            cd = rd64(buf, z + 48);
        }
    }
    let mut out = HashMap::new();
    let mut p = cd;
    for _ in 0..count {
        if p + 46 > n || rd32(buf, p) != 0x0201_4b50 {
            return Err("broken zip directory".into());
        }
        let method = rd16(buf, p + 10);
        let mut csize = rd32(buf, p + 20);
        let mut usize_ = rd32(buf, p + 24);
        let nlen = rd16(buf, p + 28);
        let elen = rd16(buf, p + 30);
        let clen = rd16(buf, p + 32);
        let mut lho = rd32(buf, p + 42);
        let name = String::from_utf8_lossy(&buf[p + 46..p + 46 + nlen]).to_string();
        let mut x = p + 46 + nlen;
        let xend = x + elen;
        while x + 4 <= xend {
            let id = rd16(buf, x);
            let sz = rd16(buf, x + 2);
            if id == 1 {
                let mut q = x + 4;
                if usize_ == 0xFFFF_FFFF {
                    usize_ = rd64(buf, q);
                    q += 8;
                }
                if csize == 0xFFFF_FFFF {
                    csize = rd64(buf, q);
                    q += 8;
                }
                if lho == 0xFFFF_FFFF {
                    lho = rd64(buf, q);
                }
            }
            x += 4 + sz;
        }
        if method != 0 {
            return Err(format!("compressed zip entry {name}"));
        }
        if lho + 30 > n || rd32(buf, lho) != 0x0403_4b50 {
            return Err("broken zip entry".into());
        }
        let data = lho + 30 + rd16(buf, lho + 26) + rd16(buf, lho + 28);
        out.insert(name, (data, usize_.max(csize)));
        p += 46 + nlen + elen + clen;
    }
    Ok(out)
}

#[derive(Clone)]
enum P {
    None,
    Int(i64),
    Float,
    Str(String),
    Tuple(Vec<P>),
    List(Rc<RefCell<Vec<P>>>),
    Dict(Rc<RefCell<Vec<(P, P)>>>),
    Global(String),
    Storage(String, String),
    Tensor(String, String, usize, Vec<usize>, Vec<usize>),
    Mark,
}

fn unpickle(b: &[u8]) -> Result<P, String> {
    let mut st: Vec<P> = Vec::new();
    let mut memo: HashMap<usize, P> = HashMap::new();
    let mut i = 0usize;
    let take = |st: &mut Vec<P>| st.pop().ok_or_else(|| "pickle stack underflow".to_string());
    let since_mark = |st: &mut Vec<P>| -> Result<Vec<P>, String> {
        let m = st.iter().rposition(|v| matches!(v, P::Mark)).ok_or("pickle mark missing")?;
        let items = st.split_off(m + 1);
        st.pop();
        Ok(items)
    };
    while i < b.len() {
        let op = b[i];
        i += 1;
        match op {
            0x80 => i += 1,
            0x95 => i += 8,
            b'}' => st.push(P::Dict(Rc::new(RefCell::new(Vec::new())))),
            b']' => st.push(P::List(Rc::new(RefCell::new(Vec::new())))),
            b')' => st.push(P::Tuple(Vec::new())),
            b'(' => st.push(P::Mark),
            b'X' | b'T' | b'B' => {
                let n = rd32(b, i);
                st.push(P::Str(String::from_utf8_lossy(&b[i + 4..i + 4 + n]).to_string()));
                i += 4 + n;
            }
            0x8c | b'U' | b'C' => {
                let n = b[i] as usize;
                st.push(P::Str(String::from_utf8_lossy(&b[i + 1..i + 1 + n]).to_string()));
                i += 1 + n;
            }
            b'K' => {
                st.push(P::Int(b[i] as i64));
                i += 1;
            }
            b'M' => {
                st.push(P::Int(rd16(b, i) as i64));
                i += 2;
            }
            b'J' => {
                st.push(P::Int(i32::from_le_bytes(b[i..i + 4].try_into().unwrap()) as i64));
                i += 4;
            }
            0x8a => {
                let n = b[i] as usize;
                let mut v: i64 = 0;
                for k in 0..n.min(8) {
                    v |= (b[i + 1 + k] as i64) << (8 * k);
                }
                if n > 0 && n < 8 && b[i + n] & 0x80 != 0 {
                    v -= 1i64 << (8 * n);
                }
                st.push(P::Int(v));
                i += 1 + n;
            }
            b'G' => {
                st.push(P::Float);
                i += 8;
            }
            b'N' => st.push(P::None),
            0x88 => st.push(P::Int(1)),
            0x89 => st.push(P::Int(0)),
            b'q' => {
                memo.insert(b[i] as usize, st.last().cloned().unwrap_or(P::None));
                i += 1;
            }
            b'r' => {
                memo.insert(rd32(b, i), st.last().cloned().unwrap_or(P::None));
                i += 4;
            }
            0x94 => {
                let k = memo.len();
                memo.insert(k, st.last().cloned().unwrap_or(P::None));
            }
            b'h' => {
                st.push(memo.get(&(b[i] as usize)).cloned().unwrap_or(P::None));
                i += 1;
            }
            b'j' => {
                st.push(memo.get(&rd32(b, i)).cloned().unwrap_or(P::None));
                i += 4;
            }
            b'c' => {
                let e1 = b[i..].iter().position(|&c| c == b'\n').ok_or("bad global")?;
                let m = String::from_utf8_lossy(&b[i..i + e1]).to_string();
                i += e1 + 1;
                let e2 = b[i..].iter().position(|&c| c == b'\n').ok_or("bad global")?;
                let n = String::from_utf8_lossy(&b[i..i + e2]).to_string();
                i += e2 + 1;
                st.push(P::Global(format!("{m}.{n}")));
            }
            0x93 => {
                let n = take(&mut st)?;
                let m = take(&mut st)?;
                if let (P::Str(m), P::Str(n)) = (m, n) {
                    st.push(P::Global(format!("{m}.{n}")));
                } else {
                    st.push(P::None);
                }
            }
            b'Q' => {
                let pid = take(&mut st)?;
                let v = match pid {
                    P::Tuple(t) if t.len() >= 3 => {
                        let ty = match &t[1] {
                            P::Global(g) => g.clone(),
                            P::Str(s) => s.clone(),
                            _ => String::new(),
                        };
                        let key = match &t[2] {
                            P::Str(s) => s.clone(),
                            P::Int(n) => n.to_string(),
                            _ => String::new(),
                        };
                        P::Storage(key, ty)
                    }
                    _ => P::None,
                };
                st.push(v);
            }
            b'R' | 0x81 => {
                let args = take(&mut st)?;
                let f = take(&mut st)?;
                let a = match args {
                    P::Tuple(t) => t,
                    _ => Vec::new(),
                };
                let name = if let P::Global(g) = &f { g.as_str() } else { "" };
                let v = match name {
                    "collections.OrderedDict" | "builtins.dict" => P::Dict(Rc::new(RefCell::new(Vec::new()))),
                    "torch._utils._rebuild_tensor_v2" | "torch._utils._rebuild_tensor" => {
                        let ints = |p: &P| -> Vec<usize> {
                            match p {
                                P::Tuple(t) => t.iter().map(|v| if let P::Int(n) = v { *n as usize } else { 0 }).collect(),
                                _ => Vec::new(),
                            }
                        };
                        match (a.first(), a.get(1), a.get(2), a.get(3)) {
                            (Some(P::Storage(k, ty)), Some(P::Int(off)), Some(sz), Some(sd)) => P::Tensor(k.clone(), ty.clone(), *off as usize, ints(sz), ints(sd)),
                            _ => P::None,
                        }
                    }
                    "torch._utils._rebuild_parameter" => a.into_iter().next().unwrap_or(P::None),
                    _ => P::None,
                };
                st.push(v);
            }
            b't' => {
                let items = since_mark(&mut st)?;
                st.push(P::Tuple(items));
            }
            0x85 => {
                let a = take(&mut st)?;
                st.push(P::Tuple(vec![a]));
            }
            0x86 => {
                let b2 = take(&mut st)?;
                let a = take(&mut st)?;
                st.push(P::Tuple(vec![a, b2]));
            }
            0x87 => {
                let c = take(&mut st)?;
                let b2 = take(&mut st)?;
                let a = take(&mut st)?;
                st.push(P::Tuple(vec![a, b2, c]));
            }
            b's' => {
                let v = take(&mut st)?;
                let k = take(&mut st)?;
                if let Some(P::Dict(d)) = st.last() {
                    d.borrow_mut().push((k, v));
                }
            }
            b'u' => {
                let items = since_mark(&mut st)?;
                if let Some(P::Dict(d)) = st.last() {
                    let mut d = d.borrow_mut();
                    for pair in items.chunks(2) {
                        if pair.len() == 2 {
                            d.push((pair[0].clone(), pair[1].clone()));
                        }
                    }
                }
            }
            b'a' => {
                let v = take(&mut st)?;
                if let Some(P::List(l)) = st.last() {
                    l.borrow_mut().push(v);
                }
            }
            b'e' => {
                let items = since_mark(&mut st)?;
                if let Some(P::List(l)) = st.last() {
                    l.borrow_mut().extend(items);
                }
            }
            b'b' => {
                take(&mut st)?;
            }
            b'.' => return take(&mut st),
            _ => return Err(format!("unsupported pickle opcode 0x{op:02x}")),
        }
    }
    Err("pickle ended early".into())
}

fn half(h: u16) -> f32 {
    let s = ((h >> 15) as u32) << 31;
    let e = ((h >> 10) & 0x1f) as u32;
    let m = (h & 0x3ff) as u32;
    let bits = if e == 0 {
        if m == 0 {
            s
        } else {
            let mut e2 = 127 - 15 + 1;
            let mut m2 = m;
            while m2 & 0x400 == 0 {
                m2 <<= 1;
                e2 -= 1;
            }
            s | ((e2 as u32) << 23) | ((m2 & 0x3ff) << 13)
        }
    } else if e == 31 {
        s | 0x7f80_0000 | (m << 13)
    } else {
        s | ((e + 127 - 15) << 23) | (m << 13)
    };
    f32::from_bits(bits)
}

fn load_pt(path: &Path) -> Result<Vec<(String, Tensor)>, String> {
    let buf = std::fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let ents = zip_entries(&buf)?;
    let pkl = ents.keys().find(|k| k.ends_with("data.pkl")).cloned().ok_or("no data.pkl in the voice file")?;
    let prefix = pkl.trim_end_matches("data.pkl").to_string();
    let (o, n) = ents[&pkl];
    let root = unpickle(&buf[o..o + n])?;
    let mut out = Vec::new();
    let mut stack: Vec<(String, P)> = vec![(String::new(), root)];
    while let Some((name, v)) = stack.pop() {
        match v {
            P::Dict(d) => {
                for (k, v) in d.borrow().iter() {
                    if let P::Str(k) = k {
                        let k = k.strip_prefix("module.").unwrap_or(k);
                        stack.push((if name.is_empty() { k.to_string() } else { format!("{name}.{k}") }, v.clone()));
                    }
                }
            }
            P::Tensor(key, ty, off, shape, stride) => {
                let (fo, fl) = *ents.get(&format!("{prefix}data/{key}")).ok_or_else(|| format!("missing tensor data {key}"))?;
                let raw = &buf[fo..fo + fl];
                let es = if ty.contains("Half") || ty.contains("BFloat16") { 2 } else { 4 };
                let numel: usize = shape.iter().product();
                let mut data = vec![0f32; numel];
                let rank = shape.len();
                let mut idx = vec![0usize; rank];
                for (j, slot) in data.iter_mut().enumerate() {
                    let mut rem = j;
                    for d in (0..rank).rev() {
                        idx[d] = rem % shape[d];
                        rem /= shape[d];
                    }
                    let pos = off + idx.iter().zip(&stride).map(|(a, b)| a * b).sum::<usize>();
                    let p = pos * es;
                    *slot = if es == 4 {
                        f32::from_le_bytes(raw[p..p + 4].try_into().unwrap())
                    } else if ty.contains("BFloat16") {
                        f32::from_bits((u16::from_le_bytes([raw[p], raw[p + 1]]) as u32) << 16)
                    } else {
                        half(u16::from_le_bytes([raw[p], raw[p + 1]]))
                    };
                }
                out.push((name, Tensor { shape, data }));
            }
            _ => {}
        }
    }
    Ok(out)
}

pub struct Weights(HashMap<String, Tensor>);

impl Weights {
    fn load(path: &Path) -> Result<Weights, String> {
        let mut map: HashMap<String, Tensor> = HashMap::new();
        for (k, t) in load_pt(path)? {
            let k = k.replace(".parametrizations.weight.original0", ".weight_g").replace(".parametrizations.weight.original1", ".weight_v");
            map.insert(k, t);
        }
        let gs: Vec<String> = map.keys().filter(|k| k.ends_with(".weight_g")).cloned().collect();
        for g in gs {
            let base = g.trim_end_matches("_g").to_string();
            let v = map.remove(&format!("{base}_v")).ok_or_else(|| format!("missing {base}_v"))?;
            let gt = map.remove(&g).unwrap();
            let rows = v.shape[0];
            let per = v.data.len() / rows;
            let mut data = v.data;
            for r in 0..rows {
                let row = &mut data[r * per..(r + 1) * per];
                let norm = row.iter().map(|x| x * x).sum::<f32>().sqrt().max(1e-12);
                let s = gt.data[r] / norm;
                row.iter_mut().for_each(|x| *x *= s);
            }
            map.insert(base, Tensor { shape: v.shape, data });
        }
        Ok(Weights(map))
    }
    fn t(&self, k: &str) -> &Tensor {
        self.0.get(k).unwrap_or_else(|| panic!("voice model is missing {k}"))
    }
    fn w(&self, k: &str) -> &[f32] {
        &self.t(k).data
    }
    fn opt(&self, k: &str) -> Option<&[f32]> {
        self.0.get(k).map(|t| t.data.as_slice())
    }
}

fn par<F: Fn(usize, &mut [f32]) + Sync>(out: &mut [f32], row: usize, threads: usize, f: F) {
    let rows = if row == 0 { 0 } else { out.len() / row };
    let th = threads.clamp(1, rows.max(1));
    if th <= 1 || rows < 4 {
        for (i, r) in out.chunks_mut(row.max(1)).enumerate() {
            f(i, r);
        }
        return;
    }
    let per = rows.div_ceil(th);
    std::thread::scope(|s| {
        for (c, chunk) in out.chunks_mut(per * row).enumerate() {
            let f = &f;
            s.spawn(move || {
                for (j, r) in chunk.chunks_mut(row).enumerate() {
                    f(c * per + j, r);
                }
            });
        }
    });
}

fn dot(a: &[f32], b: &[f32]) -> f32 {
    let mut s = [0f32; 8];
    let n = a.len().min(b.len());
    let mut i = 0;
    while i + 8 <= n {
        for k in 0..8 {
            s[k] += a[i + k] * b[i + k];
        }
        i += 8;
    }
    let mut t = s.iter().sum::<f32>();
    while i < n {
        t += a[i] * b[i];
        i += 1;
    }
    t
}

fn linear(x: &[f32], n: usize, din: usize, w: &[f32], b: Option<&[f32]>, th: usize) -> Vec<f32> {
    let dout = w.len() / din;
    let mut out = vec![0f32; n * dout];
    par(&mut out, dout, th, |r, row| {
        let xr = &x[r * din..(r + 1) * din];
        for (o, y) in row.iter_mut().enumerate() {
            *y = dot(xr, &w[o * din..(o + 1) * din]) + b.map_or(0.0, |b| b[o]);
        }
    });
    out
}

#[allow(clippy::too_many_arguments)]
fn conv1d(x: &[f32], cin: usize, t: usize, w: &Tensor, b: Option<&[f32]>, stride: usize, pad: usize, dil: usize, groups: usize, th: usize) -> (Vec<f32>, usize) {
    let cout = w.shape[0];
    let cg = w.shape[1];
    let k = w.shape[2];
    let span = dil * (k - 1) + 1;
    let tout = if t + 2 * pad >= span { (t + 2 * pad - span) / stride + 1 } else { 0 };
    let mut out = vec![0f32; cout * tout];
    let og = cout / groups;
    par(&mut out, tout, th, |o, row| {
        let g = o / og;
        let bias = b.map_or(0.0, |b| b[o]);
        row.iter_mut().for_each(|v| *v = bias);
        for il in 0..cg {
            let ci = g * cg + il;
            if ci >= cin {
                break;
            }
            let xr = &x[ci * t..(ci + 1) * t];
            for kk in 0..k {
                let wv = w.data[(o * cg + il) * k + kk];
                if wv == 0.0 {
                    continue;
                }
                let off = (kk * dil) as isize - pad as isize;
                if stride == 1 {
                    let lo = (-off).max(0) as usize;
                    let hi = ((t as isize - off).min(tout as isize)).max(0) as usize;
                    if lo >= hi {
                        continue;
                    }
                    let src = &xr[(lo as isize + off) as usize..(hi as isize + off) as usize];
                    for (y, &xv) in row[lo..hi].iter_mut().zip(src) {
                        *y += wv * xv;
                    }
                } else {
                    for (to, y) in row.iter_mut().enumerate() {
                        let p = (to * stride) as isize + off;
                        if p >= 0 && (p as usize) < t {
                            *y += wv * xr[p as usize];
                        }
                    }
                }
            }
        }
    });
    (out, tout)
}

#[allow(clippy::too_many_arguments)]
fn conv_t1d(x: &[f32], cin: usize, t: usize, w: &Tensor, b: Option<&[f32]>, stride: usize, pad: usize, out_pad: usize, groups: usize, th: usize) -> (Vec<f32>, usize) {
    let og = w.shape[1];
    let k = w.shape[2];
    let cout = og * groups;
    let full = (t - 1) * stride + k + out_pad;
    let tout = full - 2 * pad;
    let ig = cin / groups;
    let mut out = vec![0f32; cout * tout];
    par(&mut out, tout, th, |o, row| {
        let g = o / og;
        let ol = o % og;
        let bias = b.map_or(0.0, |b| b[o]);
        row.iter_mut().for_each(|v| *v = bias);
        for il in 0..ig {
            let ci = g * ig + il;
            let xr = &x[ci * t..(ci + 1) * t];
            for kk in 0..k {
                let wv = w.data[(ci * og + ol) * k + kk];
                if wv == 0.0 {
                    continue;
                }
                for (ti, &xv) in xr.iter().enumerate() {
                    let p = ti * stride + kk;
                    if p >= pad && p - pad < tout {
                        row[p - pad] += wv * xv;
                    }
                }
            }
        }
    });
    (out, tout)
}

fn leaky(x: &mut [f32], s: f32) {
    x.iter_mut().for_each(|v| {
        if *v < 0.0 {
            *v *= s
        }
    });
}

fn transpose(x: &[f32], rows: usize, cols: usize) -> Vec<f32> {
    let mut o = vec![0f32; x.len()];
    for r in 0..rows {
        for c in 0..cols {
            o[c * rows + r] = x[r * cols + c];
        }
    }
    o
}

fn layer_norm_rows(x: &mut [f32], d: usize, eps: f32, g: Option<&[f32]>, b: Option<&[f32]>) {
    for row in x.chunks_mut(d) {
        let m = row.iter().sum::<f32>() / d as f32;
        let v = row.iter().map(|a| (a - m) * (a - m)).sum::<f32>() / d as f32;
        let r = 1.0 / (v + eps).sqrt();
        for (i, a) in row.iter_mut().enumerate() {
            *a = (*a - m) * r * g.map_or(1.0, |g| g[i]) + b.map_or(0.0, |b| b[i]);
        }
    }
}

fn lstm(w: &Weights, p: &str, x: &[f32], t: usize, din: usize, th: usize) -> Vec<f32> {
    let hsz = w.t(&format!("{p}.weight_hh_l0")).shape[1];
    let mut out = vec![0f32; t * 2 * hsz];
    for (dir, sfx) in [(0usize, ""), (1, "_reverse")] {
        let wih = w.w(&format!("{p}.weight_ih_l0{sfx}"));
        let whh = w.w(&format!("{p}.weight_hh_l0{sfx}"));
        let bih = w.w(&format!("{p}.bias_ih_l0{sfx}"));
        let bhh = w.w(&format!("{p}.bias_hh_l0{sfx}"));
        let pre = linear(x, t, din, wih, Some(bih), th);
        let mut h = vec![0f32; hsz];
        let mut c = vec![0f32; hsz];
        let mut g = vec![0f32; 4 * hsz];
        for step in 0..t {
            let ti = if dir == 0 { step } else { t - 1 - step };
            for (j, gv) in g.iter_mut().enumerate() {
                *gv = pre[ti * 4 * hsz + j] + bhh[j] + dot(&whh[j * hsz..(j + 1) * hsz], &h);
            }
            for j in 0..hsz {
                let ig = 1.0 / (1.0 + (-g[j]).exp());
                let fg = 1.0 / (1.0 + (-g[hsz + j]).exp());
                let gg = g[2 * hsz + j].tanh();
                let og = 1.0 / (1.0 + (-g[3 * hsz + j]).exp());
                c[j] = fg * c[j] + ig * gg;
                h[j] = og * c[j].tanh();
            }
            out[ti * 2 * hsz + dir * hsz..ti * 2 * hsz + (dir + 1) * hsz].copy_from_slice(&h);
        }
    }
    out
}

fn style_fc(w: &Weights, p: &str, s: &[f32]) -> Vec<f32> {
    linear(s, 1, s.len(), w.w(&format!("{p}.fc.weight")), Some(w.w(&format!("{p}.fc.bias"))), 1)
}

fn adain(w: &Weights, p: &str, x: &mut [f32], c: usize, t: usize, s: &[f32]) {
    let h = style_fc(w, p, s);
    let nw = w.opt(&format!("{p}.norm.weight"));
    let nb = w.opt(&format!("{p}.norm.bias"));
    for ch in 0..c {
        let row = &mut x[ch * t..(ch + 1) * t];
        let m = row.iter().sum::<f32>() / t as f32;
        let v = row.iter().map(|a| (a - m) * (a - m)).sum::<f32>() / t as f32;
        let r = 1.0 / (v + 1e-5).sqrt();
        let (gm, bt) = (1.0 + h[ch], h[c + ch]);
        let (aw, ab) = (nw.map_or(1.0, |a| a[ch]), nb.map_or(0.0, |a| a[ch]));
        row.iter_mut().for_each(|a| *a = gm * (((*a - m) * r) * aw + ab) + bt);
    }
}

#[allow(clippy::too_many_arguments)]
fn adain_res(w: &Weights, p: &str, x: &[f32], cin: usize, cout: usize, t: usize, up: bool, s: &[f32], th: usize) -> (Vec<f32>, usize) {
    let mut r = x.to_vec();
    adain(w, &format!("{p}.norm1"), &mut r, cin, t, s);
    leaky(&mut r, 0.2);
    let mut tt = t;
    if up {
        let (y, t2) = conv_t1d(&r, cin, t, w.t(&format!("{p}.pool.weight")), w.opt(&format!("{p}.pool.bias")), 2, 1, 1, cin, th);
        r = y;
        tt = t2;
    }
    let (mut r, _) = conv1d(&r, cin, tt, w.t(&format!("{p}.conv1.weight")), w.opt(&format!("{p}.conv1.bias")), 1, 1, 1, 1, th);
    adain(w, &format!("{p}.norm2"), &mut r, cout, tt, s);
    leaky(&mut r, 0.2);
    let (r, _) = conv1d(&r, cout, tt, w.t(&format!("{p}.conv2.weight")), w.opt(&format!("{p}.conv2.bias")), 1, 1, 1, 1, th);
    let mut sc = if up {
        let mut u = vec![0f32; cin * tt];
        for ch in 0..cin {
            for j in 0..tt {
                u[ch * tt + j] = x[ch * t + j / 2];
            }
        }
        u
    } else {
        x.to_vec()
    };
    if cin != cout {
        sc = conv1d(&sc, cin, tt, w.t(&format!("{p}.conv1x1.weight")), None, 1, 0, 1, 1, th).0;
    }
    let k = std::f32::consts::FRAC_1_SQRT_2;
    (r.iter().zip(&sc).map(|(a, b)| (a + b) * k).collect(), tt)
}

fn snake(x: &mut [f32], c: usize, t: usize, a: &[f32]) {
    for ch in 0..c {
        let al = a[ch];
        let inv = 1.0 / al;
        x[ch * t..(ch + 1) * t].iter_mut().for_each(|v| {
            let sn = (al * *v).sin();
            *v += inv * sn * sn;
        });
    }
}

#[allow(clippy::too_many_arguments)]
fn res_block1(w: &Weights, p: &str, x: &[f32], c: usize, t: usize, k: usize, s: &[f32], th: usize) -> Vec<f32> {
    let mut x = x.to_vec();
    for (j, d) in [1usize, 3, 5].into_iter().enumerate() {
        let mut xt = x.clone();
        adain(w, &format!("{p}.adain1.{j}"), &mut xt, c, t, s);
        snake(&mut xt, c, t, w.w(&format!("{p}.alpha1.{j}")));
        let (mut xt, _) = conv1d(&xt, c, t, w.t(&format!("{p}.convs1.{j}.weight")), w.opt(&format!("{p}.convs1.{j}.bias")), 1, (k * d - d) / 2, d, 1, th);
        adain(w, &format!("{p}.adain2.{j}"), &mut xt, c, t, s);
        snake(&mut xt, c, t, w.w(&format!("{p}.alpha2.{j}")));
        let (xt, _) = conv1d(&xt, c, t, w.t(&format!("{p}.convs2.{j}.weight")), w.opt(&format!("{p}.convs2.{j}.bias")), 1, (k - 1) / 2, 1, 1, th);
        x.iter_mut().zip(&xt).for_each(|(a, b)| *a += b);
    }
    x
}

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> f32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        ((self.0 >> 40) as f32 + 0.5) / (1u64 << 24) as f32
    }
    fn gauss(&mut self) -> f32 {
        let a = self.next();
        let b = self.next();
        (-2.0 * a.ln()).sqrt() * (std::f32::consts::TAU * b).cos()
    }
}

fn hann() -> [f32; 20] {
    let mut w = [0f32; 20];
    for (n, v) in w.iter_mut().enumerate() {
        *v = 0.5 - 0.5 * (std::f32::consts::TAU * n as f32 / 20.0).cos();
    }
    w
}

fn generator(w: &Weights, x: &[f32], frames2: usize, s: &[f32], f0: &[f32], seed: u64, th: usize) -> Vec<f32> {
    let up = 300usize;
    let l = f0.len() * up;
    let mut rng = Rng(seed | 1);
    let lw = w.w("decoder.generator.m_source.l_linear.weight");
    let lb = w.w("decoder.generator.m_source.l_linear.bias")[0];
    let nd = f0.len();
    let mut har = vec![0f32; l];
    let mut acc = vec![0f32; l];
    for hidx in 0..9usize {
        let hm = (hidx + 1) as f32;
        let mut ph = vec![0f64; nd];
        let mut run = 0f64;
        for j in 0..nd {
            let r = (f0[j] * hm / RATE as f32) as f64;
            run += r - r.floor();
            ph[j] = run * std::f64::consts::TAU * up as f64;
        }
        for n in 0..l {
            let src = ((n as f64 + 0.5) / up as f64 - 0.5).max(0.0);
            let i0 = src.floor() as usize;
            let i1 = (i0 + 1).min(nd - 1);
            let lam = src - i0 as f64;
            let p = ph[i0.min(nd - 1)] * (1.0 - lam) + ph[i1] * lam;
            let voiced = f0[n / up] > 10.0;
            let sine = (p.sin() as f32) * 0.1;
            let amp = if voiced { 0.003 } else { 0.1 / 3.0 };
            let v = if voiced { sine } else { 0.0 } + amp * rng.gauss();
            acc[n] += lw[hidx] * v;
        }
    }
    for n in 0..l {
        har[n] = (acc[n] + lb).tanh();
    }
    let win = hann();
    let m = l / 5 + 1;
    let mut spec = vec![0f32; 22 * m];
    let reflect = |i: isize| -> f32 {
        let mut j = i - 10;
        if j < 0 {
            j = -j;
        }
        if j >= l as isize {
            j = 2 * (l as isize - 1) - j;
        }
        har[j.clamp(0, l as isize - 1) as usize]
    };
    let mut cs = [[0f32; 20]; 11];
    let mut sn = [[0f32; 20]; 11];
    for k in 0..11 {
        for n in 0..20 {
            let a = std::f32::consts::TAU * (k * n) as f32 / 20.0;
            cs[k][n] = a.cos();
            sn[k][n] = a.sin();
        }
    }
    for fm in 0..m {
        let mut seg = [0f32; 20];
        for n in 0..20 {
            seg[n] = win[n] * reflect((fm * 5 + n) as isize);
        }
        for k in 0..11 {
            let mut re = 0f32;
            let mut im = 0f32;
            for n in 0..20 {
                re += seg[n] * cs[k][n];
                im -= seg[n] * sn[k][n];
            }
            spec[k * m + fm] = (re * re + im * im).sqrt();
            spec[(11 + k) * m + fm] = im.atan2(re);
        }
    }
    let mut x = x.to_vec();
    let mut t = frames2;
    let mut c = 512usize;
    for i in 0..2 {
        leaky(&mut x, 0.1);
        let nc = w.t(&format!("decoder.generator.noise_convs.{i}.weight"));
        let nb = w.opt(&format!("decoder.generator.noise_convs.{i}.bias"));
        let (src, st) = if i == 0 { conv1d(&spec, 22, m, nc, nb, 6, 3, 1, 1, th) } else { conv1d(&spec, 22, m, nc, nb, 1, 0, 1, 1, th) };
        let cc = c / 2;
        let src = res_block1(w, &format!("decoder.generator.noise_res.{i}"), &src, cc, st, if i == 0 { 7 } else { 11 }, s, th);
        let (k, u) = if i == 0 { (20, 10) } else { (12, 6) };
        let (mut y, mut ty) = conv_t1d(&x, c, t, w.t(&format!("decoder.generator.ups.{i}.weight")), w.opt(&format!("decoder.generator.ups.{i}.bias")), u, (k - u) / 2, 0, 1, th);
        if i == 1 {
            let mut z = vec![0f32; cc * (ty + 1)];
            for ch in 0..cc {
                z[ch * (ty + 1)] = y[ch * ty + 1.min(ty - 1)];
                z[ch * (ty + 1) + 1..(ch + 1) * (ty + 1)].copy_from_slice(&y[ch * ty..(ch + 1) * ty]);
            }
            y = z;
            ty += 1;
        }
        let tn = ty.min(st);
        let mut xs = vec![0f32; cc * tn];
        for ch in 0..cc {
            for j in 0..tn {
                xs[ch * tn + j] = y[ch * ty + j] + src[ch * st + j];
            }
        }
        let mut sum = vec![0f32; cc * tn];
        for (j, kk) in [3usize, 7, 11].into_iter().enumerate() {
            let r = res_block1(w, &format!("decoder.generator.resblocks.{}", i * 3 + j), &xs, cc, tn, kk, s, th);
            sum.iter_mut().zip(&r).for_each(|(a, b)| *a += b / 3.0);
        }
        x = sum;
        t = tn;
        c = cc;
    }
    leaky(&mut x, 0.01);
    let (y, ty) = conv1d(&x, c, t, w.t("decoder.generator.conv_post.weight"), w.opt("decoder.generator.conv_post.bias"), 1, 3, 1, 1, th);
    let outlen = 5 * (ty - 1) + 20;
    let mut out = vec![0f32; outlen];
    let mut env = vec![0f32; outlen];
    for fm in 0..ty {
        let mut re = [0f32; 11];
        let mut im = [0f32; 11];
        for k in 0..11 {
            let mag = y[k * ty + fm].min(30.0).exp();
            let p = y[(11 + k) * ty + fm].sin();
            re[k] = mag * p.cos();
            im[k] = mag * p.sin();
        }
        for n in 0..20 {
            let mut v = re[0] + if n % 2 == 0 { re[10] } else { -re[10] };
            for k in 1..10 {
                v += 2.0 * (re[k] * cs[k][n] - im[k] * sn[k][n]);
            }
            v /= 20.0;
            out[fm * 5 + n] += v * win[n];
            env[fm * 5 + n] += win[n] * win[n];
        }
    }
    let len = 5 * (ty - 1);
    (0..len).map(|i| {
        let e = env[i + 10];
        if e > 1e-11 { out[i + 10] / e } else { out[i + 10] }
    }).collect()
}

fn albert(w: &Weights, ids: &[usize], th: usize) -> Vec<f32> {
    let t = ids.len();
    let we = w.t("bert.embeddings.word_embeddings.weight");
    let e = we.shape[1];
    let pe = w.w("bert.embeddings.position_embeddings.weight");
    let te = w.w("bert.embeddings.token_type_embeddings.weight");
    let mut x = vec![0f32; t * e];
    for (i, &id) in ids.iter().enumerate() {
        for j in 0..e {
            x[i * e + j] = we.data[id * e + j] + pe[i * e + j] + te[j];
        }
    }
    layer_norm_rows(&mut x, e, 1e-12, w.opt("bert.embeddings.LayerNorm.weight"), w.opt("bert.embeddings.LayerNorm.bias"));
    let mut h = linear(&x, t, e, w.w("bert.encoder.embedding_hidden_mapping_in.weight"), w.opt("bert.encoder.embedding_hidden_mapping_in.bias"), th);
    let d = 768usize;
    let heads = 12usize;
    let dh = d / heads;
    let p = "bert.encoder.albert_layer_groups.0.albert_layers.0";
    let lw = |n: &str| w.w(&format!("{p}.{n}.weight"));
    let lb = |n: &str| w.opt(&format!("{p}.{n}.bias"));
    for _ in 0..12 {
        let q = linear(&h, t, d, lw("attention.query"), lb("attention.query"), th);
        let k = linear(&h, t, d, lw("attention.key"), lb("attention.key"), th);
        let v = linear(&h, t, d, lw("attention.value"), lb("attention.value"), th);
        let mut ctx = vec![0f32; t * d];
        let scale = 1.0 / (dh as f32).sqrt();
        for hd in 0..heads {
            for i in 0..t {
                let qi = &q[i * d + hd * dh..i * d + (hd + 1) * dh];
                let mut sc: Vec<f32> = (0..t).map(|j| dot(qi, &k[j * d + hd * dh..j * d + (hd + 1) * dh]) * scale).collect();
                let mx = sc.iter().cloned().fold(f32::MIN, f32::max);
                let mut sum = 0f32;
                sc.iter_mut().for_each(|a| {
                    *a = (*a - mx).exp();
                    sum += *a;
                });
                for (j, a) in sc.iter().enumerate() {
                    let wgt = a / sum;
                    for z in 0..dh {
                        ctx[i * d + hd * dh + z] += wgt * v[j * d + hd * dh + z];
                    }
                }
            }
        }
        let proj = linear(&ctx, t, d, lw("attention.dense"), lb("attention.dense"), th);
        let mut a: Vec<f32> = h.iter().zip(&proj).map(|(x, y)| x + y).collect();
        layer_norm_rows(&mut a, d, 1e-12, w.opt(&format!("{p}.attention.LayerNorm.weight")), w.opt(&format!("{p}.attention.LayerNorm.bias")));
        let inter = w.t(&format!("{p}.ffn.weight")).shape[0];
        let mut f = linear(&a, t, d, lw("ffn"), lb("ffn"), th);
        f.iter_mut().for_each(|x| {
            let c = 0.797_884_6 * (*x + 0.044715 * *x * *x * *x);
            *x = 0.5 * *x * (1.0 + c.tanh());
        });
        let f2 = linear(&f, t, inter, lw("ffn_output"), lb("ffn_output"), th);
        let mut o: Vec<f32> = f2.iter().zip(&a).map(|(x, y)| x + y).collect();
        layer_norm_rows(&mut o, d, 1e-12, w.opt(&format!("{p}.full_layer_layer_norm.weight")), w.opt(&format!("{p}.full_layer_layer_norm.bias")));
        h = o;
    }
    h
}

fn text_encoder(w: &Weights, ids: &[usize], th: usize) -> Vec<f32> {
    let t = ids.len();
    let emb = w.t("text_encoder.embedding.weight");
    let c = emb.shape[1];
    let mut x = vec![0f32; c * t];
    for (i, &id) in ids.iter().enumerate() {
        for ch in 0..c {
            x[ch * t + i] = emb.data[id * c + ch];
        }
    }
    for l in 0..3 {
        let (y, _) = conv1d(&x, c, t, w.t(&format!("text_encoder.cnn.{l}.0.weight")), w.opt(&format!("text_encoder.cnn.{l}.0.bias")), 1, 2, 1, 1, th);
        let mut yt = transpose(&y, c, t);
        layer_norm_rows(&mut yt, c, 1e-5, w.opt(&format!("text_encoder.cnn.{l}.1.gamma")), w.opt(&format!("text_encoder.cnn.{l}.1.beta")));
        leaky(&mut yt, 0.2);
        x = transpose(&yt, t, c);
    }
    let xt = transpose(&x, c, t);
    let o = lstm(w, "text_encoder.lstm", &xt, t, c, th);
    transpose(&o, t, c)
}

pub struct Model {
    w: Weights,
}

pub struct Out {
    pub audio: Vec<f32>,
    pub durations: Vec<usize>,
}

impl Model {
    pub fn load(path: &Path) -> Result<Model, String> {
        Ok(Model { w: Weights::load(path)? })
    }

    pub fn run(&self, tokens: &[usize], style: &[f32], speed: f32, seed: u64, th: usize) -> Out {
        let w = &self.w;
        let mut ids = vec![0usize];
        ids.extend_from_slice(tokens);
        ids.push(0);
        let t = ids.len();
        let sp = &style[128..256];
        let sd = &style[0..128];
        let bert = albert(w, &ids, th);
        let d_en = linear(&bert, t, 768, w.w("bert_encoder.weight"), w.opt("bert_encoder.bias"), th);
        let cat = |x: &[f32], dx: usize| -> Vec<f32> {
            let mut o = Vec::with_capacity(t * (dx + 128));
            for r in 0..t {
                o.extend_from_slice(&x[r * dx..(r + 1) * dx]);
                o.extend_from_slice(sp);
            }
            o
        };
        let mut x = cat(&d_en, 512);
        for l in 0..3 {
            let y = lstm(w, &format!("predictor.text_encoder.lstms.{}", 2 * l), &x, t, 640, th);
            let p = format!("predictor.text_encoder.lstms.{}", 2 * l + 1);
            let h = style_fc(w, &p, sp);
            let mut y = y;
            layer_norm_rows(&mut y, 512, 1e-5, None, None);
            for r in 0..t {
                for ch in 0..512 {
                    let v = &mut y[r * 512 + ch];
                    *v = (1.0 + h[ch]) * *v + h[512 + ch];
                }
            }
            x = cat(&y, 512);
        }
        let d = x;
        let xx = lstm(w, "predictor.lstm", &d, t, 640, th);
        let logits = linear(&xx, t, 512, w.w("predictor.duration_proj.linear_layer.weight"), w.opt("predictor.duration_proj.linear_layer.bias"), th);
        let nd = logits.len() / t;
        let durations: Vec<usize> = (0..t)
            .map(|r| {
                let s: f32 = logits[r * nd..(r + 1) * nd].iter().map(|v| 1.0 / (1.0 + (-v).exp())).sum();
                ((s / speed).round().max(1.0)) as usize
            })
            .collect();
        let frames: usize = durations.iter().sum();
        let mut map = Vec::with_capacity(frames);
        for (i, &n) in durations.iter().enumerate() {
            map.extend(std::iter::repeat(i).take(n));
        }
        let mut en_t = vec![0f32; frames * 640];
        for (f, &i) in map.iter().enumerate() {
            en_t[f * 640..(f + 1) * 640].copy_from_slice(&d[i * 640..(i + 1) * 640]);
        }
        let sh = lstm(w, "predictor.shared", &en_t, frames, 640, th);
        let shared = transpose(&sh, frames, 512);
        let branch = |name: &str| -> Vec<f32> {
            let (a, ta) = adain_res(w, &format!("predictor.{name}.0"), &shared, 512, 512, frames, false, sp, th);
            let (b, tb) = adain_res(w, &format!("predictor.{name}.1"), &a, 512, 256, ta, true, sp, th);
            let (c, tc) = adain_res(w, &format!("predictor.{name}.2"), &b, 256, 256, tb, false, sp, th);
            conv1d(&c, 256, tc, w.t(&format!("predictor.{name}_proj.weight")), w.opt(&format!("predictor.{name}_proj.bias")), 1, 0, 1, 1, th).0
        };
        let f0 = branch("F0");
        let nn = branch("N");
        let te = text_encoder(w, &ids, th);
        let mut asr = vec![0f32; 512 * frames];
        for ch in 0..512 {
            for (f, &i) in map.iter().enumerate() {
                asr[ch * frames + f] = te[ch * t + i];
            }
        }
        let f2 = f0.len();
        let (f0c, _) = conv1d(&f0, 1, f2, w.t("decoder.F0_conv.weight"), w.opt("decoder.F0_conv.bias"), 2, 1, 1, 1, th);
        let (nc, _) = conv1d(&nn, 1, f2, w.t("decoder.N_conv.weight"), w.opt("decoder.N_conv.bias"), 2, 1, 1, 1, th);
        let fr = f0c.len().min(frames);
        let stack = |parts: &[(&[f32], usize)]| -> Vec<f32> {
            let mut o = Vec::new();
            for (p, ch) in parts {
                let tl = p.len() / ch;
                for c in 0..*ch {
                    o.extend_from_slice(&p[c * tl..c * tl + fr]);
                }
            }
            o
        };
        let x0 = stack(&[(&asr, 512), (&f0c, 1), (&nc, 1)]);
        let (mut x, _) = adain_res(w, "decoder.encode", &x0, 514, 1024, fr, false, sd, th);
        let (ares, _) = conv1d(&asr, 512, frames, w.t("decoder.asr_res.0.weight"), w.opt("decoder.asr_res.0.bias"), 1, 0, 1, 1, th);
        let mut tcur = fr;
        let mut ccur = 1024;
        for i in 0..4 {
            let xin = stack(&[(&x, ccur), (&ares, 64), (&f0c, 1), (&nc, 1)]);
            let co = if i == 3 { 512 } else { 1024 };
            let (y, ty) = adain_res(w, &format!("decoder.decode.{i}"), &xin, ccur + 66, co, fr, i == 3, sd, th);
            x = y;
            tcur = ty;
            ccur = co;
        }
        let audio = generator(w, &x, tcur, sd, &f0[..(2 * fr).min(f0.len())], seed, th);
        Out { audio, durations }
    }
}

pub fn dir() -> PathBuf {
    crate::runtime::models_dir().join("kokoro").join("v1")
}

pub const VOICES: [(&str, &str, bool); 4] = [("us-male", "am_michael.pt", true), ("us-female", "af_heart.pt", true), ("uk-male", "bm_george.pt", false), ("uk-female", "bf_emma.pt", false)];

pub fn ready() -> bool {
    let d = dir();
    d.join("kokoro-v1_0.pth").exists() && VOICES.iter().all(|v| d.join(v.1).exists()) && ["us_gold.json", "gb_gold.json"].iter().all(|f| d.join(f).exists())
}

static MODEL: Mutex<Option<Arc<Model>>> = Mutex::new(None);
static LEX: Mutex<Option<(Arc<Lexicon>, Arc<Lexicon>)>> = Mutex::new(None);

fn model() -> Result<Arc<Model>, String> {
    let mut g = MODEL.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(m) = g.as_ref() {
        return Ok(Arc::clone(m));
    }
    let m = Arc::new(Model::load(&dir().join("kokoro-v1_0.pth"))?);
    *g = Some(Arc::clone(&m));
    Ok(m)
}

fn lexicons() -> Result<(Arc<Lexicon>, Arc<Lexicon>), String> {
    let mut g = LEX.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((a, b)) = g.as_ref() {
        return Ok((Arc::clone(a), Arc::clone(b)));
    }
    let us = Arc::new(Lexicon::load(&dir(), true)?);
    let gb = Arc::new(Lexicon::load(&dir(), false)?);
    *g = Some((Arc::clone(&us), Arc::clone(&gb)));
    Ok((us, gb))
}

fn voice_pack(file: &str) -> Result<Tensor, String> {
    let mut v = load_pt(&dir().join(file))?;
    v.pop().map(|x| x.1).ok_or_else(|| "empty voice file".to_string())
}

pub struct Lexicon {
    words: HashMap<String, String>,
    us: bool,
}

impl Lexicon {
    fn load(d: &Path, us: bool) -> Result<Lexicon, String> {
        let mut words = HashMap::new();
        let pre = if us { "us" } else { "gb" };
        for f in [format!("{pre}_silver.json"), format!("{pre}_gold.json")] {
            let p = d.join(&f);
            let Ok(txt) = std::fs::read_to_string(&p) else { continue };
            let j = json::parse(&txt).map_err(|e| format!("{f}: {e}"))?;
            if let Json::Obj(items) = j {
                for (k, v) in items {
                    let ph = match &v {
                        Json::Str(s) => Some(s.clone()),
                        Json::Obj(tags) => tags.iter().find(|(t, _)| t == "DEFAULT").or_else(|| tags.first()).and_then(|(_, v)| v.as_str().map(str::to_string)),
                        _ => None,
                    };
                    if let Some(ph) = ph {
                        words.insert(k, ph);
                    }
                }
            }
        }
        if words.is_empty() {
            return Err("the pronunciation dictionary is missing".into());
        }
        Ok(Lexicon { words, us })
    }

    fn look(&self, w: &str) -> Option<String> {
        if let Some(p) = self.words.get(w) {
            return Some(p.clone());
        }
        let lower = w.to_lowercase();
        if let Some(p) = self.words.get(&lower) {
            return Some(p.clone());
        }
        let mut cap = lower.clone();
        if let Some(f) = cap.get_mut(0..1) {
            f.make_ascii_uppercase();
        }
        self.words.get(&cap).cloned()
    }

    fn ends_voiceless(p: &str) -> bool {
        p.trim_end_matches(['ˈ', 'ˌ']).ends_with(['p', 't', 'k', 'f', 'θ'])
    }
    fn ends_sibilant(p: &str) -> bool {
        let p = p.trim_end_matches(['ˈ', 'ˌ']);
        p.ends_with(['s', 'z', 'ʃ', 'ʒ', 'ʧ', 'ʤ'])
    }

    fn word(&self, w: &str, depth: usize) -> String {
        if let Some(p) = self.look(w) {
            return p;
        }
        let lower = w.to_lowercase();
        if depth < 2 {
            if let Some(stem) = lower.strip_suffix("'s").or_else(|| lower.strip_suffix("’s")) {
                let p = self.word(stem, depth + 1);
                return format!("{p}{}", if Self::ends_sibilant(&p) { "ɪz" } else if Self::ends_voiceless(&p) { "s" } else { "z" });
            }
            let tries: [(&str, &str, &[&str]); 11] = [
                ("ies", "i", &["y"]),
                ("es", "", &["", "e"]),
                ("s", "", &[""]),
                ("ed", "", &["", "e"]),
                ("ing", "ɪŋ", &["", "e"]),
                ("ly", "li", &["", "le"]),
                ("ness", "nəs", &[""]),
                ("est", "ɪst", &["", "e"]),
                ("er", if self.us { "ɚ" } else { "ə" }, &["", "e"]),
                ("ful", "fəl", &[""]),
                ("less", "ləs", &[""]),
            ];
            for (suf, add, fixes) in tries {
                if let Some(base) = lower.strip_suffix(suf) {
                    if base.len() < 2 {
                        continue;
                    }
                    for fix in fixes.iter() {
                        let cand = format!("{base}{fix}");
                        let dbl = if base.len() > 2 && base.as_bytes()[base.len() - 1] == base.as_bytes()[base.len() - 2] { Some(base[..base.len() - 1].to_string()) } else { None };
                        for c in [Some(cand), dbl].into_iter().flatten() {
                            if let Some(p) = self.look(&c) {
                                let tail = match suf {
                                    "es" | "s" => if Self::ends_sibilant(&p) { "ɪz" } else if Self::ends_voiceless(&p) { "s" } else { "z" }.to_string(),
                                    "ies" => "iz".to_string(),
                                    "ed" => {
                                        let q = p.trim_end_matches(['ˈ', 'ˌ']);
                                        if q.ends_with('t') || q.ends_with('d') { "ɪd" } else if Self::ends_voiceless(&p) || Self::ends_sibilant(&p) && !q.ends_with('z') && !q.ends_with('ʒ') && !q.ends_with('ʤ') { "t" } else { "d" }.to_string()
                                    }
                                    _ => add.to_string(),
                                };
                                let p = if suf == "ies" { p.trim_end_matches('i').to_string() } else { p };
                                return format!("{p}{tail}");
                            }
                        }
                    }
                }
            }
            if lower.contains('-') {
                return lower.split('-').filter(|s| !s.is_empty()).map(|s| self.word(s, depth + 1)).collect::<Vec<_>>().join(" ");
            }
            let n = lower.chars().count();
            if n >= 6 {
                let chars: Vec<char> = lower.chars().collect();
                for cut in (3..=n - 3).rev() {
                    let a: String = chars[..cut].iter().collect();
                    let b: String = chars[cut..].iter().collect();
                    if let (Some(pa), Some(pb)) = (self.look(&a), self.look(&b)) {
                        return format!("{pa}{}", pb.replace('ˈ', "ˌ"));
                    }
                }
            }
        }
        let upper = w.chars().all(|c| c.is_ascii_uppercase());
        let vowels = lower.chars().filter(|c| "aeiouy".contains(*c)).count();
        if (upper && w.len() <= 5) || vowels == 0 {
            return lower.chars().filter(|c| c.is_ascii_alphabetic()).map(|c| self.letter(c)).collect::<Vec<_>>().join(" ");
        }
        rules(&lower, self.us)
    }

    fn letter(&self, c: char) -> String {
        let us = self.us;
        match c {
            'a' => "ˈA", 'b' => "bˈi", 'c' => "sˈi", 'd' => "dˈi", 'e' => "ˈi", 'f' => "ˈɛf", 'g' => "ʤˈi", 'h' => "ˈAʧ", 'i' => "ˈI", 'j' => "ʤˈA", 'k' => "kˈA", 'l' => "ˈɛl", 'm' => "ˈɛm",
            'n' => "ˈɛn", 'o' => if us { "ˈO" } else { "ˈQ" }, 'p' => "pˈi", 'q' => "kjˈu", 'r' => if us { "ˈɑɹ" } else { "ˈɑː" }, 's' => "ˈɛs", 't' => "tˈi", 'u' => "jˈu", 'v' => "vˈi", 'w' => "dˈʌbᵊlju", 'x' => "ˈɛks", 'y' => "wˈI",
            'z' => if us { "zˈi" } else { "zˈɛd" },
            _ => "",
        }
        .to_string()
    }
}

fn rules(w: &str, us: bool) -> String {
    let c: Vec<char> = w.chars().filter(|c| c.is_alphabetic()).collect();
    let mut o = String::new();
    let mut i = 0;
    let mut stressed = false;
    let vowel = |ch: char| "aeiouy".contains(ch);
    while i < c.len() {
        let rest: String = c[i..].iter().take(3).collect();
        let two: String = c[i..].iter().take(2).collect();
        let next = c.get(i + 1).copied().unwrap_or(' ');
        let (ph, n): (&str, usize) = if rest == "tch" {
            ("ʧ", 3)
        } else if rest == "igh" {
            ("I", 3)
        } else {
            match two.as_str() {
                "ch" => ("ʧ", 2), "sh" => ("ʃ", 2), "th" => ("θ", 2), "ph" => ("f", 2), "ng" => ("ŋ", 2), "ck" => ("k", 2), "qu" => ("kw", 2), "wh" => ("w", 2),
                "ee" | "ea" => ("i", 2), "oo" => ("u", 2), "ai" | "ay" => ("A", 2), "oa" | "ow" => (if us { "O" } else { "Q" }, 2), "ou" => ("W", 2), "oi" | "oy" => ("Y", 2), "au" | "aw" => ("ɔ", 2),
                "er" | "ir" | "ur" => (if us { "ɜɹ" } else { "ɜː" }, 2), "ar" => (if us { "ɑɹ" } else { "ɑː" }, 2), "or" => (if us { "ɔɹ" } else { "ɔː" }, 2),
                _ => {
                    let ch = c[i];
                    let p = match ch {
                        'a' => "æ", 'e' => if i + 1 == c.len() && i > 0 { "" } else { "ɛ" }, 'i' => "ɪ", 'o' => "ɑ", 'u' => "ʌ", 'y' => if i == 0 { "j" } else { "i" },
                        'c' => if "eiy".contains(next) { "s" } else { "k" }, 'g' => if "ei".contains(next) { "ʤ" } else { "ɡ" }, 'j' => "ʤ", 'x' => "ks", 'r' => "ɹ", 'q' => "k",
                        'b' => "b", 'd' => "d", 'f' => "f", 'h' => "h", 'k' => "k", 'l' => "l", 'm' => "m", 'n' => "n", 'p' => "p", 's' => "s", 't' => "t", 'v' => "v", 'w' => "w", 'z' => "z",
                        _ => "",
                    };
                    (p, 1)
                }
            }
        };
        if !stressed && (vowel(c[i]) && !(c[i] == 'y' && i == 0)) && !ph.is_empty() {
            o.push('ˈ');
            stressed = true;
        }
        o.push_str(ph);
        if i + n < c.len() && n == 1 && c[i + n] == c[i] && !vowel(c[i]) {
            i += 1;
        }
        i += n;
    }
    o
}

const ONES: [&str; 20] = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS: [&str; 10] = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

fn say_int(n: u64) -> String {
    if n < 20 {
        return ONES[n as usize].to_string();
    }
    if n < 100 {
        let t = TENS[(n / 10) as usize];
        return if n % 10 == 0 { t.to_string() } else { format!("{t}-{}", ONES[(n % 10) as usize]) };
    }
    if n < 1000 {
        let r = n % 100;
        return format!("{} hundred{}", ONES[(n / 100) as usize], if r > 0 { format!(" {}", say_int(r)) } else { String::new() });
    }
    for (div, name) in [(1_000_000_000_000u64, "trillion"), (1_000_000_000, "billion"), (1_000_000, "million"), (1000, "thousand")] {
        if n >= div {
            let r = n % div;
            return format!("{} {name}{}", say_int(n / div), if r > 0 { format!(" {}", say_int(r)) } else { String::new() });
        }
    }
    n.to_string()
}

fn say_year(n: u64) -> String {
    let (a, b) = (n / 100, n % 100);
    if b == 0 {
        return format!("{} hundred", say_int(a));
    }
    if a % 10 == 0 && b < 10 {
        return say_int(n);
    }
    format!("{} {}", say_int(a), if b < 10 { format!("oh {}", ONES[b as usize]) } else { say_int(b) })
}

fn ordinal(word: &str) -> String {
    let w = word.to_string();
    for (a, b) in [("one", "first"), ("two", "second"), ("three", "third"), ("five", "fifth"), ("eight", "eighth"), ("nine", "ninth"), ("twelve", "twelfth")] {
        if let Some(s) = w.strip_suffix(a) {
            return format!("{s}{b}");
        }
    }
    if let Some(s) = w.strip_suffix('y') {
        return format!("{s}ieth");
    }
    format!("{w}th")
}

pub fn normalize(text: &str) -> String {
    let t = text.replace(['“', '”', '„'], "\"").replace(['‘', '’'], "'").replace('&', " and ").replace('%', " percent").replace('+', " plus ").replace('@', " at ");
    let chars: Vec<char> = t.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if ch == '$' && chars.get(i + 1).is_some_and(|c| c.is_ascii_digit()) {
            let mut j = i + 1;
            while j < chars.len() && (chars[j].is_ascii_digit() || chars[j] == ',' || chars[j] == '.') {
                j += 1;
            }
            let num: String = chars[i + 1..j].iter().filter(|c| **c != ',').collect();
            let (whole, cents) = num.split_once('.').unwrap_or((&num, ""));
            let w = whole.parse::<u64>().unwrap_or(0);
            out.push_str(&say_int(w));
            out.push_str(if w == 1 { " dollar" } else { " dollars" });
            if let Ok(c) = cents.parse::<u64>() {
                if c > 0 {
                    out.push_str(&format!(" and {} cents", say_int(c)));
                }
            }
            i = j;
            continue;
        }
        if ch.is_ascii_digit() {
            let mut j = i;
            while j < chars.len() && (chars[j].is_ascii_digit() || (chars[j] == ',' && chars.get(j + 1).is_some_and(|c| c.is_ascii_digit()))) {
                j += 1;
            }
            let raw: String = chars[i..j].iter().filter(|c| **c != ',').collect();
            let mut dec = String::new();
            if j + 1 < chars.len() && chars[j] == '.' && chars[j + 1].is_ascii_digit() {
                let mut k = j + 1;
                while k < chars.len() && chars[k].is_ascii_digit() {
                    k += 1;
                }
                dec = chars[j + 1..k].iter().collect();
                j = k;
            }
            let n = raw.parse::<u64>().unwrap_or(0);
            let suffix: String = chars[j..].iter().take(2).collect::<String>().to_lowercase();
            let mut words = if dec.is_empty() && raw.len() == 4 && (1100..2100).contains(&n) && !chars[i..j].contains(&',') { say_year(n) } else { say_int(n) };
            if !dec.is_empty() {
                words.push_str(" point");
                for d in dec.chars() {
                    words.push(' ');
                    words.push_str(ONES[d.to_digit(10).unwrap_or(0) as usize]);
                }
            }
            if ["st", "nd", "rd", "th"].contains(&suffix.as_str()) {
                words = ordinal(&words);
                j += 2;
            }
            out.push_str(&words);
            i = j;
            continue;
        }
        out.push(ch);
        i += 1;
    }
    out
}

pub struct Word {
    pub text: String,
    pub from: usize,
    pub to: usize,
}

pub fn phonemize(text: &str, lex: &Lexicon) -> (String, Vec<Word>) {
    let norm = normalize(text);
    let mut toks: Vec<(String, bool)> = Vec::new();
    let mut cur = String::new();
    for ch in norm.chars() {
        if ch.is_alphanumeric() || ch == '\'' || (ch == '-' && !cur.is_empty()) {
            cur.push(ch);
        } else {
            if !cur.is_empty() {
                toks.push((std::mem::take(&mut cur), true));
            }
            let p = match ch {
                '–' | '-' => Some('—'),
                ';' | ':' | ',' | '.' | '!' | '?' | '—' | '…' | '"' | '(' | ')' => Some(ch),
                _ => None,
            };
            if let Some(p) = p {
                toks.push((p.to_string(), false));
            }
        }
    }
    if !cur.is_empty() {
        toks.push((cur, true));
    }
    let mut ps = String::new();
    let mut words = Vec::new();
    let vowel_start = |s: &str| s.chars().next().is_some_and(|c| "aeiouAEIOU".contains(c));
    for i in 0..toks.len() {
        let (t, is_word) = &toks[i];
        if *is_word {
            let w = t.trim_matches('\'');
            if w.is_empty() {
                continue;
            }
            let lw = w.to_lowercase();
            let next_vowel = toks[i + 1..].iter().find(|x| x.1).is_some_and(|x| vowel_start(&x.0));
            let ph = match lw.as_str() {
                "the" => if next_vowel { "ði".to_string() } else { "ðə".to_string() },
                "a" if w == "a" => "ɐ".to_string(),
                _ => lex.word(w, 0),
            };
            if !ps.is_empty() && !ps.ends_with(' ') && !ps.ends_with('(') && !ps.ends_with('"') {
                ps.push(' ');
            }
            let from = ps.chars().count();
            ps.push_str(&ph);
            words.push(Word { text: w.to_string(), from, to: ps.chars().count() });
        } else {
            let p = t.as_str();
            if p == "(" || p == "\"" && !ps.ends_with(' ') && !ps.is_empty() && toks[i + 1..].first().is_some_and(|x| x.1) {
                if !ps.is_empty() && !ps.ends_with(' ') {
                    ps.push(' ');
                }
                ps.push_str(p);
            } else {
                while ps.ends_with(' ') {
                    ps.pop();
                }
                ps.push_str(p);
                ps.push(' ');
            }
        }
    }
    (ps.trim_end().to_string(), words)
}

fn vocab() -> HashMap<char, usize> {
    let pairs: &[(&str, usize)] = &[
        (";", 1), (":", 2), (",", 3), (".", 4), ("!", 5), ("?", 6), ("—", 9), ("…", 10), ("\"", 11), ("(", 12), (")", 13), ("“", 14), ("”", 15), (" ", 16), ("\u{303}", 17), ("ʣ", 18), ("ʥ", 19), ("ʦ", 20), ("ʨ", 21), ("ᵝ", 22), ("\u{AB67}", 23),
        ("A", 24), ("I", 25), ("O", 31), ("Q", 33), ("S", 35), ("T", 36), ("W", 39), ("Y", 41), ("ᵊ", 42), ("a", 43), ("b", 44), ("c", 45), ("d", 46), ("e", 47), ("f", 48), ("h", 50), ("i", 51), ("j", 52), ("k", 53), ("l", 54), ("m", 55), ("n", 56),
        ("o", 57), ("p", 58), ("q", 59), ("r", 60), ("s", 61), ("t", 62), ("u", 63), ("v", 64), ("w", 65), ("x", 66), ("y", 67), ("z", 68), ("ɑ", 69), ("ɐ", 70), ("ɒ", 71), ("æ", 72), ("β", 75), ("ɔ", 76), ("ɕ", 77), ("ç", 78), ("ɖ", 80), ("ð", 81),
        ("ʤ", 82), ("ə", 83), ("ɚ", 85), ("ɛ", 86), ("ɜ", 87), ("ɟ", 90), ("ɡ", 92), ("ɥ", 99), ("ɨ", 101), ("ɪ", 102), ("ʝ", 103), ("ɯ", 110), ("ɰ", 111), ("ŋ", 112), ("ɳ", 113), ("ɲ", 114), ("ɴ", 115), ("ø", 116), ("ɸ", 118), ("θ", 119),
        ("œ", 120), ("ɹ", 123), ("ɾ", 125), ("ɻ", 126), ("ʁ", 128), ("ɽ", 129), ("ʂ", 130), ("ʃ", 131), ("ʈ", 132), ("ʧ", 133), ("ʊ", 135), ("ʋ", 136), ("ʌ", 138), ("ɣ", 139), ("ɤ", 140), ("χ", 142), ("ʎ", 143), ("ʒ", 147), ("ʔ", 148),
        ("ˈ", 156), ("ˌ", 157), ("ː", 158), ("ʰ", 162), ("ʲ", 164), ("↓", 169), ("→", 171), ("↗", 172), ("↘", 173), ("ᵻ", 177),
    ];
    pairs.iter().map(|(s, i)| (s.chars().next().unwrap(), *i)).collect()
}

pub struct Spoken {
    pub audio: Vec<f32>,
    pub words: Vec<(String, f32, f32)>,
}

fn chunks(ps: &str, words: &[Word]) -> Vec<(usize, usize)> {
    let chars: Vec<char> = ps.chars().collect();
    let mut out = Vec::new();
    let mut start = 0;
    while start < chars.len() {
        let mut end = (start + 400).min(chars.len());
        if end < chars.len() {
            let window = &chars[start..end];
            let cut = window.iter().rposition(|c| ".!?;".contains(*c)).or_else(|| window.iter().rposition(|c| *c == ',')).or_else(|| window.iter().rposition(|c| *c == ' '));
            if let Some(c) = cut {
                end = start + c + 1;
            }
        }
        let _ = words;
        out.push((start, end));
        start = end;
        while start < chars.len() && chars[start] == ' ' {
            start += 1;
        }
    }
    out
}

pub fn speak(text: &str, voice: &str, speed: f32, threads: usize) -> Result<Spoken, String> {
    if !ready() {
        return Err("The narrator voices are not downloaded yet.".into());
    }
    let (_, file, us) = *VOICES.iter().find(|v| v.0 == voice).unwrap_or(&VOICES[0]);
    let (lus, lgb) = lexicons()?;
    let lex = if us { lus } else { lgb };
    let (ps, words) = phonemize(text, &lex);
    let m = model()?;
    let pack = voice_pack(file)?;
    let stride: usize = pack.shape.iter().skip(1).product();
    let rows = pack.data.len() / stride.max(1);
    let voc = vocab();
    let all: Vec<char> = ps.chars().collect();
    let mut audio: Vec<f32> = Vec::new();
    let mut times: Vec<(String, f32, f32)> = Vec::new();
    for (a, b) in chunks(&ps, &words) {
        let seg: Vec<char> = all[a..b].to_vec();
        let mut toks = Vec::new();
        let mut tok_of = vec![usize::MAX; seg.len()];
        for (i, ch) in seg.iter().enumerate() {
            if let Some(&id) = voc.get(ch) {
                tok_of[i] = toks.len();
                toks.push(id);
            }
        }
        if toks.is_empty() {
            continue;
        }
        let row = (seg.len().max(1) - 1).min(rows - 1);
        let style = &pack.data[row * stride..row * stride + 256.min(stride)];
        let seed = toks.iter().fold(0x9E37_79B9u64, |h, &t| h.wrapping_mul(31).wrapping_add(t as u64));
        let out = m.run(&toks, style, speed.clamp(0.5, 2.0), seed, threads);
        let mut acc = vec![0usize; out.durations.len() + 1];
        for (i, d) in out.durations.iter().enumerate() {
            acc[i + 1] = acc[i] + d;
        }
        let base = audio.len() as f32 / RATE as f32;
        for w in words.iter().filter(|w| w.from >= a && w.to <= b) {
            let first = (w.from - a..w.to - a).map(|i| tok_of[i]).find(|&t| t != usize::MAX);
            let last = (w.from - a..w.to - a).rev().map(|i| tok_of[i]).find(|&t| t != usize::MAX);
            if let (Some(f), Some(l)) = (first, last) {
                times.push((w.text.clone(), base + acc[f + 1] as f32 * FRAME_SECS, base + acc[l + 2] as f32 * FRAME_SECS));
            }
        }
        audio.extend_from_slice(&out.audio);
    }
    Ok(Spoken { audio, words: times })
}

pub fn wav(path: &Path, pcm: &[f32]) -> Result<(), String> {
    let mut b = Vec::with_capacity(44 + pcm.len() * 2);
    let n = (pcm.len() * 2) as u32;
    b.extend_from_slice(b"RIFF");
    b.extend_from_slice(&(36 + n).to_le_bytes());
    b.extend_from_slice(b"WAVEfmt ");
    b.extend_from_slice(&16u32.to_le_bytes());
    b.extend_from_slice(&1u16.to_le_bytes());
    b.extend_from_slice(&1u16.to_le_bytes());
    b.extend_from_slice(&(RATE as u32).to_le_bytes());
    b.extend_from_slice(&((RATE * 2) as u32).to_le_bytes());
    b.extend_from_slice(&2u16.to_le_bytes());
    b.extend_from_slice(&16u16.to_le_bytes());
    b.extend_from_slice(b"data");
    b.extend_from_slice(&n.to_le_bytes());
    for s in pcm {
        b.extend_from_slice(&((s.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes());
    }
    std::fs::write(path, b).map_err(|e| format!("{}: {e}", path.display()))
}

pub fn to_pcm16k(pcm: &[f32]) -> Vec<u8> {
    let n = pcm.len() * 2 / 3;
    let mut out = Vec::with_capacity(n * 2);
    for i in 0..n {
        let src = i as f32 * 1.5;
        let a = src.floor() as usize;
        let f = src - a as f32;
        let v = pcm[a.min(pcm.len() - 1)] * (1.0 - f) + pcm[(a + 1).min(pcm.len() - 1)] * f;
        out.extend_from_slice(&((v.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes());
    }
    out
}

pub fn phonemes_of(text: &str, voice: &str) -> Result<String, String> {
    let (_, _, us) = *VOICES.iter().find(|v| v.0 == voice).unwrap_or(&VOICES[0]);
    let (lus, lgb) = lexicons()?;
    Ok(phonemize(text, if us { &lus } else { &lgb }).0)
}
