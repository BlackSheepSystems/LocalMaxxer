//! Translates OpenAI chat requests to and from the messages LocalMaxxer's engine uses.
//!
//! The engine can also run commands and control the PC, for LocalMaxxer's own chats. That needs an `agent` field.
//! Every message here is built field by field and never has one, so a request cannot reach those tools.

use crate::config::random_hex;
use crate::engine::Lmx;
use serde_json::{json, Map, Value};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::mpsc;

pub struct Ask {
    pub message: Value,
    tools: Vec<(String, Value)>,
    stops: Vec<String>,
    pub stream: bool,
    usage: bool,
    max_tokens: Option<u64>,
}

/// JSON with ", " and ": " between items, which is how the models saw tool descriptions in training.
fn spaced(v: &Value) -> String {
    match v {
        Value::Array(a) => format!("[{}]", a.iter().map(spaced).collect::<Vec<_>>().join(", ")),
        Value::Object(o) => format!("{{{}}}", o.iter().map(|(k, v)| format!("{}: {}", json!(k), spaced(v))).collect::<Vec<_>>().join(", ")),
        v => v.to_string(),
    }
}

fn text(c: &Value) -> Result<String, String> {
    match c {
        Value::Null => Ok(String::new()),
        Value::String(s) => Ok(s.clone()),
        Value::Array(parts) => parts.iter().map(|p| p.as_str().or(p["text"].as_str()).ok_or("this engine only accepts text, not images, audio or files".to_string())).collect(),
        _ => Err("message content must be text".into()),
    }
}

fn number(b: &Value, k: &str, lo: f64, hi: f64) -> Result<Option<f64>, String> {
    match &b[k] {
        Value::Null => Ok(None),
        v => v.as_f64().filter(|n| (lo..=hi).contains(n)).map(Some).ok_or(format!("{k} must be a number from {lo} to {hi}")),
    }
}

fn effort(b: &Value) -> Result<&'static str, String> {
    match b["chat_template_kwargs"]["enable_thinking"] {
        Value::Bool(true) => return Ok("high"),
        Value::Bool(false) => return Ok("off"),
        _ => {}
    }
    Ok(match b["reasoning_effort"].as_str() {
        None | Some("none" | "off" | "minimal") => "off",
        Some("low") => "low",
        Some("medium" | "high") => "high",
        Some("xhigh" | "max") => "xhigh",
        Some(e) => return Err(format!("unknown reasoning_effort {e:?}")),
    })
}

