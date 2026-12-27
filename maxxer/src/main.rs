mod advice;
mod chat;
mod config;
mod engine;
mod features;
mod gguf;
mod hf;
mod hw;
mod plan;
mod server;
mod store;
mod wall;

use advice::{Choice, Goal};
use clap::{Parser, Subcommand};
use config::{Config, Engine};
use features::Features;
use futures_util::StreamExt;
use plan::{Fit, GIB};
use std::path::PathBuf;
use std::sync::Arc;

#[derive(Parser)]
#[command(name = "maxxer", version, about = "Finds, downloads, runs and serves mixture-of-experts models on this computer")]
struct Cli {
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Subcommand)]
enum Cmd {
    /// Show this computer's memory, the engines that were found and the settings file
    Doctor,
    /// Find mixture-of-experts models on Hugging Face and say which fit this computer
    Search {
        /// Words to look for, for example "qwen4"
        query: Vec<String>,
        #[arg(long, default_value_t = 10)]
        limit: usize,
        /// Also show models that are too large
        #[arg(long)]
        all: bool,
        /// Leave out models known not to have these, for example "--needs tools,thinking"
        #[arg(long, value_enum, value_delimiter = ',')]
        needs: Vec<Need>,
    },
    /// Recommend a version of a Hugging Face model for this computer, and say why
    Plan {
        /// owner/name
        repo: String,
        /// What matters most to you
        #[arg(long = "for", value_enum, default_value_t = Goal::Balanced)]
        goal: Goal,
    },
    /// Show what differs between models: features, size, rounding and where they would go
    Compare {
        /// Two or more of owner/name
        #[arg(num_args = 2..=6, required = true)]
        repos: Vec<String>,
        /// What matters most to you
        #[arg(long = "for", value_enum, default_value_t = Goal::Balanced)]
        goal: Goal,
    },
    /// Download a model: the recommended version, or the one named after a colon
    Pull {
        /// owner/name or owner/name:VERSION
        repo: String,
        /// What matters most to you
        #[arg(long = "for", value_enum, default_value_t = Goal::Balanced)]
        goal: Goal,
        /// Download even if it does not fit
        #[arg(long)]
        force: bool,
    },
    /// List the models on this computer
    List,
    /// Serve the models at an OpenAI-compatible address
    Serve {
        /// Load this model right away
        model: Option<String>,
        /// Let other devices on the network connect
        #[arg(long)]
        lan: bool,
        #[arg(long)]
        port: Option<u16>,
    },
    /// Block the engines from the internet with the Windows firewall (needs an administrator terminal)
    Block {
        /// Remove the block again
        #[arg(long)]
        undo: bool,
    },
    /// Print the key that programs need to connect
    Key,
    /// Write a settings file to edit
    Init,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, clap::ValueEnum)]
enum Need {
    Tools,
    Thinking,
}

fn gb(b: u64) -> String {
    format!("{:.1} GB", b as f64 / 1e9)
}

#[tokio::main]
async fn main() {
    if let Err(e) = run(Cli::parse().cmd).await {
        eprintln!("Error: {e}");
        std::process::exit(1);
    }
}

async fn run(cmd: Cmd) -> Result<(), String> {
    if let Cmd::Init = cmd {
        let f = config::file();
        std::fs::create_dir_all(config::dir()).map_err(|e| e.to_string())?;
        let mut o = std::fs::OpenOptions::new().write(true).create_new(true).open(&f).map_err(|e| format!("{}: {e}", f.display()))?;
        std::io::Write::write_all(&mut o, config::EXAMPLE.as_bytes()).map_err(|e| e.to_string())?;
        println!("{}", f.display());
        return Ok(());
    }
    let cfg = config::load()?;
    let hub = || hf::Hub::new(&cfg.hf_endpoint, config::hf_token());
    match cmd {
        Cmd::Init => unreachable!(),
        Cmd::Doctor => doctor(&cfg).await,
        Cmd::Block { undo } => block(&cfg, !undo).await?,
        Cmd::Search { query, limit, all, needs } => search(&cfg, &hub()?, &query.join(" "), limit, all, &needs).await?,
        Cmd::Compare { repos, goal } => compare(&cfg, &hub()?, &repos, goal).await?,
        Cmd::Plan { repo, goal } => show_plan(&cfg, &hub()?, &repo, goal).await?,
        Cmd::Pull { repo, goal, force } => pull(&cfg, &hub()?, &repo, goal, force).await?,
        Cmd::List => list(&cfg),
        Cmd::Key => println!("{}", config::server_key(&config::dir())?),
        Cmd::Serve { model, lan, port } => serve(cfg, model, lan, port).await?,
    }
    Ok(())
}

