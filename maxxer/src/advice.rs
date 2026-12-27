//! Which version of a model to get, and why. File size alone is a poor guide: what counts is how much of each word's
//! work stays on the graphics card, and how much the numbers were rounded to get there.

use crate::gguf::Model;
use crate::plan::{Fit, Plan};
use clap::ValueEnum;

#[derive(Clone, Copy, Debug, PartialEq, Eq, ValueEnum)]
pub enum Goal {
    /// Good answers without paying speed for rounding too fine to notice
    Balanced,
    /// The least waiting on RAM that still keeps usable answers
    Speed,
    /// The least rounding that runs well
    Quality,
}

pub struct Choice {
    pub label: String,
    pub bytes: u64,
    pub model: Model,
    pub plan: Plan,
}

impl Choice {
    /// Average bits per weight. For MoE models only the experts count, as they are nearly all of the weights.
    pub fn bits(&self) -> f64 {
        let m = &self.model;
        let (b, n) = if m.is_moe() { (m.expert_bytes, m.expert_weights) } else { (m.core_bytes, m.core_weights) };
        b as f64 * 8.0 / n.max(1) as f64
    }

    /// Expert bytes used for one word.
    fn per_word(&self) -> f64 {
        let m = &self.model;
        m.expert_bytes as f64 * m.experts_used as f64 / m.experts.max(1) as f64
    }

    /// Of those, the part that waits on RAM if all experts were equally popular. Some are used far more than others and
    /// engines keep those on the card, so the real figure is lower. It is still a fair way to compare versions.
    pub fn waits_on_ram(&self) -> f64 {
        self.per_word() * (1.0 - self.on_card())
    }

    pub fn on_card(&self) -> f64 {
        if self.model.expert_bytes == 0 {
            return f64::from(u8::from(self.plan.fit == Fit::Gpu));
        }
        self.plan.experts_on_gpu as f64 / self.model.expert_bytes as f64
    }

    pub fn rounding(&self) -> &'static str {
        match self.bits() {
            b if b >= 7.5 => "almost none",
            b if b >= 5.0 => "very little",
            b if b >= 4.0 => "little",
            b if b >= 3.0 => "noticeable",
            _ => "heavy",
        }
    }
}

/// The index of the version to get. `None` when none runs well.
pub fn pick(all: &[Choice], goal: Goal) -> Option<usize> {
    // Prefer the best kind of placement there is: experts split over card and RAM beats everything in RAM.
    let ok = |min: Fit| (0..all.len()).filter(|&i| all[i].plan.fit >= min).collect::<Vec<_>>();
    let mut fits = ok(Fit::Split);
    if fits.is_empty() {
        fits = ok(Fit::Ram);
    }
    fits.sort_by(|&a, &b| all[a].bits().total_cmp(&all[b].bits()).then(all[a].bytes.cmp(&all[b].bytes)));
    let least = |min: f64| fits.iter().copied().find(|&i| all[i].bits() >= min);
    let last = fits.last().copied();
    match goal {
        Goal::Quality => last,
        Goal::Speed => least(3.0).or(last),
        Goal::Balanced => {
            // Finer numbers cost nothing extra while the whole model still fits on the card.
            let on_card = fits.iter().copied().rfind(|&i| all[i].plan.fit == Fit::Gpu && all[i].bits() >= 4.0);
            let sweet = fits.iter().copied().rfind(|&i| (4.0..5.0).contains(&all[i].bits()));
            on_card.or(sweet).or_else(|| least(5.0)).or(last)
        }
    }
}

fn gb(b: f64) -> String {
    format!("{:.1} GB", b / 1e9)
}

