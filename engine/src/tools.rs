use crate::ipc;
use crate::json::Json;
use crate::tokenizer::ToolCall;
use std::collections::HashMap;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

pub struct AgentCfg {
    pub workspace: PathBuf,
    pub allow: Vec<String>,
    pub bypass: bool,
    pub web_max: usize,
    pub web_secs: u64,
}

impl AgentCfg {
    pub fn new(workspace: PathBuf) -> AgentCfg {
        AgentCfg { workspace, allow: Vec::new(), bypass: false, web_max: 8, web_secs: 240 }
    }
}

pub struct ToolOut {
    pub ok: bool,
    pub model: String,
    pub title: String,
    pub detail: String,
    pub path: Option<String>,
    pub added: usize,
    pub removed: usize,
}

impl ToolOut {
    fn ok(title: String, model: String, detail: String) -> ToolOut {
        ToolOut { ok: true, model, title, detail, path: None, added: 0, removed: 0 }
    }
    pub fn err(title: impl Into<String>, msg: impl Into<String>) -> ToolOut {
        let m = msg.into();
        ToolOut { ok: false, model: format!("Error: {m}"), title: title.into(), detail: m, path: None, added: 0, removed: 0 }
    }
    pub fn denied(name: &str) -> ToolOut {
        ToolOut { ok: false, model: "The user declined this action. Do not try it again; ask the user what to do instead or continue another way.".into(), title: format!("{name} was declined"), detail: String::new(), path: None, added: 0, removed: 0 }
    }
}

const MODEL_MAX: usize = 8_000;
const UI_MAX: usize = 40_000;

fn clip(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    let mut head = max * 2 / 3;
    while !s.is_char_boundary(head) {
        head -= 1;
    }
    let mut tail = s.len() - (max - head);
    while !s.is_char_boundary(tail) {
        tail += 1;
    }
    format!("{}\n… [{} characters cut] …\n{}", &s[..head], tail - head, &s[tail..])
}

fn tool(name: &str, desc: &str, props: &[(&str, &str, &str)], required: &[&str]) -> String {
    let p: Vec<String> = props
        .iter()
        .map(|(k, t, d)| if d.is_empty() { format!("\"{k}\": {{\"type\": \"{t}\"}}") } else { format!("\"{k}\": {{\"type\": \"{t}\", \"description\": {}}}", Json::from(*d)) })
        .collect();
    let r: Vec<String> = required.iter().map(|k| format!("\"{k}\"")).collect();
    format!("{{\"type\": \"function\", \"function\": {{\"name\": \"{name}\", \"description\": {}, \"parameters\": {{\"type\": \"object\", \"properties\": {{{}}}, \"required\": [{}]}}}}}}\n", Json::from(desc), p.join(", "), r.join(", "))
}

pub fn schema() -> String {
    let mut s = String::new();
    s += &tool("read", "Read a file (any text or code, csv, docx, xlsx, pptx, pdf) or list a folder.", &[("path", "string", ""), ("offset", "integer", "first line"), ("limit", "integer", "")], &["path"]);
    s += &tool("write", "Create or overwrite a file. For .docx write markdown, for .xlsx write CSV.", &[("path", "string", ""), ("content", "string", "")], &["path", "content"]);
    s += &tool("edit", "Replace exact text in a file. old must be unique unless all is true.", &[("path", "string", ""), ("old", "string", ""), ("new", "string", ""), ("all", "boolean", "")], &["path", "old", "new"]);
    s += &tool("find", "Find files by name glob and/or text inside files.", &[("name", "string", "glob like *.py"), ("text", "string", ""), ("path", "string", "")], &[]);
    s += &tool("shell", "Run a shell command. background=true for long jobs; pass task to check one.", &[("command", "string", ""), ("dir", "string", ""), ("background", "boolean", ""), ("task", "string", "")], &[]);
    s += &tool("browser", "Web browser. action: search(query), open(url), newtab(url), read, find(text), click(ref), rightclick(ref), hover(ref), type(ref,text), select(ref,text), key(text), copy(ref), scroll(text=up/down), back, download(url or ref), upload(ref,path), tabs, tab(index), close(index). read lists elements with refs.", &[("action", "string", ""), ("query", "string", ""), ("url", "string", ""), ("ref", "integer", ""), ("text", "string", ""), ("path", "string", ""), ("index", "integer", "")], &["action"]);
    s += &tool("ask", "Ask the user and wait for the answer.", &[("question", "string", "")], &["question"]);
    s
}

pub const STATIC_PROMPT: &str = "You are LocalMaxxer, a helpful assistant running on the user's PC. Answer directly when no tool is needed. Use tools for files, commands and the web. Read files before editing. Edits, commands and typing into web pages need the user's approval; never repeat a declined action. Use ask for logins or decisions. Keep thinking short and act early. For facts, rules, prices or news that may have changed, search instead of reasoning from memory: search once, open the one to three best results, then answer and name your sources; stop as soon as you can answer. If a cookie or terms pop-up blocks a page, click its accept button. Be brief.";

