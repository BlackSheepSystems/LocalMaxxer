import { utilityProcess, UtilityProcess } from 'electron';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';

export interface FileSpec {
  path: string;
  bytes: number;
  sha256: string;
}

export interface VariantSpec {
  model: string;
  id: string;
  label: string;
  note: string;
  repo: string;
  revision: string;
  dir: string;
  files: FileSpec[];
}

export const VARIANTS: VariantSpec[] = [
  {
    model: 'qwen4-35b-a3b',
    id: 'q4_k_m',
    label: 'Standard 4-bit',
    note: 'Q4_K_M from ggml-org',
    repo: 'ggml-org/Qwen4-35B-A3B-GGUF',
    revision: 'a13293c9b6e09d4a3d767b3f5cad8e0b8491eb11',
    dir: 'ggml-org-Q4_K_M',
    files: [
      { path: 'Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf', bytes: 10948032, sha256: '3541f3a49fa532033534566924d059f408365636fb0bb7e43743e3a1868e972c' },
      { path: 'Qwen4-35B-A3B-Q4_K_M-00002-of-00003.gguf', bytes: 27989660224, sha256: '5adee87dac6970b651dae0221d822f8ffbe99f3dbd49b9f654c750ae091a0634' },
      { path: 'Qwen4-35B-A3B-Q4_K_M-00003-of-00003.gguf', bytes: 4897230240, sha256: '70d8ede707bb6c36bdd91c3d728b76378e61a991177cdcc7b65bee70dde5f5e7' },
    ],
  },
  {
    model: 'qwen4-35b-a3b',
    id: 'ud_iq2_xxs',
    label: 'Compact 2-bit',
    note: 'UD-IQ2_XXS from Unsloth, made for 16 GB RAM',
    repo: 'unsloth/Qwen4-35B-A3B-GGUF',
    revision: '252c8a4e6592fd0e6e9a603f0230eb55eddcbe5c',
    dir: 'unsloth-UD-IQ2_XXS',
    files: [
      { path: 'UD-IQ2_XXS/Qwen4-35B-A3B-UD-IQ2_XXS-00001-of-00002.gguf', bytes: 11876524128, sha256: 'a3279790ac5ed52479275f9d7877f473f98261620541184d51a46d4414e2cc3b' },
      { path: 'UD-IQ2_XXS/Qwen4-35B-A3B-UD-IQ2_XXS-00002-of-00002.gguf', bytes: 11520258240, sha256: '419b93856e79a6f2338160d98d3b6b75042c57786af92c3010405b7b808dc4b4' },
    ],
  },
  {
    model: 'qwen4-35b-a3b',
    id: 'ud_q5_k_m',
    label: 'High 5-bit',
    note: 'UD-Q5_K_M from Unsloth, made for 32 GB RAM',
    repo: 'unsloth/Qwen4-35B-A3B-GGUF',
    revision: '3260a77d6f04ad2a5b227b1915b6a1d148140fad',
    dir: 'unsloth-UD-Q5_K_M',
    files: [
      { path: 'UD-Q5_K_M/Qwen4-35B-A3B-UD-Q5_K_M-00001-of-00002.gguf', bytes: 27017822816, sha256: 'c771c1adb2327a9948a272853e727b2e416a2e8f05b1f2dd4dfc73a9cb05db5d' },
      { path: 'UD-Q5_K_M/Qwen4-35B-A3B-UD-Q5_K_M-00002-of-00002.gguf', bytes: 15360344256, sha256: '936673997e4764f046df6db5b59875c26b2b7cd0dfeb4e369458b02bb9c2f25e' },
    ],
  },
  {
    model: 'qwen4-35b-a3b',
    id: 'q8_0',
    label: 'Near-lossless 8-bit',
    note: 'Q8_0 from ggml-org, made for 64 GB RAM',
    repo: 'ggml-org/Qwen4-35B-A3B-GGUF',
    revision: 'a13293c9b6e09d4a3d767b3f5cad8e0b8491eb11',
    dir: 'ggml-org-Q8_0',
    files: [
      { path: 'Qwen4-35B-A3B-Q8_0-00001-of-00003.gguf', bytes: 10948032, sha256: 'b03df4acf9c15005f646f0fe5800e08f6612d8e91542037c5efec740752afe97' },
      { path: 'Qwen4-35B-A3B-Q8_0-00002-of-00003.gguf', bytes: 42619392576, sha256: '3c4409015f3c39342f41797094ba5d0789c4001c8cf5ad0162292f9737146ff7' },
      { path: 'Qwen4-35B-A3B-Q8_0-00003-of-00003.gguf', bytes: 6373625248, sha256: '1711040e2f336c3772a028c25efd184327278ee07461ae4f2e913da883f15a8d' },
    ],
  },
];

