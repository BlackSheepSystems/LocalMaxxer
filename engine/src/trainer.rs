use crate::gpu::{Gpu, Push};
use crate::{hw, model, pool, quant};
use ash::vk;
use std::collections::HashMap;
use std::io::Write;
use std::path::Path;
use std::time::Instant;

const H: usize = 2048;
const NH: usize = 16;
const NKV: usize = 2;
const HD: usize = 128;
const QW: usize = NH * HD;
const KW: usize = NKV * HD;
const FF: usize = 2048;
const NL: usize = 2;
const BLK: usize = 8;
const DV: usize = 65536;
const SMAX: usize = 1024;
const AMAX: usize = 48;
const RMAX: usize = AMAX * BLK;
const PMAX: usize = AMAX * (BLK - 1);
const THETA: f64 = 1e7;
const EPS: f32 = 1e-6;
const WINDOW: usize = 2048;

struct Conv {
    ids: Vec<u32>,
    am: Vec<u32>,
    mask: Vec<u8>,
    scales: Vec<f32>,
    taps: Vec<u8>,
}

#[derive(Clone, Copy)]
struct Bf {
    a: u64,
    b: vk::Buffer,
}

struct Tensor {
    name: String,
    shape: Vec<usize>,
    off: usize,
    wd: f32,
}

struct Batch {
    ci: usize,
    s0: usize,
    s: usize,
    anchors: Vec<usize>,
    labels: Vec<u32>,
    wts: Vec<f32>,
}

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n.max(1) as u64) as usize
    }
    fn unit(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }
    fn normal(&mut self) -> f32 {
        let (u1, u2) = (self.unit().max(1e-12), self.unit());
        ((-2.0 * u1.ln()).sqrt() * (2.0 * std::f64::consts::PI * u2).cos()) as f32
    }
}

fn rd32(b: &[u8], o: usize) -> u32 {
    u32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]])
}

fn load_data(dir: &Path) -> Result<(Vec<Conv>, Vec<usize>), String> {
    let mut convs = Vec::new();
    let mut layers: Option<Vec<usize>> = None;
    let mut files: Vec<_> = std::fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))?.flatten().map(|e| e.path()).filter(|p| p.extension().map(|x| x == "ltd").unwrap_or(false)).collect();
    files.sort();
    for f in files {
        let b = std::fs::read(&f).map_err(|e| format!("{}: {e}", f.display()))?;
        if b.len() < 16 || &b[0..4] != crate::turbodata::MAGIC {
            return Err(format!("{} is not a Turbo data file", f.display()));
        }
        let (nt, h) = (rd32(&b, 8) as usize, rd32(&b, 12) as usize);
        if h != H {
            return Err(format!("{} has hidden size {h}", f.display()));
        }
        let ly: Vec<usize> = (0..nt).map(|i| rd32(&b, 16 + 4 * i) as usize).collect();
        if let Some(l) = &layers {
            if *l != ly {
                return Err("data files use different tap layers".into());
            }
        }
        layers = Some(ly);
        let mut o = 16 + 4 * nt;
        let before = convs.len();
        while o + 4 <= b.len() {
            let n = rd32(&b, o) as usize;
            o += 4;
            if n == 0 {
                continue;
            }
            let need = n * 9 + n * nt * 4 + n * nt * h;
            if o + need > b.len() {
                break;
            }
            let ids: Vec<u32> = (0..n).map(|i| rd32(&b, o + 4 * i)).collect();
            o += 4 * n;
            let am: Vec<u32> = (0..n).map(|i| rd32(&b, o + 4 * i)).collect();
            o += 4 * n;
            let mask = b[o..o + n].to_vec();
            o += n;
            let scales: Vec<f32> = (0..n * nt).map(|i| f32::from_bits(rd32(&b, o + 4 * i))).collect();
            o += 4 * n * nt;
            let taps = b[o..o + n * nt * h].to_vec();
            o += n * nt * h;
            convs.push(Conv { ids, am, mask, scales, taps });
        }
        eprintln!("{}: {} conversations", f.file_name().and_then(|s| s.to_str()).unwrap_or("?"), convs.len() - before);
    }
    Ok((convs, layers.unwrap_or_default()))
}

fn rope_row(pos: usize, out: &mut [f32]) {
    for i in 0..HD / 2 {
        let freq = THETA.powf(-2.0 * i as f64 / HD as f64);
        let (sn, cs) = (pos as f64 * freq).sin_cos();
        out[i] = cs as f32;
        out[HD / 2 + i] = sn as f32;
    }
}

fn labels_for(c: &Conv, p: usize) -> (Vec<u32>, Vec<f32>) {
    let n = c.ids.len();
    let mut lab = vec![u32::MAX; BLK - 1];
    let mut wt = vec![0f32; BLK - 1];
    let mut chain = true;
    for i in 1..BLK {
        let t = p + i;
        if !chain || t >= n || c.mask[t] != 1 {
            break;
        }
        let l = c.am[t - 1];
        if l as usize >= DV {
            break;
        }
        lab[i - 1] = l;
        wt[i - 1] = 0.85f32.powi(i as i32 - 1);
        chain = c.ids[t] == l;
    }
    (lab, wt)
}