pub fn system_prompt(cfg: &AgentCfg) -> String {
    let os = if cfg!(windows) { "Windows, shell is PowerShell".to_string() } else if cfg!(target_os = "macos") { format!("macOS, shell is {}", shell_name()) } else { format!("Linux, shell is {}", shell_name()) };
    format!("Working folder: {}. System: {os}. Today: {}. Web lookups allowed: {}.", cfg.workspace.display(), today(), cfg.web_max)
}

fn alias(c: &ToolCall, cfg: &AgentCfg) -> ToolCall {
    let a = |k: &str| arg(c, k).map(str::to_string);
    let mk = |name: &str, kv: Vec<(&str, Option<String>)>| ToolCall { name: name.to_string(), args: kv.into_iter().filter_map(|(k, v)| v.map(|v| (k.to_string(), v))).collect() };
    match c.name.as_str() {
        "read" => {
            let p = resolve(cfg, arg(c, "path").unwrap_or("."));
            if p.is_dir() { mk("list_directory", vec![("path", a("path"))]) } else { mk("read_file", vec![("path", a("path")), ("offset", a("offset")), ("limit", a("limit"))]) }
        }
        "write" => mk("write_file", vec![("path", a("path")), ("content", a("content"))]),
        "edit" => mk("edit_file", vec![("path", a("path")), ("old_string", a("old")), ("new_string", a("new")), ("replace_all", a("all"))]),
        "find" => match a("text").filter(|t| !t.trim().is_empty()) {
            Some(t) => mk("grep", vec![("query", Some(t)), ("path", a("path")), ("include", a("name"))]),
            None => mk("search_files", vec![("pattern", Some(a("name").unwrap_or_else(|| "*".into()))), ("path", a("path"))]),
        },
        "shell" => match a("command").filter(|t| !t.trim().is_empty()) {
            Some(cmd) => mk("run_shell_command", vec![("command", Some(cmd)), ("directory", a("dir")), ("background", a("background")), ("timeout_seconds", a("timeout"))]),
            None => mk("background_output", vec![("task_id", a("task"))]),
        },
        _ => c.clone(),
    }
}
const TOOL_WORDS: &[&str] = &[
    "search", "google", "googling", "browse", "browsing", "website", "websites", "webpage", "web", "online", "internet", "url", "link", "links",
    "news", "latest", "today", "todays", "tonight", "yesterday", "tomorrow", "current", "currently", "recent", "recently", "price", "prices",
    "stock", "stocks", "weather", "forecast", "score", "scores", "file", "files", "folder", "folders", "directory", "desktop", "documents",
    "downloads", "rename", "delete", "install", "uninstall", "execute", "terminal", "powershell", "cmd", "shell", "script", "compile",
    "deploy", "repo", "repository", "codebase", "spreadsheet", "excel", "docx", "pdf", "csv", "research", "researching", "requirements",
    "requirement", "regulation", "regulations", "law", "laws", "legal", "legally", "visa", "visas", "citizenship", "naturalization",
    "naturalisation", "residency", "permit", "permits", "tax", "taxes", "fee", "fees", "cost", "costs", "salary", "salaries", "population",
    "statistics", "election", "elections", "version", "versions", "release", "released", "review", "reviews", "compare", "comparison", "vs",
    "versus", "sources", "cite", "official", "schedule", "flights", "hotels", "rent", "minimum", "maximum", "deadline", "eligibility", "eligible",
];

const TOOL_PHRASES: &[&str] = &[
    "look up", "find out", "right now", "this week", "this month", "this year", "last week", "who won", "release date", "how much is",
    "how much does", "what's new", "whats new", "make me a", "build me a", "create a", "make a folder", "make a file", "save it", "save this",
    "save that", "write it to", "write this to", "write to a", "on my pc", "on my computer", "my computer", "my pc", "my files", "my folder",
    "my project", "my code", "my app", "run it", "run this", "run the", "open the", "open my", "check the", "fix the bug", "edit the", "read the file",
    "read my", "in this folder", "in the folder", "working folder", "download", "how do i apply", "how to apply", "according to", "find me",
    "look into", "check online", "up to date", "up-to-date", "what are the rules", "is it legal", "do i need a",
];

const EXTS: &[&str] = &[
    "txt", "md", "py", "js", "ts", "tsx", "jsx", "json", "csv", "xlsx", "xls", "docx", "doc", "pdf", "pptx", "html", "htm", "css", "rs", "go",
    "java", "c", "cpp", "h", "cs", "sh", "ps1", "bat", "yaml", "yml", "toml", "ini", "log", "xml", "sql", "png", "jpg", "jpeg", "zip", "exe",
];

const TLDS: &[&str] = &["com", "org", "net", "io", "dev", "ai", "co", "gov", "edu", "uk", "de", "info", "app", "me", "tv", "us", "eu"];

fn strip_attached(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    loop {
        let next = ["<file ", "<image "].iter().filter_map(|t| rest.find(t).map(|i| (i, *t))).min_by_key(|x| x.0);
        let Some((i, tag)) = next else {
            out.push_str(rest);
            return out;
        };
        out.push_str(&rest[..i]);
        let after = &rest[i..];
        let close = if tag == "<file " { "</file>" } else { "</image>" };
        let self_end = after.find("/>");
        let open_end = after.find('>');
        rest = match (open_end, self_end) {
            (Some(o), Some(se)) if se + 1 == o => &after[o + 1..],
            _ => match after.find(close) {
                Some(e) => &after[e + close.len()..],
                None => "",
            },
        };
    }
}

