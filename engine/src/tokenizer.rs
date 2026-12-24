use crate::gguf::Gguf;
use crate::os::unicode_category;
use std::collections::HashMap;
use std::sync::Mutex;

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum ChatStyle {
    Qwen4,
    QwenHybrid,
    QwenPlain,
    ThinkPlain,
    Harmony,
    Glm,
    Gemma,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Pre {
    pub marks: bool,
    pub digits: usize,
    pub o200k: bool,
}

pub const PRE_QWEN: Pre = Pre { marks: true, digits: 1, o200k: false };
pub const PRE_LLAMA3: Pre = Pre { marks: false, digits: 3, o200k: false };
pub const PRE_O200K: Pre = Pre { marks: true, digits: 3, o200k: true };

pub struct Tokenizer {
    pub style: ChatStyle,
    pub lfm_tools: bool,
    pub pre: Pre,
    pub bos: Option<u32>,
    pieces: Vec<Vec<u8>>,
    ranks: HashMap<Vec<u8>, u32>,
    specials_by_text: HashMap<String, u32>,
    pub eos: u32,
    cache: Mutex<HashMap<Vec<u8>, Vec<u32>>>,
    merges: Option<HashMap<Vec<u8>, u32>>,
    byte_ids: Vec<u32>,
}

fn byte_chars() -> [char; 256] {
    let mut keep = [false; 256];
    for b in (b'!'..=b'~').chain(0xA1..=0xAC).chain(0xAE..=0xFF) {
        keep[b as usize] = true;
    }
    let mut out = ['\0'; 256];
    let mut n = 0u32;
    for b in 0..256usize {
        out[b] = if keep[b] {
            char::from_u32(b as u32).unwrap()
        } else {
            n += 1;
            char::from_u32(255 + n).unwrap()
        };
    }
    out
}

const TYPE_NORMAL: i64 = 1;
const TYPE_BYTE: i64 = 6;

impl Tokenizer {
    fn from_gguf_spm_bpe(g: &Gguf) -> Result<Tokenizer, String> {
        let tokens = g.get("tokenizer.ggml.tokens").and_then(|v| v.as_arr()).ok_or("vocabulary missing")?;
        let types = g.get("tokenizer.ggml.token_type").and_then(|v| v.as_arr());
        let mut pieces = Vec::with_capacity(tokens.len());
        let mut ranks = HashMap::with_capacity(tokens.len());
        let mut specials_by_text = HashMap::new();
        let mut byte_ids = vec![u32::MAX; 256];
        for (id, t) in tokens.iter().enumerate() {
            let s = t.as_str().ok_or("non-string token")?;
            let ty = types.and_then(|a| a.get(id)).and_then(|v| v.as_i64()).unwrap_or(TYPE_NORMAL);
            if ty == TYPE_BYTE {
                let b = s.strip_prefix("<0x").and_then(|h| h.strip_suffix('>')).and_then(|h| u8::from_str_radix(h, 16).ok());
                match b {
                    Some(b) => {
                        byte_ids[b as usize] = id as u32;
                        pieces.push(vec![b]);
                    }
                    None => pieces.push(s.as_bytes().to_vec()),
                }
            } else if ty == TYPE_NORMAL {
                ranks.entry(s.as_bytes().to_vec()).or_insert(id as u32);
                pieces.push(s.replace('\u{2581}', " ").into_bytes());
            } else {
                specials_by_text.insert(s.to_string(), id as u32);
                pieces.push(s.as_bytes().to_vec());
            }
        }
        let mut merges = HashMap::new();
        if let Some(arr) = g.get("tokenizer.ggml.merges").and_then(|v| v.as_arr()) {
            for (rank, m) in arr.iter().enumerate() {
                let Some(s) = m.as_str() else { continue };
                let Some((a, b)) = s.split_once(' ') else { continue };
                let mut key = a.as_bytes().to_vec();
                key.push(0xFF);
                key.extend_from_slice(b.as_bytes());
                merges.entry(key).or_insert(rank as u32);
            }
        }
        let eos = g.u64("tokenizer.ggml.eos_token_id").ok_or("eos token id missing")? as u32;
        let bos = g.u64("tokenizer.ggml.bos_token_id").map(|v| v as u32);
        Ok(Tokenizer { style: ChatStyle::Gemma, lfm_tools: false, pre: PRE_QWEN, bos, pieces, ranks, specials_by_text, eos, cache: Mutex::new(HashMap::new()), merges: Some(merges), byte_ids })
    }

    fn encode_spm_chunk(&self, chunk: &str, out: &mut Vec<u32>) {
        if let Some(&id) = self.ranks.get(chunk.as_bytes()) {
            out.push(id);
            return;
        }
        if let Some(ids) = self.cache.lock().ok().and_then(|c| c.get(chunk.as_bytes()).cloned()) {
            out.extend(ids);
            return;
        }
        let merges = self.merges.as_ref().unwrap();
        let mut syms: Vec<Vec<u8>> = chunk.chars().map(|ch| ch.to_string().into_bytes()).collect();
        let mut key = Vec::new();
        loop {
            let mut best: Option<(u32, usize)> = None;
            for i in 0..syms.len().saturating_sub(1) {
                key.clear();
                key.extend_from_slice(&syms[i]);
                key.push(0xFF);
                key.extend_from_slice(&syms[i + 1]);
                if let Some(&r) = merges.get(&key) {
                    if best.map(|(br, _)| r < br).unwrap_or(true) {
                        best = Some((r, i));
                    }
                }
            }
            let Some((_, i)) = best else { break };
            let right = syms.remove(i + 1);
            syms[i].extend_from_slice(&right);
        }
        let mut ids = Vec::with_capacity(syms.len());
        for s in &syms {
            match self.ranks.get(s) {
                Some(&id) => ids.push(id),
                None => ids.extend(s.iter().map(|b| self.byte_ids[*b as usize]).filter(|id| *id != u32::MAX)),
            }
        }
        if let Ok(mut c) = self.cache.lock() {
            if c.len() > 50_000 {
                c.clear();
            }
            c.insert(chunk.as_bytes().to_vec(), ids.clone());
        }
        out.extend(ids);
    }

    pub fn from_gguf(g: &Gguf) -> Result<Tokenizer, String> {
        if g.str("tokenizer.ggml.model") == Some("gemma4") {
            return Self::from_gguf_spm_bpe(g);
        }
        if g.str("tokenizer.ggml.model") != Some("gpt2") {
            return Err(format!("unsupported tokenizer model {:?}", g.str("tokenizer.ggml.model")));
        }
        let pre = match g.str("tokenizer.ggml.pre").unwrap_or("") {
            "qwen4" | "qwen35" | "qwen2" => PRE_QWEN,
            "lfm2" | "llama-bpe" | "llama3" | "smaug-bpe" | "glm4" => PRE_LLAMA3,
            "gpt-4o" | "o200k" => PRE_O200K,
            other => return Err(format!("unsupported pre-tokenizer '{other}'")),
        };
        let tokens = g.get("tokenizer.ggml.tokens").and_then(|v| v.as_arr()).ok_or("vocabulary missing")?;
        let types = g.get("tokenizer.ggml.token_type").and_then(|v| v.as_arr());
        let map = byte_chars();
        let mut inv: HashMap<char, u8> = HashMap::with_capacity(256);
        for (b, c) in map.iter().enumerate() {
            inv.insert(*c, b as u8);
        }

        let mut pieces = Vec::with_capacity(tokens.len());
        let mut ranks = HashMap::with_capacity(tokens.len());
        let mut specials_by_text = HashMap::new();
        for (id, t) in tokens.iter().enumerate() {
            let s = t.as_str().ok_or("non-string token")?;
            let ty = types.and_then(|a| a.get(id)).and_then(|v| v.as_i64()).unwrap_or(TYPE_NORMAL);
            if ty == TYPE_NORMAL || ty == TYPE_BYTE {
                let mut bytes = Vec::with_capacity(s.len());
                for c in s.chars() {
                    match inv.get(&c) {
                        Some(&b) => bytes.push(b),
                        None => {
                            let mut buf = [0u8; 4];
                            bytes.extend_from_slice(c.encode_utf8(&mut buf).as_bytes());
                        }
                    }
                }
                ranks.entry(bytes.clone()).or_insert(id as u32);
                pieces.push(bytes);
            } else {
                specials_by_text.insert(s.to_string(), id as u32);
                pieces.push(s.as_bytes().to_vec());
            }
        }
        let eos = g.u64("tokenizer.ggml.eos_token_id").ok_or("eos token id missing")? as u32;
        let tpl = g.str("tokenizer.chat_template").unwrap_or("");
        let style = if tpl.contains("<|channel|>") { ChatStyle::Harmony } else if tpl.contains("[gMASK]") { ChatStyle::Glm } else if tpl.contains("Reasoning effort") || tpl.is_empty() { ChatStyle::Qwen4 } else if tpl.contains("enable_thinking") { ChatStyle::QwenHybrid } else if tpl.contains("<think>") && !tpl.contains("reasoning_content") { ChatStyle::ThinkPlain } else { ChatStyle::QwenPlain };
        let head: String = tpl.chars().take(400).collect();
        let bos = if head.contains("bos_token") { g.u64("tokenizer.ggml.bos_token_id").map(|v| v as u32) } else { None };
        let lfm_tools = tpl.contains("<|tool_call_start|>") && specials_by_text.contains_key("<|tool_call_start|>") && specials_by_text.contains_key("<|tool_call_end|>");
        Ok(Tokenizer { style, lfm_tools, pre, bos, pieces, ranks, specials_by_text, eos, cache: Mutex::new(HashMap::new()), merges: None, byte_ids: Vec::new() })
    }

    pub fn vocab_size(&self) -> usize {
        self.pieces.len()
    }

    pub fn special(&self, text: &str) -> Option<u32> {
        self.specials_by_text.get(text).copied()
    }

    pub fn encode(&self, text: &str) -> Vec<u32> {
        let mut out = Vec::with_capacity(text.len() / 3 + 1);
        if self.merges.is_some() {
            let norm = text.replace(' ', "\u{2581}");
            let mut start = 0;
            let b = norm.as_bytes();
            while start < b.len() {
                let nl = b[start] == b'\n';
                let mut end = start;
                while end < b.len() && (b[end] == b'\n') == nl {
                    end += 1;
                }
                self.encode_spm_chunk(&norm[start..end], &mut out);
                start = end;
            }
            return out;
        }
        for chunk in pretokenize_with(text, self.pre) {
            self.encode_chunk(chunk.as_bytes(), &mut out);
        }
        out
    }

    fn encode_chunk(&self, b: &[u8], out: &mut Vec<u32>) {
        if let Some(&id) = self.ranks.get(b) {
            out.push(id);
            return;
        }
        if let Some(ids) = self.cache.lock().ok().and_then(|c| c.get(b).cloned()) {
            out.extend(ids);
            return;
        }
        let mut ids = Vec::new();
        // Time grows with the square of the piece, and only text with no break at all is this long.
        let mut rest = b;
        while !rest.is_empty() {
            let mut n = rest.len().min(512);
            // Do not cut a character in half.
            while n < rest.len() && n > 1 && rest[n] & 0xC0 == 0x80 {
                n -= 1;
            }
            self.bpe(&rest[..n], &mut ids);
            rest = &rest[n..];
        }
        if let Ok(mut c) = self.cache.lock() {
            if c.len() > 50_000 {
                c.clear();
            }
            c.insert(b.to_vec(), ids.clone());
        }
        out.extend(ids);
    }

    fn bpe(&self, b: &[u8], out: &mut Vec<u32>) {
        let mut bounds: Vec<usize> = (0..=b.len()).collect();
        loop {
            let mut best: Option<(u32, usize)> = None;
            for i in 0..bounds.len().saturating_sub(2) {
                if let Some(&r) = self.ranks.get(&b[bounds[i]..bounds[i + 2]]) {
                    if best.map(|(br, _)| r < br).unwrap_or(true) {
                        best = Some((r, i));
                    }
                }
            }
            match best {
                Some((_, i)) => {
                    bounds.remove(i + 1);
                }
                None => break,
            }
        }
        for w in bounds.windows(2) {
            match self.ranks.get(&b[w[0]..w[1]]) {
                Some(&id) => out.push(id),
                None => {
                    for &byte in &b[w[0]..w[1]] {
                        if let Some(&id) = self.ranks.get(&[byte][..]) {
                            out.push(id);
                        }
                    }
                }
            }
        }
    }

    pub fn piece(&self, id: u32) -> &[u8] {
        self.pieces.get(id as usize).map(|v| v.as_slice()).unwrap_or(&[])
    }

    pub fn decode(&self, ids: &[u32]) -> String {
        let bytes: Vec<u8> = ids.iter().flat_map(|&id| self.piece(id).iter().copied()).collect();
        String::from_utf8_lossy(&bytes).into_owned()
    }
}

#[derive(Default)]
pub struct StreamDecoder {
    pending: Vec<u8>,
}

impl StreamDecoder {
    pub fn push(&mut self, tok: &Tokenizer, id: u32) -> String {
        self.pending.extend_from_slice(tok.piece(id));
        match std::str::from_utf8(&self.pending) {
            Ok(s) => {
                let s = s.to_string();
                self.pending.clear();
                s
            }
            Err(e) => {
                let valid = e.valid_up_to();
                if e.error_len().is_none() && self.pending.len() - valid < 4 {
                    let s = String::from_utf8_lossy(&self.pending[..valid]).into_owned();
                    self.pending.drain(..valid);
                    s
                } else {
                    let s = String::from_utf8_lossy(&self.pending).into_owned();
                    self.pending.clear();
                    s
                }
            }
        }
    }
}

fn is_l(c: char) -> bool {
    if c.is_ascii() {
        return c.is_ascii_alphabetic();
    }
    (1..=5).contains(&unicode_category(c))
}
fn is_m(c: char) -> bool {
    !c.is_ascii() && (6..=8).contains(&unicode_category(c))
}
fn is_n(c: char) -> bool {
    if c.is_ascii() {
        return c.is_ascii_digit();
    }
    (9..=11).contains(&unicode_category(c))
}
fn is_s(c: char) -> bool {
    c.is_whitespace()
}
fn is_nl(c: char) -> bool {
    c == '\r' || c == '\n'
}
pub fn pretokenize_with(text: &str, pre: Pre) -> Vec<&str> {
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    let n = chars.len();
    let at = |i: usize| chars[i].1;
    let byte_at = |i: usize| if i < n { chars[i].0 } else { text.len() };
    let mut out = Vec::new();
    let mut i = 0;
    while i < n {
        let end = match_at(&chars, i, &at, pre);
        let end = if end <= i { i + 1 } else { end };
        out.push(&text[byte_at(i)..byte_at(end)]);
        i = end;
    }
    out
}

fn cat_upper(c: char) -> bool {
    if c.is_ascii() {
        return c.is_ascii_uppercase();
    }
    matches!(unicode_category(c), 1 | 3 | 4 | 5 | 6 | 7 | 8)
}

fn cat_lower(c: char) -> bool {
    if c.is_ascii() {
        return c.is_ascii_lowercase();
    }
    matches!(unicode_category(c), 2 | 4 | 5 | 6 | 7 | 8)
}

fn contraction(at: &dyn Fn(usize) -> char, j: usize, n: usize) -> usize {
    if j >= n || at(j) != '\'' {
        return j;
    }
    let lower = |k: usize| if j + k < n { at(j + k).to_ascii_lowercase() } else { '\0' };
    let (a, b) = (lower(1), lower(2));
    if (a == 'r' && b == 'e') || (a == 'v' && b == 'e') || (a == 'l' && b == 'l') {
        return j + 3;
    }
    if matches!(a, 's' | 't' | 'm' | 'd') {
        return j + 2;
    }
    j
}

fn match_o200k(i: usize, n: usize, at: &dyn Fn(usize) -> char) -> usize {
    let c = at(i);
    let word = |j0: usize| -> Option<usize> {
        let mut u_end = j0;
        while u_end < n && cat_upper(at(u_end)) {
            u_end += 1;
        }
        let mut k = u_end;
        loop {
            let mut w = k;
            while w < n && cat_lower(at(w)) {
                w += 1;
            }
            if w > k {
                return Some(contraction(at, w, n));
            }
            if k == j0 {
                break;
            }
            k -= 1;
        }
        if u_end > j0 {
            let mut w = u_end;
            while w < n && cat_lower(at(w)) {
                w += 1;
            }
            return Some(contraction(at, w, n));
        }
        None
    };
    if !is_nl(c) && !is_l(c) && !is_n(c) && i + 1 < n {
        if let Some(e) = word(i + 1) {
            return e;
        }
    }
    if let Some(e) = word(i) {
        return e;
    }
    if is_n(c) {
        let mut j = i + 1;
        while j < n && j - i < 3 && is_n(at(j)) {
            j += 1;
        }
        return j;
    }
    {
        let punct = |c: char| !is_s(c) && !is_l(c) && !is_n(c);
        let mut j = i;
        if c == ' ' && i + 1 < n && punct(at(i + 1)) {
            j = i + 1;
        }
        if punct(at(j)) {
            while j < n && punct(at(j)) {
                j += 1;
            }
            while j < n && (is_nl(at(j)) || at(j) == '/') {
                j += 1;
            }
            return j;
        }
    }
    let mut run_end = i;
    while run_end < n && is_s(at(run_end)) {
        run_end += 1;
    }
    if run_end == i {
        return i + 1;
    }
    if let Some(last_nl) = (i..run_end).rev().find(|&k| is_nl(at(k))) {
        return last_nl + 1;
    }
    if run_end == n || run_end - i < 2 {
        return run_end;
    }
    run_end - 1
}

fn match_at(chars: &[(usize, char)], i: usize, at: &dyn Fn(usize) -> char, pre: Pre) -> usize {
    let n = chars.len();
    let c = at(i);
    if pre.o200k {
        return match_o200k(i, n, at);
    }
    let is_lm = |c: char| is_l(c) || (pre.marks && is_m(c));
    let is_punct_class = |c: char| !is_s(c) && !is_l(c) && !(pre.marks && is_m(c)) && !is_n(c);

    if c == '\'' && i + 1 < n {
        let lower = |k: usize| if i + k < n { at(i + k).to_ascii_lowercase() } else { '\0' };
        let (a, b) = (lower(1), lower(2));
        for (s, len) in [("s", 1), ("t", 1), ("re", 2), ("ve", 2), ("m", 1), ("ll", 2), ("d", 1)] {
            let mut it = s.chars();
            let first = it.next().unwrap();
            if a == first && (len == 1 || Some(b) == it.next()) {
                return i + 1 + len;
            }
        }
    }

    {
        let mut j = i;
        if !is_nl(c) && !is_l(c) && !is_n(c) && i + 1 < n && is_lm(at(i + 1)) {
            j = i + 1;
        }
        if is_lm(at(j)) {
            while j < n && is_lm(at(j)) {
                j += 1;
            }
            return j;
        }
    }

    if is_n(c) {
        let mut j = i + 1;
        while j < n && j - i < pre.digits && is_n(at(j)) {
            j += 1;
        }
        return j;
    }

    {
        let mut j = i;
        if c == ' ' && i + 1 < n && is_punct_class(at(i + 1)) {
            j = i + 1;
        }
        if is_punct_class(at(j)) {
            while j < n && is_punct_class(at(j)) {
                j += 1;
            }
            while j < n && is_nl(at(j)) {
                j += 1;
            }
            return j;
        }
    }

    if is_s(c) {
        let mut run_end = i;
        while run_end < n && is_s(at(run_end)) {
            run_end += 1;
        }
        if let Some(last_nl) = (i..run_end).rev().find(|&k| is_nl(at(k))) {
            return last_nl + 1;
        }
        if run_end == n {
            return run_end;
        }
        if run_end - i >= 2 {
            return run_end - 1;
        }
        return run_end;
    }
    i + 1
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Effort {
    XHigh,
    High,
    Low,
    Off,
}

impl Effort {
    pub fn parse(s: &str) -> Option<Effort> {
        Some(match s {
            "xhigh" => Effort::XHigh,
            "high" => Effort::High,
            "low" => Effort::Low,
            "off" => Effort::Off,
            _ => return None,
        })
    }
    pub fn as_str(self) -> &'static str {
        match self {
            Effort::XHigh => "xhigh",
            Effort::High => "high",
            Effort::Low => "low",
            Effort::Off => "off",
        }
    }
}

#[derive(Clone, Default)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
    pub reasoning: String,
    pub tool_calls: Vec<ToolCall>,
}