fn sample(convs: &[Conv], pick: &[usize], rng: &mut Rng) -> Batch {
    loop {
        let ci = pick[rng.below(pick.len())];
        let c = &convs[ci];
        let n = c.ids.len();
        let (s0, s) = if n <= SMAX { (0, n) } else { (rng.below(n - SMAX + 1), SMAX) };
        let mut cand: Vec<usize> = (s0 + 1..=s0 + s).filter(|&p| p + 1 < n && c.mask[p + 1] == 1).collect();
        if cand.is_empty() {
            continue;
        }
        let mut anchors = Vec::new();
        while !cand.is_empty() && anchors.len() < AMAX {
            let i = rng.below(cand.len());
            anchors.push(cand.swap_remove(i));
        }
        anchors.sort();
        let mut labels = Vec::new();
        let mut wts = Vec::new();
        for &p in &anchors {
            let (l, w) = labels_for(c, p);
            labels.extend(l);
            wts.extend(w);
        }
        if wts.iter().all(|w| *w == 0.0) {
            continue;
        }
        return Batch { ci, s0, s, anchors, labels, wts };
    }
}

struct Trainer {
    g: Gpu,
    t: Vec<Tensor>,
    np: usize,
    pw: Bf,
    pg: Bf,
    pm: Bf,
    pv: Bf,
    head: Bf,
    buf: HashMap<String, Bf>,
    host: (u64, vk::Buffer, *mut u8),
    hoff: HashMap<&'static str, usize>,
    rb: (u64, vk::Buffer, *mut u8),
    saverb: Option<(u64, vk::Buffer, *mut u8)>,
    nt: usize,
}

fn groups(n: usize, k: usize) -> u32 {
    n.div_ceil(k) as u32
}

impl Trainer {
    fn a(&self, k: &str) -> u64 {
        self.buf.get(k).unwrap_or_else(|| panic!("no buffer {k}")).a
    }
    fn al(&self, k: &str, l: usize) -> u64 {
        self.a(&format!("{k}.{l}"))
    }
    fn off(&self, name: &str) -> usize {
        self.t.iter().find(|t| t.name == name).unwrap_or_else(|| panic!("no tensor {name}")).off
    }
    fn w(&self, name: &str) -> u64 {
        self.pw.a + (self.off(name) * 4) as u64
    }
    fn gr(&self, name: &str) -> u64 {
        self.pg.a + (self.off(name) * 4) as u64
    }
    fn hp(&self, k: &str) -> u64 {
        self.host.0 + self.hoff[k] as u64
    }

    fn big(&mut self, pipe: &str, p: &Push, n: usize) {
        let total = n.div_ceil(256).max(1);
        let gx = total.min(32768);
        self.g.dispatch2(pipe, p, gx as u32, total.div_ceil(gx) as u32);
        self.g.barrier();
    }

    fn ew(&mut self, y: u64, a: u64, b: u64, c: u64, idx: u64, n: usize, h: usize, mode: u32, val: f32) {
        let p = Push::new().addr(y).addr(a).addr(b).addr(c).addr(idx).u32(n as u32).u32(h as u32).u32(mode).f32(val);
        self.big("t_ew", &p, n);
    }

    fn gemm(&mut self, a: u64, b: u64, c: u64, m: usize, n: usize, k: usize, s: [usize; 5], beta: f32) {
        let p = Push::new().addr(a).addr(b).addr(c).u32(m as u32).u32(n as u32).u32(k as u32).u32(s[0] as u32).u32(s[1] as u32).u32(s[2] as u32).u32(s[3] as u32).u32(s[4] as u32).f32(1.0).f32(beta);
        self.g.dispatch2("t_gemm", &p, groups(n, 64), groups(m, 64));
        self.g.barrier();
    }

    fn lin(&mut self, x: u64, w: u64, y: u64, m: usize, n: usize, k: usize) {
        self.gemm(x, w, y, m, n, k, [k, 1, 1, k, n], 0.0);
    }

    fn lin_dx(&mut self, dy: u64, w: u64, dx: u64, m: usize, n: usize, k: usize, beta: f32) {
        self.gemm(dy, w, dx, m, k, n, [n, 1, k, 1, k], beta);
    }

    fn lin_dw(&mut self, dy: u64, x: u64, dw: u64, m: usize, n: usize, k: usize) {
        self.gemm(dy, x, dw, n, k, m, [1, n, k, 1, k], 1.0);
    }

    fn rms_f(&mut self, x: u64, w: u64, y: u64, rstd: u64, rows: usize, gs: usize) {
        let p = Push::new().addr(x).addr(w).addr(y).addr(rstd).addr(0).addr(0).u32(gs as u32).u32(0).f32(EPS).u32(0);
        self.g.dispatch("t_rms", &p, rows as u32);
        self.g.barrier();
    }

    fn rms_b(&mut self, x: u64, w: u64, rstd: u64, dy: u64, dx: u64, rows: usize, gs: usize, acc: bool, gw: u64) {
        let p = Push::new().addr(x).addr(w).addr(0).addr(rstd).addr(dy).addr(dx).u32(gs as u32).u32(1).f32(EPS).u32(acc as u32);
        self.g.dispatch("t_rms", &p, rows as u32);
        let p = Push::new().addr(dy).addr(x).addr(rstd).addr(gw).u32(gs as u32).u32(rows as u32).u32(0).u32(0);
        self.g.dispatch("t_colsum", &p, groups(gs, 256));
        self.g.barrier();
    }

    fn rope(&mut self, x: u64, tab: u64, rows: usize, heads: usize, sign: f32) {
        let p = Push::new().addr(x).addr(tab).u32(rows as u32).u32(heads as u32).f32(sign);
        self.g.dispatch("t_rope", &p, groups(rows * heads * 64, 256));
        self.g.barrier();
    }