pub fn wants_tools(messages: &[crate::tokenizer::ChatMessage]) -> bool {
    if messages.iter().any(|m| m.role == "tool" || !m.tool_calls.is_empty()) {
        return true;
    }
    let Some(last) = messages.iter().rev().find(|m| m.role == "user") else { return false };
    let text = strip_attached(&last.content).to_lowercase();
    if text.contains("http://") || text.contains("https://") || text.contains("www.") || text.contains(":\\") || text.contains("~/") || text.contains("./") {
        return true;
    }
    if TOOL_PHRASES.iter().any(|p| text.contains(p)) {
        return true;
    }
    for raw in text.split(|c: char| c.is_whitespace() || c == ',' || c == '(' || c == ')' || c == '"' || c == '\'') {
        let w = raw.trim_matches(|c: char| !c.is_alphanumeric() && c != '.' && c != '/' && c != '\\' && c != '_' && c != '-');
        if w.is_empty() {
            continue;
        }
        let bare = w.trim_matches(|c: char| !c.is_alphanumeric());
        if TOOL_WORDS.contains(&bare) {
            return true;
        }
        if let Ok(y) = bare.parse::<u32>() {
            if (2000..=2100).contains(&y) {
                return true;
            }
        }
        if let Some((stem, ext)) = w.trim_end_matches('.').rsplit_once('.') {
            if !stem.is_empty() && stem.chars().any(|c| c.is_alphabetic()) && (EXTS.contains(&ext) || TLDS.contains(&ext)) {
                return true;
            }
        }
        if w.contains('/') && w.len() > 2 && w.chars().filter(|c| *c == '/').count() >= 1 && w.chars().any(|c| c.is_alphabetic()) && !w.starts_with('/') && !w.ends_with('/') && w.split('/').all(|p| !p.is_empty()) {
            return true;
        }
    }
    false
}

pub fn today() -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) as i64;
    let days = secs.div_euclid(86_400);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}")
}

pub fn arg<'a>(c: &'a ToolCall, k: &str) -> Option<&'a str> {
    c.args.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str())
}

fn arg_num(c: &ToolCall, k: &str) -> Option<usize> {
    arg(c, k).and_then(|v| v.trim().parse::<f64>().ok()).map(|v| v.max(0.0) as usize)
}

fn arg_bool(c: &ToolCall, k: &str) -> bool {
    arg(c, k).map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "true" | "1" | "yes")).unwrap_or(false)
}

fn normalize(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

pub fn resolve(cfg: &AgentCfg, p: &str) -> PathBuf {
    let mut raw = p.trim().trim_matches('"');
    while raw.len() > 1 && raw.ends_with('.') && !raw.ends_with("..") && !raw.ends_with("/.") && !raw.ends_with("\\.") {
        raw = &raw[..raw.len() - 1];
    }
    let home = if raw == "~" || raw.starts_with("~/") || raw.starts_with("~\\") { home_dir() } else { None };
    let path = match &home {
        Some(h) => h.join(raw[1..].trim_start_matches(['/', '\\'])),
        None => PathBuf::from(raw),
    };
    normalize(&if path.is_absolute() { path } else { cfg.workspace.join(path) })
}

pub fn home_dir() -> Option<PathBuf> {
    let v = if cfg!(windows) { std::env::var_os("USERPROFILE") } else { std::env::var_os("HOME") };
    v.filter(|s| !s.is_empty()).map(PathBuf::from)
}

fn fold(s: String) -> String {
    if cfg!(any(windows, target_os = "macos")) { s.to_lowercase() } else { s }
}

fn inside(cfg: &AgentCfg, p: &Path) -> bool {
    let ws = normalize(&cfg.workspace);
    let a = fold(p.to_string_lossy().into_owned());
    let b = fold(ws.to_string_lossy().into_owned());
    a == b || a.starts_with(&(b.trim_end_matches(['\\', '/']).to_string() + std::path::MAIN_SEPARATOR_STR))
}

fn rel(cfg: &AgentCfg, p: &Path) -> String {
    p.strip_prefix(&cfg.workspace).map(|r| r.display().to_string()).unwrap_or_else(|_| p.display().to_string()).replace('\\', "/")
}

pub fn kind(name: &str) -> &'static str {
    match name {
        "read" | "find" | "list_directory" | "read_file" | "search_files" | "grep" => "read",
        "write" | "edit" | "write_file" | "edit_file" => "edit",
        "shell" | "run_shell_command" | "background_output" => "exec",
        "browser" | "web_search" | "web_fetch" => "web",
        "ask" | "ask_user" => "ask",
        _ => "other",
    }
}

pub const DOC_EXT: [&str; 6] = ["docx", "xlsx", "pptx", "pdf", "xlsm", "odt"];

pub fn is_doc(p: &str) -> bool {
    let l = p.trim().trim_matches('"').to_ascii_lowercase();
    DOC_EXT.iter().any(|e| l.ends_with(&format!(".{e}")))
}