#[derive(Clone, Debug)]
pub struct ToolCall {
    pub name: String,
    pub args: Vec<(String, String)>,
}

impl ChatMessage {
    pub fn new(role: &str, content: impl Into<String>) -> ChatMessage {
        ChatMessage { role: role.to_string(), content: content.into(), ..Default::default() }
    }
}

pub fn chat_prompt(tok: &Tokenizer, messages: &[ChatMessage], effort: Effort) -> Result<Vec<u32>, String> {
    chat_prompt_with(tok, messages, effort, None)
}

pub fn chat_prompt_with(tok: &Tokenizer, messages: &[ChatMessage], effort: Effort, tools: Option<&str>) -> Result<Vec<u32>, String> {
    chat_prompt_full(tok, messages, effort, tools, true)
}

pub fn supports_tools(tok: &Tokenizer) -> bool {
    if tok.lfm_tools {
        return true;
    }
    !matches!(tok.style, ChatStyle::Harmony | ChatStyle::Glm | ChatStyle::Gemma) && tok.special("<tool_call>").is_some() && tok.special("</tool_call>").is_some()
}

fn gemma_prompt(tok: &Tokenizer, messages: &[ChatMessage], effort: Effort, add_gen: bool) -> Result<Vec<u32>, String> {
    let sp = |t: &str| tok.special(t).ok_or(format!("vocabulary has no {t}"));
    let (start, end) = (sp("<|turn>")?, sp("<turn|>")?);
    let mut ids: Vec<u32> = tok.bos.into_iter().collect();
    let think = effort != Effort::Off;
    let sys: Vec<&str> = messages.iter().filter(|m| m.role == "system" || m.role == "developer").map(|m| m.content.trim()).filter(|s| !s.is_empty()).collect();
    if think || !sys.is_empty() {
        ids.push(start);
        ids.extend(tok.encode("system\n"));
        if think {
            ids.push(sp("<|think|>")?);
            ids.extend(tok.encode("\n"));
        }
        ids.extend(tok.encode(&sys.join("\n\n")));
        ids.push(end);
        ids.extend(tok.encode("\n"));
    }
    for m in messages {
        let role = match m.role.as_str() {
            "user" => "user",
            "assistant" => "model",
            _ => continue,
        };
        ids.push(start);
        ids.extend(tok.encode(&format!("{role}\n")));
        ids.extend(tok.encode(m.content.trim()));
        ids.push(end);
        ids.extend(tok.encode("\n"));
    }
    if add_gen {
        ids.push(start);
        ids.extend(tok.encode("model\n"));
        if !think {
            ids.push(sp("<|channel>")?);
            ids.extend(tok.encode("thought\n"));
            ids.push(sp("<channel|>")?);
        }
    }
    Ok(ids)
}