async fn block(cfg: &Config, on: bool) -> Result<(), String> {
    let engines = wall::engines(cfg);
    if engines.is_empty() {
        return Err("no engine was found. `maxxer doctor` shows where they are looked for".into());
    }
    for e in engines {
        wall::set(&e, on).await?;
        println!("{} {}", if on { "Blocked from the internet:" } else { "No longer blocked:" }, e.display());
    }
    Ok(())
}

async fn doctor(cfg: &Config) {
    let m = hw::probe(cfg);
    println!("Processor      {} ({} threads)", m.cpu, m.cores);
    println!("RAM            {:.0} GiB, {:.0} GiB free now", m.ram_bytes as f64 / GIB as f64, m.ram_free as f64 / GIB as f64);
    match &m.gpu {
        Some(g) => println!("Graphics       {g}, {:.0} GiB{}", m.vram_bytes as f64 / GIB as f64, if m.unified { " shared with the RAM" } else { "" }),
        None => println!("Graphics       no card found. If there is one, set vram_gb in the settings file"),
    }
    println!("Used for plans {} graphics memory, {} RAM", gb(plan::vram_budget(&m)), gb(plan::ram_budget(&m)));
    let show = |n: &str, p: Option<PathBuf>| match p {
        Some(p) if p.is_file() => println!("{n} {}", p.display()),
        Some(p) => println!("{n} {} (does not exist)", p.display()),
        None => println!("{n} not found"),
    };
    show("LocalMaxxer   ", cfg.lmx_engine());
    show("llama.cpp     ", cfg.llama_server());
    if cfg.llama_server().is_none() {
        println!("               llama.cpp runs the most models: https://github.com/ggml-org/llama.cpp/releases");
    }
    for e in wall::engines(cfg) {
        let name = e.file_stem().unwrap_or_default().to_string_lossy().into_owned();
        println!("Internet       {name}: {}", match wall::blocked(&e).await {
            Some(true) => "blocked by the firewall",
            Some(false) => "told to stay offline, but not blocked. `maxxer block` does that",
            None => "told to stay offline, not enforced on this system",
        });
    }
    println!("Goes online    {}", if cfg.providers.is_empty() { "only search, plan, compare and pull, to Hugging Face".into() } else { format!("search, plan, compare and pull, and chats you send to: {}", cfg.providers.iter().map(|p| p.name.as_str()).collect::<Vec<_>>().join(", ")) });
    let free = hw::free_disk(&cfg.models_dir).map_or(String::new(), |f| format!(", {} free", gb(f)));
    println!("Downloads      {}{free}", cfg.models_dir.display());
    println!("Settings       {}{}", config::file().display(), if config::file().exists() { "" } else { " (not there yet, `maxxer init` makes it)" });
}

/// Search results do not say how many experts a model has, so go by its architecture and its name.
fn looks_moe(f: &hf::Found) -> bool {
    let arch = f.gguf.as_ref().map_or("", |g| g.architecture.as_str());
    const KNOWN: &[&str] = &["qwen4exp", "qwen3next", "gpt-oss", "deepseek2", "deepseek32", "deepseek4", "deepseek41", "llama4", "minimax-m2", "minimax-m3", "bailingmoe3", "glm-dsa", "kimi-linear", "kimi-k3", "kimi-k31", "hy_v3", "hy_v4", "hy_v4_flash", "inkling2"];
    let name = f.id.to_lowercase();
    let active = name.split(['-', '_', '/']).any(|w| w.strip_prefix('a').and_then(|w| w.strip_suffix('b')).is_some_and(|n| n.parse::<f32>().is_ok()));
    arch.contains("moe") || KNOWN.contains(&arch) || name.contains("moe") || active || f.tags.iter().any(|t| t == "moe" || t == "mixture-of-experts")
}