pub fn is_delegated(c: &ToolCall) -> bool {
    match c.name.as_str() {
        "browser" | "web_search" | "web_fetch" => true,
        "read" | "write" => arg(c, "path").map(is_doc).unwrap_or(false),
        _ => false,
    }
}

pub fn needs_approval(c: &ToolCall, cfg: &AgentCfg) -> bool {
    if c.name == "browser" && arg(c, "action").map(|a| a.trim().eq_ignore_ascii_case("upload")).unwrap_or(false) {
        return true;
    }
    if cfg.bypass {
        return false;
    }
    match kind(&c.name) {
        "read" => {
            let p = arg(c, "path").map(|p| resolve(cfg, p)).unwrap_or_else(|| cfg.workspace.clone());
            !inside(cfg, &p)
        }
        "edit" => true,
        "exec" => arg(c, "command").map(|s| !s.trim().is_empty()).unwrap_or(false),
        "web" => matches!(arg(c, "action").map(|a| a.trim().to_ascii_lowercase()).as_deref(), Some("click") | Some("type") | Some("key") | Some("select") | Some("rightclick") | Some("download")),
        _ => false,
    }
}

pub fn preview(c: &ToolCall, cfg: &AgentCfg) -> String {
    if c.name == "browser" {
        let act = arg(c, "action").unwrap_or("");
        return match act {
            "type" => format!("Type into element [{}]:\n{}", arg(c, "ref").unwrap_or("?"), arg(c, "text").unwrap_or("")),
            "upload" => format!("Upload this file from your PC to the page (element [{}]):\n{}", arg(c, "ref").unwrap_or("?"), resolve(cfg, arg(c, "path").unwrap_or("")).display()),
            "download" => format!("Download {} into the working folder", arg(c, "url").or(arg(c, "ref")).unwrap_or("the file")),
            "select" => format!("Choose “{}” in dropdown [{}]", arg(c, "text").unwrap_or(""), arg(c, "ref").unwrap_or("?")),
            "click" => format!("Click element [{}] on the current page", arg(c, "ref").unwrap_or("?")),
            "key" => format!("Press {}", arg(c, "text").unwrap_or("")),
            other => format!("{other} {}", arg(c, "url").or(arg(c, "query")).unwrap_or("")),
        };
    }
    let c = &alias(c, cfg);
    match c.name.as_str() {
        "run_shell_command" => format!("{}{}", arg(c, "command").unwrap_or(""), arg(c, "directory").map(|d| format!("\n(in {d})")).unwrap_or_default()),
        "write_file" => {
            let p = resolve(cfg, arg(c, "path").unwrap_or(""));
            let new = arg(c, "content").unwrap_or("");
            let old = std::fs::read_to_string(&p).ok();
            match old {
                Some(o) => clip(&diff(&o, new), UI_MAX),
                None => clip(&new.lines().map(|l| format!("+{l}")).collect::<Vec<_>>().join("\n"), UI_MAX),
            }
        }
        "edit_file" => {
            let o = arg(c, "old_string").unwrap_or("");
            let n = arg(c, "new_string").unwrap_or("");
            clip(&diff(o, n), UI_MAX)
        }
        _ => c.args.iter().map(|(k, v)| format!("{k}: {}", clip(v, 400))).collect::<Vec<_>>().join("\n"),
    }
}

fn diff(old: &str, new: &str) -> String {
    let a: Vec<&str> = old.lines().collect();
    let b: Vec<&str> = new.lines().collect();
    let (mut s, mut e) = (0usize, 0usize);
    while s < a.len() && s < b.len() && a[s] == b[s] {
        s += 1;
    }
    while e < a.len() - s && e < b.len() - s && a[a.len() - 1 - e] == b[b.len() - 1 - e] {
        e += 1;
    }
    let mut out = Vec::new();
    let ctx = 3;
    for l in &a[s.saturating_sub(ctx)..s] {
        out.push(format!(" {l}"));
    }
    for l in &a[s..a.len() - e] {
        out.push(format!("-{l}"));
    }
    for l in &b[s..b.len() - e] {
        out.push(format!("+{l}"));
    }
    for l in &a[a.len() - e..(a.len() - e + ctx).min(a.len())] {
        out.push(format!(" {l}"));
    }
    out.join("\n")
}

fn counts(old: &str, new: &str) -> (usize, usize) {
    let a: Vec<&str> = old.lines().collect();
    let b: Vec<&str> = new.lines().collect();
    let (mut s, mut e) = (0usize, 0usize);
    while s < a.len() && s < b.len() && a[s] == b[s] {
        s += 1;
    }
    while e < a.len() - s && e < b.len() - s && a[a.len() - 1 - e] == b[b.len() - 1 - e] {
        e += 1;
    }
    (b.len() - s - e, a.len() - s - e)
}

