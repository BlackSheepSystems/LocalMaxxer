//! Decides where a model's bytes go on this computer, and whether that is worth doing.

use crate::gguf::Model;
use crate::hw::Machine;

pub const GIB: u64 = 1 << 30;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Fit {
    /// Does not fit in memory, or not on this computer at all.
    No,
    /// Bigger than memory: experts would be read from the drive while answering.
    Drive,
    /// Runs from RAM, because the always-used part does not fit on the graphics card.
    Ram,
    /// The always-used part is on the graphics card, the rest of the experts in RAM.
    Split,
    /// Everything is on the graphics card.
    Gpu,
}

impl Fit {
    pub fn words(self) -> &'static str {
        match self {
            Fit::Gpu => "fits on the graphics card",
            Fit::Split => "fits, with experts in RAM",
            Fit::Ram => "fits in RAM only, slower",
            Fit::Drive => "larger than memory, very slow",
            Fit::No => "too large for this computer",
        }
    }
    pub fn good(self) -> bool {
        self >= Fit::Ram
    }
}

#[derive(Clone, Debug)]
pub struct Plan {
    pub fit: Fit,
    pub context: u64,
    /// Expert bytes that find room on the graphics card.
    pub experts_on_gpu: u64,
}

/// Room for the desktop, the driver and the engine's work buffers.
pub fn vram_budget(m: &Machine) -> u64 {
    let v = m.vram_bytes;
    if m.unified {
        // The graphics part of a Mac may use about 70% of the shared memory.
        return m.ram_bytes / 10 * 7;
    }
    v.saturating_sub((v / 10).max(GIB))
}

pub fn ram_budget(m: &Machine) -> u64 {
    if m.unified {
        return 0;
    }
    m.ram_bytes.saturating_sub((m.ram_bytes / 5).max(4 * GIB))
}

pub fn plan(model: &Model, m: &Machine, context: u64) -> Plan {
    let context = if model.max_context > 0 { context.min(model.max_context) } else { context };
    let kv = model.kv_bytes_per_token * context;
    let (vram, ram) = (vram_budget(m), ram_budget(m));
    let always = model.core_bytes + kv;
    let work = always + model.expert_bytes;
    let on_gpu = if always <= vram { (vram - always).min(model.expert_bytes) } else { 0 };
    let fit = if work <= vram {
        Fit::Gpu
    } else if always <= vram && model.is_moe() && model.expert_bytes - on_gpu <= ram {
        Fit::Split
    } else if work <= vram + ram {
        Fit::Ram
    } else if work <= (vram + ram) * 2 {
        Fit::Drive
    } else {
        Fit::No
    };
    Plan { fit, context, experts_on_gpu: on_gpu }
}

/// The same question for a model whose header has not been read yet. Most of a mixture-of-experts file is experts.
pub fn rough(bytes: u64, m: &Machine) -> Fit {
    let experts = bytes / 10 * 9;
    let model = Model { experts: 1, expert_bytes: experts, core_bytes: bytes - experts, ..Default::default() };
    // Two gigabytes stand in for the conversation memory.
    let model = Model { kv_bytes_per_token: 2 * GIB, max_context: 1, ..model };
    plan(&model, m, 1).fit
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pc(vram: u64, ram: u64) -> Machine {
        Machine { vram_bytes: vram * GIB, ram_bytes: ram * GIB, ..Default::default() }
    }
    fn model(core: u64, experts: u64) -> Model {
        Model { experts: 256, core_bytes: core * GIB, expert_bytes: experts * GIB, kv_bytes_per_token: 32768, max_context: 1 << 20, ..Default::default() }
    }

    #[test]
    fn places_models() {
        // 32768 tokens x 32 KiB = 1 GiB of conversation memory.
        let at = |c, e, m: &Machine| plan(&model(c, e), m, 32768);
        let laptop = pc(16, 64);
        assert_eq!(at(2, 8, &laptop).fit, Fit::Gpu);
        let p = at(2, 34, &laptop);
        assert_eq!(p.fit, Fit::Split);
        assert_eq!(p.experts_on_gpu, vram_budget(&laptop) - 3 * GIB);
        assert_eq!(at(20, 34, &laptop).fit, Fit::Ram);
        assert_eq!(at(2, 90, &laptop).fit, Fit::Drive);
        assert_eq!(at(2, 400, &laptop).fit, Fit::No);
        assert_eq!(at(2, 8, &pc(0, 32)).fit, Fit::Ram);
    }

    #[test]
    fn a_mac_does_not_count_its_memory_twice() {
        let mac = Machine { unified: true, vram_bytes: 32 * GIB, ram_bytes: 32 * GIB, ..Default::default() };
        assert_eq!(plan(&model(2, 15), &mac, 32768).fit, Fit::Gpu);
        assert!(!plan(&model(2, 30), &mac, 32768).fit.good());
    }

    #[test]
    fn the_embedding_table_does_not_count() {
        let mut m = model(2, 8);
        m.table_bytes = 500 * GIB;
        assert_eq!(plan(&m, &pc(16, 64), 32768).fit, Fit::Gpu);
    }

    #[test]
    fn context_is_capped_by_the_model() {
        let mut m = model(2, 8);
        m.max_context = 4096;
        assert_eq!(plan(&m, &pc(16, 64), 32768).context, 4096);
    }
}