fn skills(f: &hf::Found) -> Option<(bool, gguf::Thinking)> {
    f.gguf.as_ref()?.chat_template.as_deref().filter(|t| !t.is_empty()).map(features::of_template)
}

/// Models that do not say are kept, because many can do more than their page tells.
fn has(f: &hf::Found, needs: &[Need]) -> bool {
    skills(f).is_none_or(|(tools, thinking)| {
        needs.iter().all(|n| match n {
            Need::Tools => tools,
            Need::Thinking => thinking != gguf::Thinking::No,
        })
    })
}

fn traits(f: &hf::Found, pictures: bool) -> String {
    let mut v = Vec::new();
    match skills(f) {
        Some((tools, thinking)) => {
            v.extend(tools.then_some("tools"));
            v.extend((thinking != gguf::Thinking::No).then_some("thinking"));
        }
        None => v.push("tools and thinking not stated here, `plan` checks"),
    }
    v.extend(pictures.then_some("reads pictures (not in maxxer yet)"));
    v.extend(features::is_unfiltered(&f.id, &f.tags).then_some("refusals reduced"));
    format!("Features: {}", if v.is_empty() { "plain text only".into() } else { v.join(", ") })
}

async fn search(cfg: &Config, hub: &hf::Hub, query: &str, limit: usize, all: bool, needs: &[Need]) -> Result<(), String> {
    let m = hw::probe(cfg);
    let limit = limit.clamp(1, 50);
    let found: Vec<_> = hub.search(query, 100).await?.into_iter().filter(|f| hf::valid_repo(&f.id) && looks_moe(f) && has(f, needs)).take(limit * 2).collect();
    // Listing each model's files takes a request each, so do a few at a time.
    let mut rows = futures_util::stream::iter(found)
        .map(|f| async move {
            let v = hub.files(&f.id, "main").await.map(|x| (hf::versions(&x), features::has_pictures(&x)));
            (f, v)
        })
        .buffered(6);
    let (mut shown, mut large) = (0, 0);
    while let Some((f, v)) = rows.next().await {
        let Ok((v, pictures)) = v else { continue };
        let fits: Vec<_> = v.iter().filter(|x| plan::rough(x.bytes(), &m).good()).collect();
        if fits.is_empty() && (!all || v.is_empty()) {
            large += usize::from(!v.is_empty());
            continue;
        }
        let arch = f.gguf.as_ref().map_or("", |g| g.architecture.as_str());
        let note = if !arch.is_empty() && !store::llama_knows(arch) { ", may not be supported" } else { "" };
        let gate = if f.gated.as_bool() == Some(false) || f.gated.is_null() { "" } else { ", needs its terms accepted" };
        println!("{}\n    {} of {} versions should run here{note}{gate}. {} downloads\n    {}", f.id, fits.len(), v.len(), f.downloads, traits(&f, pictures));
        shown += 1;
        if shown == limit {
            break;
        }
    }
    if shown == 0 {
        println!("No matching mixture-of-experts models that fit.");
    } else {
        println!("\nNext: `maxxer plan NAME` picks the version that suits this computer and says why. `maxxer compare NAME NAME` shows what differs.");
    }
    if large > 0 {
        println!("{large} more are too large for this computer (--all shows them).");
    }
    Ok(())
}

fn describe(m: &gguf::Model, p: &plan::Plan) -> String {
    let mut s = p.fit.words().to_string();
    if p.fit == Fit::Split {
        s += &format!(" ({}% of them on the card)", p.experts_on_gpu * 100 / m.expert_bytes.max(1));
    }
    s
}