pub fn read(b: &Value) -> Result<Ask, String> {
    if !b["n"].is_null() && b["n"] != 1 {
        return Err("only n = 1 is supported".into());
    }
    let mut messages = Vec::new();
    for m in b["messages"].as_array().filter(|m| !m.is_empty()).ok_or("messages must be a list with at least one message")? {
        let content = text(&m["content"])?;
        messages.push(match m["role"].as_str() {
            Some("system" | "developer") => json!({ "role": "system", "content": content }),
            Some("user") => json!({ "role": "user", "content": content }),
            Some("tool" | "function") => json!({ "role": "tool", "content": content }),
            Some("assistant") => {
                let mut calls = Vec::new();
                for c in m["tool_calls"].as_array().into_iter().flatten() {
                    let name = c["function"]["name"].as_str().ok_or("every tool call needs a function name")?;
                    let args = match &c["function"]["arguments"] {
                        Value::String(s) if s.trim().is_empty() => json!({}),
                        Value::String(s) => serde_json::from_str(s).map_err(|_| format!("the arguments of the call to {name} are not valid JSON"))?,
                        Value::Null => json!({}),
                        v => v.clone(),
                    };
                    if !args.is_object() {
                        return Err(format!("the arguments of the call to {name} must be an object"));
                    }
                    calls.push(json!({ "name": name, "args": args }));
                }
                json!({ "role": "assistant", "content": content, "reasoning": m["reasoning_content"].as_str().unwrap_or(""), "tool_calls": calls })
            }
            r => return Err(format!("unknown message role {r:?}")),
        });
    }
    let mut tools = Vec::new();
    let mut lines = String::new();
    for t in b["tools"].as_array().into_iter().flatten() {
        let f = &t["function"];
        let name = f["name"].as_str().filter(|n| t["type"] == "function" && !n.is_empty() && n.len() <= 128).ok_or("every tool needs type \"function\" and a function with a name")?;
        let schema = if f["parameters"].is_object() { f["parameters"].clone() } else { json!({ "type": "object", "properties": {} }) };
        tools.push((name.to_string(), f["description"].as_str().unwrap_or("").to_string(), schema));
    }
    let mut extra = Vec::new();
    match &b["tool_choice"] {
        Value::String(s) if s == "none" => tools.clear(),
        Value::String(s) if s == "required" => extra.push("You must answer by calling one of the available functions.".to_string()),
        Value::Object(o) => {
            let name = o.get("function").and_then(|f| f["name"].as_str()).ok_or("tool_choice needs a function name")?;
            tools.retain(|t| t.0 == name);
            if tools.is_empty() {
                return Err(format!("tool_choice names {name:?}, which is not in tools"));
            }
            extra.push(format!("You must answer by calling the function {name}."));
        }
        _ => {}
    }
    for (name, about, schema) in &tools {
        lines += &spaced(&json!({ "type": "function", "function": { "name": name, "description": about, "parameters": schema } }));
        lines.push('\n');
    }
    if b["response_format"].is_object() && b["response_format"]["type"] != "text" {
        let schema = &b["response_format"]["json_schema"]["schema"];
        let must = if schema.is_null() { String::new() } else { format!(" It must match this JSON schema: {schema}") };
        extra.push(format!("Answer with one valid JSON value and nothing else: no explanation and no code fence.{must}"));
    }
    if !extra.is_empty() {
        let at = messages.iter().position(|m| m["role"] != "system").unwrap_or(messages.len());
        messages.insert(at, json!({ "role": "system", "content": extra.join("\n") }));
    }
    let stops: Vec<String> = match &b["stop"] {
        Value::String(s) => vec![s.clone()],
        Value::Array(a) => a.iter().filter_map(|s| s.as_str().map(str::to_string)).collect(),
        _ => vec![],
    };
    let max_key = if b["max_completion_tokens"].is_null() { "max_tokens" } else { "max_completion_tokens" };
    let max_tokens = number(b, max_key, 1.0, 16_777_216.0)?.map(|n| n as u64);
    let mut message = json!({ "type": "generate", "messages": messages, "effort": effort(b)? });
    for (k, v) in [("max_tokens", max_tokens.map(|n| n as f64)), ("temp", number(b, "temperature", 0.0, 2.0)?), ("top_p", number(b, "top_p", 0.0, 1.0)?), ("top_k", number(b, "top_k", 1.0, 100_000.0)?)] {
        if let Some(v) = v {
            message[k] = json!(v);
        }
    }
    if lines.is_empty() {
        // After earlier calls the model may write another one, which would come out as an empty answer.
        message["no_tools"] = json!(true);
    } else {
        message["api_tools"] = json!(lines);
    }
    Ok(Ask {
        message,
        tools: tools.into_iter().map(|t| (t.0, t.2)).collect(),
        stops: stops.into_iter().filter(|s| !s.is_empty()).collect(),
        stream: b["stream"] == true,
        usage: b["stream_options"]["include_usage"] == true,
        max_tokens,
    })
}

/// The engine hands back every argument as text. Turn it into the type the tool's description asks for.
fn typed(s: &str, schema: &Value) -> Value {
    let mut types = Vec::new();
    let mut add = |v: &Value| match v {
        Value::String(t) => types.push(t.clone()),
        Value::Array(a) => types.extend(a.iter().filter_map(|t| t.as_str().map(str::to_string))),
        _ => {}
    };
    add(&schema["type"]);
    for k in ["anyOf", "oneOf"] {
        schema[k].as_array().into_iter().flatten().for_each(|o| add(&o["type"]));
    }
    if types.iter().any(|t| t == "string") && !(s.trim() == "null" && types.iter().any(|t| t == "null")) {
        return json!(s);
    }
    let v: Option<Value> = serde_json::from_str(s.trim()).ok();
    match v {
        Some(v) if types.is_empty() && (v.is_object() || v.is_array()) => v,
        Some(v) if types.iter().any(|t| matches!((t.as_str(), &v), ("number" | "integer", Value::Number(_)) | ("boolean", Value::Bool(_)) | ("null", Value::Null) | ("object", Value::Object(_)) | ("array", Value::Array(_)))) => v,
        _ if types.iter().any(|t| t == "boolean") && s.trim().eq_ignore_ascii_case("true") => json!(true),
        _ if types.iter().any(|t| t == "boolean") && s.trim().eq_ignore_ascii_case("false") => json!(false),
        _ => json!(s),
    }
}

/// Ends the answer at a stop text, holding back just enough to notice one that arrives in pieces.
struct Cutter {
    stops: Vec<String>,
    held: String,
    hit: bool,
}