fn glm_prompt(tok: &Tokenizer, messages: &[ChatMessage], effort: Effort, add_gen: bool) -> Result<Vec<u32>, String> {
    let sp = |t: &str| tok.special(t).ok_or(format!("vocabulary has no {t}"));
    let (sys, user, asst, think, think_end) = (sp("<|system|>")?, sp("<|user|>")?, sp("<|assistant|>")?, sp("<think>")?, sp("</think>")?);
    let mut ids = vec![sp("[gMASK]")?, sp("<sop>")?];
    for m in messages {
        match m.role.as_str() {
            "system" | "developer" => {
                ids.push(sys);
                ids.extend(tok.encode(&m.content));
            }
            "user" => {
                ids.push(user);
                ids.extend(tok.encode(&m.content));
            }
            "assistant" => {
                ids.push(asst);
                ids.push(think_end);
                ids.extend(tok.encode(m.content.trim()));
            }
            _ => {}
        }
    }
    if add_gen {
        ids.push(asst);
        ids.push(if effort == Effort::Off { think_end } else { think });
    }
    Ok(ids)
}

fn harmony_prompt(tok: &Tokenizer, messages: &[ChatMessage], effort: Effort, add_gen: bool) -> Result<Vec<u32>, String> {
    let sp = |t: &str| tok.special(t).ok_or(format!("vocabulary has no {t}"));
    let (start, msg, end, chan) = (sp("<|start|>")?, sp("<|message|>")?, sp("<|end|>")?, sp("<|channel|>")?);
    let level = match effort {
        Effort::Off | Effort::Low => "low",
        Effort::High => "medium",
        Effort::XHigh => "high",
    };
    let mut ids = vec![start];
    ids.extend(tok.encode("system"));
    ids.push(msg);
    ids.extend(tok.encode(&format!("You are a helpful assistant.\nKnowledge cutoff: 2024-06\n\nReasoning: {level}\n\n# Valid channels: analysis, commentary, final. Channel must be included for every message.")));
    ids.push(end);
    let sys: Vec<&str> = messages.iter().filter(|m| m.role == "system" || m.role == "developer").map(|m| m.content.trim()).filter(|s| !s.is_empty()).collect();
    if !sys.is_empty() {
        ids.push(start);
        ids.extend(tok.encode("developer"));
        ids.push(msg);
        ids.extend(tok.encode(&format!("# Instructions\n\n{}", sys.join("\n\n"))));
        ids.push(end);
    }
    for m in messages {
        match m.role.as_str() {
            "user" => {
                ids.push(start);
                ids.extend(tok.encode("user"));
                ids.push(msg);
                ids.extend(tok.encode(&m.content));
                ids.push(end);
            }
            "assistant" if !m.content.trim().is_empty() => {
                ids.push(start);
                ids.extend(tok.encode("assistant"));
                ids.push(chan);
                ids.extend(tok.encode("final"));
                ids.push(msg);
                ids.extend(tok.encode(m.content.trim()));
                ids.push(end);
            }
            _ => {}
        }
    }
    if add_gen {
        ids.push(start);
        ids.extend(tok.encode("assistant"));
    }
    Ok(ids)
}