/// Reads the header of every version. One that cannot be read is reported and left out. When none can, the first reason
/// stands for them all, as it is nearly always the same one.
async fn choices<'a>(cfg: &Config, m: &hw::Machine, hub: &hf::Hub, repo: &str, commit: &str, versions: &'a [hf::Version]) -> Result<Vec<(&'a hf::Version, Choice)>, String> {
    let rows: Vec<_> = futures_util::stream::iter(versions).map(|v| async move { (v, hub.inspect(repo, commit, v).await) }).buffered(4).collect().await;
    let (mut out, mut failed) = (Vec::new(), Vec::new());
    for (v, r) in rows {
        match r {
            Ok(model) => out.push((v, Choice { label: v.label.clone(), bytes: v.bytes(), plan: plan::plan(&model, m, cfg.context), model })),
            Err(e) => failed.push((&v.label, e)),
        }
    }
    if out.is_empty() {
        return Err(failed.into_iter().next().map_or_else(|| format!("{repo} has no complete GGUF models"), |f| format!("none of the {} versions could be read. {}", versions.len(), f.1)));
    }
    for (label, e) in failed {
        eprintln!("Left out {label}: {e}");
    }
    Ok(out)
}

fn explain(all: &[Choice], i: usize) {
    for r in advice::reasons(all, i) {
        println!("  - {r}");
    }
}

/// Everything `plan` and `compare` need to know about one repository.
struct Look {
    repo: String,
    all: Vec<Choice>,
    best: Option<usize>,
    features: Features,
}

impl Look {
    async fn at(cfg: &Config, m: &hw::Machine, hub: &hf::Hub, repo: &str, goal: Goal) -> Result<Look, String> {
        let repo = repo.split_once(':').map_or(repo, |r| r.0);
        if !hf::valid_repo(repo) {
            return Err(format!("{repo:?} is not a name like owner/model"));
        }
        let about = hub.about(repo).await?;
        let files = hub.files(repo, &about.sha).await?;
        let all: Vec<Choice> = choices(cfg, m, hub, repo, &about.sha, &hf::versions(&files)).await?.into_iter().map(|c| c.1).collect();
        Ok(Look { repo: repo.into(), best: advice::pick(&all, goal), features: Features::new(repo, &about, &files, &all[0].model), all })
    }

    fn rows(&self) -> Vec<(&'static str, String)> {
        self.features.rows(&self.all[0].model, self.all[0].plan.context)
    }

    fn runs_with(&self) -> &'static str {
        // Number formats differ between versions, and not every engine reads all of them.
        let info = &self.all[self.best.unwrap_or(0)].model;
        match (store::lmx_can(info), store::llama_knows(&info.arch)) {
            (true, true) => "LocalMaxxer's engine or llama.cpp",
            (true, false) => "LocalMaxxer's engine",
            (false, true) => "llama.cpp",
            (false, false) => "no engine known to support it yet",
        }
    }
}

async fn show_plan(cfg: &Config, hub: &hf::Hub, repo: &str, goal: Goal) -> Result<(), String> {
    let look = Look::at(cfg, &hw::probe(cfg), hub, repo, goal).await?;
    let (repo, all, best, info) = (&look.repo, &look.all, look.best, &look.all[0].model);
    println!("{repo}\n{}, {} layers, {}", info.arch, info.layers, if info.is_moe() { format!("{} experts with {} used at a time", info.experts, info.experts_used) } else { "not a mixture-of-experts model".into() });
    println!("Runs with: {}{}", look.runs_with(), if best.is_some() { " (the recommended version)" } else { "" });
    let same = all.iter().all(|c| (c.model.tools, c.model.thinking, c.model.max_context) == (info.tools, info.thinking, info.max_context));
    println!("\nWhat it can do{}", if same { ", the same in every version" } else { ". Versions differ, this is the smallest one" });
    for (k, v) in look.rows() {
        println!("    {k:<10} {v}");
    }
    println!("\n    {:<24} {:>9}  {:<13} At {} tokens of context", "Version", "Size", "Rounding", all[0].plan.context);
    for (i, c) in all.iter().enumerate() {
        println!("{} {:<24} {:>9}  {:<13} {}", if best == Some(i) { "  >" } else { "   " }, c.label, gb(c.bytes), c.rounding(), describe(&c.model, &c.plan));
    }
    println!("\nWhat the rounding does to answers, as a rule of thumb");
    for l in features::levels(all) {
        println!("    {l:<13} {}", features::effect(l));
    }
    let names = features::names(all.iter().map(|c| c.label.as_str()));
    if !names.is_empty() {
        println!("\nWhat the names mean");
        for (k, v) in names {
            println!("    {k:<13} {v}");
        }
    }
    match best {
        Some(i) => {
            println!("\nRecommended: {}", all[i].label);
            explain(all, i);
            println!("\nThis is worked out from the model and your hardware, not measured. Get it with: maxxer pull {repo}:{}", all[i].label);
        }
        None => println!("\nNone of these would run well here. Look for a smaller model with: maxxer search"),
    }
    Ok(())
}