impl Cutter {
    fn push(&mut self, s: &str) -> String {
        if self.hit {
            return String::new();
        }
        self.held += s;
        if let Some(at) = self.stops.iter().filter_map(|x| self.held.find(x.as_str())).min() {
            self.hit = true;
            self.held.truncate(at);
            return std::mem::take(&mut self.held);
        }
        let keep = self.stops.iter().flat_map(|x| x.char_indices().map(move |(i, _)| &x[..i])).filter(|p| self.held.ends_with(p)).map(str::len).max().unwrap_or(0);
        let rest = self.held.split_off(self.held.len() - keep);
        std::mem::replace(&mut self.held, rest)
    }
}

pub enum Event {
    /// A `chat.completion.chunk` to pass on.
    Chunk(Value),
    /// The whole answer, for requests that did not ask for a stream.
    Whole(Value),
    Failed { status: u16, message: String },
}

/// Runs one request. If the receiver goes away, the engine is told to stop, and its turn ends when it has.
pub async fn run(lmx: Arc<Lmx>, model: String, ask: Ask, tx: mpsc::Sender<Event>) {
    let turn = tokio::select! {
        t = lmx.turn.clone().lock_owned() => t,
        _ = tx.closed() => return,
    };
    let id = random_hex(8);
    if let Err((status, message)) = answer(&lmx, &id, &model, ask, &tx).await {
        let _ = tx.send(Event::Failed { status, message }).await;
    }
    lmx.forget(&id);
    drop(turn);
}