fn py_str(v: &str) -> String {
    let mut s = String::with_capacity(v.len() + 2);
    s.push('\'');
    for c in v.chars() {
        match c {
            '\\' => s.push_str("\\\\"),
            '\'' => s.push_str("\\'"),
            '\n' => s.push_str("\\n"),
            '\r' => s.push_str("\\r"),
            '\t' => s.push_str("\\t"),
            c => s.push(c),
        }
    }
    s.push('\'');
    s
}

fn lfm_tool_list(tools: &str) -> String {
    let items: Vec<&str> = tools
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(|l| l.strip_prefix("{\"type\": \"function\", \"function\": ").and_then(|r| r.strip_suffix('}')).unwrap_or(l))
        .collect();
    format!("List of tools: [{}]", items.join(", "))
}

pub fn lfm_call_text(calls: &[ToolCall]) -> String {
    let parts: Vec<String> = calls.iter().map(|c| format!("{}({})", c.name, c.args.iter().map(|(k, v)| format!("{k}={}", py_str(v))).collect::<Vec<_>>().join(", "))).collect();
    format!("[{}]", parts.join(", "))
}

fn lfm_prompt(tok: &Tokenizer, messages: &[ChatMessage], effort: Effort, tools: Option<&str>, add_gen: bool) -> Result<Vec<u32>, String> {
    let sp = |t: &str| tok.special(t).ok_or(format!("vocabulary has no {t}"));
    let (start, end) = (sp("<|im_start|>")?, sp("<|im_end|>")?);
    let think = (tok.special("<think>"), tok.special("</think>"));
    let mut ids: Vec<u32> = tok.bos.into_iter().collect();
    let mut skip = None;
    if let Some(t) = tools {
        let list = lfm_tool_list(t);
        let head = match messages.iter().position(|m| m.role == "system" || m.role == "developer") {
            Some(i) => {
                skip = Some(i);
                let s = messages[i].content.trim();
                if s.is_empty() { list } else { format!("{s}\n{list}") }
            }
            None => list,
        };
        ids.push(start);
        ids.extend(tok.encode(&format!("system\n{head}")));
        ids.push(end);
        ids.extend(tok.encode("\n"));
    }
    let last_user = messages.iter().rposition(|m| m.role == "user");
    for (i, m) in messages.iter().enumerate() {
        if Some(i) == skip {
            continue;
        }
        let role = if m.role == "developer" { "system" } else { m.role.as_str() };
        match role {
            "system" | "user" | "tool" => {
                ids.push(start);
                ids.extend(tok.encode(&format!("{role}\n{}", m.content)));
                ids.push(end);
                ids.extend(tok.encode("\n"));
            }
            "assistant" => {
                ids.push(start);
                ids.extend(tok.encode("assistant\n"));
                if let (Some(a), Some(b)) = think {
                    if last_user.map(|u| i > u).unwrap_or(true) && !m.reasoning.trim().is_empty() {
                        ids.push(a);
                        ids.extend(tok.encode(m.reasoning.trim()));
                        ids.push(b);
                    }
                }
                ids.extend(tok.encode(m.content.trim()));
                if !m.tool_calls.is_empty() {
                    ids.push(sp("<|tool_call_start|>")?);
                    ids.extend(tok.encode(&lfm_call_text(&m.tool_calls)));
                    ids.push(sp("<|tool_call_end|>")?);
                }
                ids.push(end);
                ids.extend(tok.encode("\n"));
            }
            other => return Err(format!("unsupported role '{other}'")),
        }
    }
    let _ = effort;
    if add_gen {
        ids.push(start);
        ids.extend(tok.encode("assistant\n"));
    }
    Ok(ids)
}