    fn forward(&mut self, s: usize, na: usize, np: usize, train: bool, inv_norm: f32) {
        let r = na * BLK;
        let nt = self.nt;
        let (tt, c0, c, rc) = (self.a("T"), self.a("C0"), self.a("C"), self.a("rstd_c"));
        let (h_taps, h_sc, h_emb, h_tc, h_tb, h_ctx, h_idx, h_lab, h_wt) = (self.hp("taps"), self.hp("scales"), self.hp("emb"), self.hp("tab_c"), self.hp("tab_b"), self.hp("ctxn"), self.hp("idx"), self.hp("labels"), self.hp("wts"));
        self.ew(tt, h_sc, 0, 0, h_taps, s * nt * H, H, 2, 0.0);
        let (fc, hn) = (self.w("fc.weight"), self.w("hidden_norm.weight"));
        self.lin(tt, fc, c0, s, H, nt * H);
        self.rms_f(c0, hn, c, rc, s, H);
        let me = self.w("mask_embedding");
        let x0 = self.al("x", 0);
        self.ew(x0, h_emb, me, 0, 0, r * H, H, 3, 0.0);
        for l in 0..NL {
            let pre = format!("layers.{l}.");
            let wv = |t: &Trainer, k: &str| t.w(&format!("{pre}{k}"));
            let (win, wq, wk, wvv, wo, wqn, wkn, wpost, wg, wu, wd) = (
                wv(self, "input_layernorm.weight"),
                wv(self, "self_attn.q_proj.weight"),
                wv(self, "self_attn.k_proj.weight"),
                wv(self, "self_attn.v_proj.weight"),
                wv(self, "self_attn.o_proj.weight"),
                wv(self, "self_attn.q_norm.weight"),
                wv(self, "self_attn.k_norm.weight"),
                wv(self, "post_attention_layernorm.weight"),
                wv(self, "mlp.gate_proj.weight"),
                wv(self, "mlp.up_proj.weight"),
                wv(self, "mlp.down_proj.weight"),
            );
            let b = |t: &Trainer, k: &str| t.al(k, l);
            let (x, hin, rin, q0, qn, rq, kb0, kbn, rkb, vb, kc0, kcn, rkc, vc, pr, o, x1, h2, rpost, gt, up, act, xn) = (
                b(self, "x"),
                b(self, "hin"),
                b(self, "rin"),
                b(self, "q0"),
                b(self, "qn"),
                b(self, "rq"),
                b(self, "kb0"),
                b(self, "kbn"),
                b(self, "rkb"),
                b(self, "vb"),
                b(self, "kc0"),
                b(self, "kcn"),
                b(self, "rkc"),
                b(self, "vc"),
                b(self, "pr"),
                b(self, "o"),
                b(self, "x1"),
                b(self, "h2"),
                b(self, "rpost"),
                b(self, "gt"),
                b(self, "up"),
                b(self, "act"),
                self.al("x", l + 1),
            );
            let tmp = self.a("tmp");
            self.rms_f(x, win, hin, rin, r, H);
            self.lin(hin, wq, q0, r, QW, H);
            self.lin(hin, wk, kb0, r, KW, H);
            self.lin(hin, wvv, vb, r, KW, H);
            self.lin(c, wk, kc0, s, KW, H);
            self.lin(c, wvv, vc, s, KW, H);
            self.rms_f(q0, wqn, qn, rq, r * NH, HD);
            self.rms_f(kb0, wkn, kbn, rkb, r * NKV, HD);
            self.rms_f(kc0, wkn, kcn, rkc, s * NKV, HD);
            self.rope(qn, h_tb, r, NH, 1.0);
            self.rope(kbn, h_tb, r, NKV, 1.0);
            self.rope(kcn, h_tc, s, NKV, 1.0);
            let p = Push::new().addr(qn).addr(kcn).addr(vc).addr(kbn).addr(vb).addr(pr).addr(o).addr(h_ctx).u32(s as u32).f32(1.0 / (HD as f32).sqrt());
            self.g.dispatch2("t_attf", &p, na as u32, NH as u32);
            self.g.barrier();
            self.lin(o, wo, tmp, r, H, QW);
            self.ew(x1, x, tmp, 0, 0, r * H, H, 1, 0.0);
            self.rms_f(x1, wpost, h2, rpost, r, H);
            self.lin(h2, wg, gt, r, FF, H);
            self.lin(h2, wu, up, r, FF, H);
            self.ew(act, gt, up, 0, 0, r * FF, FF, 6, 0.0);
            self.lin(act, wd, tmp, r, H, FF);
            self.ew(xn, x1, tmp, 0, 0, r * H, H, 1, 0.0);
        }
        let (xl, hf, rf, hs, z, st) = (self.al("x", NL), self.a("hf"), self.a("rf"), self.a("hsel"), self.a("z"), self.a("stats"));
        let wn = self.w("norm.weight");
        self.rms_f(xl, wn, hf, rf, r, H);
        self.ew(hs, hf, 0, 0, h_idx, np * H, H, 4, 0.0);
        let head = self.head.a;
        self.lin(hs, head, z, np, DV, H);
        let p = Push::new().addr(z).addr(h_lab).addr(h_wt).addr(st).u32(DV as u32).f32(inv_norm).u32(train as u32);
        self.g.dispatch("t_ce", &p, np as u32);
        self.g.barrier();
    }