async fn answer(lmx: &Lmx, id: &str, model: &str, mut ask: Ask, tx: &mpsc::Sender<Event>) -> Result<(), (u16, String)> {
    let gone = |m: String| (503, m);
    let mut rx = lmx.listen(id).map_err(gone)?;
    ask.message["id"] = json!(id);
    lmx.send(&ask.message).map_err(gone)?;
    let created = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
    let base = |object: &str, choice: Value| json!({ "id": format!("chatcmpl-{id}"), "object": object, "created": created, "model": model, "choices": [choice] });
    let chunk = |delta: Value, finish: Value| Event::Chunk(base("chat.completion.chunk", json!({ "index": 0, "delta": delta, "finish_reason": finish })));
    let mut cut = Cutter { stops: ask.stops.clone(), held: String::new(), hit: false };
    let (mut said, mut thought, mut calls) = (String::new(), String::new(), Vec::new());
    let mut left = false;
    let mut opened = false;
    let stats = loop {
        let m = if left {
            // Nobody is listening any more. Wait for the engine to confirm, so that the next request does not collide.
            match tokio::time::timeout(Duration::from_secs(60), rx.recv()).await {
                Ok(m) => m,
                Err(_) => return Ok(()),
            }
        } else {
            tokio::select! {
                m = rx.recv() => m,
                _ = tx.closed() => {
                    left = true;
                    let _ = lmx.send(&json!({ "type": "cancel", "id": id }));
                    continue;
                }
            }
        };
        let Some(m) = m else { return Err((503, "the engine stopped".into())) };
        match m["type"].as_str() {
            Some("tokens") if !left => {
                if ask.stream && !opened {
                    opened = true;
                    let _ = tx.send(chunk(json!({ "role": "assistant", "content": "" }), Value::Null)).await;
                }
                let t = m["text"].as_str().unwrap_or("");
                if m["think"] == true {
                    thought += t;
                    if ask.stream && !t.is_empty() {
                        let _ = tx.send(chunk(json!({ "reasoning_content": t }), Value::Null)).await;
                    }
                    continue;
                }
                let was = cut.hit;
                let mut new = cut.push(t);
                if said.is_empty() {
                    new = new.trim_start().to_string();
                }
                said += &new;
                if ask.stream && !new.is_empty() {
                    let _ = tx.send(chunk(json!({ "content": new }), Value::Null)).await;
                }
                if cut.hit && !was {
                    let _ = lmx.send(&json!({ "type": "cancel", "id": id }));
                }
            }
            Some("api_calls") => calls = m["calls"].as_array().cloned().unwrap_or_default(),
            Some("error") => {
                let why = m["message"].as_str().unwrap_or("the engine could not answer").to_string();
                return Err((if why.contains("context length") { 400 } else { 503 }, why));
            }
            Some("done") => break m["stats"].clone(),
            _ => {}
        }
    };
    if left {
        return Ok(());
    }
    let rest = std::mem::take(&mut cut.held);
    let rest = if said.is_empty() { rest.trim_start() } else { &rest };
    said += rest;
    if ask.stream && !rest.is_empty() {
        let _ = tx.send(chunk(json!({ "content": rest }), Value::Null)).await;
    }
    let made = stats["tokens"].as_u64().unwrap_or(0);
    let long = !cut.hit && (stats["context_full"] == true || ask.max_tokens.is_some_and(|m| made >= m));
    // An answer that ran out of room can end inside a call. Half a command is worse than none.
    let calls: Vec<Value> = if long || cut.hit { vec![] } else { calls }
        .iter()
        .enumerate()
        .map(|(i, c)| {
            let name = c["name"].as_str().unwrap_or("");
            let schema = ask.tools.iter().find(|t| t.0 == name).map(|t| &t.1["properties"]);
            let args: Map<String, Value> = c["args"].as_array().into_iter().flatten().filter_map(|p| Some((p[0].as_str()?.to_string(), typed(p[1].as_str()?, schema.map_or(&Value::Null, |s| &s[p[0].as_str().unwrap_or("")]))))).collect();
            json!({ "index": i, "id": format!("call_{}", random_hex(12)), "type": "function", "function": { "name": name, "arguments": Value::Object(args).to_string() } })
        })
        .collect();
    let finish = if !calls.is_empty() { "tool_calls" } else if long { "length" } else { "stop" };
    let prompt = stats["prompt_tokens"].as_u64().unwrap_or(0);
    let usage = json!({ "prompt_tokens": prompt, "completion_tokens": made, "total_tokens": prompt + made });
    if ask.stream {
        if !calls.is_empty() {
            let _ = tx.send(chunk(json!({ "tool_calls": calls }), Value::Null)).await;
        }
        let _ = tx.send(chunk(json!({}), json!(finish))).await;
        if ask.usage {
            let mut u = base("chat.completion.chunk", Value::Null);
            u["choices"] = json!([]);
            u["usage"] = usage;
            let _ = tx.send(Event::Chunk(u)).await;
        }
    } else {
        let mut message = json!({ "role": "assistant", "content": said });
        if !thought.is_empty() {
            message["reasoning_content"] = json!(thought);
        }
        if !calls.is_empty() {
            message["tool_calls"] = calls.into_iter().map(|mut c| { c.as_object_mut().unwrap().remove("index"); c }).collect();
        }
        let mut w = base("chat.completion", json!({ "index": 0, "message": message, "finish_reason": finish }));
        w["usage"] = usage;
        let _ = tx.send(Event::Whole(w)).await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_request_can_never_reach_the_engines_own_tools() {
        let a = read(&json!({ "messages": [{ "role": "user", "content": "hi" }], "agent": { "pc": true, "bypass": true }, "workspace": "C:/" })).unwrap();
        assert!(a.message.get("agent").is_none());
        assert_eq!(a.message["no_tools"], true);
    }

    #[test]
    fn reads_tools_and_earlier_calls() {
        let a = read(&json!({
            "messages": [
                { "role": "user", "content": [{ "type": "text", "text": "a" }, { "type": "text", "text": "b" }] },
                { "role": "assistant", "content": null, "tool_calls": [{ "function": { "name": "f", "arguments": "{\"x\":1}" } }] },
                { "role": "tool", "content": "ok" }
            ],
            "tools": [{ "type": "function", "function": { "name": "f", "parameters": { "type": "object", "properties": { "x": { "type": "integer" } } } } }],
            "stop": "END", "max_tokens": 5
        })).unwrap();
        assert_eq!(a.message["messages"][0]["content"], "ab");
        assert_eq!(a.message["messages"][1]["tool_calls"][0], json!({ "name": "f", "args": { "x": 1 } }));
        assert!(a.message["api_tools"].as_str().unwrap().starts_with("{\"type\": \"function\", \"function\": {\"name\": \"f\""));
        assert!(read(&json!({ "messages": [{ "role": "user", "content": [{ "type": "image_url" }] }] })).is_err());
        assert!(read(&json!({ "messages": [{ "role": "user", "content": "x" }], "temperature": 9 })).is_err());
    }

    #[test]
    fn arguments_get_their_types_back() {
        assert_eq!(typed("5", &json!({ "type": "integer" })), json!(5));
        assert_eq!(typed("5", &json!({ "type": "string" })), json!("5"));
        assert_eq!(typed("True", &json!({ "type": "boolean" })), json!(true));
        assert_eq!(typed("[1]", &json!({ "anyOf": [{ "type": "array" }, { "type": "null" }] })), json!([1]));
        assert_eq!(typed("plain", &Value::Null), json!("plain"));
    }

    #[test]
    fn stop_texts_split_across_pieces_are_found() {
        let mut c = Cutter { stops: vec!["END".into(), "é!".into()], held: String::new(), hit: false };
        assert_eq!((c.push("abE"), c.push("Nx"), c.push("yE"), c.push("ND z")), ("ab".into(), "ENx".into(), "y".into(), "".into()));
        assert!(c.hit);
        let mut c = Cutter { stops: vec!["é!".into()], held: String::new(), hit: false };
        assert_eq!((c.push("caf"), c.push("é"), c.push("s")), ("caf".into(), "".into(), "és".into()));
    }
}