pub fn run_local(c: &ToolCall, cfg: &AgentCfg) -> ToolOut {
    let c = &alias(c, cfg);
    let r = match c.name.as_str() {
        "list_directory" => list_dir(c, cfg),
        "read_file" => read_file(c, cfg),
        "write_file" => write_file(c, cfg),
        "edit_file" => edit_file(c, cfg),
        "search_files" => search_files(c, cfg),
        "grep" => grep(c, cfg),
        "run_shell_command" => shell(c, cfg),
        "background_output" => bg_output(c),
        other => Err(format!("there is no tool called {other}")),
    };
    match r {
        Ok(o) => o,
        Err(e) => ToolOut::err(format!("{} failed", label(&c.name)), e),
    }
}

pub fn label(name: &str) -> &'static str {
    match name {
        "read" => "Reading",
        "write" => "Writing a file",
        "edit" => "Editing a file",
        "find" => "Searching files",
        "shell" => "Running a command",
        "browser" => "Browsing",
        "ask" => "Question",
        "list_directory" => "Listing a folder",
        "read_file" => "Reading a file",
        "write_file" => "Writing a file",
        "edit_file" => "Editing a file",
        "search_files" => "Finding files",
        "grep" => "Searching files",
        "run_shell_command" => "Running a command",
        "background_output" => "Checking a background task",
        "web_search" => "Searching the web",
        "web_fetch" => "Opening a page",
        "ask_user" => "Question",
        _ => "Tool",
    }
}

fn need<'a>(c: &'a ToolCall, k: &str) -> Result<&'a str, String> {
    let public = match k { "old_string" => "old", "task_id" => "task", "pattern" => "name", "query" => "text", "directory" => "dir", other => other };
    arg(c, k).ok_or(format!("missing the {public} parameter"))
}

fn list_dir(c: &ToolCall, cfg: &AgentCfg) -> Result<ToolOut, String> {
    let p = resolve(cfg, arg(c, "path").unwrap_or("."));
    let mut items: Vec<(bool, String, u64)> = std::fs::read_dir(&p)
        .map_err(|e| format!("{}: {e}", p.display()))?
        .flatten()
        .map(|e| {
            let md = e.metadata().ok();
            (md.as_ref().map(|m| m.is_dir()).unwrap_or(false), e.file_name().to_string_lossy().into_owned(), md.map(|m| m.len()).unwrap_or(0))
        })
        .collect();
    items.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.to_lowercase().cmp(&b.1.to_lowercase())));
    let total = items.len();
    let lines: Vec<String> = items.iter().take(500).map(|(d, n, s)| if *d { format!("{n}/") } else { format!("{n}  ({})", human(*s)) }).collect();
    let mut text = lines.join("\n");
    if total > 500 {
        text += &format!("\n… and {} more", total - 500);
    }
    if total == 0 {
        text = "(empty folder)".into();
    }
    let name = rel(cfg, &p);
    let name = if name.is_empty() { "the working folder".to_string() } else { name };
    Ok(ToolOut::ok(format!("Listed {name} · {total} item{}", if total == 1 { "" } else { "s" }), format!("{}:\n{text}", p.display()), text))
}

fn human(n: u64) -> String {
    if n >= 1 << 30 {
        format!("{:.1} GB", n as f64 / (1u64 << 30) as f64)
    } else if n >= 1 << 20 {
        format!("{:.1} MB", n as f64 / (1u64 << 20) as f64)
    } else if n >= 1 << 10 {
        format!("{:.1} KB", n as f64 / 1024.0)
    } else {
        format!("{n} B")
    }
}