    fn backward(&mut self, s: usize, na: usize, np: usize) {
        let r = na * BLK;
        let nt = self.nt;
        let (h_tc, h_tb, h_ctx, h_idx) = (self.hp("tab_c"), self.hp("tab_b"), self.hp("ctxn"), self.hp("idx"));
        let (z, dhs, dhf, dx, dh, dc, dc0) = (self.a("z"), self.a("dhsel"), self.a("dhf"), self.a("dx"), self.a("dh"), self.a("dc"), self.a("dc0"));
        let head = self.head.a;
        self.lin_dx(z, head, dhs, np, DV, H, 0.0);
        self.ew(dhf, 0, 0, 0, 0, r * H, H, 0, 0.0);
        self.ew(dhf, dhs, 0, 0, h_idx, np * H, H, 5, 0.0);
        let (xl, rf, wn, gn) = (self.al("x", NL), self.a("rf"), self.w("norm.weight"), self.gr("norm.weight"));
        self.rms_b(xl, wn, rf, dhf, dx, r, H, false, gn);
        self.ew(dc, 0, 0, 0, 0, s * H, H, 0, 0.0);
        let c = self.a("C");
        for l in (0..NL).rev() {
            let pre = format!("layers.{l}.");
            let names = ["input_layernorm.weight", "self_attn.q_proj.weight", "self_attn.k_proj.weight", "self_attn.v_proj.weight", "self_attn.o_proj.weight", "self_attn.q_norm.weight", "self_attn.k_norm.weight", "post_attention_layernorm.weight", "mlp.gate_proj.weight", "mlp.up_proj.weight", "mlp.down_proj.weight"];
            let wv: Vec<u64> = names.iter().map(|k| self.w(&format!("{pre}{k}"))).collect();
            let gv: Vec<u64> = names.iter().map(|k| self.gr(&format!("{pre}{k}"))).collect();
            let b = |t: &Trainer, k: &str| t.al(k, l);
            let (x, hin, rin, q0, qn, rq, kb0, kbn, rkb, vb, kc0, kcn, rkc, vc, pr, o, x1, h2, rpost, gt, up, act) = (
                b(self, "x"),
                b(self, "hin"),
                b(self, "rin"),
                b(self, "q0"),
                b(self, "qn"),
                b(self, "rq"),
                b(self, "kb0"),
                b(self, "kbn"),
                b(self, "rkb"),
                b(self, "vb"),
                b(self, "kc0"),
                b(self, "kcn"),
                b(self, "rkc"),
                b(self, "vc"),
                b(self, "pr"),
                b(self, "o"),
                b(self, "x1"),
                b(self, "h2"),
                b(self, "rpost"),
                b(self, "gt"),
                b(self, "up"),
                b(self, "act"),
            );
            let (da, dg, dob, ds, dq, dkb, dvb, dkc, dvc, dq0, dkb0, dkc0) = (self.a("da"), self.a("dg"), self.a("do"), self.a("ds"), self.a("dq"), self.a("dkb"), self.a("dvb"), self.a("dkc"), self.a("dvc"), self.a("dq0"), self.a("dkb0"), self.a("dkc0"));
            self.lin_dx(dx, wv[10], da, r, H, FF, 0.0);
            self.lin_dw(dx, act, gv[10], r, H, FF);
            self.ew(dg, gt, up, da, 0, r * FF, FF, 7, 0.0);
            self.lin_dx(dg, wv[8], dh, r, FF, H, 0.0);
            self.lin_dx(da, wv[9], dh, r, FF, H, 1.0);
            self.lin_dw(dg, h2, gv[8], r, FF, H);
            self.lin_dw(da, h2, gv[9], r, FF, H);
            self.rms_b(x1, wv[7], rpost, dh, dx, r, H, true, gv[7]);
            self.lin_dx(dx, wv[4], dob, r, H, QW, 0.0);
            self.lin_dw(dx, o, gv[4], r, H, QW);
            let scale = 1.0 / (HD as f32).sqrt();
            let p = Push::new().addr(kcn).addr(vc).addr(kbn).addr(vb).addr(pr).addr(dob).addr(ds).addr(dq).addr(h_ctx).u32(s as u32).f32(scale);
            self.g.dispatch2("t_attbq", &p, na as u32, NH as u32);
            self.g.barrier();
            let p = Push::new().addr(qn).addr(dob).addr(pr).addr(ds).addr(dkc).addr(dvc).addr(dkb).addr(dvb).addr(h_ctx).u32(s as u32).u32(na as u32).f32(scale);
            self.g.dispatch2("t_attbkv", &p, (s + r) as u32, NKV as u32);
            self.g.barrier();
            self.rope(dq, h_tb, r, NH, -1.0);
            self.rope(dkb, h_tb, r, NKV, -1.0);
            self.rope(dkc, h_tc, s, NKV, -1.0);
            self.rms_b(q0, wv[5], rq, dq, dq0, r * NH, HD, false, gv[5]);
            self.rms_b(kb0, wv[6], rkb, dkb, dkb0, r * NKV, HD, false, gv[6]);
            self.rms_b(kc0, wv[6], rkc, dkc, dkc0, s * NKV, HD, false, gv[6]);
            self.lin_dx(dq0, wv[1], dh, r, QW, H, 0.0);
            self.lin_dx(dkb0, wv[2], dh, r, KW, H, 1.0);
            self.lin_dx(dvb, wv[3], dh, r, KW, H, 1.0);
            self.lin_dw(dq0, hin, gv[1], r, QW, H);
            self.lin_dw(dkb0, hin, gv[2], r, KW, H);
            self.lin_dw(dvb, hin, gv[3], r, KW, H);
            self.lin_dw(dkc0, c, gv[2], s, KW, H);
            self.lin_dw(dvc, c, gv[3], s, KW, H);
            self.lin_dx(dkc0, wv[2], dc, s, KW, H, 1.0);
            self.lin_dx(dvc, wv[3], dc, s, KW, H, 1.0);
            self.rms_b(x, wv[0], rin, dh, dx, r, H, true, gv[0]);
        }
        let gm = self.gr("mask_embedding");
        let p = Push::new().addr(dx).addr(0).addr(0).addr(gm).u32(H as u32).u32(r as u32).u32(1).u32(1);
        self.g.dispatch("t_colsum", &p, groups(H, 256));
        self.g.barrier();
        let (c0, rc, whn, ghn, tt, gfc) = (self.a("C0"), self.a("rstd_c"), self.w("hidden_norm.weight"), self.gr("hidden_norm.weight"), self.a("T"), self.gr("fc.weight"));
        self.rms_b(c0, whn, rc, dc, dc0, s, H, false, ghn);
        self.lin_dw(dc0, tt, gfc, s, H, nt * H);
    }
}

