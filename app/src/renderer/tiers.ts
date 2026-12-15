import { HwReport, Plan } from './api.js';
import { variantsOf } from './downloads.js';

export interface Tier {
  ram: number;
  title: string;
  picks: [string, string | null][];
}

export function tiers(): Tier[] {
  const lfm = variantsOf('lfm2.5-8b-a1b').find((x) => x.status === 'done')?.variant ?? 'LiquidAI-Q4_K_M';
  return [
    { ram: 64, title: '64 GB RAM', picks: [['qwen4-35b-a3b', 'q8_0'], ['lfm2.5-8b-a1b', lfm]] },
    { ram: 32, title: '32 GB RAM', picks: [['qwen4-35b-a3b', 'ud_q5_k_m'], ['lfm2.5-8b-a1b', lfm]] },
    { ram: 24, title: '24 GB RAM', picks: [['qwen4-35b-a3b', 'q4_k_m'], ['lfm2.5-8b-a1b', lfm]] },
    { ram: 16, title: '16 GB RAM', picks: [['qwen4-35b-a3b', 'ud_iq2_xxs'], ['lfm2.5-8b-a1b', lfm]] },
    { ram: 8, title: '8 GB RAM', picks: [['lfm2.5-8b-a1b', lfm]] },
  ];
}

export function needRam(id: string, vid: string | null): number {
  const rams = tiers().filter((t) => t.picks.some(([i, v]) => i === id && v === vid)).map((t) => t.ram);
  return rams.length ? Math.min(...rams) : 8;
}

export function bitsOf(variant: string | null | undefined): number | null {
  const m = /i?q(\d)/i.exec(variant ?? '');
  return m ? Number(m[1]) : null;
}

export function withBits(name: string, variant: string | null | undefined): string {
  const b = bitsOf(variant);
  return b ? `${name} (${b} Bit)` : name;
}

export function myTier(ramGb: number): number {
  return tiers().find((t) => ramGb + 1 >= t.ram)?.ram ?? 8;
}

export function osName(): string {
  const p = window.lmx.platform;
  return p === 'darwin' ? 'macOS' : p === 'win32' ? 'Windows' : 'Linux';
}

export function demoHw(hw: HwReport): HwReport {
  if (!window.lmx.demo) return hw;
  const gpus = hw.gpus.map((g) => (g.index === hw.primary_gpu ? { ...g, name: 'Radeon RX 7600', vram_gb: 8, usable_vram_gb: 7.4 } : g));
  return { ...hw, cpu: { ...hw.cpu, brand: 'AMD Ryzen 5 5600', physical_cores: 6, l3_mb: 32 }, ram: { ...hw.ram, total_gb: 32, type: 'DDR4', speed_mts: 3200, sticks: 2 }, gpus };
}

export function demoPlan(plan: Plan): Plan {
  if (!window.lmx.demo) return plan;
  return { ...plan, tier: { ...plan.tier, headline: plan.tier.headline.replace(/\d+\s?GB RAM/i, '32GB RAM') }, budget: { ...plan.budget, ram_total_gb: 32, ram_budget_gb: 24.5 } };
}