const WHISPER = { repo: 'ggerganov/whisper.cpp', revision: '5359861c739e955e79d9a303bcbc70fb988958b1' };
VARIANTS.push(
  { model: 'whisper', id: 'base', label: 'Whisper Base', note: '148 MB · fastest, good for clear speech', ...WHISPER, dir: 'base', files: [{ path: 'ggml-base.bin', bytes: 147951465, sha256: '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe' }] },
  { model: 'whisper', id: 'small', label: 'Whisper Small', note: '488 MB · more accurate, still quick', ...WHISPER, dir: 'small', files: [{ path: 'ggml-small.bin', bytes: 487601967, sha256: '1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b' }] },
  { model: 'whisper', id: 'turbo', label: 'Whisper Large v3 Turbo', note: '574 MB · most accurate, slower on CPU', ...WHISPER, dir: 'turbo', files: [{ path: 'ggml-large-v3-turbo-q5_0.bin', bytes: 574041195, sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2' }] },
);

VARIANTS.push(
  { model: 'lfm2.5-8b-a1b', id: 'LiquidAI-Q4_K_M', label: 'Q4_K_M · 4-bit', note: 'Q4_K_M from LiquidAI · 5.2 GB', repo: 'LiquidAI/LFM2.5-8B-A1B-GGUF', revision: '49c14831707011e64d70b2ebd8462ba08d608434', dir: 'LiquidAI-Q4_K_M', files: [{ path: 'LFM2.5-8B-A1B-Q4_K_M.gguf', bytes: 5155564768, sha256: '4923ec14f06b968b74d663e5949867d2d9c3bf13a20b8be1a9f9af39989b2bb0' }] },
);

VARIANTS.push(
  { model: 'qwen4-35b-a3b', id: 'turbo', label: 'Turbo drafter', note: '790 MB · speculative drafter (DFlash2)', repo: 'RadixArk/Qwen4-35B-A3B-Dflash2', revision: '162f0a55c9d0649a91eaf7d4514df15f6c5c95c8', dir: 'turbo', files: [{ path: 'config.json', bytes: 2072, sha256: '62812584d0cb5a1824a8141d7996cd546a97df952fe785a8e6e0c07e96a0801f' }, { path: 'model.safetensors', bytes: 790326352, sha256: '50dd263ecee4e8e8ec26c1a7c3d3b9630450305483c35cad2f4b60cb7ad3dc9d' }] },
);

export type DlStatus = 'missing' | 'downloading' | 'checking' | 'verifying' | 'paused' | 'done' | 'error';

export interface DlState {
  model: string;
  variant: string;
  label: string;
  note: string;
  status: DlStatus;
  done: number;
  total: number;
  speed: number;
  error: string | null;
  dir: string;
}

interface Manifest {
  repo: string;
  revision: string;
  files: { file: string; bytes: number; sha256: string }[];
}

const key = (v: VariantSpec) => `${v.model}/${v.id}`;
const total = (v: VariantSpec) => v.files.reduce((s, f) => s + f.bytes, 0);

function fileUrl(v: VariantSpec, f: FileSpec): string {
  return `https://huggingface.co/${v.repo}/resolve/${v.revision}/${f.path.split('/').map(encodeURIComponent).join('/')}`;
}

async function size(p: string): Promise<number> {
  try {
    return (await fsp.stat(p)).size;
  } catch {
    return -1;
  }
}

export class Downloads extends EventEmitter {
  private states = new Map<string, DlState>();
  private aborts = new Map<string, () => void>();
  private lastEmit = new Map<string, number>();
  private worker: UtilityProcess | null = null;
  private jobs = new Map<number, (m: { type?: string; status?: string; got?: number; speed?: number; ok?: boolean; aborted?: boolean; error?: string | null }) => void>();
  private jobSeq = 0;

  private extra: VariantSpec[] | null = null;

  constructor(private root: () => string, private catalogFile: () => string = () => '') {
    super();
  }

  private extras(): VariantSpec[] {
    if (this.extra) return this.extra;
    try {
      const raw = JSON.parse(fs.readFileSync(this.catalogFile(), 'utf8')) as VariantSpec[];
      this.extra = Array.isArray(raw) ? raw.filter((v) => v && typeof v.model === 'string' && typeof v.id === 'string' && Array.isArray(v.files)) : [];
    } catch {
      this.extra = [];
    }
    return this.extra;
  }

  private saveExtras(): void {
    try {
      fs.mkdirSync(path.dirname(this.catalogFile()), { recursive: true });
      fs.writeFileSync(this.catalogFile(), JSON.stringify(this.extras(), null, 1));
    } catch {
    }
  }

  all(): VariantSpec[] {
    return [...VARIANTS, ...this.extras().filter((e) => !VARIANTS.some((x) => x.model === e.model && x.id === e.id))];
  }

  register(v: VariantSpec): void {
    if (!/^[A-Za-z0-9._-]+$/.test(v.model) || !/^[A-Za-z0-9._-]+$/.test(v.id) || !/^[A-Za-z0-9._-]+$/.test(v.dir)) throw new Error('bad variant name');
    if (VARIANTS.some((x) => x.model === v.model && x.id === v.id)) return;
    const list = this.extras();
    const i = list.findIndex((x) => x.model === v.model && x.id === v.id);
    if (i >= 0) list[i] = v;
    else list.push(v);
    this.saveExtras();
  }

  unregister(model: string, variant: string): void {
    const list = this.extras();
    const i = list.findIndex((x) => x.model === model && x.id === variant);
    if (i >= 0) {
      list.splice(i, 1);
      this.saveExtras();
    }
  }

  modelDirs(): string[] {
    return [...new Set(this.all().map((v) => path.join(this.root(), v.model)))];
  }

  folder(model: string, variant: string): string | null {
    const v = this.find(model, variant);
    return v ? this.dirOf(v) : null;
  }

  find(model: string, variant: string): VariantSpec | undefined {
    return this.all().find((v) => v.model === model && v.id === variant);
  }

  private dirOf(v: VariantSpec): string {
    return path.join(this.root(), v.model, v.dir);
  }

  private async readManifest(v: VariantSpec): Promise<Manifest | null> {
    try {
      const raw = (await fsp.readFile(path.join(this.dirOf(v), 'manifest.json'), 'utf8')).replace(/^﻿/, '');
      const m = JSON.parse(raw) as Manifest;
      return m && m.revision === v.revision && Array.isArray(m.files) ? m : null;
    } catch {
      return null;
    }
  }

  private async writeManifest(v: VariantSpec, verified: FileSpec[]): Promise<void> {
    const m: Manifest = { repo: v.repo, revision: v.revision, files: verified.map((f) => ({ file: path.basename(f.path), bytes: f.bytes, sha256: f.sha256 })) };
    const tmp = path.join(this.dirOf(v), 'manifest.json.tmp');
    await fsp.writeFile(tmp, JSON.stringify(m, null, 2));
    await fsp.rename(tmp, path.join(this.dirOf(v), 'manifest.json'));
  }

  private async isVerified(v: VariantSpec, f: FileSpec, m: Manifest | null): Promise<boolean> {
    if (!m || !m.files.some((x) => x.file === path.basename(f.path) && x.sha256 === f.sha256 && x.bytes === f.bytes)) return false;
    return (await size(path.join(this.dirOf(v), path.basename(f.path)))) === f.bytes;
  }

  private base(v: VariantSpec): DlState {
    return { model: v.model, variant: v.id, label: v.label, note: v.note, status: 'missing', done: 0, total: total(v), speed: 0, error: null, dir: this.dirOf(v) };
  }

  async scan(v: VariantSpec): Promise<DlState> {
    const live = this.states.get(key(v));
    if (live && (live.status === 'downloading' || live.status === 'checking' || live.status === 'verifying')) return live;
    const m = await this.readManifest(v);
    let done = 0;
    let complete = true;
    for (const f of v.files) {
      if (await this.isVerified(v, f, m)) {
        done += f.bytes;
        continue;
      }
      complete = false;
      const part = await size(path.join(this.dirOf(v), path.basename(f.path) + '.part'));
      if (part > 0) done += Math.min(part, f.bytes);
    }
    const s = { ...this.base(v), done, status: (complete ? 'done' : done > 0 ? 'paused' : 'missing') as DlStatus, error: live?.status === 'error' ? live.error : null };
    if (live?.status === 'error' && !complete) s.status = 'error';
    this.states.set(key(v), s);
    return s;
  }

  async list(): Promise<DlState[]> {
    const out: DlState[] = [];
    for (const v of this.all()) out.push(await this.scan(v));
    return out;
  }

  private emitState(s: DlState, force = false): void {
    const k = `${s.model}/${s.variant}`;
    const now = Date.now();
    if (!force && now - (this.lastEmit.get(k) ?? 0) < 250) return;
    this.lastEmit.set(k, now);
    this.emit('state', { ...s });
  }

  busy(): boolean {
    return [...this.states.values()].some((s) => s.status === 'downloading' || s.status === 'checking' || s.status === 'verifying');
  }

  pause(model: string, variant: string): void {
    this.aborts.get(`${model}/${variant}`)?.();
  }

  pauseAll(): void {
    for (const abort of this.aborts.values()) abort();
  }

  async remove(model: string, variant: string): Promise<void> {
    const v = this.find(model, variant);
    if (!v) return;
    this.pause(model, variant);
    let failed = false;
    for (const f of v.files) {
      const p = path.join(this.dirOf(v), path.basename(f.path));
      for (const target of [p, p + '.part']) {
        try {
          await fsp.rm(target, { force: true });
        } catch {
          failed = true;
        }
      }
    }
    if (!failed) {
      for (const extra of ['manifest.json', 'manifest.json.tmp', 'expert-usage.bin']) {
        await fsp.rm(path.join(this.dirOf(v), extra), { force: true }).catch(() => {});
      }
      await fsp.rmdir(this.dirOf(v)).catch(() => {});
      await fsp.rmdir(path.dirname(this.dirOf(v))).catch(() => {});
    }
    this.states.delete(key(v));
    const s = await this.scan(v);
    if (!failed && !VARIANTS.includes(v)) {
      this.unregister(model, variant);
      s.status = 'missing';
      this.emit('removed', { model, variant });
    }
    if (failed) {
      s.status = 'error';
      s.error = 'Some files are still in use. Turn the model off, then try again.';
    }
    this.emitState(s, true);
  }

  async start(model: string, variant: string): Promise<void> {
    const v = this.find(model, variant);
    if (!v) return;
    const k = key(v);
    const cur = this.states.get(k);
    if (cur && (cur.status === 'downloading' || cur.status === 'checking' || cur.status === 'verifying')) return;
    const s = await this.scan(v);
    if (s.status === 'done') {
      this.emitState(s, true);
      return;
    }
    let aborted = false;
    let abortCurrent: (() => void) | null = null;
    this.aborts.set(k, () => {
      aborted = true;
      abortCurrent?.();
    });
    const fail = (msg: string) => {
      s.status = aborted ? 'paused' : 'error';
      s.error = aborted ? null : msg;
      s.speed = 0;
      this.emitState(s, true);
    };
    try {
      await fsp.mkdir(this.dirOf(v), { recursive: true });
      const need = s.total - s.done;
      const st = await fsp.statfs(this.dirOf(v));
      const free = Number(st.bavail) * Number(st.bsize);
      if (free < need + 1e9) {
        fail(`Not enough disk space. This needs ${(need / 1e9).toFixed(1)} GB free and the drive has ${(free / 1e9).toFixed(1)} GB.`);
        return;
      }
      const m = await this.readManifest(v);
      const verified: FileSpec[] = [];
      let before = 0;
      for (const f of v.files) {
        if (aborted) break;
        if (await this.isVerified(v, f, m)) {
          verified.push(f);
          before += f.bytes;
          continue;
        }
        await this.fetchFile(v, f, s, before, (fn) => (abortCurrent = fn));
        if (aborted) break;
        verified.push(f);
        before += f.bytes;
        await this.writeManifest(v, verified);
      }
      if (aborted) {
        fail('');
        return;
      }
      s.status = 'done';
      s.done = s.total;
      s.speed = 0;
      s.error = null;
      this.emitState(s, true);
    } catch (e) {
      fail((e as Error).message || String(e));
    } finally {
      this.aborts.delete(k);
    }
  }

  private helper(): UtilityProcess {
    if (this.worker) return this.worker;
    const w = utilityProcess.fork(path.join(__dirname, 'dlworker.js'), [], { serviceName: 'LocalMaxxer Downloads', stdio: 'ignore' });
    w.on('message', (m: { id?: number; type?: string }) => {
      if (typeof m?.id === 'number') this.jobs.get(m.id)?.(m);
    });
    w.on('exit', () => {
      if (this.worker === w) this.worker = null;
      for (const cb of [...this.jobs.values()]) cb({ type: 'end', ok: false, aborted: false, error: 'The download helper stopped unexpectedly. Press Download to resume.' });
    });
    this.worker = w;
    return w;
  }

  private fetchFile(v: VariantSpec, f: FileSpec, s: DlState, before: number, setAbort: (fn: () => void) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      const id = ++this.jobSeq;
      const w = this.helper();
      let settled = false;
      const finish = (err: Error | null) => {
        if (settled) return;
        settled = true;
        this.jobs.delete(id);
        if (err) reject(err);
        else resolve();
      };
      this.jobs.set(id, (m) => {
        if (m.type === 'progress') {
          const changed = s.status !== m.status;
          s.status = m.status as DlStatus;
          s.done = before + (m.got ?? 0);
          s.speed = m.speed ?? 0;
          if (changed) s.error = null;
          this.emitState(s, changed);
        } else if (m.type === 'end') {
          finish(m.ok || m.aborted ? null : new Error(m.error || 'The download failed. Press Download to retry.'));
        }
      });
      setAbort(() => w.postMessage({ type: 'abort', id }));
      const name = path.basename(f.path);
      w.postMessage({ type: 'fetch', job: { id, url: fileUrl(v, f), final: path.join(this.dirOf(v), name), name, bytes: f.bytes, sha256: f.sha256 } });
    });
  }
}