fn load_batch(t: &mut Trainer, convs: &[Conv], m: &model::Model, b: &Batch) -> (usize, usize, f32) {
    let c = &convs[b.ci];
    let anchors = b.anchors.clone();
    let (s0, s, nt) = (b.s0, b.s, t.nt);
    let na = anchors.len();
    let np = na * (BLK - 1);
    let host = t.host.2;
    let put = |off: usize, bytes: &[u8]| unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), host.add(off), bytes.len()) };
    put(t.hoff["taps"], &c.taps[s0 * nt * H..(s0 + s) * nt * H]);
    put(t.hoff["scales"], &c.scales[s0 * nt..(s0 + s) * nt].iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<u8>>());
    let mut emb = Vec::with_capacity(na * H);
    for &p in &anchors {
        emb.extend(m.embed(c.ids[p]));
    }
    put(t.hoff["emb"], &emb.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<u8>>());
    let mut tc = vec![0f32; s * HD];
    for i in 0..s {
        rope_row(s0 + i, &mut tc[i * HD..(i + 1) * HD]);
    }
    put(t.hoff["tab_c"], &tc.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<u8>>());
    let mut tb = vec![0f32; na * BLK * HD];
    for (a, &p) in anchors.iter().enumerate() {
        for k in 0..BLK {
            rope_row(p + k, &mut tb[(a * BLK + k) * HD..(a * BLK + k + 1) * HD]);
        }
    }
    put(t.hoff["tab_b"], &tb.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<u8>>());
    let ctxn: Vec<u32> = anchors.iter().map(|&p| (p - s0).min(WINDOW) as u32).collect();
    put(t.hoff["ctxn"], &ctxn.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<u8>>());
    let idx: Vec<u32> = (0..na).flat_map(|a| (1..BLK).map(move |i| (a * BLK + i) as u32)).collect();
    put(t.hoff["idx"], &idx.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<u8>>());
    put(t.hoff["labels"], &b.labels.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<u8>>());
    put(t.hoff["wts"], &b.wts.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<u8>>());
    let norm: f32 = b.wts.iter().sum();
    (na, np, 1.0 / norm.max(1e-6))
}

fn read_stats(t: &Trainer, np: usize) -> Vec<f32> {
    unsafe { std::slice::from_raw_parts(t.rb.2 as *const f32, np * 3) }.to_vec()
}

fn save(t: &mut Trainer, out: &Path, taps: &[usize]) -> Result<(), String> {
    std::fs::create_dir_all(out).map_err(|e| e.to_string())?;
    let bytes = (t.np * 4) as u64;
    if t.saverb.is_none() {
        t.saverb = Some(t.g.readback_buffer(bytes)?);
    }
    let rb = t.saverb.unwrap();
    t.g.copy(t.pw.b, 0, rb.1, 0, bytes);
    t.g.submit_wait()?;
    let data = unsafe { std::slice::from_raw_parts(rb.2 as *const u8, t.np * 4) };
    let mut hdr = String::from("{");
    let mut ordered: Vec<&Tensor> = t.t.iter().collect();
    ordered.sort_by(|a, b| a.name.cmp(&b.name));
    let mut body = Vec::with_capacity(t.np * 4);
    for (i, x) in ordered.iter().enumerate() {
        let n: usize = x.shape.iter().product();
        let start = body.len();
        body.extend_from_slice(&data[x.off * 4..(x.off + n) * 4]);
        let shape: Vec<String> = x.shape.iter().map(|v| v.to_string()).collect();
        hdr.push_str(&format!("{}\"{}\":{{\"dtype\":\"F32\",\"shape\":[{}],\"data_offsets\":[{},{}]}}", if i == 0 { "" } else { "," }, x.name, shape.join(","), start, body.len()));
    }
    hdr.push('}');
    while hdr.len() % 8 != 0 {
        hdr.push(' ');
    }
    let tmp = out.join("model.safetensors.tmp");
    let mut f = std::io::BufWriter::new(std::fs::File::create(&tmp).map_err(|e| e.to_string())?);
    f.write_all(&(hdr.len() as u64).to_le_bytes()).map_err(|e| e.to_string())?;
    f.write_all(hdr.as_bytes()).map_err(|e| e.to_string())?;
    f.write_all(&body).map_err(|e| e.to_string())?;
    f.flush().map_err(|e| e.to_string())?;
    drop(f);
    std::fs::rename(&tmp, out.join("model.safetensors")).map_err(|e| e.to_string())?;
    let tl: Vec<String> = taps.iter().map(|v| v.to_string()).collect();
    let cfg = format!(
        "{{\"architecture\":\"turbo-block-drafter\",\"hidden_size\":{H},\"num_hidden_layers\":{NL},\"num_attention_heads\":{NH},\"num_key_value_heads\":{NKV},\"head_dim\":{HD},\"intermediate_size\":{FF},\"sliding_window\":{WINDOW},\"rope_theta\":{THETA:.1},\"rms_norm_eps\":{EPS},\"turbo_config\":{{\"block_size\":{BLK},\"target_layer_ids\":[{}],\"draft_vocab\":{DV}}}}}",
        tl.join(",")
    );
    std::fs::write(out.join("config.json"), cfg).map_err(|e| e.to_string())?;
    Ok(())
}