async fn compare(cfg: &Config, hub: &hf::Hub, repos: &[String], goal: Goal) -> Result<(), String> {
    let m = hw::probe(cfg);
    let mut looks = Vec::new();
    for r in repos {
        looks.push(Look::at(cfg, &m, hub, r, goal).await.map_err(|e| format!("{r}: {e}"))?);
    }
    let table: Vec<Vec<(&str, String)>> = looks
        .iter()
        .map(|l| {
            let mut rows = l.rows();
            rows.push(("Runs with", l.runs_with().into()));
            rows.push(("Best here", l.best.map_or("none of its versions runs well".into(), |i| {
                let c = &l.all[i];
                format!("{}, {}, {} rounding, {}", c.label, gb(c.bytes), c.rounding(), describe(&c.model, &c.plan))
            })));
            rows
        })
        .collect();
    let (same, differ): (Vec<usize>, Vec<usize>) = (0..table[0].len()).partition(|&i| table.iter().all(|t| t[i].1 == table[0][i].1));
    println!("What differs");
    for i in &differ {
        println!("  {}", table[0][*i].0);
        for (l, t) in looks.iter().zip(&table) {
            println!("    {}: {}", l.repo, t[*i].1);
        }
    }
    if differ.is_empty() {
        println!("  Nothing that can be read from their files");
    }
    if !same.is_empty() {
        println!("\nThe same for all");
        for i in same {
            println!("  {:<10} {}", table[0][i].0, table[0][i].1);
        }
    }
    println!("\nThis does not say which one gives better answers. For that, try both on your own questions.");
    Ok(())
}

async fn pull(cfg: &Config, hub: &hf::Hub, what: &str, goal: Goal, force: bool) -> Result<(), String> {
    let (repo, label) = what.split_once(':').map_or((what, None), |(r, l)| (r, Some(l)));
    if !hf::valid_repo(repo) {
        return Err(format!("{repo:?} is not a name like owner/model"));
    }
    let m = hw::probe(cfg);
    let commit = hub.about(repo).await?.sha;
    let versions = hf::versions(&hub.files(repo, &commit).await?);
    if versions.is_empty() {
        return Err(format!("{repo} has no complete GGUF models"));
    }
    let names = || versions.iter().map(|v| v.label.as_str()).collect::<Vec<_>>().join(", ");
    let (v, info) = match label {
        Some(l) => {
            let v = versions.iter().find(|v| v.label.eq_ignore_ascii_case(l)).ok_or_else(|| format!("{repo} has no version {l:?}. It has: {}", names()))?;
            (v, hub.inspect(repo, &commit, v).await?)
        }
        None => {
            let (vs, all): (Vec<_>, Vec<_>) = choices(cfg, &m, hub, repo, &commit, &versions).await?.into_iter().unzip();
            let i = advice::pick(&all, goal).ok_or_else(|| format!("no version of {repo} runs well on this computer. To download one anyway, name it and add --force. It has: {}", names()))?;
            println!("Chose {} because:", all[i].label);
            explain(&all, i);
            (vs[i], all[i].model.clone())
        }
    };
    let p = plan::plan(&info, &m, cfg.context);
    println!("{repo}:{}  {}, {}", v.label, gb(v.bytes()), describe(&info, &p));
    if !info.is_moe() {
        println!("Note: this is not a mixture-of-experts model.");
    }
    if !store::lmx_can(&info) && !store::llama_knows(&info.arch) && !force {
        return Err(format!("no engine is known to support the architecture {:?}. Add --force to download it anyway", info.arch));
    }
    if !p.fit.good() && !force {
        return Err("this version does not fit in memory. Add --force to download it anyway".into());
    }
    let dir = cfg.models_dir.join(repo.replace('/', "__")).join(&v.label);
    let need: u64 = v.files.iter().map(|f| {
        let name = f.path.rsplit('/').next().unwrap();
        let have = [name.to_string(), format!("{name}.part")].iter().filter_map(|n| std::fs::metadata(dir.join(n)).ok()).map(|m| m.len()).max().unwrap_or(0);
        f.size.saturating_sub(have)
    }).sum();
    if let Some(free) = hw::free_disk(&cfg.models_dir).filter(|f| *f < need + GIB) {
        return Err(format!("not enough space in {}: {} needed, {} free", cfg.models_dir.display(), gb(need + GIB), gb(free)));
    }
    for (i, f) in v.files.iter().enumerate() {
        let mut meter = hf::Meter::new(format!("File {} of {}", i + 1, v.files.len()), f.size);
        let r = hub.fetch(repo, &commit, f, &dir, |n| meter.at(n)).await;
        eprintln!();
        r?;
    }
    let source = serde_json::json!({ "repo": repo, "commit": commit, "version": v.label });
    std::fs::write(dir.join("source.json"), format!("{source:#}\n")).map_err(|e| e.to_string())?;
    println!("Saved in {}\nStart it with: maxxer serve", dir.display());
    Ok(())
}