pub fn chat_prompt_full(tok: &Tokenizer, messages: &[ChatMessage], effort: Effort, tools: Option<&str>, add_gen: bool) -> Result<Vec<u32>, String> {
    if tok.lfm_tools {
        return lfm_prompt(tok, messages, effort, tools, add_gen);
    }
    if tok.style == ChatStyle::Harmony {
        return harmony_prompt(tok, messages, effort, add_gen);
    }
    if tok.style == ChatStyle::Glm {
        return glm_prompt(tok, messages, effort, add_gen);
    }
    if tok.style == ChatStyle::Gemma {
        return gemma_prompt(tok, messages, effort, add_gen);
    }
    let tools = tools.filter(|_| supports_tools(tok));
    let sp = |t: &str| tok.special(t).ok_or(format!("vocabulary has no {t}"));
    let (start, end, think, think_end) = (sp("<|im_start|>")?, sp("<|im_end|>")?, sp("<think>")?, sp("</think>")?);
    let style = tok.style;
    let mut ids: Vec<u32> = tok.bos.into_iter().collect();
    let sys_msgs: Vec<&ChatMessage> = messages.iter().filter(|m| m.role == "system" || m.role == "developer").collect();
    if style == ChatStyle::Qwen4 || tools.is_some() {
        ids.push(start);
        if style == ChatStyle::Qwen4 {
            ids.extend(tok.encode(&format!("system\nReasoning effort is set to {}.", effort.as_str())));
        } else {
            ids.extend(tok.encode("system\n"));
            if let Some(first) = sys_msgs.first() {
                ids.extend(tok.encode(first.content.trim()));
            }
        }
    }
    if let Some(t) = tools {
        let (tc, tce) = (sp("<tool_call>")?, sp("</tool_call>")?);
        ids.extend(tok.encode("\n\n# Tools\n\nYou may call one or more functions to assist with the user query.\n\nYou are provided with function signatures within <tools></tools> XML tags:\n<tools>\n"));
        ids.extend(tok.encode(t));
        ids.extend(tok.encode("</tools>\n\nIf you choose to call a function, use exactly this format:\n"));
        ids.push(tc);
        ids.extend(tok.encode("\n<function={function-name}>\n<parameter={parameter-name}>\n{parameter-value}\n</parameter>\n</function>\n"));
        ids.push(tce);
    }
    if style == ChatStyle::Qwen4 || tools.is_some() {
        ids.push(end);
        ids.extend(tok.encode("\n"));
    }
    let skip_first_sys = style != ChatStyle::Qwen4 && tools.is_some() && !sys_msgs.is_empty();
    let mut sys_seen = false;
    for m in messages {
        let role = if m.role == "developer" { "system" } else { m.role.as_str() };
        if role == "system" && skip_first_sys && !sys_seen {
            sys_seen = true;
            continue;
        }
        match role {
            "system" | "user" => {
                ids.push(start);
                ids.extend(tok.encode(&format!("{role}\n{}", m.content)));
                ids.push(end);
                ids.extend(tok.encode("\n"));
            }
            "assistant" => {
                ids.push(start);
                ids.extend(tok.encode("assistant\n"));
                if style == ChatStyle::Qwen4 {
                    ids.push(think);
                    ids.extend(tok.encode(m.reasoning.trim()));
                    ids.push(think_end);
                }
                ids.extend(tok.encode(m.content.trim()));
                for call in &m.tool_calls {
                    ids.push(sp("<tool_call>")?);
                    let mut s = format!("\n<function={}>\n", call.name);
                    for (k, v) in &call.args {
                        s.push_str(&format!("<parameter={k}>\n{v}\n</parameter>\n"));
                    }
                    s.push_str("</function>\n");
                    ids.extend(tok.encode(&s));
                    ids.push(sp("</tool_call>")?);
                }
                ids.push(end);
                ids.extend(tok.encode("\n"));
            }
            "tool" => {
                ids.push(start);
                ids.extend(tok.encode(&format!("tool\n{}\n", m.content)));
                ids.push(end);
                ids.extend(tok.encode("\n"));
            }
            other => return Err(format!("unsupported role '{other}'")),
        }
    }
    if !add_gen {
        return Ok(ids);
    }
    ids.push(start);
    ids.extend(tok.encode("assistant\n"));
    match style {
        ChatStyle::Qwen4 => {
            ids.push(think);
            if effort == Effort::Off {
                ids.push(think_end);
            }
        }
        ChatStyle::QwenHybrid => {
            ids.push(think);
            if effort == Effort::Off {
                ids.extend(tok.encode("\n\n"));
                ids.push(think_end);
                ids.extend(tok.encode("\n\n"));
            } else {
                ids.extend(tok.encode("\n"));
            }
        }
        ChatStyle::QwenPlain | ChatStyle::Harmony | ChatStyle::Glm | ChatStyle::Gemma => {}
        ChatStyle::ThinkPlain => {
            if effort == Effort::Off {
                ids.push(think);
                ids.push(think_end);
            }
        }
    }
    Ok(ids)
}