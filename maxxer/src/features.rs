//! What a model can do, and what the names of its versions mean. Speed is only one reason to choose.
//!
//! The answers come from the model's own files where possible. Tags are only what the uploader says.

use crate::advice::Choice;
use crate::gguf::{Model, Thinking};
use crate::hf::{About, RemoteFile};

const UNKNOWN: &str = "not stated in its files";

#[derive(Clone, Debug, PartialEq)]
pub struct Features {
    pub tools: Option<bool>,
    pub thinking: Option<Thinking>,
    pub pictures: bool,
    /// The uploader says its refusals were trained or edited away.
    pub unfiltered: bool,
    pub made_from: Option<String>,
    pub license: Option<String>,
}

/// Tags come from the internet and go to a terminal.
fn plain(s: &str) -> Option<String> {
    (!s.is_empty() && s.len() <= 200 && s.bytes().all(|c| c.is_ascii_alphanumeric() || b"-_./ ".contains(&c))).then(|| s.to_string())
}

/// Whether the prompt template mentions tools, and thinking. Every model that supports them needs this in its template.
pub fn of_template(t: &str) -> (bool, Thinking) {
    let any = |words: &[&str]| words.iter().any(|w| t.contains(w));
    let thinking = if any(&["enable_thinking", "reasoning_effort"]) {
        Thinking::Optional
    } else if any(&["<think>", "reasoning_content", "<|channel|>analysis"]) {
        Thinking::Always
    } else {
        Thinking::No
    };
    (any(&["tools", "tool_calls"]), thinking)
}

pub fn has_pictures(files: &[RemoteFile]) -> bool {
    files.iter().any(|f| f.path.to_ascii_lowercase().contains("mmproj"))
}

pub fn is_unfiltered(repo: &str, tags: &[String]) -> bool {
    let known = |s: &str| ["abliterat", "uncensored", "heretic"].iter().any(|w| s.to_ascii_lowercase().contains(w));
    known(repo) || tags.iter().any(|t| known(t))
}

impl Features {
    pub fn new(repo: &str, about: &About, files: &[RemoteFile], m: &Model) -> Features {
        let tag = |p: &str| about.tags.iter().filter_map(|t| t.strip_prefix(p)).find(|r| !r.contains(':')).and_then(plain);
        Features {
            tools: m.tools,
            thinking: m.thinking,
            pictures: has_pictures(files),
            unfiltered: is_unfiltered(repo, &about.tags),
            made_from: tag("base_model:"),
            license: tag("license:"),
        }
    }

    /// Name and value, always in the same order, so that two models can be compared line by line.
    pub fn rows(&self, m: &Model, context: u64) -> Vec<(&'static str, String)> {
        let or = |s: &Option<String>| s.clone().unwrap_or_else(|| UNKNOWN.into());
        vec![
            ("Tools", match self.tools {
                Some(true) => "yes, it can call functions, which agents need".into(),
                Some(false) => "no".into(),
                None => UNKNOWN.into(),
            }),
            ("Thinking", match self.thinking {
                Some(Thinking::Optional) => "yes, and it can be turned off for quicker answers".into(),
                Some(Thinking::Always) => "yes, before every answer".into(),
                Some(Thinking::No) => "no".into(),
                None => UNKNOWN.into(),
            }),
            ("Pictures", if self.pictures { "the model can read them, but maxxer does not support that yet" } else { "no picture reader in this repository" }.into()),
            ("Context", if m.max_context == 0 { UNKNOWN.into() } else { format!("up to {} tokens, of which your settings use {context}", m.max_context) }),
            ("Refusals", if self.unfiltered { "reduced, according to its uploader. That edit can also change other answers" } else { "as its maker trained them, as far as its page says" }.into()),
            ("Made from", or(&self.made_from)),
            ("License", or(&self.license)),
        ]
    }
}

/// What a level of rounding usually means for the answers.
pub fn effect(rounding: &str) -> &'static str {
    match rounding {
        "almost none" => "practically the published model",
        "very little" => "very hard to tell from the published model",
        "little" => "good for everyday use, with an occasional extra slip in hard tasks",
        "noticeable" => "fine for chat, but more slips in code, sums and tool calls",
        _ => "expect mistakes, above all in code, sums, tool calls and long answers",
    }
}

/// The levels that occur, least rounding first.
pub fn levels(all: &[Choice]) -> Vec<&'static str> {
    ["almost none", "very little", "little", "noticeable", "heavy"].into_iter().filter(|l| all.iter().any(|c| c.rounding() == *l)).collect()
}

/// Explains the parts of the version names that occur here.
pub fn names<'a>(labels: impl Iterator<Item = &'a str>) -> Vec<(&'static str, &'static str)> {
    let words: Vec<String> = labels.flat_map(|l| l.split(['-', '_', '.'])).map(str::to_ascii_uppercase).collect();
    let digit = |p: &str| words.iter().any(|w| w.strip_prefix(p).is_some_and(|r| r.starts_with(|c: char| c.is_ascii_digit())));
    let word = |all: &[&str]| words.iter().any(|w| all.contains(&w.as_str()));
    let mut out = Vec::new();
    if digit("Q") || digit("IQ") {
        out.push(("Q4, Q5, ...", "roughly how many bits are kept of each number. More is closer to the published model"));
    }
    if digit("IQ") {
        out.push(("IQ", "packs few bits more cleverly, but gives the processor more work when experts are in RAM"));
    }
    if word(&["S", "M", "L", "XL", "XS", "XXS"]) {
        out.push(("S, M, L, XL", "the same bits, but larger ones keep more detail in the parts that matter most"));
    }
    if word(&["UD"]) {
        out.push(("UD", "Unsloth's mix, which chooses the rounding for each part of the model separately"));
    }
    if word(&["BF16", "F16"]) {
        out.push(("BF16, F16", "16 bits per number, not rounded further"));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_template() {
        assert_eq!(of_template("{% if tools %}{% if enable_thinking %}<think>"), (true, Thinking::Optional));
        assert_eq!(of_template("{{ content.split('</think>') }}<think>"), (false, Thinking::Always));
        assert_eq!(of_template("{{ messages }}"), (false, Thinking::No));
    }

    #[test]
    fn reads_the_repository() {
        let tags = ["base_model:quantized:Qwen/Big", "base_model:Qwen/Big", "license:mit\u{1b}[2J"].map(String::from).to_vec();
        let about = About { sha: "a".into(), tags };
        let files = [RemoteFile { path: "mmproj-F16.gguf".into(), size: 1, sha256: None }];
        let f = Features::new("x/Big-Abliterated", &about, &files, &Model::default());
        assert!(f.pictures && f.unfiltered);
        assert_eq!((f.made_from.as_deref(), f.license, f.tools), (Some("Qwen/Big"), None, None));
        assert!(!is_unfiltered("x/Big", &about.tags));
    }

    #[test]
    fn explains_only_the_names_that_occur() {
        let keys = |l: &[&'static str]| names(l.iter().copied()).into_iter().map(|n| n.0).collect::<Vec<_>>();
        assert_eq!(keys(&["Q8_0", "BF16"]), ["Q4, Q5, ...", "BF16, F16"]);
        assert_eq!(keys(&["UD-IQ2_XXS"]), ["Q4, Q5, ...", "IQ", "S, M, L, XL", "UD"]);
    }
}