fn read_text(p: &Path) -> Result<String, String> {
    let bytes = std::fs::read(p).map_err(|e| format!("{}: {e}", p.display()))?;
    if bytes.len() > 20 << 20 {
        return Err("the file is larger than 20 MB".into());
    }
    if bytes.iter().take(8000).any(|b| *b == 0) {
        return Err("this looks like a binary file, not text".into());
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

fn read_file(c: &ToolCall, cfg: &AgentCfg) -> Result<ToolOut, String> {
    let p = resolve(cfg, need(c, "path")?);
    let text = read_text(&p)?;
    let lines: Vec<&str> = text.lines().collect();
    let off = arg_num(c, "offset").unwrap_or(1).max(1);
    let lim = arg_num(c, "limit").unwrap_or(400).clamp(1, 2000);
    let s = (off - 1).min(lines.len());
    let e = (s + lim).min(lines.len());
    let mut body = lines[s..e].join("\n");
    if body.len() > MODEL_MAX {
        body = clip(&body, MODEL_MAX);
    }
    let more = if e < lines.len() { format!("\n[showing lines {}-{} of {}; read more with offset={}]", s + 1, e, lines.len(), e + 1) } else { String::new() };
    let title = if s == 0 && e == lines.len() { format!("Read {} · {} lines", rel(cfg, &p), lines.len()) } else { format!("Read {} · lines {}-{} of {}", rel(cfg, &p), s + 1, e, lines.len()) };
    let mut o = ToolOut::ok(title, format!("{}{more}", body), clip(&lines[s..e].join("\n"), UI_MAX));
    o.path = Some(p.display().to_string());
    Ok(o)
}

fn write_file(c: &ToolCall, cfg: &AgentCfg) -> Result<ToolOut, String> {
    let p = resolve(cfg, need(c, "path")?);
    let content = need(c, "content")?;
    let old = std::fs::read_to_string(&p).ok();
    if let Some(dir) = p.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    std::fs::write(&p, content).map_err(|e| format!("{}: {e}", p.display()))?;
    let (added, removed) = match &old {
        Some(o) => counts(o, content),
        None => (content.lines().count(), 0),
    };
    let verb = if old.is_some() { "Rewrote" } else { "Created" };
    let mut o = ToolOut::ok(format!("{verb} {}", rel(cfg, &p)), format!("{verb} {} ({} lines).", p.display(), content.lines().count()), match &old {
        Some(o) => clip(&diff(o, content), UI_MAX),
        None => clip(&content.lines().map(|l| format!("+{l}")).collect::<Vec<_>>().join("\n"), UI_MAX),
    });
    o.path = Some(p.display().to_string());
    o.added = added;
    o.removed = removed;
    Ok(o)
}

fn edit_file(c: &ToolCall, cfg: &AgentCfg) -> Result<ToolOut, String> {
    let p = resolve(cfg, need(c, "path")?);
    let old_s = need(c, "old_string")?;
    let new_s = arg(c, "new_string").unwrap_or("");
    if old_s.is_empty() {
        return Err("old is empty; use write to create a file".into());
    }
    let text = read_text(&p)?;
    let crlf = text.contains("\r\n");
    let (hay, needle, repl) = if crlf { (text.clone(), old_s.replace("\r\n", "\n").replace('\n', "\r\n"), new_s.replace("\r\n", "\n").replace('\n', "\r\n")) } else { (text.clone(), old_s.replace("\r\n", "\n"), new_s.replace("\r\n", "\n")) };
    let n = hay.matches(&needle).count();
    if n == 0 {
        return Err("old was not found in the file. Read the file again and copy the exact text, including spaces.".into());
    }
    let all = arg_bool(c, "replace_all");
    if n > 1 && !all {
        return Err(format!("old appears {n} times; add more surrounding lines to make it unique, or set all=true"));
    }
    let updated = if all { hay.replace(&needle, &repl) } else { hay.replacen(&needle, &repl, 1) };
    std::fs::write(&p, &updated).map_err(|e| format!("{}: {e}", p.display()))?;
    let (added, removed) = counts(&text, &updated);
    let mut o = ToolOut::ok(format!("Edited {}", rel(cfg, &p)), format!("Edited {} ({} replacement{}).", p.display(), if all { n } else { 1 }, if all && n > 1 { "s" } else { "" }), clip(&diff(old_s, new_s), UI_MAX));
    o.path = Some(p.display().to_string());
    o.added = added;
    o.removed = removed;
    Ok(o)
}

fn glob_match(pat: &[u8], s: &[u8]) -> bool {
    match (pat.first(), s.first()) {
        (None, None) => true,
        (Some(b'*'), _) if pat.get(1) == Some(&b'*') => {
            let rest = if pat.get(2) == Some(&b'/') { &pat[3..] } else { &pat[2..] };
            (0..=s.len()).any(|i| (i == 0 || s[i - 1] == b'/') && glob_match(rest, &s[i..])) || glob_match(rest, s)
        }
        (Some(b'*'), _) => (0..=s.len()).take_while(|&i| i == 0 || s[i - 1] != b'/').any(|i| glob_match(&pat[1..], &s[i..])),
        (Some(b'?'), Some(c)) if *c != b'/' => glob_match(&pat[1..], &s[1..]),
        (Some(p), Some(c)) if p.to_ascii_lowercase() == c.to_ascii_lowercase() => glob_match(&pat[1..], &s[1..]),
        _ => false,
    }
}

const SKIP_DIRS: [&str; 9] = [".git", "node_modules", "target", ".venv", "venv", "__pycache__", "dist", "build", ".next"];

fn walk(root: &Path, mut f: impl FnMut(&Path, &str) -> bool) {
    let mut stack = vec![root.to_path_buf()];
    let mut seen = 0usize;
    while let Some(d) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            seen += 1;
            if seen > 200_000 {
                return;
            }
            let p = e.path();
            let name = e.file_name().to_string_lossy().into_owned();
            let is_dir = e.file_type().map(|t| t.is_dir()).unwrap_or(false);
            if is_dir {
                if !SKIP_DIRS.contains(&name.as_str()) && !name.starts_with('.') {
                    stack.push(p);
                }
                continue;
            }
            let r = p.strip_prefix(root).map(|x| x.to_string_lossy().replace('\\', "/")).unwrap_or(name);
            if !f(&p, &r) {
                return;
            }
        }
    }
}

fn search_files(c: &ToolCall, cfg: &AgentCfg) -> Result<ToolOut, String> {
    let pat = need(c, "pattern")?.replace('\\', "/");
    let root = resolve(cfg, arg(c, "path").unwrap_or("."));
    let pat = if pat.contains('/') { pat } else { format!("**/{pat}") };
    let mut hits = Vec::new();
    walk(&root, |_, r| {
        if glob_match(pat.as_bytes(), r.as_bytes()) {
            hits.push(r.to_string());
        }
        hits.len() < 300
    });
    hits.sort();
    let text = if hits.is_empty() { "No files match.".to_string() } else { hits.join("\n") };
    Ok(ToolOut::ok(format!("Found {} file{} for {}", hits.len(), if hits.len() == 1 { "" } else { "s" }, need(c, "pattern")?), format!("In {}:\n{text}", root.display()), text))
}