/// The reasons, one per line, in words for someone who has never picked a model.
pub fn reasons(all: &[Choice], i: usize) -> Vec<String> {
    let c = &all[i];
    let m = &c.model;
    let mut out = Vec::new();
    if m.is_moe() {
        out.push(format!("Only {} of {} experts work on each word, so the size of the file says little about speed.", m.experts_used, m.experts));
    }
    out.push(match c.plan.fit {
        Fit::Gpu => "All of it fits on the graphics card, which is the fastest place.".into(),
        Fit::Split if c.on_card() < 0.005 => "The part used for every word fits on the graphics card. The experts wait in RAM.".into(),
        Fit::Split => format!("The part used for every word fits on the graphics card, with room for {:.0}% of the experts. The rest wait in RAM.", c.on_card() * 100.0),
        Fit::Ram => "The part used for every word does not fit on the graphics card, so expect it to be slow.".into(),
        _ => "It is larger than this computer's memory, so expect it to be very slow.".into(),
    });
    out.push(format!("Rounding: {} ({:.1} bits per number). More rounding makes a smaller file and worse answers.", c.rounding(), c.bits()));
    let moved = |o: &Choice| {
        if o.waits_on_ram() <= 0.0 {
            return if c.waits_on_ram() > 0.0 { ", but all of it fits on the graphics card".into() } else { String::new() };
        }
        if c.waits_on_ram() <= 0.0 {
            return ", but part of it would wait on RAM".into();
        }
        let x = o.waits_on_ram() / c.waits_on_ram();
        if x >= 1.0 { format!(" and waits on RAM {x:.1} times as much") } else { format!(" but waits on RAM {:.0}% less", (1.0 - x) * 100.0) }
    };
    let by_bits = |a: &&Choice, b: &&Choice| a.bits().total_cmp(&b.bits());
    if let Some(o) = all.iter().filter(|o| o.plan.fit.good() && o.bits() >= c.bits() + 0.7).min_by(by_bits) {
        out.push(format!("A clear step up, {}: rounding is {}{}.", o.label, o.rounding(), moved(o)));
    } else if let Some(o) = all.iter().filter(|o| !o.plan.fit.good() && o.bits() > c.bits()).min_by(by_bits) {
        out.push(format!("A clear step up, {} ({}): {}.", o.label, gb(o.bytes as f64), o.plan.fit.words()));
    }
    if let Some(o) = all.iter().filter(|o| o.plan.fit.good() && o.bits() <= c.bits() - 0.7).max_by(by_bits) {
        out.push(format!("A clear step down, {}: rounding is {}{}.", o.label, o.rounding(), moved(o)));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hw::Machine;
    use crate::plan::{plan, GIB};

    /// A 35B model with 8 of 256 experts per word, rounded to `bits`.
    fn at(bits: f64, m: &Machine) -> Choice {
        let expert_weights = 32_000_000_000;
        let model = Model { experts: 256, experts_used: 8, expert_weights, expert_bytes: (expert_weights as f64 * bits / 8.0) as u64, core_bytes: 2 * GIB, max_context: 1 << 20, ..Default::default() };
        Choice { label: format!("{bits}"), bytes: model.expert_bytes + model.core_bytes, plan: plan(&model, m, 32768), model }
    }
    fn choose(vram: u64, ram: u64, goal: Goal) -> String {
        let m = Machine { vram_bytes: vram * GIB, ram_bytes: ram * GIB, ..Default::default() };
        let all: Vec<_> = [2.0, 3.2, 4.5, 5.5, 8.5].iter().map(|b| at(*b, &m)).collect();
        pick(&all, goal).map_or("none".into(), |i| all[i].label.clone())
    }

    #[test]
    fn the_largest_that_fits_is_not_the_default() {
        assert_eq!(choose(16, 64, Goal::Balanced), "4.5");
        assert_eq!(choose(16, 64, Goal::Quality), "8.5");
        assert_eq!(choose(16, 64, Goal::Speed), "3.2");
    }

    #[test]
    fn a_big_card_takes_the_finest_version_that_stays_on_it() {
        assert_eq!(choose(48, 64, Goal::Balanced), "8.5");
        assert_eq!(choose(30, 64, Goal::Balanced), "5.5");
    }

    #[test]
    fn small_computers() {
        assert_eq!(choose(8, 16, Goal::Balanced), "4.5");
        assert_eq!(choose(0, 8, Goal::Balanced), "none");
    }

    #[test]
    fn reasons_compare_the_neighbours() {
        let m = Machine { vram_bytes: 16 * GIB, ram_bytes: 64 * GIB, ..Default::default() };
        let all: Vec<_> = [3.2, 4.5, 8.5].iter().map(|b| at(*b, &m)).collect();
        let r = reasons(&all, 1).join("\n");
        for part in ["8 of 256", "A clear step up, 8.5: rounding is almost none and waits on RAM", "A clear step down, 3.2: rounding is noticeable, but all of it fits on the graphics card"] {
            assert!(r.contains(part), "{part:?} is missing from:\n{r}");
        }
        let small = Machine { vram_bytes: 8 * GIB, ..m };
        let all: Vec<_> = [3.2, 4.5, 8.5].iter().map(|b| at(*b, &small)).collect();
        let r = reasons(&all, 1).join("\n");
        assert!(r.contains("A clear step down, 3.2: rounding is noticeable but waits on RAM") && r.contains("% less"), "{r}");
    }
}
