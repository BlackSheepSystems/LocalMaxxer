import { Bench, HwReport, ModelRec, Plan, request } from './api.js';
import { clear, fmt, h, icon, logo, sleep } from './dom.js';
import { chooseFolder, downloadPanel, localReady, modelsFolder, variantsOf } from './downloads.js';
import { setupPin } from './lock.js';
import { IMAGE_VARIANTS, imageSize, startImageDownload } from './images.js';
import { setThemePref, effectiveTheme } from './theme.js';
import { demoHw, demoPlan, myTier, needRam, tiers } from './tiers.js';
import * as store from './store.js';

export interface OnboardResult {
  hw: HwReport;
  bench: Bench | null;
  plan: Plan;
  modelId: string | null;
}

type Step = 'welcome' | 'scan' | 'pc' | 'theme' | 'models' | 'lock' | 'ready';
const STEPS: Step[] = ['welcome', 'scan', 'pc', 'theme', 'models', 'lock', 'ready'];

export function runOnboarding(root: HTMLElement, startAt: Step, onDone: (r: OnboardResult) => void): void {
  let hw: HwReport | null = null;
  let bench: Bench | null = null;
  let plan: Plan | null = null;
  let modelId: string | null = store.load<string | null>('model', null);

  const shell = h('div', { class: 'onb' });
  const dots = h('div', { class: 'onb-dots' });
  const body = h('div', { class: 'onb-body' });
  shell.append(dots, body);
  clear(root);
  root.append(shell);

  const show = (step: Step) => {
    clear(dots);
    STEPS.forEach((s, i) => dots.append(h('span', { class: `dot ${s === step ? 'on' : STEPS.indexOf(step) > i ? 'done' : ''}` })));
    clear(body);
    body.classList.remove('enter');
    void body.offsetWidth;
    body.classList.add('enter');
    ({ welcome, scan, pc, theme, models, lock, ready })[step]();
  };

  function welcome() {
    body.append(
      h('div', { class: 'hero' },
        h('div', { class: 'hero-logo' }, logo(64)),
        h('h1', { class: 'hero-title' }, 'Welcome to LocalMaxxer'),
        h('p', { class: 'lead' },
          'Run large AI models privately on the PC you already have. LocalMaxxer is tuned for the most common setup — an 8GB graphics card and 16GB of RAM — and adapts to yours.'),
        h('div', { class: 'feature-row' },
          feature('gpu', 'Built for 8GB GPUs', 'Smart loading runs big models on everyday hardware.'),
          feature('gauge', 'Tuned to your hardware', 'A quick speed test finds the best setup for you.'),
          feature('layers', 'Private & offline', 'Models run on your PC, and your chats stay there.'),
        ),
        h('div', { class: 'actions' },
          h('button', { class: 'btn btn-primary btn-lg', onclick: () => show('scan') }, 'Scan my hardware', icon('arrowRight', 18)),
        ),
      ),
    );
  }

  function feature(ic: string, title: string, text: string) {
    return h('div', { class: 'feature' }, h('div', { class: 'feature-icon' }, icon(ic, 20)), h('div', null, h('div', { class: 'feature-title' }, title), h('div', { class: 'feature-text' }, text)));
  }

  function scan() {
    const rows: Record<string, { row: HTMLElement; value: HTMLElement }> = {};
    const list = h('div', { class: 'scan-list' });
    const addRow = (key: string, ic: string, label: string) => {
      const value = h('div', { class: 'scan-value' }, 'Waiting…');
      const row = h('div', { class: 'scan-row pending' }, h('div', { class: 'scan-state' }, h('span', { class: 'spinner' }), icon('check', 16)), h('div', { class: 'scan-icon' }, icon(ic, 18)), h('div', { class: 'scan-label' }, label), value);
      rows[key] = { row, value };
      list.append(row);
    };
    addRow('cpu', 'cpu', 'Processor');
    addRow('ram', 'ram', 'Memory');
    addRow('gpu', 'gpu', 'Graphics card');
    addRow('rambw', 'gauge', 'RAM read speed');
    addRow('vrambw', 'layers', 'VRAM speed');
    addRow('pcie', 'link', 'GPU link (PCIe upload)');
    const bar = h('div', { class: 'progress-fill' });
    const status = h('div', { class: 'scan-status' }, 'Reading your hardware…');
    body.append(
      h('div', { class: 'panel-head' }, h('h2', null, 'Getting to know your PC'), h('p', { class: 'sub' }, 'A few seconds of quick measurements. Nothing leaves your computer.')),
      h('div', { class: 'card scan-card' }, list, h('div', { class: 'progress' }, bar), status),
    );

    const set = (key: string, text: string, ok = true) => {
      const r = rows[key];
      r.value.textContent = text;
      r.row.classList.remove('pending', 'active');
      r.row.classList.add(ok ? 'ok' : 'bad');
    };
    const active = (key: string) => rows[key].row.classList.add('active');
    const progress = (f: number) => bar.style.setProperty('width', `${Math.round(f * 100)}%`);

    (async () => {
      try {
        ['cpu', 'ram', 'gpu'].forEach(active);
        progress(0.08);
        const p = await request<{ hw: HwReport; plan: Plan }>({ type: 'probe' }, ['probe_result']);
        hw = demoHw(p.hw);
        plan = demoPlan(p.plan);
        const c = hw.cpu;
        await sleep(180);
        set('cpu', `${c.brand.replace(/\(R\)|\(TM\)|CPU|@.*$/g, '').replace(/\s+/g, ' ').trim()} · ${c.physical_cores} cores`);
        progress(0.18);
        await sleep(160);
        const r = hw.ram;
        set('ram', `${fmt(r.installed_gb ?? r.total_gb)} GB ${r.type !== 'unknown' ? r.type : ''}${r.speed_mts ? `-${r.speed_mts}` : ''}${r.sticks ? ` · ${r.sticks} stick${r.sticks > 1 ? 's' : ''}` : ''}`);
        progress(0.26);
        await sleep(160);
        const g = primaryGpu(hw);
        if (g) set('gpu', `${g.name} · ${fmt(g.vram_gb)} GB`);
        else set('gpu', hw.gpu_error ?? 'No GPU found — CPU mode', false);
        progress(0.32);

        status.textContent = 'Measuring memory and GPU bandwidth…';
        ['rambw', 'vrambw', 'pcie'].forEach(active);
        const b = await request<{ bench: Bench; plan: Plan }>({ type: 'bench' }, ['bench_result'], (m) => {
          if (m.type === 'bench_progress') progress(0.32 + 0.6 * (m.progress ?? 0));
        });
        bench = b.bench;
        plan = demoPlan(b.plan);
        set('rambw', `${fmt(bench.ram.read_gbs, 1)} GB/s`);
        await sleep(140);
        if (bench.gpu) {
          set('vrambw', `${fmt(bench.gpu.vram_bw_gbs)} GB/s`);
          await sleep(140);
          set('pcie', `${fmt(bench.gpu.h2d_gbs, 1)} GB/s`);
        } else {
          set('vrambw', 'Skipped', false);
          set('pcie', 'Skipped', false);
        }
        progress(1);
        status.textContent = 'Done.';
        store.save('hw', hw);
        store.save('bench', bench);
        store.save('plan', plan);
        await sleep(650);
        show('pc');
      } catch (e) {
        status.textContent = `Scan failed: ${(e as Error).message}`;
        status.classList.add('error');
        body.append(h('div', { class: 'actions' }, h('button', { class: 'btn btn-ghost', onclick: () => show('scan') }, icon('refresh', 16), 'Try again')));
      }
    })();
  }

  function pc() {
    if (!hw || !plan) return show('scan');
    const g = primaryGpu(hw);
    const t = plan.tier;
    const blurb: Record<string, string> = {
      '8gb': 'This is exactly the kind of PC LocalMaxxer is built for.',
      '6gb': 'A smaller GPU works fine: the always-on part of the model lives on it, experts stream from RAM.',
      '4gb': 'A 4GB card still helps: LocalMaxxer keeps the core of the model on it and runs experts from RAM.',
      cpu: 'No supported GPU found — LocalMaxxer will run models on your CPU. Expect slower, but usable, speeds.',
      '12gb': 'Plenty of VRAM: more experts fit on the GPU, so you get extra speed and higher-quality packs.',
      '16gb+': 'Lots of VRAM: most of the model can live on the GPU. Expect top speeds.',
    };
    const b = plan.budget;
    body.append(
      h('div', { class: 'panel-head' },
        h('div', { class: `tier-badge ${t.primary_target ? 'target' : ''}` }, icon(t.gpu_class === 'cpu' ? 'cpu' : 'gpu', 16), t.headline, t.primary_target ? h('span', { class: 'tier-tag' }, 'Main target') : null),
        h('h2', null, 'Your PC'),
        h('p', { class: 'sub' }, blurb[t.gpu_class] ?? ''),
      ),
      h('div', { class: 'hw-grid' },
        hwCard('cpu', 'Processor', hw.cpu.brand.replace(/\(R\)|\(TM\)|CPU|@.*$/g, '').replace(/\s+/g, ' ').trim(), [
          ['Cores', `${hw.cpu.physical_cores}${hw.cpu.efficiency_cores ? ` (${hw.cpu.perf_cores}P + ${hw.cpu.efficiency_cores}E)` : ''}`],
          ['Expert kernels', kernelName(hw.cpu.kernel_path)],
          ['L3 cache', `${fmt(hw.cpu.l3_mb)} MB`],
        ]),
        hwCard('ram', 'Memory', `${fmt(hw.ram.installed_gb ?? hw.ram.total_gb)} GB ${hw.ram.type !== 'unknown' ? hw.ram.type : ''}`, [
          ['Speed', hw.ram.speed_mts ? `${hw.ram.speed_mts} MT/s` : 'Unknown'],
          ['Measured read', bench ? `${fmt(bench.ram.read_gbs, 1)} GB/s` : '—'],
          ['For models', `≈ ${fmt(b.ram_budget_gb, 1)} GB`],
        ]),
        g
          ? hwCard('gpu', 'Graphics', g.name, [
              ['VRAM', `${fmt(g.vram_gb, 1)} GB (${fmt(g.usable_vram_gb, 1)} free)`],
              ['Measured VRAM', bench?.gpu ? `${fmt(bench.gpu.vram_bw_gbs)} GB/s` : '—'],
              ['PCIe upload', bench?.gpu ? `${fmt(bench.gpu.h2d_gbs, 1)} GB/s` : '—'],
            ])
          : hwCard('gpu', 'Graphics', 'None detected', [['Mode', 'CPU only']]),
      ),
      h('div', { class: 'card how' },
        h('div', { class: 'how-title' }, icon('spark', 16), 'How LocalMaxxer will use it'),
        h('ul', null,
          g ? h('li', null, h('b', null, 'GPU: '), `${g.backend} · ${gpuKernelName(g.kernel_path)}`) : h('li', null, h('b', null, 'GPU: '), 'not used'),
          h('li', null, h('b', null, 'CPU: '), `${kernelName(hw.cpu.kernel_path)} expert kernels on ${hw.cpu.perf_cores} performance cores`),
          g ? h('li', null, h('b', null, 'VRAM: '), `always-on layers + a cache of the most-used experts, re-shaped for each conversation`) : null,
          h('li', null, h('b', null, 'RAM: '), `the rest of the experts, computed in place by your CPU`),
        ),
      ),
      ...(plan.warnings.length
        ? [h('div', { class: 'tips' }, ...plan.warnings.map((w) => h('div', { class: `tip tip-${w.level}` }, icon(w.level === 'warn' ? 'alert' : 'info', 16), h('div', null, h('div', { class: 'tip-title' }, w.title), h('div', { class: 'tip-text' }, w.text)))))]
        : []),
      h('div', { class: 'actions' },
        h('button', { class: 'btn btn-ghost', onclick: () => show('scan') }, icon('refresh', 16), 'Re-scan'),
        h('button', { class: 'btn btn-primary', onclick: () => show('theme') }, 'Continue', icon('arrowRight', 16)),
      ),
    );
  }

  function hwCard(ic: string, title: string, name: string, rows: [string, string][]) {
    return h('div', { class: 'card hw-card' },
      h('div', { class: 'hw-head' }, h('div', { class: 'hw-icon' }, icon(ic, 20)), h('div', null, h('div', { class: 'hw-kind' }, title), h('div', { class: 'hw-name' }, name))),
      h('dl', { class: 'hw-rows' }, ...rows.flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v)])),
    );
  }

  function theme() {
    let pick = effectiveTheme();
    const card = (v: 'dark' | 'light', label: string) =>
      h('button', {
        class: `theme-card ${pick === v ? 'on' : ''}`,
        type: 'button',
        onclick: () => {
          pick = v;
          setThemePref(v);
          body.querySelectorAll('.theme-card').forEach((n) => n.classList.toggle('on', n.getAttribute('data-v') === v));
        },
        'data-v': v,
      },
        h('div', { class: `theme-prev ${v}` },
          h('div', { class: 'tp-side' }, h('div', { class: 'tp-btn' }), h('div', { class: 'tp-line' }), h('div', { class: 'tp-line' }), h('div', { class: 'tp-line short' })),
          h('div', { class: 'tp-main' }, h('div', { class: 'tp-bubble' }), h('div', { class: 'tp-text' }), h('div', { class: 'tp-text short' }), h('div', { class: 'tp-box' })),
        ),
        h('div', { class: 'theme-name' }, label, h('span', { class: 'theme-check' }, icon('check', 14))),
      );
    body.append(
      h('div', { class: 'panel-head' }, h('h2', null, 'Pick a look'), h('p', { class: 'sub' }, 'You can switch any time in Settings.')),
      h('div', { class: 'theme-grid' }, card('dark', 'Dark'), card('light', 'Light')),
      h('div', { class: 'actions' }, h('button', { class: 'btn btn-ghost', onclick: () => show('pc') }, 'Back'), h('button', { class: 'btn btn-primary', onclick: () => show('models') }, 'Continue', icon('arrowRight', 16))),
    );
  }

  function models() {
    if (!plan || !hw) return show('scan');
    const ram = hw.ram.installed_gb ?? hw.ram.total_gb;
    const mine = myTier(ram);
    const label = (id: string, vid: string | null) => {
      const m = plan!.models.find((x) => x.id === id);
      const v = variantsOf(id).find((x) => x.variant === vid);
      const pv = m?.variants?.find((x) => x.id === vid);
      return { name: m?.name ?? id, ver: v?.label ?? pv?.label ?? '', gb: v ? v.total / 1e9 : pv?.download_gb ?? 0 };
    };
    let pick: [string, string | null] | null = null;
    const saved = store.load<string | null>('model', null);
    for (const t of tiers()) {
      if (t.ram !== mine) continue;
      pick = t.picks.find(([id]) => id === saved) ?? t.picks[0] ?? null;
    }
    // Prefer a model that is already here over a large download.
    const here = localReady().filter((v) => plan!.models.some((m) => m.id === v.model));
    if (here.length && variantsOf(pick?.[0] ?? '').find((x) => x.variant === pick?.[1])?.status !== 'done') pick = [here[0].model, here[0].variant];
    const list = h('div', { class: 'onb-tiers' });
    const vram = primaryGpu(hw)?.vram_gb ?? 0;
    let imgPick: string | null = null;
    const imageRow = (v: string) => {
      const info = IMAGE_VARIANTS[v];
      const ok = vram + 0.5 >= info.vram;
      const on = imgPick === v;
      return h('button', { class: `onb-pick onb-img ${on ? 'on' : ''}`, type: 'button', disabled: !ok, onclick: () => { imgPick = on ? null : v; render(); } },
        h('span', { class: 'onb-pick-main' },
          h('span', { class: 'onb-pick-name' }, 'Qwen-Image-2.1 Turbo', h('span', { class: 'tier-ver' }, `Image generation · ${info.bits}`)),
          h('span', { class: 'onb-pick-sub' }, ok ? `Optional · ${fmt(imageSize(v) / 1e9, 1)} GB download · makes pictures from your words` : `Won't fit this PC: needs ${info.vram} GB of graphics memory`),
        ),
        h('span', { class: `onb-box ${on ? 'on' : ''}` }, on ? icon('check', 13) : null),
      );
    };
    const render = () => {
      const local = here.length ? [h('div', { class: 'onb-tier' },
        h('div', { class: 'onb-tier-head' }, 'Already on this PC'),
        ...here.map((v) => {
          const on = pick?.[0] === v.model && pick[1] === v.variant;
          return h('button', { class: `onb-pick ${on ? 'on' : ''}`, type: 'button', onclick: () => { pick = [v.model, v.variant]; render(); } },
            h('span', { class: 'onb-pick-main' }, h('span', { class: 'onb-pick-name' }, label(v.model, v.variant).name, h('span', { class: 'tier-ver' }, v.label)), h('span', { class: 'onb-pick-sub' }, `${fmt(v.total / 1e9, 1)} GB · no download needed`)),
            on ? h('span', { class: 'om-check' }, icon('check', 15)) : null,
          );
        }),
      )] : [];
      list.replaceChildren(...local, ...tiers().map((t) => {
        return h('div', { class: `onb-tier ${t.ram === mine ? 'mine' : ''}` },
          h('div', { class: 'onb-tier-head' }, t.title, t.ram === mine ? h('span', { class: 'badge accent' }, 'This PC') : null),
          ...t.picks.filter(([, vid]) => vid).map(([id, vid]) => {
            const l = label(id, vid);
            const ok = ram + 1 >= needRam(id, vid) || variantsOf(id).find((x) => x.variant === vid)?.status === 'done';
            const on = !!pick && pick[0] === id && pick[1] === vid;
            return h('button', {
              class: `onb-pick ${on ? 'on' : ''}`,
              type: 'button',
              disabled: !ok,
              onclick: () => {
                pick = [id, vid];
                render();
              },
            },
              h('span', { class: 'onb-pick-main' }, h('span', { class: 'onb-pick-name' }, l.name, h('span', { class: 'tier-ver' }, l.ver)), h('span', { class: 'onb-pick-sub' }, ok ? `${fmt(l.gb, 1)} GB${variantsOf(id).find((x) => x.variant === vid)?.status === 'done' ? ' · downloaded' : ' download'}` : `Won't fit this PC: needs ${needRam(id, vid)} GB of RAM`)),
              on ? h('span', { class: 'om-check' }, icon('check', 15)) : null,
            );
          }),
          imageRow(t.image),
        );
      }));
    };
    const folderNote = h('div', { class: 'tier-sub' }, modelsFolder());
    const folderBtn = h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: async () => {
      folderBtn.disabled = true;
      const before = modelsFolder();
      try {
        const err = await chooseFolder();
        if (err) folderNote.textContent = err;
        else if (folderBtn.isConnected && modelsFolder() !== before) show('models');
      } catch {
        folderNote.textContent = 'That folder could not be used. Try another one.';
      } finally {
        folderBtn.disabled = false;
      }
    } }, icon('folder', 14), 'Choose folder');
    const folderRow = h('div', { class: 'card tier-row' },
      h('div', { class: 'tier-main' }, h('div', { class: 'tier-name' }, h('span', null, 'Model folder'), h('span', { class: 'tier-ver' }, 'Already have models? Choose the folder they are in.')), folderNote),
      folderBtn,
    );
    render();
    if (!here.length) requestAnimationFrame(() => list.querySelector('.onb-tier.mine')?.scrollIntoView({ block: 'center' }));
    body.append(
      h('div', { class: 'panel-head' }, h('h2', null, 'Choose a model'), h('p', { class: 'sub' }, `We picked the best fit for ${fmt(ram)} GB of RAM. You can add or switch models any time in Settings.`)),
      folderRow,
      list,
      h('div', { class: 'actions' },
        h('button', { class: 'btn btn-ghost', onclick: () => show('theme') }, 'Back'),
        h('button', { class: 'btn btn-primary', onclick: () => {
          if (pick) {
            modelId = pick[0];
            store.save('model', pick[0]);
            if (pick[1]) store.save(`variant.${pick[0]}`, pick[1]);
          }
          if (imgPick) startImageDownload(imgPick);
          show('lock');
        } }, 'Continue', icon('arrowRight', 16)),
      ),
    );
  }

  function lock() {
    const on = store.vaultOn();
    const status = h('div', { class: 'lock-status' }, on ? 'App lock is on. Your chats and jobs are encrypted on this PC.' : '');
    body.append(
      h('div', { class: 'panel-head' }, h('div', { class: 'lock-hero' }, icon('lock', 28)), h('h2', null, 'Lock it with a PIN'), h('p', { class: 'sub' }, 'Optional. With a PIN, your chats and jobs are encrypted on this PC (AES-256), and LocalMaxxer asks for the PIN when it starts. Three wrong PINs erase everything.')),
      h('div', { class: 'card lock-points' },
        h('div', null, icon('shield', 16), 'Encrypted chats and jobs, decrypted only in memory'),
        h('div', null, icon('lock', 16), 'Lock instantly from the sidebar'),
        h('div', null, icon('alert', 16), 'Panic button in Settings erases everything'),
      ),
      status,
      h('div', { class: 'actions' },
        h('button', { class: 'btn btn-ghost', onclick: () => show('ready') }, on ? 'Continue' : 'Skip for now'),
        on ? null : h('button', { class: 'btn btn-primary', onclick: async () => {
          const ok = await setupPin(async (pin) => {
            const data = store.secureData();
            const done = await window.lmx.lockEnable(pin, data, store.plainSnapshot());
            if (done) store.useVault(data);
            return done;
          });
          if (ok) show('ready');
        } }, icon('lock', 16), 'Set a PIN'),
      ),
    );
  }

  function ready() {
    const m = plan?.models.find((x) => x.id === modelId) ?? null;
    const vid = m ? store.load<string | null>(`variant.${m.id}`, null) : null;
    const st = m ? variantsOf(m.id).find((x) => x.variant === vid) ?? variantsOf(m.id)[0] : null;
    const have = st?.status === 'done';
    store.save('onboarded', true);
    body.append(
      h('div', { class: 'hero ready' },
        h('div', { class: 'hero-logo' }, logo(56)),
        h('h1', { class: 'hero-title' }, 'Welcome to LocalMaxxer'),
        h('p', { class: 'lead' }, !m ? 'Pick a model any time in Settings.' : have ? `${m.name} is downloaded and ready. Say hi.` : `Your model is ${m.name}${st ? ` (${st.label})` : ''}. It downloads once, stays on this PC and is checked for integrity before use.`),
        m && st ? h('div', { class: 'card dl-card' }, downloadPanel(m.id, { variant: st.variant })) : null,
        m && !have ? h('p', { class: 'sub' }, 'You can open LocalMaxxer while it downloads. Chat starts as soon as it finishes.') : null,
        h('div', { class: 'actions' }, h('button', { class: 'btn btn-primary btn-lg', onclick: () => hw && plan && onDone({ hw, bench, plan, modelId }) }, 'Open LocalMaxxer', icon('arrowRight', 18))),
      ),
    );
  }
  show(startAt);
}

export function primaryGpu(hw: HwReport) {
  return hw.primary_gpu === null ? null : hw.gpus.find((g) => g.index === hw.primary_gpu) ?? null;
}

function kernelName(k: string): string {
  return ({ 'avx512-vnni': 'AVX-512 VNNI', 'avx-vnni': 'AVX-VNNI', avx2: 'AVX2', scalar: 'Scalar' } as Record<string, string>)[k] ?? k;
}

function gpuKernelName(k: string): string {
  return ({ 'coopmat+int8dot': 'matrix cores + int8 dot product', int8dot: 'int8 dot-product kernels (no matrix cores)', 'fp16/fp32': 'FP16 kernels' } as Record<string, string>)[k] ?? k;
}