pub fn run(args: &[String]) -> Result<(), String> {
    let (Some(path), Some(data), Some(out)) = (args.first(), args.get(1), args.get(2)) else {
        return Err("usage: lmx-engine turbo-train <first-shard.gguf> <data-dir> <out-dir> [steps]".into());
    };
    let steps: usize = args.get(3).and_then(|s| s.parse().ok()).unwrap_or(3000);
    let duty: f64 = std::env::var("LMX_DUTY").ok().and_then(|v| v.parse().ok()).unwrap_or(0.6f64).clamp(0.1, 1.0);
    let lr_max: f32 = std::env::var("LMX_LR").ok().and_then(|v| v.parse().ok()).unwrap_or(3e-4);
    let threads = (crate::compute_threads() / 2).max(1);
    pool::init(threads);
    crate::os::below_normal_process();
    let (convs, taps) = load_data(Path::new(data))?;
    let nt = taps.len();
    if convs.is_empty() || nt == 0 {
        return Err("no training data".into());
    }
    let val: Vec<usize> = (0..convs.len()).filter(|i| i % 20 == 7).collect();
    let train: Vec<usize> = (0..convs.len()).filter(|i| i % 20 != 7).collect();
    let toks: usize = convs.iter().map(|c| c.ids.len()).sum();
    eprintln!("{} conversations ({} tokens): {} to train on, {} held out · gentle mode: working {:.0}% of the time", convs.len(), toks, train.len(), val.len(), duty * 100.0);
    let m = model::Model::load(Path::new(path), threads)?;
    let probe = hw::probe();
    let gi = probe.primary_gpu().filter(|g| g.discrete).map(|g| g.index).ok_or("no discrete GPU")?;
    let mut g = Gpu::new(gi)?;
    let mut t = Vec::new();
    let mut np = 0usize;
    let mut add = |name: String, shape: Vec<usize>, wd: f32| {
        let n: usize = shape.iter().product();
        t.push(Tensor { name, shape, off: np, wd });
        np += (n + 63) / 64 * 64;
    };
    add("fc.weight".into(), vec![H, nt * H], 0.01);
    add("hidden_norm.weight".into(), vec![H], 0.0);
    add("mask_embedding".into(), vec![H], 0.0);
    for l in 0..NL {
        let p = format!("layers.{l}.");
        add(format!("{p}input_layernorm.weight"), vec![H], 0.0);
        add(format!("{p}self_attn.q_proj.weight"), vec![QW, H], 0.01);
        add(format!("{p}self_attn.k_proj.weight"), vec![KW, H], 0.01);
        add(format!("{p}self_attn.v_proj.weight"), vec![KW, H], 0.01);
        add(format!("{p}self_attn.o_proj.weight"), vec![H, QW], 0.01);
        add(format!("{p}self_attn.q_norm.weight"), vec![HD], 0.0);
        add(format!("{p}self_attn.k_norm.weight"), vec![HD], 0.0);
        add(format!("{p}post_attention_layernorm.weight"), vec![H], 0.0);
        add(format!("{p}mlp.gate_proj.weight"), vec![FF, H], 0.01);
        add(format!("{p}mlp.up_proj.weight"), vec![FF, H], 0.01);
        add(format!("{p}mlp.down_proj.weight"), vec![H, FF], 0.01);
    }
    add("norm.weight".into(), vec![H], 0.0);
    let mut rng = Rng(0x5eed_1234_abcd_0001);
    let mut init = vec![0f32; np];
    for x in &t {
        let n: usize = x.shape.iter().product();
        let v = &mut init[x.off..x.off + n];
        if x.shape.len() == 1 {
            let fill = if x.name == "mask_embedding" { 0.0 } else { 1.0 };
            v.iter_mut().for_each(|e| *e = fill);
            if x.name == "mask_embedding" {
                v.iter_mut().for_each(|e| *e = 0.02 * rng.normal());
            }
        } else {
            let sd = if x.name.ends_with("o_proj.weight") || x.name.ends_with("down_proj.weight") { 0.02 / (2.0 * NL as f32).sqrt() } else { 0.02 };
            v.iter_mut().for_each(|e| *e = sd * rng.normal());
        }
    }
    let mk = |g: &mut Gpu, floats: usize| -> Result<Bf, String> {
        let (a, b) = g.buffer((floats.max(64) * 4) as u64)?;
        Ok(Bf { a, b })
    };
    let pw = mk(&mut g, np)?;
    let pg = mk(&mut g, np)?;
    let pm = mk(&mut g, np)?;
    let pv = mk(&mut g, np)?;
    let ib: Vec<u8> = init.iter().flat_map(|v| v.to_le_bytes()).collect();
    for (i, ch) in ib.chunks(32 << 20).enumerate() {
        g.upload(pw.b, (i * (32 << 20)) as u64, ch)?;
    }
    let zero = vec![0u8; 32 << 20];
    for buf in [pm.b, pv.b] {
        let mut o = 0usize;
        while o < np * 4 {
            let n = (np * 4 - o).min(zero.len());
            g.upload(buf, o as u64, &zero[..n])?;
            o += n;
        }
    }
    let head = mk(&mut g, DV * H)?;
    {
        let hw = m.weights().find(|(n, _)| n.as_str() == "output.weight").map(|(_, w)| w).ok_or("model has no output.weight")?;
        let (ty, rbytes) = (hw.ty, hw.row_bytes());
        let raw = hw.bytes();
        let rows_per = 4096usize;
        for c0 in (0..DV).step_by(rows_per) {
            let mut f = vec![0f32; rows_per * H];
            for r in 0..rows_per {
                quant::dequantize(ty, &raw[(c0 + r) * rbytes..(c0 + r + 1) * rbytes], H, &mut f[r * H..(r + 1) * H])?;
            }
            let bytes: Vec<u8> = f.iter().flat_map(|v| v.to_le_bytes()).collect();
            g.upload(head.b, (c0 * H * 4) as u64, &bytes)?;
        }
    }
    let mut buf = HashMap::new();
    let mut put = |g: &mut Gpu, k: String, floats: usize| -> Result<(), String> {
        let b = mk(g, floats)?;
        buf.insert(k, b);
        Ok(())
    };
    let pmax = AMAX * NH * BLK * (SMAX + 8);
    put(&mut g, "T".into(), SMAX * nt * H)?;
    for k in ["C0", "C", "dc", "dc0"] {
        put(&mut g, k.into(), SMAX * H)?;
    }
    put(&mut g, "rstd_c".into(), SMAX)?;
    for l in 0..=NL {
        put(&mut g, format!("x.{l}"), RMAX * H)?;
    }
    for l in 0..NL {
        for (k, n) in [
            ("hin", RMAX * H),
            ("rin", RMAX),
            ("q0", RMAX * QW),
            ("qn", RMAX * QW),
            ("rq", RMAX * NH),
            ("kb0", RMAX * KW),
            ("kbn", RMAX * KW),
            ("rkb", RMAX * NKV),
            ("vb", RMAX * KW),
            ("kc0", SMAX * KW),
            ("kcn", SMAX * KW),
            ("rkc", SMAX * NKV),
            ("vc", SMAX * KW),
            ("pr", pmax),
            ("o", RMAX * QW),
            ("x1", RMAX * H),
            ("h2", RMAX * H),
            ("rpost", RMAX),
            ("gt", RMAX * FF),
            ("up", RMAX * FF),
            ("act", RMAX * FF),
        ] {
            put(&mut g, format!("{k}.{l}"), n)?;
        }
    }
    for (k, n) in [
        ("tmp", RMAX * H),
        ("hf", RMAX * H),
        ("rf", RMAX),
        ("hsel", PMAX * H),
        ("z", PMAX * DV),
        ("stats", PMAX * 3),
        ("dhsel", PMAX * H),
        ("dhf", RMAX * H),
        ("dx", RMAX * H),
        ("dh", RMAX * H),
        ("da", RMAX * FF),
        ("dg", RMAX * FF),
        ("do", RMAX * QW),
        ("ds", pmax),
        ("dq", RMAX * QW),
        ("dkb", RMAX * KW),
        ("dvb", RMAX * KW),
        ("dkc", SMAX * KW),
        ("dvc", SMAX * KW),
        ("dq0", RMAX * QW),
        ("dkb0", RMAX * KW),
        ("dkc0", SMAX * KW),
        ("sumsq", 8192),
    ] {
        put(&mut g, k.into(), n)?;
    }
    let mut hoff = HashMap::new();
    let mut ho = 0usize;
    for (k, bytes) in [
        ("taps", SMAX * nt * H),
        ("scales", SMAX * nt * 4),
        ("emb", AMAX * H * 4),
        ("tab_c", SMAX * HD * 4),
        ("tab_b", RMAX * HD * 4),
        ("ctxn", AMAX * 4),
        ("idx", PMAX * 4),
        ("labels", PMAX * 4),
        ("wts", PMAX * 4),
    ] {
        hoff.insert(k, ho);
        ho += (bytes + 255) / 256 * 256;
    }
    let host = g.host_buffer(ho as u64)?;
    let rb = g.readback_buffer((PMAX * 3 * 4 + 8192 * 4) as u64)?;
    let mut tr = Trainer { g, t, np, pw, pg, pm, pv, head, buf, host, hoff, rb, saverb: None, nt };
    eprintln!("drafter: {:.1}M trainable parameters · {} layers · {} taps", np as f64 / 1e6, NL, nt);
    let out = Path::new(out);
    let t0 = Instant::now();
    let (mut lsum, mut lcount, mut acc1, mut accn) = (0f64, 0usize, 0usize, 0usize);
    let warm = 100usize.min(steps / 10).max(1);
    let mut best = -1f64;
    for step in 1..=steps {
        let tw = Instant::now();
        let b = sample(&convs, &train, &mut rng);
        let (na, np_rows, inv) = load_batch(&mut tr, &convs, &m, &b);
        let (pg, nparams) = (tr.pg.a, tr.np);
        tr.ew(pg, 0, 0, 0, 0, nparams, 1, 0, 0.0);
        tr.forward(b.s, na, np_rows, true, inv);
        tr.backward(b.s, na, np_rows);
        let per = 64usize;
        let ng = nparams.div_ceil(256 * per);
        let ss = tr.a("sumsq");
        let p = Push::new().addr(pg).addr(ss).u32(nparams as u32).u32(per as u32);
        tr.g.dispatch("t_sumsq", &p, ng as u32);
        tr.g.barrier();
        let (st, rbb) = (tr.buf["stats"].b, tr.rb.1);
        tr.g.copy(st, 0, rbb, 0, (np_rows * 3 * 4) as u64);
        let ssb = tr.buf["sumsq"].b;
        tr.g.copy(ssb, 0, rbb, (PMAX * 3 * 4) as u64, (ng * 4) as u64);
        tr.g.submit_wait()?;
        let stats = read_stats(&tr, np_rows);
        let norm2: f64 = unsafe { std::slice::from_raw_parts((tr.rb.2 as *const f32).add(PMAX * 3), ng) }.iter().map(|v| *v as f64).sum();
        let gnorm = norm2.sqrt();
        let gscale = if gnorm > 1.0 { (1.0 / gnorm) as f32 } else { 1.0 };
        for i in 0..np_rows {
            if stats[i * 3 + 2] > 0.0 {
                lsum += stats[i * 3] as f64 / b.wts[i].max(1e-6) as f64;
                lcount += 1;
                if i % (BLK - 1) == 0 && stats[i * 3 + 1] as u32 == b.labels[i] {
                    acc1 += 1;
                }
                if i % (BLK - 1) == 0 {
                    accn += 1;
                }
            }
        }
        let lr = if step <= warm { lr_max * step as f32 / warm as f32 } else { lr_max * (0.1 + 0.9 * 0.5 * (1.0 + (std::f32::consts::PI * (step - warm) as f32 / (steps - warm).max(1) as f32).cos())) };
        let (b1, b2) = (0.9f32, 0.95f32);
        let (bc1, bc2) = (1.0 - b1.powi(step as i32), 1.0 - b2.powi(step as i32));
        let list: Vec<(usize, usize, f32)> = tr.t.iter().map(|x| (x.off, x.shape.iter().product(), x.wd)).collect();
        for (off, n, wd) in list {
            let o = (off * 4) as u64;
            let p = Push::new().addr(tr.pw.a + o).addr(tr.pg.a + o).addr(tr.pm.a + o).addr(tr.pv.a + o).u32(n as u32).f32(lr).f32(b1).f32(b2).f32(1e-8).f32(wd).f32(bc1).f32(bc2).f32(gscale);
            tr.big("t_adam", &p, n);
        }
        tr.g.submit_wait()?;
        if step % 25 == 0 {
            eprintln!("step {step}/{steps} · loss {:.3} · first-token accuracy {:.1}% · grad norm {:.2} · lr {:.2e} · {:.1} steps/s", lsum / lcount.max(1) as f64, 100.0 * acc1 as f64 / accn.max(1) as f64, gnorm, lr, step as f64 / t0.elapsed().as_secs_f64());
            lsum = 0.0;
            lcount = 0;
            acc1 = 0;
            accn = 0;
        }
        if step % 250 == 0 || step == steps {
            let mut hit = vec![0usize; BLK - 1];
            let mut tot = vec![0usize; BLK - 1];
            let (mut chain_sum, mut anchors) = (0usize, 0usize);
            let mut vr = Rng(0xfeed_0000_0000_0001);
            for _ in 0..30 {
                let b = sample(&convs, &val, &mut vr);
                let (na, np_rows, inv) = load_batch(&mut tr, &convs, &m, &b);
                tr.forward(b.s, na, np_rows, false, inv);
                let (st, rbb) = (tr.buf["stats"].b, tr.rb.1);
                tr.g.copy(st, 0, rbb, 0, (np_rows * 3 * 4) as u64);
                tr.g.submit_wait()?;
                let stats = read_stats(&tr, np_rows);
                for a in 0..na {
                    let mut run = 0usize;
                    let mut alive = true;
                    for i in 0..BLK - 1 {
                        let k = a * (BLK - 1) + i;
                        if stats[k * 3 + 2] == 0.0 {
                            break;
                        }
                        let ok = stats[k * 3 + 1] as u32 == b.labels[k];
                        tot[i] += 1;
                        if ok {
                            hit[i] += 1;
                        }
                        if alive && ok {
                            run += 1;
                        } else {
                            alive = false;
                        }
                    }
                    chain_sum += run;
                    anchors += 1;
                }
            }
            let accs: Vec<String> = (0..BLK - 1).map(|i| format!("{:.0}%", 100.0 * hit[i] as f64 / tot[i].max(1) as f64)).collect();
            let score = chain_sum as f64 / anchors.max(1) as f64;
            eprintln!("held-out check: accuracy by draft position [{}] · about {:.2} drafted tokens accepted per pass", accs.join(" "), score);
            if score > best {
                best = score;
                save(&mut tr, out, &taps)?;
                eprintln!("best so far, saved to {}", out.display());
            }
        }
        let worked = tw.elapsed().as_secs_f64();
        std::thread::sleep(std::time::Duration::from_secs_f64(worked * (1.0 - duty) / duty));
    }
    Ok(())
}