fn grep(c: &ToolCall, cfg: &AgentCfg) -> Result<ToolOut, String> {
    let q = need(c, "query")?.to_lowercase();
    let root = resolve(cfg, arg(c, "path").unwrap_or("."));
    let inc = arg(c, "include").map(|s| if s.contains('/') { s.to_string() } else { format!("**/{s}") });
    let mut out = Vec::new();
    let mut files = 0usize;
    let mut check = |p: &Path, r: &str| -> bool {
        if let Some(g) = &inc {
            if !glob_match(g.as_bytes(), r.as_bytes()) {
                return true;
            }
        }
        let Ok(md) = std::fs::metadata(p) else { return true };
        if md.len() > 4 << 20 {
            return true;
        }
        let Ok(text) = read_text(p) else { return true };
        let mut any = false;
        for (i, l) in text.lines().enumerate() {
            if l.to_lowercase().contains(&q) {
                any = true;
                let l = if l.len() > 240 { format!("{}…", &l[..l.char_indices().nth(240).map(|x| x.0).unwrap_or(l.len())]) } else { l.to_string() };
                out.push(format!("{r}:{}: {}", i + 1, l.trim_end()));
                if out.len() >= 200 {
                    return false;
                }
            }
        }
        if any {
            files += 1;
        }
        true
    };
    if root.is_file() {
        let r = root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        check(&root, &r);
    } else {
        walk(&root, check);
    }
    let text = if out.is_empty() { "No matches.".to_string() } else { out.join("\n") };
    Ok(ToolOut::ok(format!("Searched for “{}” · {} match{} in {files} file{}", need(c, "query")?, out.len(), if out.len() == 1 { "" } else { "es" }, if files == 1 { "" } else { "s" }), clip(&text, MODEL_MAX), clip(&text, UI_MAX)))
}

struct Bg {
    command: String,
    started: Instant,
    output: Arc<Mutex<String>>,
    child: Arc<Mutex<std::process::Child>>,
    exit: Arc<Mutex<Option<i32>>>,
}

fn tasks() -> &'static Mutex<HashMap<String, Bg>> {
    static T: OnceLock<Mutex<HashMap<String, Bg>>> = OnceLock::new();
    T.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn shell_name() -> &'static str {
    static S: OnceLock<&'static str> = OnceLock::new();
    S.get_or_init(|| {
        if cfg!(windows) {
            return "PowerShell";
        }
        let user = std::env::var("SHELL").unwrap_or_default();
        if user.ends_with("/zsh") && Path::new(&user).exists() {
            "zsh"
        } else if Path::new("/bin/bash").exists() {
            "bash"
        } else if Path::new("/bin/zsh").exists() {
            "zsh"
        } else {
            "sh"
        }
    })
}

fn shell_cmd(command: &str) -> Command {
    if cfg!(windows) {
        let mut c = Command::new("powershell.exe");
        c.args(["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", &format!("[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ProgressPreference='SilentlyContinue'; {command}")]);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            c.creation_flags(0x0800_0000);
        }
        c
    } else {
        let (exe, login) = match shell_name() {
            "zsh" => (if Path::new("/bin/zsh").exists() { "/bin/zsh".to_string() } else { std::env::var("SHELL").unwrap_or_else(|_| "zsh".into()) }, true),
            "bash" => ("/bin/bash".to_string(), true),
            _ => ("/bin/sh".to_string(), false),
        };
        let mut c = Command::new(exe);
        if login {
            c.arg("-l");
        }
        c.args(["-c", command]);
        c.env("TERM", "dumb").env("NO_COLOR", "1").env("PAGER", "cat").env("GIT_PAGER", "cat");
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            c.process_group(0);
        }
        c
    }
}

fn kill_tree(child: &mut std::process::Child) -> bool {
    let pid = child.id().to_string();
    if cfg!(windows) {
        let mut k = Command::new("taskkill");
        k.args(["/T", "/F", "/PID", &pid]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            k.creation_flags(0x0800_0000);
        }
        let _ = k.status();
    } else {
        let _ = Command::new("kill").args(["-TERM", &format!("-{pid}")]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
    }
    child.kill().is_ok() || child.try_wait().map(|s| s.is_some()).unwrap_or(false)
}

fn pump(mut r: impl Read + Send + 'static, buf: Arc<Mutex<String>>) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let mut chunk = [0u8; 8192];
        loop {
            match r.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let mut b = buf.lock().unwrap_or_else(|e| e.into_inner());
                    b.push_str(&String::from_utf8_lossy(&chunk[..n]));
                    if b.len() > 2 << 20 {
                        let cut = b.len() - (1 << 20);
                        let mut k = cut;
                        while !b.is_char_boundary(k) {
                            k += 1;
                        }
                        b.drain(..k);
                    }
                }
            }
        }
    })
}