fn list(cfg: &Config) {
    let m = hw::probe(cfg);
    let (found, trouble) = store::scan(&cfg.search_dirs());
    for l in &found {
        let p = plan::plan(&l.model, &m, cfg.context);
        let e: Vec<_> = store::engines(cfg, l).into_iter().map(server::name_of).collect();
        println!("{}\n    {}, {}, {}. {}", l.id, gb(l.bytes), if l.model.is_moe() { format!("{} experts", l.model.experts) } else { "dense".into() }, describe(&l.model, &p), if e.is_empty() { "No installed engine can run it".into() } else { format!("Runs with {}", e.join(", then ")) });
    }
    if found.is_empty() {
        println!("No models yet. Find one with: maxxer search");
    }
    trouble.iter().for_each(|t| eprintln!("Skipped {t}"));
}

async fn serve(cfg: Config, model: Option<String>, lan: bool, port: Option<u16>) -> Result<(), String> {
    let machine = hw::probe(&cfg);
    let (mut models, trouble) = store::scan(&cfg.search_dirs());
    trouble.iter().for_each(|t| eprintln!("Skipped {t}"));
    // "default" is the first one: a mixture-of-experts model that runs well, the largest of those.
    models.sort_by_key(|l| {
        let fit = plan::plan(&l.model, &machine, cfg.context).fit;
        std::cmp::Reverse((!store::engines(&cfg, l).is_empty(), fit.good(), l.model.is_moe(), l.bytes))
    });
    if cfg.engine == Engine::Lmx && cfg.lmx_engine().is_none() {
        return Err("engine is set to \"lmx\", but LocalMaxxer's engine was not found".into());
    }
    let key = config::server_key(&config::dir())?;
    let port = port.unwrap_or(cfg.port);
    let on = tokio::net::TcpListener::bind((if lan { "0.0.0.0" } else { "127.0.0.1" }, port)).await.map_err(|e| format!("cannot use port {port}: {e}"))?;
    println!("Serving {} local models at http://127.0.0.1:{port}/v1", models.len());
    if lan {
        println!("Other devices on the network can connect too. The traffic is not encrypted.");
    }
    println!("Programs need the key that `maxxer key` prints. Press Ctrl+C to stop.");
    if let Some(f) = &cfg.online_fallback {
        println!("If a local model cannot start, chats go online to {f}.");
    }
    let app = Arc::new(server::App::new(cfg, machine, models, &key)?);
    if let Some(m) = model {
        app.preload(&m).await?;
    }
    let router = server::router(app.clone());
    tokio::select! {
        r = async { axum::serve(on, router).await } => r.map_err(|e| e.to_string())?,
        _ = tokio::signal::ctrl_c() => println!("Stopping."),
    }
    app.shutdown().await;
    Ok(())
}