fn shell(c: &ToolCall, cfg: &AgentCfg) -> Result<ToolOut, String> {
    let command = need(c, "command")?.to_string();
    let dir = arg(c, "directory").map(|d| resolve(cfg, d)).unwrap_or_else(|| cfg.workspace.clone());
    if !dir.is_dir() {
        return Err(format!("the folder {} does not exist", dir.display()));
    }
    let mut cmd = shell_cmd(&command);
    cmd.current_dir(&dir).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("could not start the shell: {e}"))?;
    let out = Arc::new(Mutex::new(String::new()));
    let h1 = pump(child.stdout.take().unwrap(), Arc::clone(&out));
    let h2 = pump(child.stderr.take().unwrap(), Arc::clone(&out));
    if arg_bool(c, "background") {
        let id = format!("task{}", Instant::now().elapsed().as_nanos() as u64 ^ (std::process::id() as u64) ^ rand_id());
        let child = Arc::new(Mutex::new(child));
        let exit = Arc::new(Mutex::new(None));
        {
            let (child, exit, id2, cmd2) = (Arc::clone(&child), Arc::clone(&exit), id.clone(), command.clone());
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_millis(300));
                let st = child.lock().unwrap_or_else(|e| e.into_inner()).try_wait();
                if let Ok(Some(s)) = st {
                    let code = s.code().unwrap_or(-1);
                    *exit.lock().unwrap_or_else(|e| e.into_inner()) = Some(code);
                    ipc::send(&Json::obj().set("type", "task").set("task", id2.as_str()).set("command", cmd2.as_str()).set("state", "done").set("exit_code", code));
                    break;
                }
            });
        }
        tasks().lock().unwrap_or_else(|e| e.into_inner()).insert(id.clone(), Bg { command: command.clone(), started: Instant::now(), output: out, child, exit });
        ipc::send(&Json::obj().set("type", "task").set("task", id.as_str()).set("command", command.as_str()).set("state", "running"));
        let _ = (h1, h2);
        return Ok(ToolOut::ok(format!("Started in the background: {}", first_line(&command)), format!("Started in the background as task {id}. Call shell with task={id} to check on it."), format!("$ {command}\n(running in the background as {id})")));
    }
    let limit = Duration::from_secs(arg_num(c, "timeout_seconds").unwrap_or(120).clamp(1, 1800) as u64);
    let t0 = Instant::now();
    let status = loop {
        if let Some(s) = child.try_wait().map_err(|e| e.to_string())? {
            break Some(s);
        }
        if t0.elapsed() > limit {
            kill_tree(&mut child);
            break None;
        }
        std::thread::sleep(Duration::from_millis(30));
    };
    let _ = h1.join();
    let _ = h2.join();
    let text = out.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let secs = t0.elapsed().as_secs_f64();
    let (code, note) = match status {
        Some(s) => (s.code().unwrap_or(-1), String::new()),
        None => (-1, format!("\n[stopped after {} seconds]", limit.as_secs())),
    };
    let body = if text.trim().is_empty() { "(no output)".to_string() } else { text.trim_end().to_string() };
    let mut o = ToolOut::ok(format!("Ran {}", first_line(&command)), format!("Exit code {code}{note}\n{}", clip(&body, MODEL_MAX)), format!("$ {command}\n{}\n[exit code {code} · {secs:.1}s]{note}", clip(&body, UI_MAX)));
    o.ok = code == 0;
    Ok(o)
}

fn rand_id() -> u64 {
    let mut x = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(1);
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    x % 1_000_000
}

fn first_line(s: &str) -> String {
    let l = s.lines().next().unwrap_or("").trim();
    if l.chars().count() > 80 {
        format!("{}…", l.chars().take(80).collect::<String>())
    } else if s.lines().count() > 1 {
        format!("{l} …")
    } else {
        l.to_string()
    }
}

fn bg_output(c: &ToolCall) -> Result<ToolOut, String> {
    let id = need(c, "task_id")?.trim().to_string();
    let t = tasks().lock().unwrap_or_else(|e| e.into_inner());
    let b = t.get(&id).ok_or(format!("there is no background task {id}"))?;
    let text = b.output.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let state = match *b.exit.lock().unwrap_or_else(|e| e.into_inner()) {
        Some(code) => format!("finished with exit code {code}"),
        None => format!("still running ({:.0}s)", b.started.elapsed().as_secs_f64()),
    };
    let body = if text.trim().is_empty() { "(no output yet)".to_string() } else { text.trim_end().to_string() };
    Ok(ToolOut::ok(format!("Checked {}", first_line(&b.command)), format!("{id}: {state}\n{}", clip(&body, MODEL_MAX)), format!("$ {}\n{}\n[{state}]", b.command, clip(&body, UI_MAX))))
}

pub fn stop_task(id: &str) -> bool {
    let t = tasks().lock().unwrap_or_else(|e| e.into_inner());
    match t.get(id) {
        Some(b) => kill_tree(&mut b.child.lock().unwrap_or_else(|e| e.into_inner())),
        None => false,
    }
}

pub fn task_output(id: &str) -> Option<String> {
    let t = tasks().lock().unwrap_or_else(|e| e.into_inner());
    t.get(id).map(|b| clip(&b.output.lock().unwrap_or_else(|e| e.into_inner()), UI_MAX))
}
